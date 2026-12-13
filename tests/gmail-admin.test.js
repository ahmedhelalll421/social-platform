import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'node:module';

// Admin Gmail connect: encryption, signed state, auth URL, code exchange,
// DB-config-over-env mail selection. fetch + DB rows mocked; no real email.
const require = createRequire(import.meta.url);
const gmailCfg = require('../server/src/services/gmailConfig.js');
const prisma = require('../server/src/db/prisma.js');
const mail = require('../server/src/services/mail.js');

const BASE = 'https://social-platform-gez2.onrender.com';
let rows = {};
function mockDb() {
  prisma.appSetting.findMany = vi.fn(async ({ where }) =>
    where.key.in.filter((k) => rows[k] !== undefined).map((k) => ({ key: k, value: rows[k] })));
  prisma.appSetting.upsert = vi.fn(async ({ where, create, update }) => {
    rows[where.key] = rows[where.key] === undefined ? create.value : update.value;
    return { key: where.key, value: rows[where.key] };
  });
}
const savedEnv = {};
beforeEach(() => {
  rows = {}; mockDb(); gmailCfg.invalidate(); mail._internals.resetGmailTokenCache();
  for (const k of ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN', 'GMAIL_SENDER', 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASS']) {
    savedEnv[k] = process.env[k]; delete process.env[k];
  }
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  vi.restoreAllMocks(); delete globalThis.fetch; gmailCfg.invalidate();
});

describe('gmail admin config', () => {
  it('encrypts secrets at rest and never exposes them in status', async () => {
    await gmailCfg.saveGmailConfig(
      { clientId: 'cid-1', clientSecret: 'super-secret-value', sender: 'Sender@Gmail.com' }, 1);
    expect(rows.gmail_client_secret_enc).toBeTruthy();
    expect(rows.gmail_client_secret_enc).not.toContain('super-secret-value');
    expect(gmailCfg.decrypt(rows.gmail_client_secret_enc)).toBe('super-secret-value');
    const status = await gmailCfg.gmailStatus(BASE);
    expect(status).toMatchObject({
      configured: true, connected: false, client_id: 'cid-1',
      client_secret_set: true, sender: 'sender@gmail.com',
      redirect_uri: `${BASE}/api/admin/gmail-oauth/callback`,
    });
    expect(JSON.stringify(status)).not.toContain('super-secret-value');
    // Empty secret keeps the existing one (write-only field).
    await gmailCfg.saveGmailConfig({ clientId: 'cid-1', clientSecret: '', sender: 'sender@gmail.com' }, 1);
    expect(gmailCfg.decrypt(rows.gmail_client_secret_enc)).toBe('super-secret-value');
  });

  it('signs and verifies OAuth state; rejects tampered/expired', () => {
    const state = gmailCfg.signState(42);
    expect(gmailCfg.verifyState(state)).toMatchObject({ uid: 42 });
    expect(gmailCfg.verifyState(`${state}x`)).toBeNull();
    expect(gmailCfg.verifyState('garbage')).toBeNull();
    expect(gmailCfg.verifyState('')).toBeNull();
  });

  it('builds consent URL with offline access + exact redirect', () => {
    const url = new URL(gmailCfg.buildAuthUrl(
      { clientId: 'cid-1', sender: 'sender@gmail.com' }, BASE, 7));
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('redirect_uri')).toBe(`${BASE}/api/admin/gmail-oauth/callback`);
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/gmail.send');
    expect(gmailCfg.verifyState(url.searchParams.get('state'))).toMatchObject({ uid: 7 });
  });

  it('exchanges code for refresh token and stores it encrypted', async () => {
    await gmailCfg.saveGmailConfig({ clientId: 'cid-1', clientSecret: 'sec', sender: 'sender@gmail.com' }, 1);
    globalThis.fetch = vi.fn(async (url, opts) => {
      expect(url).toContain('oauth2.googleapis.com/token');
      expect(opts.body).toContain('grant_type=authorization_code');
      expect(opts.body).toContain(encodeURIComponent(`${BASE}/api/admin/gmail-oauth/callback`));
      return { ok: true, status: 200, json: async () => ({ refresh_token: 'refresh-xyz', access_token: 'at' }) };
    });
    const cfg = await gmailCfg.getGmailConfig();
    const token = await gmailCfg.exchangeCode(cfg, 'auth-code', BASE);
    await gmailCfg.saveRefreshToken(token, 1);
    expect(rows.gmail_refresh_token_enc).not.toContain('refresh-xyz');
    const status = await gmailCfg.gmailStatus(BASE);
    expect(status.connected).toBe(true);
    expect(JSON.stringify(status)).not.toContain('refresh-xyz');
  });

  it('mail prefers DB Gmail config over env Gmail and SMTP', async () => {
    process.env.GMAIL_CLIENT_ID = 'env-cid'; process.env.GMAIL_CLIENT_SECRET = 'env-sec';
    process.env.GMAIL_REFRESH_TOKEN = 'env-refresh'; process.env.GMAIL_SENDER = 'env@gmail.com';
    await gmailCfg.saveGmailConfig({ clientId: 'db-cid', clientSecret: 'db-sec', sender: 'db@gmail.com' }, 1);
    await gmailCfg.saveRefreshToken('db-refresh', 1);
    const bodies = [];
    globalThis.fetch = vi.fn(async (url, opts) => {
      bodies.push(String(opts.body || ''));
      if (url.includes('oauth2.googleapis.com')) {
        return { ok: true, status: 200, json: async () => ({ access_token: 'at', expires_in: 3600 }) };
      }
      const raw = Buffer.from(JSON.parse(opts.body).raw, 'base64url').toString('utf8');
      expect(raw).toContain('From: Social <db@gmail.com>');
      return { ok: true, status: 200, json: async () => ({ id: 'm1' }) };
    });
    const r = await mail.sendMailDirect({ to: 'user@example.com', subject: 'Code', text: '123456' });
    expect(r).toMatchObject({ sent: true, transport: 'gmail' });
    expect(bodies[0]).toContain('client_id=db-cid');
    expect(bodies[0]).toContain('refresh_token=db-refresh');
  });
});
