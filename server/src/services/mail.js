/**
 * Mail service — Gmail API over HTTPS when configured, else real SMTP via
 * nodemailer, else dev-only console stub.
 *
 * Gmail API env (preferred; works on hosts that block SMTP ports):
 * GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, GMAIL_SENDER
 * (the consenting Gmail address), optional GMAIL_FROM_NAME (default
 * "Social"). See docs/GMAIL_API_SETUP.md. Scope is gmail.send only.
 *
 * SMTP env: SMTP_HOST, SMTP_PORT (default 587), SMTP_SECURE ('true' forces
 * TLS, otherwise TLS is used automatically on port 465), SMTP_USER,
 * SMTP_PASS, SMTP_FROM (defaults to SMTP_USER).
 *
 * Behaviour:
 *   - SMTP configured: mail is really sent. A transport failure is logged
 *     and returned as {sent:false, error} — it is NOT thrown, because the
 *     caller (auth routes) has already created the DB row (user / reset
 *     token) by then; throwing would 500 a registration that actually
 *     succeeded. The user can re-request the email via resend-verification
 *     / forgot-password.
 *   - SMTP NOT configured and NODE_ENV != production: DEV-ONLY stub — the
 *     verification/reset URL is logged to the console so the flow can be
 *     completed without an SMTP server. Clearly labelled [mail:stub].
 *   - SMTP NOT configured and NODE_ENV == production: ERROR logged and
 *     {sent:false, error:'mail-not-configured'} returned. Production must
 *     never silently pretend mail was sent.
 * The raw token is only ever sent to the user's own email address (or the
 * server console in stub mode); only its SHA-256 hash is stored in the DB.
 */
let transporter = null;

function envGmailConfig() {
  if (!(process.env.GMAIL_CLIENT_ID && process.env.GMAIL_CLIENT_SECRET
    && process.env.GMAIL_REFRESH_TOKEN && process.env.GMAIL_SENDER)) return null;
  return {
    clientId: process.env.GMAIL_CLIENT_ID, clientSecret: process.env.GMAIL_CLIENT_SECRET,
    refreshToken: process.env.GMAIL_REFRESH_TOKEN, sender: process.env.GMAIL_SENDER,
  };
}
function isGmailConfigured() { return !!envGmailConfig(); }

/** DB-stored admin config wins over env; env wins over SMTP. */
async function resolveGmailConfig() {
  try {
    const { getGmailConfig } = require('./gmailConfig');
    const cfg = await getGmailConfig();
    if (cfg.connected) return cfg;
  } catch { /* DB unavailable: fall through to env */ }
  return envGmailConfig();
}

function isSmtpConfigured() {
  return !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

function isMailConfigured() {
  return isGmailConfigured() || isSmtpConfigured();
}

// ---- Gmail API transport (HTTPS, gmail.send scope) -----------------------
const GMAIL_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GMAIL_SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const GMAIL_TIMEOUT_MS = 15000;
let gmailToken = null; // { accessToken, expiresAt }

async function fetchWithTimeout(url, options) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), GMAIL_TIMEOUT_MS);
  try {
    return await globalThis.fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function getGmailAccessToken(cfg, forceRefresh = false) {
  if (!forceRefresh && gmailToken && gmailToken.expiresAt > Date.now() + 60000) {
    return gmailToken.accessToken;
  }
  const body = new URLSearchParams({
    client_id: cfg.clientId, client_secret: cfg.clientSecret,
    refresh_token: cfg.refreshToken, grant_type: 'refresh_token',
  });
  const res = await fetchWithTimeout(GMAIL_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(`gmail token refresh failed (${res.status}): ${data.error_description || data.error || 'unknown error'}`);
  }
  gmailToken = {
    accessToken: data.access_token,
    expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000,
  };
  return gmailToken.accessToken;
}

function encodeHeaderWord(value) {
  // RFC 2047 encoded-word so non-ASCII (e.g. Arabic names) survives headers.
  return /^[ -~]*$/.test(value)
    ? value
    : `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

function buildRawMessage({ to, subject, text }, sender) {
  const fromName = process.env.GMAIL_FROM_NAME || 'Social';
  const headers = [
    `From: ${encodeHeaderWord(fromName)} <${sender || process.env.GMAIL_SENDER}>`,
    `To: ${to}`,
    `Subject: ${encodeHeaderWord(subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
  ];
  const body = Buffer.from(text, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
  const raw = `${headers.join('\r\n')}\r\n\r\n${body}`;
  return Buffer.from(raw, 'utf8').toString('base64url');
}

async function gmailSendOnce(accessToken, raw) {
  return fetchWithTimeout(GMAIL_SEND_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw }),
  });
}

async function sendViaGmail({ to, subject, text }, cfg) {
  const config = cfg || envGmailConfig();
  const raw = buildRawMessage({ to, subject, text }, config.sender);
  let res = await gmailSendOnce(await getGmailAccessToken(config), raw);
  if (res.status === 401) {
    gmailToken = null;
    res = await gmailSendOnce(await getGmailAccessToken(config, true), raw);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = (data.error && data.error.message) || 'unknown error';
    throw new Error(`gmail send failed (${res.status}): ${detail}`);
  }
  return { stub: false, sent: true, messageId: data.id || null, transport: 'gmail' };
}

function getTransporter() {
  if (transporter) return transporter;
  if (!isSmtpConfigured()) return null;
  // eslint-disable-next-line global-require
  const nodemailer = require('nodemailer');
  const port = parseInt(process.env.SMTP_PORT || '587', 10);
  const secure = process.env.SMTP_SECURE === 'true' || port === 465;
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
  });
  return transporter;
}

