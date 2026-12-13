import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'node:module';

// Gmail API transport (docs/GMAIL_API_SETUP.md): token refresh + caching,
// RFC2822 raw send, 401 retry, honest failure, SMTP fallback selection.
// fetch is fully mocked — no real email, no network.
const require = createRequire(import.meta.url);
const mail = require('../server/src/services/mail.js');

const GMAIL_ENV = {
  GMAIL_CLIENT_ID: 'test-client-id',
  GMAIL_CLIENT_SECRET: 'test-client-secret',
  GMAIL_REFRESH_TOKEN: 'test-refresh-token',
  GMAIL_SENDER: 'sender@example.com',
};
const ALL_MAIL_ENV = [
  ...Object.keys(GMAIL_ENV), 'GMAIL_FROM_NAME',
  'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM',
];
const savedEnv = {};

function jsonRes(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

beforeEach(() => {
  for (const k of ALL_MAIL_ENV) { savedEnv[k] = process.env[k]; delete process.env[k]; }
  mail._internals.resetGmailTokenCache();
  mail._internals.setSmtpTransporter(null);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  for (const k of ALL_MAIL_ENV) {
    if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
  }
  vi.restoreAllMocks();
  delete globalThis.fetch;
});

describe('gmail api transport', () => {
  it('refreshes token, sends raw message, caches token on second send', async () => {
    Object.assign(process.env, GMAIL_ENV);
    const calls = [];
    globalThis.fetch = vi.fn(async (url, opts) => {
      calls.push({ url, opts });
      if (url.includes('oauth2.googleapis.com')) {
        expect(opts.body).toContain('grant_type=refresh_token');
        return jsonRes(200, { access_token: 'access-1', expires_in: 3600 });
      }
      expect(opts.headers.Authorization).toBe('Bearer access-1');
      return jsonRes(200, { id: 'msg-1' });
    });

    const r1 = await mail.sendMailDirect({ to: 'user@example.com', subject: 'Your verification code', text: 'code 123456' });
    expect(r1).toMatchObject({ sent: true, messageId: 'msg-1', transport: 'gmail' });

    const raw = Buffer.from(JSON.parse(calls[1].opts.body).raw, 'base64url').toString('utf8');
    expect(raw).toContain('From: Social <sender@example.com>');
    expect(raw).toContain('To: user@example.com');
    expect(raw).toContain('Subject: Your verification code');
    const bodyB64 = raw.split('\r\n\r\n')[1].replace(/\r\n/g, '');
    expect(Buffer.from(bodyB64, 'base64').toString('utf8')).toBe('code 123456');

    const r2 = await mail.sendMailDirect({ to: 'user@example.com', subject: 'Again', text: 'hi' });
    expect(r2.sent).toBe(true);
    // 1 token call + 2 sends: cached token reused.
    expect(calls.filter((c) => c.url.includes('oauth2'))).toHaveLength(1);
    expect(calls).toHaveLength(3);
  });

  it('retries once with a fresh token on 401', async () => {
    Object.assign(process.env, GMAIL_ENV);
    let tokenCalls = 0; let sendCalls = 0;
    globalThis.fetch = vi.fn(async (url) => {
      if (url.includes('oauth2.googleapis.com')) {
        tokenCalls += 1;
        return jsonRes(200, { access_token: `access-${tokenCalls}`, expires_in: 3600 });
      }
      sendCalls += 1;
      return sendCalls === 1
        ? jsonRes(401, { error: { message: 'Invalid Credentials' } })
        : jsonRes(200, { id: 'msg-2' });
    });
    const r = await mail.sendMailDirect({ to: 'u@example.com', subject: 's', text: 't' });
    expect(r).toMatchObject({ sent: true, messageId: 'msg-2' });
    expect(tokenCalls).toBe(2);
    expect(sendCalls).toBe(2);
  });

  it('reports honest failure when token refresh is rejected', async () => {
    Object.assign(process.env, GMAIL_ENV);
    globalThis.fetch = vi.fn(async () => jsonRes(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }));
    const r = await mail.sendMailDirect({ to: 'u@example.com', subject: 's', text: 't' });
    expect(r.sent).toBe(false);
    expect(r.error).toMatch(/gmail token refresh failed \(400\)/);
  });

  it('reports honest failure when Gmail send errors', async () => {
    Object.assign(process.env, GMAIL_ENV);
    globalThis.fetch = vi.fn(async (url) => (url.includes('oauth2')
      ? jsonRes(200, { access_token: 'a', expires_in: 3600 })
      : jsonRes(403, { error: { message: 'Daily Limit Exceeded' } })));
    const r = await mail.sendMailDirect({ to: 'u@example.com', subject: 's', text: 't' });
    expect(r.sent).toBe(false);
    expect(r.error).toMatch(/gmail send failed \(403\): Daily Limit Exceeded/);
  });

  it('encodes non-ASCII subject/from as RFC2047 encoded-words', () => {
    Object.assign(process.env, GMAIL_ENV, { GMAIL_FROM_NAME: 'سوشيال' });
    const raw = Buffer.from(
      mail._internals.buildRawMessage({ to: 'u@example.com', subject: 'كود التحقق', text: '123456' }),
      'base64url',
    ).toString('utf8');
    expect(raw).toContain('From: =?UTF-8?B?');
    expect(raw).toContain('Subject: =?UTF-8?B?');
    expect(raw).toContain('<sender@example.com>');
  });
});

describe('transport selection / fallback', () => {
  it('uses SMTP when Gmail env is absent', async () => {
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.SMTP_USER = 'smtp-user';
    process.env.SMTP_PASS = 'smtp-pass';
    expect(mail.isGmailConfigured()).toBe(false);
    expect(mail.isSmtpConfigured()).toBe(true);
    expect(mail.isMailConfigured()).toBe(true);
    const sent = [];
    mail._internals.setSmtpTransporter({
      sendMail: async (msg) => { sent.push(msg); return { messageId: 'smtp-1' }; },
    });
    globalThis.fetch = vi.fn(async () => { throw new Error('fetch must not be called for SMTP'); });
    const r = await mail.sendMailDirect({ to: 'u@example.com', subject: 's', text: 't' });
    expect(r).toMatchObject({ sent: true, messageId: 'smtp-1' });
    expect(sent[0]).toMatchObject({ from: 'smtp-user', to: 'u@example.com' });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('partial Gmail env does not count as configured', () => {
    process.env.GMAIL_CLIENT_ID = 'only-id';
    expect(mail.isGmailConfigured()).toBe(false);
    expect(mail.isMailConfigured()).toBe(false);
  });

  it('production with no transport reports mail-not-configured, never fake success', async () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const r = await mail.sendMailDirect({ to: 'u@example.com', subject: 's', text: 't' });
      expect(r).toMatchObject({ sent: false, error: 'mail-not-configured' });
    } finally {
      process.env.NODE_ENV = prev;
    }
  });
});
