'use strict';
// Admin-managed Gmail sending config (super_admin only routes).
// Client secret + refresh token are AES-256-GCM encrypted at rest in
// app_settings; plaintext is never returned by any API or logged.
const crypto = require('crypto');
const prisma = require('../db/prisma');

const KEYS = {
  clientId: 'gmail_client_id',
  clientSecretEnc: 'gmail_client_secret_enc',
  refreshTokenEnc: 'gmail_refresh_token_enc',
  sender: 'gmail_sender',
  connectedAt: 'gmail_connected_at',
  lastTest: 'gmail_last_test',
};
const REDIRECT_PATH = '/api/admin/gmail-oauth/callback';
const SCOPE = 'https://www.googleapis.com/auth/gmail.send';

function encKey() {
  const secret = process.env.EMAIL_CONFIG_SECRET || process.env.JWT_ACCESS_SECRET || 'dev-access-secret-change-me';
  return crypto.createHash('sha256').update(`gmail-config:${secret}`).digest();
}
function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
}
function decrypt(enc) {
  if (!enc) return null;
  try {
    const [v, iv, tag, data] = String(enc).split('.');
    if (v !== 'v1') return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', encKey(), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
  } catch { return null; }
}

let cache = null; let cacheAt = 0; const TTL_MS = 10000;
function invalidate() { cache = null; cacheAt = 0; }

async function rawMap() {
  if (cache && Date.now() - cacheAt < TTL_MS) return cache;
  const rows = await prisma.appSetting.findMany({ where: { key: { in: Object.values(KEYS) } } }).catch(() => []);
  const map = {};
  for (const r of rows) map[r.key] = r.value;
  cache = map; cacheAt = Date.now();
  return map;
}

/** Full config incl. decrypted secrets — server-side only. */
async function getGmailConfig() {
  const m = await rawMap();
  const cfg = {
    clientId: m[KEYS.clientId] || '',
    clientSecret: decrypt(m[KEYS.clientSecretEnc]) || '',
    refreshToken: decrypt(m[KEYS.refreshTokenEnc]) || '',
    sender: m[KEYS.sender] || '',
    connectedAt: m[KEYS.connectedAt] || null,
    lastTest: m[KEYS.lastTest] ? safeJson(m[KEYS.lastTest]) : null,
  };
  cfg.configured = !!(cfg.clientId && cfg.clientSecret && cfg.sender);
  cfg.connected = !!(cfg.configured && cfg.refreshToken);
  return cfg;
}
function safeJson(s) { try { return JSON.parse(s); } catch { return null; } }

/** Safe status for API responses — no secrets, ever. */
async function gmailStatus(baseUrl) {
  const cfg = await getGmailConfig();
  return {
    configured: cfg.configured,
    connected: cfg.connected,
    client_id: cfg.clientId || '',
    client_secret_set: !!cfg.clientSecret,
    sender: cfg.sender || '',
    connected_at: cfg.connectedAt,
    last_test: cfg.lastTest,
    redirect_uri: `${baseUrl}${REDIRECT_PATH}`,
    scope: SCOPE,
  };
}

async function upsert(key, value, userId) {
  await prisma.appSetting.upsert({
    where: { key },
    create: { key, value, updated_by: userId || null },
    update: { value, updated_by: userId || null },
  });
}

async function saveGmailConfig({ clientId, clientSecret, sender }, userId) {
  if (clientId !== undefined) await upsert(KEYS.clientId, String(clientId).trim(), userId);
  if (sender !== undefined) await upsert(KEYS.sender, String(sender).trim().toLowerCase(), userId);
  // Write-only secret: empty string means "keep existing".
  if (clientSecret) await upsert(KEYS.clientSecretEnc, encrypt(String(clientSecret).trim()), userId);
  invalidate();
}

async function saveRefreshToken(refreshToken, userId) {
  await upsert(KEYS.refreshTokenEnc, encrypt(refreshToken), userId);
  await upsert(KEYS.connectedAt, new Date().toISOString(), userId);
  invalidate();
}

async function saveLastTest(result, userId) {
  await upsert(KEYS.lastTest, JSON.stringify({ ...result, at: new Date().toISOString() }), userId);
  invalidate();
}

// Signed OAuth state (CSRF): HMAC over payload with server secret.
function signState(userId) {
  const payload = Buffer.from(JSON.stringify({
    uid: userId, exp: Date.now() + 10 * 60 * 1000, nonce: crypto.randomBytes(12).toString('base64url'),
  })).toString('base64url');
  const sig = crypto.createHmac('sha256', encKey()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}
function verifyState(state) {
  if (!state || typeof state !== 'string') return null;
  const [payload, sig] = state.split('.');
  if (!payload || !sig) return null;
  const expected = crypto.createHmac('sha256', encKey()).update(payload).digest('base64url');
  const a = Buffer.from(sig); const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.uid || !data.exp || data.exp < Date.now()) return null;
    return data;
  } catch { return null; }
}

function buildAuthUrl(cfg, baseUrl, userId) {
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: `${baseUrl}${REDIRECT_PATH}`,
    response_type: 'code',
    scope: SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    state: signState(userId),
    login_hint: cfg.sender || '',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

async function exchangeCode(cfg, code, baseUrl) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await globalThis.fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: cfg.clientId, client_secret: cfg.clientSecret,
        redirect_uri: `${baseUrl}${REDIRECT_PATH}`, grant_type: 'authorization_code',
      }).toString(),
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.refresh_token) {
      throw new Error(data.error_description || data.error || 'Google did not return a refresh token. Disconnect the app in your Google account permissions and connect again.');
    }
    return data.refresh_token;
  } finally { clearTimeout(timer); }
}

module.exports = {
  KEYS, REDIRECT_PATH, SCOPE, encrypt, decrypt, getGmailConfig, gmailStatus,
  saveGmailConfig, saveRefreshToken, saveLastTest, signState, verifyState,
  buildAuthUrl, exchangeCode, invalidate,
};
