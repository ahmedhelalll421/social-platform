/**
 * Mail service — real SMTP via nodemailer when configured, dev-only
 * console stub otherwise.
 *
 * Env: SMTP_HOST, SMTP_PORT (default 587), SMTP_SECURE ('true' forces TLS,
 * otherwise TLS is used automatically on port 465), SMTP_USER, SMTP_PASS,
 * SMTP_FROM (defaults to SMTP_USER).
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
 *     {sent:false, error:'smtp-not-configured'} returned. Production must
 *     never silently pretend mail was sent.
 * The raw token is only ever sent to the user's own email address (or the
 * server console in stub mode); only its SHA-256 hash is stored in the DB.
 */
let transporter = null;

function isMailConfigured() {
  return !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

function getTransporter() {
  if (transporter) return transporter;
  if (!isMailConfigured()) return null;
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
  const tx = getTransporter();
  if (!tx) {
    if (process.env.NODE_ENV === 'production') {
      console.error(`[mail] ERROR: SMTP is not configured in production — email to ${to} (${subject}) was NOT sent. Set SMTP_HOST/SMTP_USER/SMTP_PASS.`);
      return { stub: false, sent: false, error: 'smtp-not-configured' };
    }
    console.log(`[mail:stub] DEV-ONLY stub — no SMTP configured, email NOT sent.\nTo: ${to}\nSubject: ${subject}\n${text}`);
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
 * queue a doomed job — the direct path reports smtp-not-configured.
 * Tests always take the direct path (mail stub log capture).
 */
async function sendMail(payload) {
  if (process.env.NODE_ENV !== 'test' && process.env.REDIS_URL && isMailConfigured()) {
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

module.exports = { sendMail, sendMailDirect, sendVerificationCodeEmail, sendPasswordResetEmail, sendLoginApprovalEmail, sendLoginDeniedEmail, isMailConfigured, verifySmtpConnection };