/** Verify the SMTP connection (used by smoke tests / diagnostics). Resolves true when the server accepts the connection. */
async function verifySmtpConnection() {
  const tx = getTransporter();
  if (!tx) throw new Error('SMTP is not configured (set SMTP_HOST/SMTP_USER/SMTP_PASS)');
  await tx.verify();
  return true;
}

async function sendMailDirect({ to, subject, text }) {
  const gmailCfg = await resolveGmailConfig();
  if (gmailCfg) {
    try {
      return await sendViaGmail({ to, subject, text }, gmailCfg);
    } catch (err) {
      console.error(`[mail] ERROR: Gmail API failed to send email to ${to} (${subject}):`, err.message);
      return { stub: false, sent: false, error: err.message };
    }
  }
  const tx = getTransporter();
  if (!tx) {
    if (process.env.NODE_ENV === 'production') {
      console.error(`[mail] ERROR: no mail transport configured in production — email to ${to} (${subject}) was NOT sent. Set GMAIL_* (docs/GMAIL_API_SETUP.md) or SMTP_HOST/SMTP_USER/SMTP_PASS.`);
      return { stub: false, sent: false, error: 'mail-not-configured' };
    }
    console.log(`[mail:stub] DEV-ONLY stub — no mail transport configured, email NOT sent.\nTo: ${to}\nSubject: ${subject}\n${text}`);
    return { stub: true, sent: false };
  }
  const from = process.env.SMTP_FROM || process.env.SMTP_USER;
  try {
    const info = await tx.sendMail({ from, to, subject, text });
    return { stub: false, sent: true, messageId: info.messageId || null };
  } catch (err) {
    console.error(`[mail] ERROR: failed to send email to ${to} (${subject}):`, err.message);
    return { stub: false, sent: false, error: err.message };
  }
}

function appBaseUrl() {
  return process.env.CLIENT_ORIGIN || process.env.RENDER_EXTERNAL_URL || 'http://localhost:5173';
}

async function sendVerificationCodeEmail(user, code) {
  return sendMail({
    to: user.email,
    subject: 'Your verification code',
    text: `Hi ${user.display_name || user.username},\n\nYour email verification code is:\n\n${code}\n\nEnter this code in the app to activate your account. It is valid for 15 minutes.\n\nIf you did not create this account, ignore this email.`,
  });
}

async function sendPasswordResetEmail(user, code) {
  return sendMail({
    to: user.email,
    subject: 'Your password reset code',
    text: `Hi ${user.display_name || user.username},\n\nYour password reset code is:\n\n${code}\n\nEnter this code in the app to set a new password. It is valid for 15 minutes.\n\nIf you did not request this, ignore this email.`,
  });
}

async function sendLoginApprovalEmail(user, code, details = {}) {
  const where = [details.deviceLabel, details.location, details.ip].filter(Boolean).join(' · ');
  return sendMail({
    to: user.email,
    subject: 'New login attempt — approval needed',
    text: `Hi ${user.display_name || user.username},\n\nSomeone signed in with your password from a new device${where ? ` (${where})` : ''} at ${details.time || new Date().toUTCString()}.\n\nIf this was you, approve it from a device where you are already signed in, or enter this code on the new device:\n\n${code}\n\nThe code is valid for 10 minutes.\n\nIf this was NOT you, deny the request in the app and change your password immediately. Do not share this code with anyone.`,
  });
}

async function sendLoginDeniedEmail(user, details = {}) {
  const where = [details.deviceLabel, details.location, details.ip].filter(Boolean).join(' · ');
  return sendMail({
    to: user.email,
    subject: 'Login attempt denied',
    text: `Hi ${user.display_name || user.username},\n\nA login attempt from a new device${where ? ` (${where})` : ''} was denied and did not get access to your account.\n\nIf you did not try to sign in, change your password now and review your active sessions in Settings.`,
  });
}

/**
 * Public send: queued via BullMQ when Redis is configured (SMTP latency
 * and retries leave the request path; signup/reset stay fast at scale),
 * inline otherwise. Returns {queued:true,...} or the direct result.
 * Honesty preserved: when SMTP is unconfigured in production we do NOT
 * queue a doomed job — the direct path reports mail-not-configured.
 * Tests always take the direct path (mail stub log capture).
 */
async function sendMail(payload) {
  if (process.env.NODE_ENV !== 'test' && process.env.REDIS_URL && (isMailConfigured() || await resolveGmailConfig())) {
    try {
      const { enqueueEmail } = require('./jobs');
      const r = await enqueueEmail(payload);
      if (r.queued) return { stub: false, sent: true, queued: true };
    } catch (e) {
      console.error('[mail] enqueue failed, sending inline:', e.message);
    }
  }
  return sendMailDirect(payload);
}

module.exports = {
  sendMail, sendMailDirect, sendVerificationCodeEmail, sendPasswordResetEmail,
  sendLoginApprovalEmail, sendLoginDeniedEmail, isMailConfigured,
  isGmailConfigured, isSmtpConfigured, verifySmtpConnection,
  _internals: {
    buildRawMessage, sendViaGmail, getGmailAccessToken, resolveGmailConfig, envGmailConfig,
    resetGmailTokenCache: () => { gmailToken = null; },
    setSmtpTransporter: (tx) => { transporter = tx; },
  },
};
