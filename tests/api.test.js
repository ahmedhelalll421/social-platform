import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import http from 'node:http';
import { createRequire } from 'node:module';

// Isolated PostgreSQL test database (see server/POSTGRES_SETUP.md).
// Local dev credentials only — same treatment as the hardcoded JWT test
// secrets below. Tests must never touch the dev database.
process.env.DATABASE_URL = 'postgresql://social:f09661f1ea9565388a0dbd3d4b97ef43@localhost:5432/social_platform_test';
process.env.JWT_ACCESS_SECRET = 'test-access-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
process.env.NODE_ENV = 'test';

// speakeasy + socket.io-client live in server/node_modules, which is not
// on the module walk-up path from tests/, so load them by explicit path.
const requireCjs = createRequire(import.meta.url);
const speakeasy = requireCjs('../server/node_modules/speakeasy');
const { io: ioClient } = requireCjs('../server/node_modules/socket.io-client');

let app;
let db;
let aliceToken;
let bobToken;
let aliceId;
let bobId;
let postId;
let commentId;

beforeAll(async () => {
  const { resetDatabaseForTests } = await import('../server/src/db/migrate.js');
  await resetDatabaseForTests();
  const { createApp } = await import('../server/src/app.js');
  app = createApp();
  db = (await import('../server/src/db/prisma.js')).default;
});

afterAll(async () => {
  if (db) await db.$disconnect();
});

// ---------------------------------------------------------------- helpers
const auth = (token) => ({ Authorization: `Bearer ${token}` });
const csrf = { 'X-Requested-With': 'XMLHttpRequest' };
const refreshWith = (cookie, extra = {}) =>
  request(app).post('/api/auth/refresh').set('Cookie', cookie).set(csrf).set(extra);
function refreshCookieFrom(res) {
  const cookie = (res.headers['set-cookie'] || []).find((c) =>
    c.startsWith('refresh_token=') || c.startsWith('__Host-refresh_token=')
  );
  return cookie ? cookie.split(';')[0] : null;
}

/** Runs fn while capturing console.log (the mail stub logs tokens there). */
async function withMailCapture(fn) {
  const seen = [];
  const orig = console.log;
  console.log = (...args) => {
    seen.push(args.map(String).join(' '));
  };
  try {
    const out = await fn();
    return { out, seen };
  } finally {
    console.log = orig;
  }
}

function tokenFromLogs(seen, kind) {
  for (const line of seen) {
    const m = line.match(new RegExp(`${kind}\\?token=([0-9a-f]{64})`));
    if (m) return m[1];
  }
  return null;
}

function codeFromLogs(seen) {
  for (const line of seen) {
    const m = line.match(/verification code is:\s*(\d{6})/i);
    if (m) return m[1];
  }
  return null;
}

/** Raw registration (no verification) — returns response + captured code. */
async function registerRaw(username, email, password, extra = {}) {
  const { out, seen } = await withMailCapture(() =>
    request(app).post('/api/auth/register').send({ username, email, password, ...extra })
  );
  return { res: out, code: codeFromLogs(seen), seen };
}

/** Register + verify the emailed code, yielding a logged-in session. */
async function register(username, email, password, extra = {}) {
  const { res: out, code } = await registerRaw(username, email, password, extra);
  expect(out.status).toBe(201);
  expect(out.body.verificationRequired).toBe(true);
  expect(out.body.accessToken).toBeFalsy();
  expect(code).toBeTruthy();
  const verified = await request(app)
    .post('/api/auth/verify-email-code')
    .send({ email, code });
  expect(verified.status).toBe(200);
  expect(verified.body.accessToken).toBeTruthy();
  const cookie = refreshCookieFrom(verified);
  return {
    token: verified.body.accessToken,
    id: out.body.user.id,
    cookie,
    code,
    res: out,
  };
}

async function login(email, password, extra = {}) {
  return request(app).post('/api/auth/login').send({ email, password, ...extra });
}

/** A 1x1 transparent PNG (real bytes, passes the magic-byte check). */
const REAL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64'
);
/** Minimal fake MP4 bytes (multer only checks mimetype for video). */
const FAKE_MP4 = Buffer.from('000000186674797069736f6d0000000169736f6d', 'hex');

async function createTextPost(token, caption, extra = {}) {
  const res = await request(app)
    .post('/api/posts')
    .set(auth(token))
    .field('caption', caption)
    .field('visibility', extra.visibility || 'public');
  expect(res.status).toBe(201);
  return res.body;
}

async function createVideoPost(token, caption) {
  const res = await request(app)
    .post('/api/posts')
    .set(auth(token))
    .field('caption', caption)
    .attach('media', FAKE_MP4, { filename: 'clip.mp4', contentType: 'video/mp4' });
  expect(res.status).toBe(201);
  expect(res.body.media_type).toBe('video');
  return res.body;
}

// ================================================================ original suite
describe('auth → posts → follow flow', () => {
  it('registers alice (code verification required, then logged in)', async () => {
    const u = await register('alice', 'alice@test.local', 'Alice123!');
    expect(u.res.body.user.username).toBe('alice');
    aliceToken = u.token;
    aliceId = u.id;
  });

  it('registers bob', async () => {
    const u = await register('bob', 'bob@test.local', 'Bob12345!');
    bobToken = u.token;
    bobId = u.id;
  });

  it('logs in alice', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'alice@test.local', password: 'Alice123!' });
    expect(res.status).toBe(200);
    expect(res.body.accessToken).toBeTruthy();
  });

  it('rejects a bad password', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'alice@test.local', password: 'wrong-password' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('alice creates a post', async () => {
    const res = await request(app)
      .post('/api/posts')
      .set('Authorization', `Bearer ${aliceToken}`)
      .field('caption', 'Hello world #firstpost');
    expect(res.status).toBe(201);
    expect(res.body.caption).toBe('Hello world #firstpost');
    expect(res.body.media_type).toBe('text');
    postId = res.body.id;
  });

  it('bob likes the post', async () => {
    const res = await request(app)
      .post(`/api/posts/${postId}/like`)
      .set('Authorization', `Bearer ${bobToken}`);
    expect(res.status).toBe(200);
    expect(res.body.liked).toBe(true);
    expect(res.body.like_count).toBe(1);
  });

  it('bob comments on the post', async () => {
    const res = await request(app)
      .post(`/api/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${bobToken}`)
      .send({ body: 'Nice post!' });
    expect(res.status).toBe(201);
    expect(res.body.body).toBe('Nice post!');
    commentId = res.body.id;
  });

  it('bob follows alice', async () => {
    const res = await request(app)
      .post(`/api/users/${aliceId}/follow`)
      .set('Authorization', `Bearer ${bobToken}`);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('following');
  });

  it('feed shows the post to bob', async () => {
    const res = await request(app)
      .get('/api/posts/feed')
      .set('Authorization', `Bearer ${bobToken}`);
    expect(res.status).toBe(200);
    expect(res.body.items.some((p) => p.id === postId)).toBe(true);
    const post = res.body.items.find((p) => p.id === postId);
    expect(post.like_count).toBe(1);
    expect(post.comment_count).toBe(1);
  });

  it('alice sees bob as a follower', async () => {
    const res = await request(app)
      .get(`/api/users/${aliceId}/followers`)
      .set('Authorization', `Bearer ${aliceToken}`);
    expect(res.status).toBe(200);
    expect(res.body.items.some((u) => u.id === bobId)).toBe(true);
  });

  it('followers/following lists carry viewer-relative follow state (Follow back / Following / Follow)', async () => {
    const nina = await register('nina', 'nina@test.local', 'Nina1234!');
    const oskar = await register('oskar', 'oskar@test.local', 'Oskar123!');
    const pia = await register('pia', 'pia@test.local', 'Pia12345!');
    // Oskar follows Nina; Nina follows Pia. Nina does not follow Oskar back.
    await request(app).post(`/api/users/${nina.id}/follow`).set(auth(oskar.token));
    await request(app).post(`/api/users/${pia.id}/follow`).set(auth(nina.token));

    const followers = await request(app)
      .get(`/api/users/${nina.id}/followers`)
      .set(auth(nina.token));
    const oskarRow = followers.body.items.find((u) => u.id === oskar.id);
    expect(oskarRow).toMatchObject({ is_following: false, follows_me: true, follow_requested: false });

    const following = await request(app)
      .get(`/api/users/${nina.id}/following`)
      .set(auth(nina.token));
    const piaRow = following.body.items.find((u) => u.id === pia.id);
    expect(piaRow).toMatchObject({ is_following: true, follows_me: false });

    // A third viewer with no relation sees plain "Follow" state.
    const asPia = await request(app)
      .get(`/api/users/${nina.id}/followers`)
      .set(auth(pia.token));
    expect(asPia.body.items.find((u) => u.id === oskar.id))
      .toMatchObject({ is_following: false, follows_me: false });

    // Follow back from the list flips the state.
    await request(app).post(`/api/users/${oskar.id}/follow`).set(auth(nina.token));
    const after = await request(app)
      .get(`/api/users/${nina.id}/followers`)
      .set(auth(nina.token));
    expect(after.body.items.find((u) => u.id === oskar.id))
      .toMatchObject({ is_following: true, follows_me: true });
  });

  it('health endpoint works', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it('CSP allows Cloudinary media and blob previews', async () => {
    const res = await request(app).get('/api/health');
    const csp = res.headers['content-security-policy'] || '';
    expect(csp).toContain('img-src');
    expect(csp).toContain('https://res.cloudinary.com');
    expect(csp).toContain('blob:');
    expect(csp).toContain('media-src');
  });
});

// ================================================================ auth (extended)
describe('auth — validation, duplicates, lockout, refresh, verify, reset, 2FA', () => {
  it('rejects a short password', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ username: 'shorty', email: 'shorty@test.local', password: 'abc' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects a bad email and a bad username', async () => {
    const badEmail = await request(app)
      .post('/api/auth/register')
      .send({ username: 'okname', email: 'not-an-email', password: 'Password1!' });
    expect(badEmail.status).toBe(400);
    const badName = await request(app)
      .post('/api/auth/register')
      .send({ username: 'bad name!', email: 'badname@test.local', password: 'Password1!' });
    expect(badName.status).toBe(400);
  });

  it('rejects a duplicate username', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ username: 'alice', email: 'other@test.local', password: 'Password1!' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('USERNAME_TAKEN');
    expect(res.body.error.message).toMatch(/username is already taken/i);
  });

  it('rejects a duplicate email', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ username: 'alice2', email: 'alice@test.local', password: 'Password1!' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
    expect(res.body.error.message).toMatch(/email is already registered/i);
  });

  it('registration validation messages name the field and the rule', async () => {
    const badEmail = await request(app)
      .post('/api/auth/register')
      .send({ username: 'okname2', email: 'not-an-email', password: 'Password1!' });
    expect(badEmail.status).toBe(400);
    expect(badEmail.body.error.message).toMatch(/email: Enter a valid email address/);
    const badName = await request(app)
      .post('/api/auth/register')
      .send({ username: 'ab', email: 'ab@test.local', password: 'Password1!' });
    expect(badName.status).toBe(400);
    expect(badName.body.error.message).toMatch(/username: Username must be 3–30/);
    const shortPw = await request(app)
      .post('/api/auth/register')
      .send({ username: 'okname3', email: 'ok3@test.local', password: 'abc' });
    expect(shortPw.status).toBe(400);
    expect(shortPw.body.error.message).toMatch(/password: Password must be at least 8/);
  });

  it('public username availability check works without auth', async () => {
    const taken = await request(app).get('/api/auth/check-username?username=alice');
    expect(taken.status).toBe(200);
    expect(taken.body.available).toBe(false);
    const free = await request(app).get('/api/auth/check-username?username=never_used_name_42');
    expect(free.status).toBe(200);
    expect(free.body.available).toBe(true);
    const invalid = await request(app).get('/api/auth/check-username?username=a!');
    expect(invalid.status).toBe(200);
    expect(invalid.body.available).toBe(false);
    expect(invalid.body.reason).toMatch(/3–30/);
  });

  it('locks an account after 5 failed logins', async () => {
    await register('locky', 'locky@test.local', 'Locky123!');
    for (let i = 0; i < 5; i++) {
      const res = await login('locky@test.local', 'wrong-password');
      expect(res.status).toBe(401);
    }
    // 6th attempt — even with the RIGHT password — is locked out (423).
    const locked = await login('locky@test.local', 'Locky123!');
    expect(locked.status).toBe(423);
    expect(locked.body.error.code).toBe('ACCOUNT_LOCKED');
  });

  it('refresh rotates the token and the old one stops working', async () => {
    const u = await register('refresher', 'refresh@test.local', 'Refresh1!');
    expect(u.cookie).toBeTruthy();
    const first = await refreshWith(u.cookie);
    expect(first.status).toBe(200);
    expect(first.body.accessToken).toBeTruthy();
    const newCookie = refreshCookieFrom(first);
    expect(newCookie).toBeTruthy();
    expect(newCookie).not.toBe(u.cookie);
    // Replaying the rotated token is treated as theft: the whole family,
    // including the successor, is revoked.
    const replay = await refreshWith(u.cookie);
    expect(replay.status).toBe(401);
    const second = await refreshWith(newCookie);
    expect(second.status).toBe(401);
    const meAfterReuse = await request(app).get('/api/users/me').set(auth(first.body.accessToken));
    expect(meAfterReuse.status).toBe(401);
  });

  it('logout revokes the refresh token', async () => {
    const u = await register('logoutter', 'logout@test.local', 'Logout12!');
    const out = await request(app).post('/api/auth/logout').set('Cookie', u.cookie).set(csrf);
    expect(out.status).toBe(200);
    const after = await refreshWith(u.cookie);
    expect(after.status).toBe(401);
  });

  it('mandatory verification: unverified cannot log in, wrong code rejected, correct code activates', async () => {
    const { res, code } = await registerRaw('verifyme', 'verify@test.local', 'Verify12!');
    expect(res.status).toBe(201);
    expect(res.body.verificationRequired).toBe(true);
    expect(res.body.accessToken).toBeFalsy();
    expect(code).toMatch(/^\d{6}$/);

    // Login with the correct password is blocked until verified.
    const blocked = await login('verify@test.local', 'Verify12!');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('EMAIL_NOT_VERIFIED');
    expect(blocked.body.accessToken).toBeFalsy();

    // Wrong password stays generic (no verification leak).
    const wrongPw = await login('verify@test.local', 'wrong-password');
    expect(wrongPw.status).toBe(401);

    // Resend is cooldown-limited right after registration.
    const resend = await request(app)
      .post('/api/auth/resend-verification-code')
      .send({ email: 'verify@test.local' });
    expect(resend.status).toBe(429);
    expect(resend.body.error.code).toBe('RESEND_COOLDOWN');

    // Wrong code rejected.
    const wrongCode = code === '000000' ? '000001' : '000000';
    const bad = await request(app)
      .post('/api/auth/verify-email-code')
      .send({ email: 'verify@test.local', code: wrongCode });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('INVALID_VERIFICATION_CODE');

    // Correct code verifies and logs in.
    const ok = await request(app)
      .post('/api/auth/verify-email-code')
      .send({ email: 'verify@test.local', code });
    expect(ok.status).toBe(200);
    expect(ok.body.accessToken).toBeTruthy();
    expect(ok.body.user.email_verified).toBe(true);
    const me = await request(app).get('/api/users/me').set(auth(ok.body.accessToken));
    expect(me.body.email_verified).toBe(true);

    // Code is single-use; login now works normally.
    const reuse = await request(app)
      .post('/api/auth/verify-email-code')
      .send({ email: 'verify@test.local', code });
    expect(reuse.status).toBe(400);
    const loggedIn = await login('verify@test.local', 'Verify12!');
    expect(loggedIn.status).toBe(200);
    expect(loggedIn.body.accessToken).toBeTruthy();
  });

  it('legacy verify-email link token still works', async () => {
    const { res } = await registerRaw('linkverify', 'linkverify@test.local', 'Verify12!');
    expect(res.status).toBe(201);
    const crypto = await import('node:crypto');
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    await db.emailVerification.create({
      data: {
        user_id: res.body.user.id,
        token_hash: tokenHash,
        expires_at: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    const ok = await request(app).post('/api/auth/verify-email').send({ token });
    expect(ok.status).toBe(200);
    const loggedIn = await login('linkverify@test.local', 'Verify12!');
    expect(loggedIn.status).toBe(200);
  });

  it('forgot/reset code flow changes the password and revokes sessions', async () => {
    const u = await register('resetme', 'reset@test.local', 'Reset123!');
    const { seen } = await withMailCapture(() =>
      request(app).post('/api/auth/forgot-password').send({ email: 'reset@test.local' })
    );
    const codeMatch = seen.join('\n').match(/reset code is:\s*(\d{6})/);
    expect(codeMatch).toBeTruthy();
    const code = codeMatch[1];
    const wrong = code === '000000' ? '111111' : '000000';
    const bad = await request(app)
      .post('/api/auth/verify-reset-code')
      .send({ email: 'reset@test.local', code: wrong });
    expect(bad.status).toBe(400);
    const verified = await request(app)
      .post('/api/auth/verify-reset-code')
      .send({ email: 'reset@test.local', code });
    expect(verified.status).toBe(200);
    expect(verified.body.resetToken).toBeTruthy();
    const ok = await request(app)
      .post('/api/auth/reset-password')
      .send({ resetToken: verified.body.resetToken, password: 'NewPass123!' });
    expect(ok.status).toBe(200);
    // Reset token is single-use.
    const tokenReuse = await request(app)
      .post('/api/auth/reset-password')
      .send({ resetToken: verified.body.resetToken, password: 'Another123!' });
    expect(tokenReuse.status).toBe(400);
    // Garbage / expired tokens are rejected.
    const garbage = await request(app)
      .post('/api/auth/reset-password')
      .send({ resetToken: 'not-a-token', password: 'Another123!' });
    expect(garbage.status).toBe(400);
    expect((await login('reset@test.local', 'Reset123!')).status).toBe(401);
    const loggedIn = await login('reset@test.local', 'NewPass123!');
    expect(loggedIn.status).toBe(200);
    const stale = await refreshWith(u.cookie);
    expect(stale.status).toBe(401);
    // Code is single-use.
    const reuse = await request(app)
      .post('/api/auth/reset-password')
      .send({ email: 'reset@test.local', code, password: 'Another123!' });
    expect(reuse.status).toBe(400);
  });

  it('2FA setup → verify → login requires a code → disable restores plain login', async () => {
    const u = await register('twofa', 'twofa@test.local', 'Twofa123!');
    const setup = await request(app).post('/api/auth/2fa/setup').set(auth(u.token));
    expect(setup.status).toBe(200);
    expect(setup.body.secret).toBeTruthy();
    const code = () => speakeasy.totp({ secret: setup.body.secret, encoding: 'base32' });
    const badCode = await request(app)
      .post('/api/auth/2fa/verify')
      .set(auth(u.token))
      .send({ token: '000000' });
    expect(badCode.status).toBe(401);
    const verify = await request(app)
      .post('/api/auth/2fa/verify')
      .set(auth(u.token))
      .send({ token: code() });
    expect(verify.status).toBe(200);
    // Login without a code is refused with TOTP_REQUIRED.
    const noCode = await login('twofa@test.local', 'Twofa123!');
    expect(noCode.status).toBe(401);
    expect(noCode.body.error.code).toBe('TOTP_REQUIRED');
    // Login with a wrong code fails; with a fresh code succeeds.
    expect((await login('twofa@test.local', 'Twofa123!', { totpCode: '000000' })).status).toBe(
      401
    );
    const withCode = await login('twofa@test.local', 'Twofa123!', { totpCode: code() });
    expect(withCode.status).toBe(200);
    // Disable with password + code, then plain login works again.
    const disable = await request(app)
      .post('/api/auth/2fa/disable')
      .set(auth(u.token))
      .send({ password: 'Twofa123!', token: code() });
    expect(disable.status).toBe(200);
    expect((await login('twofa@test.local', 'Twofa123!')).status).toBe(200);
  });

  it('sessions list shows the current session and revoking it kills refresh', async () => {
    const u = await register('sessuser', 'sess@test.local', 'Sess1234!');
    const list = await request(app).get('/api/auth/sessions').set(auth(u.token));
    expect(list.status).toBe(200);
    expect(list.body.items.length).toBeGreaterThanOrEqual(1);
    const current = list.body.items.find((s) => s.current === true) || list.body.items[0];
    const del = await request(app)
      .delete(`/api/auth/sessions/${current.id}`)
      .set(auth(u.token));
    expect(del.status).toBe(200);
    const after = await refreshWith(u.cookie);
    expect(after.status).toBe(401);
  });
});

// ================================================================ authorization
describe('authorization', () => {
  let carol;
  let carolToken;
  let carolId;

  beforeAll(async () => {
    carol = await register('carol', 'carol@test.local', 'Carol123!');
    carolToken = carol.token;
    carolId = carol.id;
  });

  it('non-owner cannot edit or delete another user\'s post', async () => {
    const edit = await request(app)
      .patch(`/api/posts/${postId}`)
      .set(auth(carolToken))
      .send({ caption: 'hacked' });
    expect(edit.status).toBe(403);
    const del = await request(app).delete(`/api/posts/${postId}`).set(auth(carolToken));
    expect(del.status).toBe(403);
    // The post is still there.
    const get = await request(app).get(`/api/posts/${postId}`).set(auth(aliceToken));
    expect(get.status).toBe(200);
  });

  it('non-owner cannot edit or delete another user\'s comment', async () => {
    const edit = await request(app)
      .patch(`/api/comments/${commentId}`)
      .set(auth(carolToken))
      .send({ body: 'hacked' });
    expect(edit.status).toBe(403);
    const del = await request(app)
      .delete(`/api/comments/${commentId}`)
      .set(auth(carolToken));
    expect(del.status).toBe(403);
  });

  it('non-admin gets 403 on every /api/admin/* route', async () => {
    for (const [method, url] of [
      ['get', '/api/admin/stats'],
      ['get', '/api/admin/users'],
      ['get', '/api/admin/reports'],
      ['get', '/api/admin/audit-logs'],
      ['get', '/api/admin/groups'],
      ['get', '/api/admin/posts'],
    ]) {
      const res = await request(app)[method](url).set(auth(carolToken));
      expect(res.status).toBe(403);
    }
    const ban = await request(app)
      .post(`/api/admin/users/${aliceId}/ban`)
      .set(auth(carolToken));
    expect(ban.status).toBe(403);
  });

  it('private-account posts are hidden from non-followers', async () => {
    const priv = await register('privuser', 'priv@test.local', 'Priv1234!');
    await request(app)
      .patch('/api/users/me')
      .set(auth(priv.token))
      .send({ is_private: true });
    const p = await createTextPost(priv.token, 'private account post #secret');
    // Non-follower sees an empty, flagged list.
    const list = await request(app)
      .get(`/api/users/${priv.id}/posts`)
      .set(auth(carolToken));
    expect(list.status).toBe(200);
    expect(list.body.items).toEqual([]);
    expect(list.body.private).toBe(true);
    // The post also stays out of the feed, direct reads and search.
    const feed = await request(app).get('/api/posts/feed').set(auth(carolToken));
    expect(feed.body.items.some((x) => x.id === p.id)).toBe(false);
    expect(
      (await request(app).get(`/api/posts/${p.id}`).set(auth(carolToken))).status
    ).toBe(403);
    const search = await request(app)
      .get('/api/search?type=posts&q=secret')
      .set(auth(carolToken));
    expect(search.body.items.some((x) => x.id === p.id)).toBe(false);
    // Profile says posts are not visible.
    const profile = await request(app)
      .get('/api/users/privuser')
      .set(auth(carolToken));
    expect(profile.body.posts_visible).toBe(false);
    // Follow request → accept → posts become visible.
    const follow = await request(app)
      .post(`/api/users/${priv.id}/follow`)
      .set(auth(carolToken));
    expect(follow.body.status).toBe('requested');
    const reqs = await request(app)
      .get('/api/users/me/follow-requests')
      .set(auth(priv.token));
    expect(reqs.body.items.length).toBe(1);
    const accept = await request(app)
      .post(`/api/users/me/follow-requests/${reqs.body.items[0].id}/accept`)
      .set(auth(priv.token));
    expect(accept.status).toBe(200);
    const list2 = await request(app)
      .get(`/api/users/${priv.id}/posts`)
      .set(auth(carolToken));
    expect(list2.body.items.some((x) => x.id === p.id)).toBe(true);
  });

  it('blocked users are hidden from each other', async () => {
    const blocker = await register('blocker', 'blocker@test.local', 'Block123!');
    const blocked = await register('blocked', 'blocked@test.local', 'Block123!');
    const p = await createTextPost(blocker.token, 'post by blocker #blocktest');
    // Before blocking, the post is visible in the feed.
    const before = await request(app).get('/api/posts/feed').set(auth(blocked.token));
    expect(before.body.items.some((x) => x.id === p.id)).toBe(true);
    await request(app)
      .post(`/api/users/${blocked.id}/block`)
      .set(auth(blocker.token));
    // After blocking: profile 404s, post 404s, feed hides it.
    expect(
      (await request(app).get('/api/users/blocker').set(auth(blocked.token))).status
    ).toBe(404);
    expect(
      (await request(app).get(`/api/posts/${p.id}`).set(auth(blocked.token))).status
    ).toBe(404);
    const after = await request(app).get('/api/posts/feed').set(auth(blocked.token));
    expect(after.body.items.some((x) => x.id === p.id)).toBe(false);
  });

  it('admin can suspend and restore a user; suspended users cannot log in', async () => {
    const admin = await register('boss', 'boss@test.local', 'Boss1234!');
    await db.user.update({ where: { id: admin.id }, data: { role: 'super_admin' } });
    const victim = await register('victim', 'victim@test.local', 'Victim12!');
    const stats = await request(app).get('/api/admin/stats').set(auth(admin.token));
    expect(stats.status).toBe(200);
    expect(stats.body.users.total).toBeGreaterThan(0);
    const suspend = await request(app)
      .post(`/api/admin/users/${victim.id}/suspend`)
      .set(auth(admin.token));
    expect(suspend.status).toBe(200);
    expect((await login('victim@test.local', 'Victim12!')).status).toBe(401);
    const restore = await request(app)
      .post(`/api/admin/users/${victim.id}/restore`)
      .set(auth(admin.token));
    expect(restore.status).toBe(200);
    expect((await login('victim@test.local', 'Victim12!')).status).toBe(200);
    // Admin cannot act on their own account.
    const self = await request(app)
      .post(`/api/admin/users/${admin.id}/suspend`)
      .set(auth(admin.token));
    expect(self.status).toBe(400);
  });

  it('admin can manually activate an unverified email (mail outage fallback); register reports emailSent', async () => {
    const admin = await register('mailboss', 'mailboss@test.local', 'Boss1234!');
    await db.user.update({ where: { id: admin.id }, data: { role: 'super_admin' } });
    const { res } = await registerRaw('stuckuser', 'stuck@test.local', 'Stuck123!');
    expect(res.status).toBe(201);
    expect(typeof res.body.emailSent).toBe('boolean');
    const stuckId = res.body.user.id;
    // Unverified: login is blocked.
    expect((await login('stuck@test.local', 'Stuck123!')).status).toBe(403);
    // Non-admin cannot activate.
    const plain = await register('plainuser', 'plain@test.local', 'Plain123!');
    expect(
      (await request(app).post(`/api/admin/users/${stuckId}/verify-email`).set(auth(plain.token))).status
    ).toBe(403);
    // Admin activates; login now works (new-device approval may hold it,
    // but it must no longer be EMAIL_NOT_VERIFIED).
    const act = await request(app)
      .post(`/api/admin/users/${stuckId}/verify-email`)
      .set(auth(admin.token));
    expect(act.status).toBe(200);
    expect(act.body.email_verified).toBe(true);
    const after = await login('stuck@test.local', 'Stuck123!');
    expect([200, 202]).toContain(after.status);
  });
});

// ================================================================ posts (extended)
describe('posts — like/comment/share/save/hide/report', () => {
  let dave;
  let daveToken;
  let davePost;

  beforeAll(async () => {
    dave = await register('dave', 'dave@test.local', 'Dave1234!');
    daveToken = dave.token;
    davePost = await createTextPost(daveToken, 'dave post #davepost');
  });

  it('duplicate like is idempotent: count stays 1', async () => {
    const first = await request(app)
      .post(`/api/posts/${davePost.id}/like`)
      .set(auth(bobToken));
    expect(first.body.like_count).toBe(1);
    const second = await request(app)
      .post(`/api/posts/${davePost.id}/like`)
      .set(auth(bobToken));
    expect(second.status).toBe(200);
    expect(second.body.like_count).toBe(1);
    const unlike = await request(app)
      .delete(`/api/posts/${davePost.id}/like`)
      .set(auth(bobToken));
    expect(unlike.body.like_count).toBe(0);
  });

  it('share, save, hide and report work and hide removes the post from the feed', async () => {
    const share = await request(app)
      .post(`/api/posts/${davePost.id}/share`)
      .set(auth(bobToken));
    expect(share.status).toBe(200);
    expect(share.body.share_count).toBe(1);
    const save = await request(app)
      .post(`/api/posts/${davePost.id}/save`)
      .set(auth(bobToken));
    expect(save.body.saved).toBe(true);
    const saved = await request(app).get('/api/users/me/saved').set(auth(bobToken));
    expect(saved.body.items.some((p) => p.id === davePost.id)).toBe(true);
    const report = await request(app)
      .post(`/api/posts/${davePost.id}/report`)
      .set(auth(bobToken))
      .send({ reason: 'spam' });
    expect(report.status).toBe(201);
    expect(report.body.status).toBe('open');
    const hide = await request(app)
      .post(`/api/posts/${davePost.id}/hide`)
      .set(auth(bobToken));
    expect(hide.body.hidden).toBe(true);
    const feed = await request(app).get('/api/posts/feed').set(auth(bobToken));
    expect(feed.body.items.some((p) => p.id === davePost.id)).toBe(false);
  });

  it('comment like toggles and post view records watch data', async () => {
    const c = await request(app)
      .post(`/api/posts/${davePost.id}/comments`)
      .set(auth(aliceToken))
      .send({ body: 'hello dave' });
    expect(c.status).toBe(201);
    const like1 = await request(app)
      .post(`/api/comments/${c.body.id}/like`)
      .set(auth(bobToken));
    expect(like1.body.liked).toBe(true);
    const like2 = await request(app)
      .post(`/api/comments/${c.body.id}/like`)
      .set(auth(bobToken));
    expect(like2.body.liked).toBe(false);
    const view = await request(app)
      .post(`/api/posts/${davePost.id}/view`)
      .set(auth(bobToken))
      .send({ watch_seconds: 12, completed: true, replay: false });
    expect(view.status).toBe(200);
    expect(view.body.view_count).toBeGreaterThanOrEqual(1);
  });

  it('comment and reply like counters: like=1, reply like=1, unlike=0, liked_by_me', async () => {
    const c = await request(app)
      .post(`/api/posts/${davePost.id}/comments`)
      .set(auth(aliceToken))
      .send({ body: 'count my likes' });
    expect(c.status).toBe(201);
    expect(c.body.like_count ?? 0).toBe(0);
    const reply = await request(app)
      .post(`/api/posts/${davePost.id}/comments`)
      .set(auth(bobToken))
      .send({ body: 'reply here', parent_id: c.body.id });
    expect(reply.status).toBe(201);

    const likeC = await request(app).post(`/api/comments/${c.body.id}/like`).set(auth(bobToken));
    expect(likeC.body).toMatchObject({ liked: true, liked_by_me: true, like_count: 1 });
    const likeR = await request(app).post(`/api/comments/${reply.body.id}/like`).set(auth(aliceToken));
    expect(likeR.body).toMatchObject({ liked: true, liked_by_me: true, like_count: 1 });

    const list = await request(app).get(`/api/posts/${davePost.id}/comments`).set(auth(bobToken));
    const cRow = list.body.items.find((x) => x.id === c.body.id);
    const rRow = list.body.items.find((x) => x.id === reply.body.id);
    expect(cRow.like_count).toBe(1);
    expect(cRow.liked_by_me).toBe(true);
    expect(rRow.like_count).toBe(1);
    expect(rRow.liked_by_me).toBe(false);
    expect(rRow.parent_id).toBe(c.body.id);

    const unlike = await request(app).post(`/api/comments/${c.body.id}/like`).set(auth(bobToken));
    expect(unlike.body).toMatchObject({ liked: false, liked_by_me: false, like_count: 0 });
  });

  it('comment routes also answer on the legacy /api/posts/comments/:id path', async () => {
    const c = await request(app)
      .post(`/api/posts/${davePost.id}/comments`)
      .set(auth(aliceToken))
      .send({ body: 'legacy path check' });
    expect(c.status).toBe(201);
    const like = await request(app)
      .post(`/api/posts/comments/${c.body.id}/like`)
      .set(auth(bobToken));
    expect(like.status).toBe(200);
    expect(like.body.liked).toBe(true);
  });

  it('owner can edit and delete their own post', async () => {
    const p = await createTextPost(daveToken, 'to be edited');
    const edit = await request(app)
      .patch(`/api/posts/${p.id}`)
      .set(auth(daveToken))
      .send({ caption: 'edited caption' });
    expect(edit.status).toBe(200);
    expect(edit.body.caption).toBe('edited caption');
    const del = await request(app).delete(`/api/posts/${p.id}`).set(auth(daveToken));
    expect(del.status).toBe(200);
    expect((await request(app).get(`/api/posts/${p.id}`).set(auth(daveToken))).status).toBe(
      404
    );
  });
});

// ================================================================ videos
describe('videos — foryou scoring, following, trending', () => {
  let vidA;
  let vidB;
  let erin;
  let erinToken;

  beforeAll(async () => {
    erin = await register('erin', 'erin@test.local', 'Erin1234!');
    erinToken = erin.token;
    vidA = await createVideoPost(erinToken, 'video A high engagement #clip');
    vidB = await createVideoPost(erinToken, 'video B low engagement #clip');
    // vidA: 2 completed views + 2 likes (score 0.4 + 0.25 + follow boost).
    // vidB: 1 incomplete view, no likes (score ~0 + follow boost).
    for (const t of [bobToken, aliceToken]) {
      await request(app)
        .post(`/api/posts/${vidA.id}/view`)
        .set(auth(t))
        .send({ watch_seconds: 30, completed: true });
      await request(app).post(`/api/posts/${vidA.id}/like`).set(auth(t));
    }
    await request(app)
      .post(`/api/posts/${vidB.id}/view`)
      .set(auth(bobToken))
      .send({ watch_seconds: 2, completed: false });
  });

  it('foryou returns the higher-scored video first', async () => {
    const res = await request(app).get('/api/videos/foryou').set(auth(bobToken));
    expect(res.status).toBe(200);
    const ids = res.body.items.map((v) => v.id);
    expect(ids).toContain(vidA.id);
    expect(ids).toContain(vidB.id);
    expect(ids.indexOf(vidA.id)).toBeLessThan(ids.indexOf(vidB.id));
    const a = res.body.items.find((v) => v.id === vidA.id);
    const b = res.body.items.find((v) => v.id === vidB.id);
    expect(a.score).toBeGreaterThan(b.score);
    expect(a.counts.views).toBe(2);
    expect(a.counts.likes).toBe(2);
  });

  it('following returns only videos from followed authors', async () => {
    // bob follows alice (original suite) but not erin.
    const res = await request(app).get('/api/videos/following').set(auth(bobToken));
    expect(res.status).toBe(200);
    expect(res.body.items.some((v) => v.id === vidA.id)).toBe(false);
    await request(app).post(`/api/users/${erin.id}/follow`).set(auth(bobToken));
    const res2 = await request(app).get('/api/videos/following').set(auth(bobToken));
    expect(res2.body.items.some((v) => v.id === vidA.id)).toBe(true);
  });

  it('trending excludes videos older than 7 days', async () => {
    await db.post.update({
      where: { id: vidB.id },
      data: { created_at: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000) },
    });
    const res = await request(app).get('/api/videos/trending').set(auth(bobToken));
    expect(res.status).toBe(200);
    expect(res.body.items.some((v) => v.id === vidA.id)).toBe(true);
    expect(res.body.items.some((v) => v.id === vidB.id)).toBe(false);
    // foryou (no 7-day window) still includes the old video.
    const fy = await request(app).get('/api/videos/foryou').set(auth(bobToken));
    expect(fy.body.items.some((v) => v.id === vidB.id)).toBe(true);
  });
});

// ================================================================ stories
describe('stories — create/view/react, expiry, owner-only viewers, highlights', () => {
  let frank;
  let frankToken;
  let storyId;

  beforeAll(async () => {
    frank = await register('frank', 'frank@test.local', 'Frank123!');
    frankToken = frank.token;
  });

  it('creates, views and reacts to a story', async () => {
    const create = await request(app)
      .post('/api/stories')
      .set(auth(frankToken))
      .send({ media_url: '/uploads/images/story.png', media_kind: 'image', caption: 'hi' });
    expect(create.status).toBe(201);
    expect(create.body.media_kind).toBe('image');
    storyId = create.body.id;
    const view = await request(app)
      .post(`/api/stories/${storyId}/view`)
      .set(auth(bobToken));
    expect(view.status).toBe(200);
    expect(view.body.viewCount).toBe(1);
    const react = await request(app)
      .post(`/api/stories/${storyId}/react`)
      .set(auth(bobToken))
      .send({ type: 'love' });
    expect(react.status).toBe(200);
    expect(react.body.type).toBe('love');
    const get = await request(app).get(`/api/stories/${storyId}`).set(auth(bobToken));
    expect(get.body.viewed).toBe(true);
    expect(get.body.viewCount).toBe(1);
  });

  it('accepts emoji story reactions, notifies with the emoji, and tray seen-state flips after viewing', async () => {
    const create = await request(app)
      .post('/api/stories')
      .set(auth(frankToken))
      .send({ media_url: '/uploads/images/story2.png', media_kind: 'image' });
    expect(create.status).toBe(201);
    const sid = create.body.id;

    // Bob follows frank so the story shows in his tray feed.
    await request(app).post(`/api/users/${frank.id}/follow`).set(auth(bobToken));

    // Unseen: ring state says the author has unseen stories.
    const feedBefore = await request(app).get('/api/stories/feed').set(auth(bobToken));
    const before = feedBefore.body.items.find((x) => x.id === sid);
    expect(before).toBeTruthy();
    expect(before.viewed).toBe(false);
    expect(before.author_has_unseen).toBe(true);
    expect(before.author_all_viewed).toBe(false);

    // Emoji reaction from the story bar (🔥) is accepted…
    const react = await request(app)
      .post(`/api/stories/${sid}/react`)
      .set(auth(bobToken))
      .send({ type: '🔥' });
    expect(react.status).toBe(200);
    expect(react.body.type).toBe('🔥');
    // …plain words / multi-emoji are not.
    for (const bad of ['banana', '🔥🔥', '']) {
      const res = await request(app)
        .post(`/api/stories/${sid}/react`)
        .set(auth(bobToken))
        .send({ type: bad });
      expect(res.status).toBe(400);
    }
    // Notification to the owner carries the emoji.
    const notif = await db.notification.findFirst({
      where: { user_id: frank.id, type: 'story_reaction', entity_id: sid },
      orderBy: { id: 'desc' },
    });
    expect(notif).toBeTruthy();
    expect(notif.body).toContain('🔥');

    // After viewing every frank story, tray state flips to all-viewed.
    const feedMid = await request(app).get('/api/stories/feed').set(auth(bobToken));
    for (const s of feedMid.body.items.filter((x) => x.user_id === frank.id)) {
      await request(app).post(`/api/stories/${s.id}/view`).set(auth(bobToken));
    }
    const feedAfter = await request(app).get('/api/stories/feed').set(auth(bobToken));
    const after = feedAfter.body.items.find((x) => x.id === sid);
    expect(after.viewed).toBe(true);
    expect(after.author_has_unseen).toBe(false);
    expect(after.author_all_viewed).toBe(true);
  });

  it('viewers list is owner-only', async () => {
    const forbidden = await request(app)
      .get(`/api/stories/${storyId}/viewers`)
      .set(auth(bobToken));
    expect(forbidden.status).toBe(403);
    const ok = await request(app)
      .get(`/api/stories/${storyId}/viewers`)
      .set(auth(frankToken));
    expect(ok.status).toBe(200);
    expect(ok.body.items.some((v) => v.username === 'bob')).toBe(true);
  });

  it('expired stories are hidden from feed and direct reads', async () => {
    const s = await request(app)
      .post('/api/stories')
      .set(auth(frankToken))
      .send({ media_url: '/uploads/images/old.png', media_kind: 'image' });
    expect(s.status).toBe(201);
    await db.story.update({
      where: { id: s.body.id },
      data: { expires_at: new Date(Date.now() - 60 * 60 * 1000) },
    });
    expect(
      (await request(app).get(`/api/stories/${s.body.id}`).set(auth(bobToken))).status
    ).toBe(404);
    const feed = await request(app).get('/api/stories/feed').set(auth(bobToken));
    expect(feed.body.items.some((x) => x.id === s.body.id)).toBe(false);
  });

  it('highlighting a story exposes it under the user highlights endpoint', async () => {
    const hl = await request(app)
      .post(`/api/stories/${storyId}/highlight`)
      .set(auth(frankToken))
      .send({ is_highlight: true });
    expect(hl.status).toBe(200);
    expect(hl.body.is_highlight).toBe(1);
    const list = await request(app)
      .get('/api/users/frank/highlights')
      .set(auth(bobToken));
    expect(list.status).toBe(200);
    expect(list.body.items.some((x) => x.id === storyId)).toBe(true);
  });
});

// ================================================================ groups
describe('groups — create/join/request/approve/roles/ban', () => {
  let gina;
  let ginaToken;
  let henry;
  let henryToken;
  let publicGroup;
  let privateGroup;
  let hiddenGroup;

  beforeAll(async () => {
    gina = await register('gina', 'gina@test.local', 'Gina1234!');
    ginaToken = gina.token;
    henry = await register('henry', 'henry@test.local', 'Henry123!');
    henryToken = henry.token;
  });

  it('creates a public group and joins instantly', async () => {
    const create = await request(app)
      .post('/api/groups')
      .set(auth(ginaToken))
      .send({ name: 'Public Group', description: 'open', privacy: 'public' });
    expect(create.status).toBe(201);
    expect(create.body.isMember).toBe(true);
    expect(create.body.myRole).toBe('admin');
    publicGroup = create.body;
    const join = await request(app)
      .post(`/api/groups/${publicGroup.id}/join`)
      .set(auth(henryToken));
    expect(join.status).toBe(201);
    expect(join.body.status).toBe('active');
    const members = await request(app)
      .get(`/api/groups/${publicGroup.id}/members`)
      .set(auth(ginaToken));
    expect(members.body.items.some((m) => m.user_id === henry.id)).toBe(true);
  });

  it('private group join creates a pending request that an admin approves', async () => {
    const create = await request(app)
      .post('/api/groups')
      .set(auth(ginaToken))
      .send({ name: 'Private Group', description: 'closed', privacy: 'private' });
    expect(create.status).toBe(201);
    privateGroup = create.body;
    const join = await request(app)
      .post(`/api/groups/${privateGroup.id}/join`)
      .set(auth(henryToken));
    expect(join.status).toBe(201);
    expect(join.body.status).toBe('pending');
    // Pending member cannot read group posts yet.
    const posts = await request(app)
      .get(`/api/groups/${privateGroup.id}/posts`)
      .set(auth(henryToken));
    expect(posts.status).toBe(403);
    const approve = await request(app)
      .post(`/api/groups/${privateGroup.id}/members/${henry.id}/approve`)
      .set(auth(ginaToken));
    expect(approve.status).toBe(200);
    expect(approve.body.status).toBe('active');
    const posts2 = await request(app)
      .get(`/api/groups/${privateGroup.id}/posts`)
      .set(auth(henryToken));
    expect(posts2.status).toBe(200);
    // Group post + announcement.
    const gp = await request(app)
      .post(`/api/groups/${privateGroup.id}/posts`)
      .set(auth(henryToken))
      .send({ caption: 'hello group' });
    expect(gp.status).toBe(201);
    const ann = await request(app)
      .post(`/api/groups/${privateGroup.id}/announcements`)
      .set(auth(ginaToken))
      .send({ caption: 'announcement' });
    expect(ann.status).toBe(201);
    // Announcements are real posts now: is_announcement is a boolean
    // (the old group_posts wire format used 0/1).
    expect(ann.body.is_announcement).toBe(true);
    expect(ann.body.group_id).toBe(privateGroup.id);
    // The announcement is a real post: it accepts reactions/comments.
    const react = await request(app)
      .post(`/api/posts/${ann.body.id}/react`)
      .set(auth(henryToken))
      .send({ type: 'love' });
    expect(react.status).toBe(200);
    expect(react.body.reactions).toEqual({ love: 1 });
  });

  it('group posts are real posts: pin sorts first, admin can remove', async () => {
    // Two posts in the public group; pin the older one — it must sort first.
    const first = await request(app)
      .post(`/api/groups/${publicGroup.id}/posts`)
      .set(auth(ginaToken))
      .send({ caption: 'first post' });
    expect(first.status).toBe(201);
    const second = await request(app)
      .post(`/api/groups/${publicGroup.id}/posts`)
      .set(auth(henryToken))
      .send({ caption: 'second post' });
    expect(second.status).toBe(201);
    const pin = await request(app)
      .post(`/api/groups/${publicGroup.id}/posts/${first.body.id}/pin`)
      .set(auth(ginaToken))
      .send({ pinned: true });
    expect(pin.status).toBe(200);
    expect(pin.body.is_pinned).toBe(true);
    const list = await request(app)
      .get(`/api/groups/${publicGroup.id}/posts`)
      .set(auth(henryToken));
    expect(list.status).toBe(200);
    expect(list.body.items[0].id).toBe(first.body.id);
    // A non-admin cannot pin; the admin can remove someone else's post.
    const pinNo = await request(app)
      .post(`/api/groups/${publicGroup.id}/posts/${second.body.id}/pin`)
      .set(auth(henryToken))
      .send({ pinned: true });
    expect(pinNo.status).toBe(403);
    const del = await request(app)
      .delete(`/api/groups/${publicGroup.id}/posts/${second.body.id}`)
      .set(auth(ginaToken));
    expect(del.status).toBe(200);
    // Group posts never leak into the main feed.
    const feed = await request(app).get('/api/posts/feed').set(auth(henryToken));
    expect(feed.status).toBe(200);
    expect(feed.body.items.some((p) => p.group_id === publicGroup.id)).toBe(false);
  });

  it('hidden group 404s for non-members on read and join', async () => {
    const create = await request(app)
      .post('/api/groups')
      .set(auth(ginaToken))
      .send({ name: 'Hidden Group', privacy: 'hidden' });
    expect(create.status).toBe(201);
    hiddenGroup = create.body;
    expect(
      (await request(app).get(`/api/groups/${hiddenGroup.id}`).set(auth(henryToken)))
        .status
    ).toBe(404);
    expect(
      (await request(app).post(`/api/groups/${hiddenGroup.id}/join`).set(auth(henryToken)))
        .status
    ).toBe(404);
  });

  it('roles can be changed by a group admin, and a banned member cannot rejoin', async () => {
    const role = await request(app)
      .post(`/api/groups/${publicGroup.id}/members/${henry.id}/role`)
      .set(auth(ginaToken))
      .send({ role: 'moderator' });
    expect(role.status).toBe(200);
    expect(role.body.role).toBe('moderator');
    // A moderator (not admin) cannot change roles.
    const denied = await request(app)
      .post(`/api/groups/${publicGroup.id}/members/${gina.id}/role`)
      .set(auth(henryToken))
      .send({ role: 'member' });
    expect(denied.status).toBe(403);
    const ban = await request(app)
      .post(`/api/groups/${publicGroup.id}/members/${henry.id}/ban`)
      .set(auth(ginaToken));
    expect(ban.status).toBe(200);
    const rejoin = await request(app)
      .post(`/api/groups/${publicGroup.id}/join`)
      .set(auth(henryToken));
    expect(rejoin.status).toBe(403);
  });
});

// ================================================================ messages
describe('messages — direct dedup, send/edit/delete/react, read, non-member 404', () => {
  let ivan;
  let ivanToken;
  let judy;
  let judyToken;
  let convId;
  let msgId;

  beforeAll(async () => {
    ivan = await register('ivan', 'ivan@test.local', 'Ivan1234!');
    ivanToken = ivan.token;
    judy = await register('judy', 'judy@test.local', 'Judy1234!');
    judyToken = judy.token;
  });

  it('direct conversation dedups: creating it twice returns the same id', async () => {
    const first = await request(app)
      .post('/api/conversations')
      .set(auth(ivanToken))
      .send({ userId: judy.id });
    expect(first.status).toBe(201);
    convId = first.body.id;
    const second = await request(app)
      .post('/api/conversations')
      .set(auth(ivanToken))
      .send({ userId: judy.id });
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(convId);
    // The other side sees the same conversation.
    const third = await request(app)
      .post('/api/conversations')
      .set(auth(judyToken))
      .send({ userId: ivan.id });
    expect(third.body.id).toBe(convId);
  });

  it('send, edit, react, read and delete a message', async () => {
    const send = await request(app)
      .post(`/api/conversations/${convId}/messages`)
      .set(auth(ivanToken))
      .send({ body: 'hello judy' });
    expect(send.status).toBe(201);
    msgId = send.body.id;
    expect(send.body.body).toBe('hello judy');
    // Judy sees it as unread.
    const conv = await request(app)
      .get(`/api/conversations/${convId}`)
      .set(auth(judyToken));
    expect(conv.body.unreadCount).toBe(1);
    // Nav badge endpoint: total unread across conversations.
    const navUnread = await request(app)
      .get('/api/conversations/unread-count')
      .set(auth(judyToken));
    expect(navUnread.status).toBe(200);
    expect(navUnread.body.unreadCount).toBe(1);
    const react = await request(app)
      .post(`/api/messages/${msgId}/react`)
      .set(auth(judyToken))
      .send({ type: 'love' });
    expect(react.status).toBe(200);
    // Who reacted is exposed for the Messenger-style badge sheet.
    expect(react.body.reactionUsers).toEqual([
      expect.objectContaining({ user_id: judy.id, type: 'love' }),
    ]);
    const withReactors = await request(app)
      .get(`/api/conversations/${convId}/messages`)
      .set(auth(ivanToken));
    const reactedMsg = withReactors.body.items.find((m) => m.id === msgId);
    expect(reactedMsg.reactionUsers[0].user.username).toBe('judy');
    // Tapping the same reaction removes it; a different one replaces it.
    const unreact = await request(app)
      .post(`/api/messages/${msgId}/react`)
      .set(auth(judyToken))
      .send({ type: 'love' });
    expect(unreact.body.reacted).toBe(false);
    expect(unreact.body.reactionUsers).toEqual([]);
    const edit = await request(app)
      .patch(`/api/messages/${msgId}`)
      .set(auth(ivanToken))
      .send({ body: 'hello judy (edited)' });
    expect(edit.status).toBe(200);
    expect(edit.body.body).toBe('hello judy (edited)');
    expect(edit.body.edited_at).toBeTruthy();
    // Only the sender can edit.
    const editDenied = await request(app)
      .patch(`/api/messages/${msgId}`)
      .set(auth(judyToken))
      .send({ body: 'nope' });
    expect(editDenied.status).toBe(403);
    // Mark read clears the unread count.
    const read = await request(app)
      .post(`/api/conversations/${convId}/read`)
      .set(auth(judyToken));
    expect(read.status).toBe(200);
    const conv2 = await request(app)
      .get(`/api/conversations/${convId}`)
      .set(auth(judyToken));
    expect(conv2.body.unreadCount).toBe(0);
    const navCleared = await request(app)
      .get('/api/conversations/unread-count')
      .set(auth(judyToken));
    expect(navCleared.body.unreadCount).toBe(0);
    // Delete (soft): body is nulled for the reader.
    const del = await request(app).delete(`/api/messages/${msgId}`).set(auth(ivanToken));
    expect(del.status).toBe(200);
    const list = await request(app)
      .get(`/api/conversations/${convId}/messages`)
      .set(auth(judyToken));
    const deleted = list.body.items.find((m) => m.id === msgId);
    expect(deleted.deleted).toBe(true);
    expect(deleted.body).toBeNull();
  });

  it('sticker and GIF messages send/fetch with allowlist validation', async () => {
    const sticker = await request(app)
      .post(`/api/conversations/${convId}/messages`)
      .set(auth(ivanToken))
      .send({ kind: 'sticker', body: 'fire' });
    expect(sticker.status).toBe(201);
    expect(sticker.body.kind).toBe('sticker');
    expect(sticker.body.body).toBe('fire');

    const badSticker = await request(app)
      .post(`/api/conversations/${convId}/messages`)
      .set(auth(ivanToken))
      .send({ kind: 'sticker', body: 'not-a-sticker' });
    expect(badSticker.status).toBe(400);

    const gif = await request(app)
      .post(`/api/conversations/${convId}/messages`)
      .set(auth(ivanToken))
      .send({ kind: 'gif', media_url: 'https://media.tenor.com/abc123/test.gif' });
    expect(gif.status).toBe(201);
    expect(gif.body.kind).toBe('gif');
    expect(gif.body.media_kind).toBe('gif');

    const badGif = await request(app)
      .post(`/api/conversations/${convId}/messages`)
      .set(auth(ivanToken))
      .send({ kind: 'gif', media_url: 'https://evil.example.com/x.gif' });
    expect(badGif.status).toBe(400);

    const list = await request(app)
      .get(`/api/conversations/${convId}/messages`)
      .set(auth(judyToken));
    expect(list.body.items.some((m) => m.kind === 'sticker' && m.body === 'fire')).toBe(true);
    expect(list.body.items.some((m) => m.kind === 'gif')).toBe(true);
  });

  it('reel/post share messages: card for recipient, unavailable when private', async () => {
    const reel = await createVideoPost(ivanToken, 'shared reel caption');
    const sent = await request(app)
      .post(`/api/conversations/${convId}/messages`)
      .set(auth(ivanToken))
      .send({ kind: 'post_share', shared_post_id: reel.id, body: 'watch this' });
    expect(sent.status).toBe(201);
    expect(sent.body.kind).toBe('post_share');
    expect(sent.body.shared_post.is_reel).toBe(true);
    expect(sent.body.shared_post.caption).toBe('shared reel caption');

    const list = await request(app)
      .get(`/api/conversations/${convId}/messages`)
      .set(auth(judyToken));
    const card = list.body.items.find((m) => m.id === sent.body.id);
    expect(card.shared_post.unavailable).toBeUndefined();
    expect(card.shared_post.author.username).toBe('ivan');
    expect(card.shared_post.media[0].kind).toBe('video');

    // Conversation preview carries the share kind.
    const convs = await request(app).get('/api/conversations').set(auth(judyToken));
    const conv = convs.body.items.find((c) => c.id === convId);
    expect(conv.last_message.kind).toBe('post_share');

    // Private post: sender may send own, recipient sees unavailable only.
    const priv = await createTextPost(ivanToken, 'secret post', { visibility: 'private' });
    const sentPriv = await request(app)
      .post(`/api/conversations/${convId}/messages`)
      .set(auth(ivanToken))
      .send({ kind: 'post_share', shared_post_id: priv.id });
    expect(sentPriv.status).toBe(201);
    const list2 = await request(app)
      .get(`/api/conversations/${convId}/messages`)
      .set(auth(judyToken));
    const privCard = list2.body.items.find((m) => m.id === sentPriv.body.id);
    expect(privCard.shared_post.unavailable).toBe(true);
    expect(privCard.shared_post.caption).toBeUndefined();

    // Judy cannot share a post she cannot view; missing id rejected.
    const forbidden = await request(app)
      .post(`/api/conversations/${convId}/messages`)
      .set(auth(judyToken))
      .send({ kind: 'post_share', shared_post_id: priv.id });
    expect(forbidden.status).toBe(403);
    const missing = await request(app)
      .post(`/api/conversations/${convId}/messages`)
      .set(auth(ivanToken))
      .send({ kind: 'post_share' });
    expect(missing.status).toBe(400);
  });

  it('a non-member cannot read a conversation (404, existence not leaked)', async () => {
    const outsider = await register('outsider', 'outsider@test.local', 'Out12345!');
    expect(
      (await request(app).get(`/api/conversations/${convId}`).set(auth(outsider.token)))
        .status
    ).toBe(404);
    expect(
      (
        await request(app)
          .get(`/api/conversations/${convId}/messages`)
          .set(auth(outsider.token))
      ).status
    ).toBe(404);
    expect(
      (
        await request(app)
          .post(`/api/conversations/${convId}/messages`)
          .set(auth(outsider.token))
          .send({ body: 'intruder' })
      ).status
    ).toBe(404);
  });
});


// ================================================================ messenger chat
describe('messenger chat — seen receipts, presence, call log', () => {
  let sara; let saraToken; let omar; let omarToken; let convId;

  beforeAll(async () => {
    sara = await register('sara', 'sara@test.local', 'Sara1234!');
    saraToken = sara.token;
    omar = await register('omar', 'omar@test.local', 'Omar1234!');
    omarToken = omar.token;
    const conv = await request(app).post('/api/conversations').set(auth(saraToken)).send({ userId: omar.id });
    convId = conv.body.id;
  });

  it('seen receipt: readBy appears on the message after the other side reads', async () => {
    const send = await request(app)
      .post(`/api/conversations/${convId}/messages`)
      .set(auth(saraToken)).send({ body: 'seen test' });
    expect(send.status).toBe(201);
    expect(send.body.readBy).toEqual([]);
    await request(app).post(`/api/conversations/${convId}/read`).set(auth(omarToken));
    const list = await request(app)
      .get(`/api/conversations/${convId}/messages`).set(auth(saraToken));
    const msg = list.body.items.find((m) => m.id === send.body.id);
    expect(msg.readBy.some((r) => r.user_id === omar.id && r.read_at)).toBe(true);
    // Conversation list aliases the client reads.
    const convs = await request(app).get('/api/conversations').set(auth(saraToken));
    const mine = convs.body.items.find((c) => c.id === convId);
    expect(mine.last_message.body).toBe('seen test');
    expect(mine.unread_count).toBe(0);
    expect(mine.other_user.id).toBe(omar.id);
  });

  it('message reactions accept emoji, replace, and toggle off', async () => {
    const send = await request(app)
      .post(`/api/conversations/${convId}/messages`)
      .set(auth(saraToken)).send({ body: 'react test' });
    const id = send.body.id;
    const r1 = await request(app).post(`/api/messages/${id}/react`).set(auth(omarToken)).send({ type: '🔥' });
    expect(r1.status).toBe(200);
    expect(r1.body.myReactions).toEqual(['🔥']);
    const r2 = await request(app).post(`/api/messages/${id}/react`).set(auth(omarToken)).send({ type: '❤️' });
    expect(r2.body.myReactions).toEqual(['❤️']); // replaced, not stacked
    const r3 = await request(app).post(`/api/messages/${id}/react`).set(auth(omarToken)).send({ type: '❤️' });
    expect(r3.body.reacted).toBe(false); // toggled off
    expect(r3.body.myReactions).toEqual([]);
    const bad = await request(app).post(`/api/messages/${id}/react`).set(auth(omarToken)).send({ type: 'banana' });
    expect(bad.status).toBe(400);
  });

  it('presence fields present; hiding online status masks online + last-seen', async () => {
    await db.user.update({ where: { id: omar.id }, data: { last_seen_at: new Date() } });
    const conv = await request(app).get(`/api/conversations/${convId}`).set(auth(saraToken));
    const other = conv.body.members.find((m) => m.id === omar.id);
    expect(other.online).toBe(false); // no socket in REST tests
    expect(other.last_seen_at).toBeTruthy();
    const patch = await request(app)
      .patch('/api/users/me/settings').set(auth(omarToken)).send({ show_online_status: false });
    expect(patch.status).toBe(200);
    const conv2 = await request(app).get(`/api/conversations/${convId}`).set(auth(saraToken));
    const hidden = conv2.body.members.find((m) => m.id === omar.id);
    expect(hidden.online).toBe(false);
    expect(hidden.last_seen_at).toBeNull();
    await request(app)
      .patch('/api/users/me/settings').set(auth(omarToken)).send({ show_online_status: true });
  });

  it('missed call: callee history, call-log row, and notification', async () => {
    const callsSvc = requireCjs('../server/src/services/calls.js');
    const call = await callsSvc.createCallRecord(db, {
      conversationId: convId, initiatorId: sara.id, kind: 'voice', inviteeIds: [omar.id],
    });
    await callsSvc.endCallRecord(db, call.id, 'missed');
    await callsSvc.finalizeCall(db, call.id);
    // Callee sees it in history as incoming + missed.
    const hist = await request(app).get('/api/calls/history').set(auth(omarToken));
    const entry = hist.body.items.find((c) => c.id === call.id);
    expect(entry).toBeTruthy();
    expect(entry.direction).toBe('incoming');
    expect(entry.missed).toBe(true);
    // Call-log system row is in the conversation timeline.
    const list = await request(app)
      .get(`/api/conversations/${convId}/messages`).set(auth(omarToken));
    const log = list.body.items.find((m) => m.kind === 'call' && m.call && m.call.id === call.id);
    expect(log).toBeTruthy();
    expect(log.call.status).toBe('missed');
    // Missed-call notification delivered.
    const notifs = await request(app).get('/api/notifications').set(auth(omarToken));
    expect(notifs.body.items.some((n) => n.type === 'missed_call')).toBe(true);
    // Idempotent finalize: no duplicate log row.
    await callsSvc.finalizeCall(db, call.id);
    const list2 = await request(app)
      .get(`/api/conversations/${convId}/messages`).set(auth(omarToken));
    expect(list2.body.items.filter((m) => m.kind === 'call' && m.call && m.call.id === call.id)).toHaveLength(1);
  });

  it('profile exposes active story state; user stories endpoint respects audience', async () => {
    const story = await db.story.create({
      data: {
        user_id: omar.id, media_url: 'https://example.com/s.jpg', media_kind: 'image',
        expires_at: new Date(Date.now() + 3600_000), close_friends_only: false, is_highlight: false,
      },
    });
    const prof = await request(app).get('/api/users/omar').set(auth(saraToken));
    expect(prof.body.active_story.has_active).toBe(true);
    expect(prof.body.active_story.has_unseen).toBe(true);
    expect(prof.body.active_story.count).toBe(1);
    const mine = await request(app).get(`/api/stories/user/${omar.id}`).set(auth(saraToken));
    expect(mine.status).toBe(200);
    expect(mine.body.items.some((x) => x.id === story.id)).toBe(true);
    // After viewing, ring state flips to seen.
    await request(app).post(`/api/stories/${story.id}/view`).set(auth(saraToken));
    const prof2 = await request(app).get('/api/users/omar').set(auth(saraToken));
    expect(prof2.body.active_story.has_active).toBe(true);
    expect(prof2.body.active_story.has_unseen).toBe(false);
    await db.story.delete({ where: { id: story.id } });
  });

  it('story reaction: notification carries story id; reactions list is owner-only', async () => {
    const story = await db.story.create({
      data: {
        user_id: sara.id, media_url: 'https://example.com/s2.jpg', media_kind: 'image',
        expires_at: new Date(Date.now() + 3600_000), close_friends_only: false, is_highlight: false,
      },
    });
    const react = await request(app)
      .post(`/api/stories/${story.id}/react`).set(auth(omarToken)).send({ type: '🔥' });
    expect(react.status).toBe(200);
    const notifs = await request(app).get('/api/notifications').set(auth(saraToken));
    const n = notifs.body.items.find((x) => x.type === 'story_reaction' && x.entity_id === story.id);
    expect(n).toBeTruthy();
    expect(n.entity_type).toBe('story');
    const list = await request(app).get(`/api/stories/${story.id}/reactions`).set(auth(saraToken));
    expect(list.status).toBe(200);
    expect(list.body.items.some((r) => r.user.id === omar.id && r.emoji === '🔥')).toBe(true);
    const denied = await request(app).get(`/api/stories/${story.id}/reactions`).set(auth(omarToken));
    expect(denied.status).toBe(403);
    await db.story.delete({ where: { id: story.id } });
  });

  it('answered call records duration', async () => {
    const callsSvc = requireCjs('../server/src/services/calls.js');
    const call = await callsSvc.createCallRecord(db, {
      conversationId: convId, initiatorId: omar.id, kind: 'video', inviteeIds: [sara.id],
    });
    await callsSvc.markParticipantJoined(db, call.id, sara.id, null);
    await new Promise((r) => setTimeout(r, 1100));
    await callsSvc.endCallRecord(db, call.id, 'ended');
    await callsSvc.finalizeCall(db, call.id);
    const hist = await request(app).get('/api/calls/history').set(auth(saraToken));
    const entry = hist.body.items.find((c) => c.id === call.id);
    expect(entry.direction).toBe('incoming');
    expect(entry.missed).toBe(false);
    expect(entry.durationSec).toBeGreaterThanOrEqual(1);
  });
});

// ================================================================ notifications
describe('notifications — unread count drops after read-all', () => {
  it('like creates a notification; read-all clears the unread count', async () => {
    const poster = await register('notifposter', 'np@test.local', 'Np123456!');
    const liker = await register('notifliker', 'nl@test.local', 'Nl123456!');
    const p = await createTextPost(poster.token, 'notify me #notif');
    const before = await request(app)
      .get('/api/notifications/unread-count')
      .set(auth(poster.token));
    expect(before.body.unreadCount).toBe(0);
    await request(app).post(`/api/posts/${p.id}/like`).set(auth(liker.token));
    const after = await request(app)
      .get('/api/notifications/unread-count')
      .set(auth(poster.token));
    expect(after.body.unreadCount).toBe(1);
    const list = await request(app).get('/api/notifications').set(auth(poster.token));
    expect(list.body.items[0].type).toBe('like');
    const readAll = await request(app)
      .post('/api/notifications/read-all')
      .set(auth(poster.token));
    expect(readAll.body.updated).toBe(1);
    const cleared = await request(app)
      .get('/api/notifications/unread-count')
      .set(auth(poster.token));
    expect(cleared.body.unreadCount).toBe(0);
  });

  it('notification preferences are served at the contract path too', async () => {
    const prefs = await request(app)
      .get('/api/notifications/preferences')
      .set(auth(aliceToken));
    expect(prefs.status).toBe(200);
    expect(typeof prefs.body.notify_like).toBe('number');
    expect(prefs.body.notify_like).toBe(1);
    const settings = await request(app).get('/api/users/me/settings').set(auth(aliceToken));
    expect(settings.body.notify_like).toBe(prefs.body.notify_like);
  });
});

// ================================================================ search
describe('search — users, posts, hashtags', () => {
  it('finds users, posts and hashtags', async () => {
    const users = await request(app)
      .get('/api/search?type=users&q=alice')
      .set(auth(bobToken));
    expect(users.status).toBe(200);
    expect(users.body.items.some((u) => u.username === 'alice')).toBe(true);
    const posts = await request(app)
      .get('/api/search?type=posts&q=Hello')
      .set(auth(bobToken));
    expect(posts.status).toBe(200);
    expect(posts.body.items.some((p) => p.id === postId)).toBe(true);
    const tags = await request(app)
      .get('/api/search?type=hashtags&q=firstpost')
      .set(auth(bobToken));
    expect(tags.status).toBe(200);
    expect(tags.body.items.some((t) => t.hashtag === 'firstpost')).toBe(true);
    const userSearch = await request(app)
      .get('/api/users/search?q=alice')
      .set(auth(bobToken));
    expect(userSearch.status).toBe(200);
    expect(userSearch.body.items.some((u) => u.username === 'alice')).toBe(true);
    const tagPage = await request(app)
      .get('/api/hashtags/firstpost')
      .set(auth(bobToken));
    expect(tagPage.status).toBe(200);
    expect(tagPage.body.items.some((p) => p.id === postId)).toBe(true);
    const trending = await request(app).get('/api/search/trending').set(auth(bobToken));
    expect(trending.status).toBe(200);
    expect(trending.body.items.some((t) => t.hashtag === 'firstpost')).toBe(true);
  });

  it('requires q and rejects an unknown type', async () => {
    expect((await request(app).get('/api/search').set(auth(bobToken))).status).toBe(400);
    expect(
      (await request(app).get('/api/search?type=nope&q=x').set(auth(bobToken))).status
    ).toBe(400);
  });

  it('explore tiles carry real flat like/comment/view counts for the hover overlay', async () => {
    const p = await createTextPost(aliceToken, 'explore counts tile');
    await request(app).post(`/api/posts/${p.id}/like`).set(auth(bobToken));
    await request(app)
      .post(`/api/posts/${p.id}/comments`)
      .set(auth(bobToken))
      .send({ body: 'first!' });
    await db.post.update({ where: { id: p.id }, data: { view_count: 1234 } });
    const explore = await request(app).get('/api/explore?limit=50').set(auth(bobToken));
    expect(explore.status).toBe(200);
    const tile = explore.body.items.find((x) => x.id === p.id);
    expect(tile).toBeTruthy();
    expect(tile.like_count).toBe(1);
    expect(tile.comment_count).toBe(1);
    expect(tile.view_count).toBe(1234);
    expect(tile.counts).toMatchObject({ likes: 1, comments: 1 });
    expect(tile.is_liked).toBe(true);
  });
});

// ================================================================ uploads
describe('uploads — fake image rejected, oversize rejected, real image accepted', () => {
  it('rejects an image whose bytes do not match its type', async () => {
    const res = await request(app)
      .post('/api/users/me/avatar')
      .set(auth(aliceToken))
      .attach('avatar', Buffer.from('this is plain text, not a png'), {
        filename: 'fake.png',
        contentType: 'image/png',
      });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_IMAGE');
  });

  it('rejects an image over the 10 MB limit', async () => {
    const big = Buffer.alloc(11 * 1024 * 1024, 0);
    // Keep a valid PNG header so the size check (not the magic check) fires.
    REAL_PNG.copy(big, 0);
    const res = await request(app)
      .post('/api/users/me/avatar')
      .set(auth(aliceToken))
      .attach('avatar', big, { filename: 'big.png', contentType: 'image/png' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('FILE_TOO_LARGE');
  });

  it('accepts a real PNG avatar and serves it', async () => {
    const res = await request(app)
      .post('/api/users/me/avatar')
      .set(auth(aliceToken))
      .attach('avatar', REAL_PNG, { filename: 'avatar.png', contentType: 'image/png' });
    expect(res.status).toBe(200);
    expect(res.body.avatar_url).toMatch(/^\/uploads\/images\//);
    const served = await request(app).get(res.body.avatar_url);
    expect(served.status).toBe(200);
  });

  it('rejects an unsupported file type on post creation', async () => {
    const res = await request(app)
      .post('/api/posts')
      .set(auth(aliceToken))
      .field('caption', 'bad file')
      .attach('media', Buffer.from('MZ...'), {
        filename: 'evil.exe',
        contentType: 'application/x-msdownload',
      });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('UNSUPPORTED_FILE_TYPE');
  });
});

// ================================================================ socket.io smoke test
describe('socket.io — typing + message:new delivery', () => {
  let server;
  let port;
  let convId;
  let socketA;
  let socketB;

  const waitFor = (socket, event, timeoutMs = 8000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`timed out waiting for ${event}`)),
        timeoutMs
      );
      socket.once(event, (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });

  beforeAll(async () => {
    const { initSocket } = await import('../server/src/socket.js');
    server = http.createServer(app);
    initSocket(server);
    await new Promise((r) => server.listen(0, r));
    port = server.address().port;
    const conv = await request(app)
      .post('/api/conversations')
      .set(auth(aliceToken))
      .send({ userId: bobId });
    expect([200, 201]).toContain(conv.status);
    convId = conv.body.id;
  }, 30000);

  afterAll(async () => {
    if (socketA) socketA.disconnect();
    if (socketB) socketB.disconnect();
    if (server) await new Promise((r) => server.close(r));
  });

  it('two clients connect, typing reaches the other side, message:new is delivered', async () => {
    const url = `http://127.0.0.1:${port}`;
    socketA = ioClient(url, { auth: { token: aliceToken }, transports: ['websocket'] });
    socketB = ioClient(url, { auth: { token: bobToken }, transports: ['websocket'] });
    await Promise.all([waitFor(socketA, 'connect'), waitFor(socketB, 'connect')]);
    socketA.emit('conversation:join', { conversationId: convId });
    socketB.emit('conversation:join', { conversationId: convId });
    await new Promise((r) => setTimeout(r, 200));

    const typingPromise = waitFor(socketB, 'typing');
    socketA.emit('typing:start', { conversationId: convId });
    const typing = await typingPromise;
    expect(typing.userId).toBe(aliceId);
    expect(typing.typing).toBe(true);

    const msgPromise = waitFor(socketB, 'message:new');
    const ack = await new Promise((resolve) => {
      socketA.emit(
        'message:send',
        { conversationId: convId, body: 'socket hello' },
        (res) => resolve(res)
      );
    });
    expect(ack.error).toBeUndefined();
    expect(ack.message.body).toBe('socket hello');
    const delivered = await msgPromise;
    expect(delivered.body).toBe('socket hello');
    expect(delivered.conversation_id).toBe(convId);

    // The message also persisted over HTTP.
    const list = await request(app)
      .get(`/api/conversations/${convId}/messages`)
      .set(auth(bobToken));
    expect(list.body.items.some((m) => m.body === 'socket hello')).toBe(true);
  }, 30000);

  it('a non-member socket cannot send to the conversation', async () => {
    const carolLogin = await login('carol@test.local', 'Carol123!');
    const carolToken = carolLogin.body.accessToken;
    const url = `http://127.0.0.1:${port}`;
    const socketC = ioClient(url, { auth: { token: carolToken }, transports: ['websocket'] });
    try {
      await waitFor(socketC, 'connect');
      const ack = await new Promise((resolve) => {
        socketC.emit(
          'message:send',
          { conversationId: convId, body: 'intruder' },
          (res) => resolve(res)
        );
      });
      expect(ack.error).toBeTruthy();
    } finally {
      socketC.disconnect();
    }
  }, 30000);
});

// ================================================================ comment edit + typing
describe('comments — edit own comment, edited flag, live typing indicator', () => {
  let server;
  let port;
  let socketA;
  let socketB;

  const waitFor = (socket, event, timeoutMs = 8000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`timed out waiting for ${event}`)),
        timeoutMs
      );
      socket.once(event, (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });

  beforeAll(async () => {
    const { initSocket } = await import('../server/src/socket.js');
    server = http.createServer(app);
    initSocket(server);
    await new Promise((r) => server.listen(0, r));
    port = server.address().port;
  }, 30000);

  afterAll(async () => {
    if (socketA) socketA.disconnect();
    if (socketB) socketB.disconnect();
    if (server) await new Promise((r) => server.close(r));
  });

  it('owner edits own comment: body updates, edited flag + edited_at set', async () => {
    // commentId is bob's comment on alice's post.
    const res = await request(app)
      .patch(`/api/comments/${commentId}`)
      .set(auth(bobToken))
      .send({ body: 'edited by bob' });
    expect(res.status).toBe(200);
    expect(res.body.body).toBe('edited by bob');
    expect(res.body.edited).toBe(true);
    expect(res.body.edited_at).toBeTruthy();

    const list = await request(app)
      .get(`/api/posts/${postId}/comments`)
      .set(auth(aliceToken));
    const row = list.body.items.find((c) => c.id === commentId);
    expect(row.body).toBe('edited by bob');
    expect(row.edited).toBe(true);
  });

  it('empty / whitespace-only edit is rejected; non-owner edit stays 403', async () => {
    const empty = await request(app)
      .patch(`/api/comments/${commentId}`)
      .set(auth(bobToken))
      .send({ body: '   ' });
    expect(empty.status).toBe(400);

    const other = await request(app)
      .patch(`/api/comments/${commentId}`)
      .set(auth(aliceToken))
      .send({ body: 'not mine to edit' });
    expect(other.status).toBe(403);
  });

  it('comment:typing relays between viewers of the same post, stop + disconnect clear it, nothing persisted', async () => {
    const url = `http://127.0.0.1:${port}`;
    socketA = ioClient(url, { auth: { token: aliceToken }, transports: ['websocket'] });
    socketB = ioClient(url, { auth: { token: bobToken }, transports: ['websocket'] });
    await Promise.all([waitFor(socketA, 'connect'), waitFor(socketB, 'connect')]);
    socketA.emit('post:join', { postId });
    socketB.emit('post:join', { postId });
    await new Promise((r) => setTimeout(r, 300));

    const before = await db.comment.count({ where: { post_id: postId } });

    const typingPromise = waitFor(socketB, 'comment:typing');
    socketA.emit('comment:typing', { postId, typing: true });
    const typing = await typingPromise;
    expect(typing.postId).toBe(postId);
    expect(typing.typing).toBe(true);
    expect(typing.user.id).toBe(aliceId);
    expect(typing.user.username).toBeTruthy();

    const stopPromise = waitFor(socketB, 'comment:typing');
    socketA.emit('comment:typing', { postId, typing: false });
    expect((await stopPromise).typing).toBe(false);

    // Race: a fresh socket that types immediately after post:join (panel
    // just opened, first keystroke before the server join check lands)
    // must still relay — the typing handler waits out the join.
    const socketA2 = ioClient(url, { auth: { token: aliceToken }, transports: ['websocket'] });
    await waitFor(socketA2, 'connect');
    const racePromise = waitFor(socketB, 'comment:typing');
    socketA2.emit('post:join', { postId });
    socketA2.emit('comment:typing', { postId, typing: true });
    const race = await racePromise;
    expect(race.typing).toBe(true);
    expect(race.user.id).toBe(aliceId);
    const raceClear = waitFor(socketB, 'comment:typing');
    socketA2.disconnect();
    expect((await raceClear).typing).toBe(false);

    // Typing again then disconnecting must also clear the indicator.
    const againPromise = waitFor(socketB, 'comment:typing');
    socketA.emit('comment:typing', { postId, typing: true });
    expect((await againPromise).typing).toBe(true);
    const clearPromise = waitFor(socketB, 'comment:typing');
    socketA.disconnect();
    expect((await clearPromise).typing).toBe(false);

    // Typing state is never persisted: no rows created by any of this.
    const after = await db.comment.count({ where: { post_id: postId } });
    expect(after).toBe(before);
  }, 30000);
});

// ================================================================ calls / push / media status
// (Implemented by the parallel essentials worker: WebRTC signaling over
// Socket.IO + call history REST, ffmpeg transcode, Web Push via VAPID.)
describe('calls — socket invite/accept/end + history; push unconfigured; media status', () => {
  let server;
  let port;
  let convId;
  let socketA;
  let socketB;

  const waitFor = (socket, event, timeoutMs = 8000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`timed out waiting for ${event}`)),
        timeoutMs
      );
      socket.once(event, (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });

  beforeAll(async () => {
    const { initSocket } = await import('../server/src/socket.js');
    server = http.createServer(app);
    initSocket(server);
    await new Promise((r) => server.listen(0, r));
    port = server.address().port;
    const conv = await request(app)
      .post('/api/conversations')
      .set(auth(aliceToken))
      .send({ userId: bobId });
    expect([200, 201]).toContain(conv.status);
    convId = conv.body.id;
  }, 30000);

  afterAll(async () => {
    if (socketA) socketA.disconnect();
    if (socketB) socketB.disconnect();
    if (server) await new Promise((r) => server.close(r));
  });

  it('call:invite rings the other side, accept joins, end closes, history records it', async () => {
    const url = `http://127.0.0.1:${port}`;
    socketA = ioClient(url, { auth: { token: aliceToken }, transports: ['websocket'] });
    socketB = ioClient(url, { auth: { token: bobToken }, transports: ['websocket'] });
    await Promise.all([waitFor(socketA, 'connect'), waitFor(socketB, 'connect')]);

    const incomingPromise = waitFor(socketB, 'call:incoming');
    const inviteAck = await new Promise((resolve) => {
      socketA.emit('call:invite', { conversationId: convId, kind: 'video' }, (res) =>
        resolve(res)
      );
    });
    expect(inviteAck.error).toBeUndefined();
    expect(inviteAck.callId).toBeTruthy();
    const callId = inviteAck.callId;
    const incoming = await incomingPromise;
    expect(incoming.callId).toBe(callId);
    expect(incoming.kind).toBe('video');
    expect(incoming.initiatorId).toBe(aliceId);

    const acceptAck = await new Promise((resolve) => {
      socketB.emit('call:accept', { callId }, (res) => resolve(res));
    });
    expect(acceptAck.error).toBeUndefined();
    expect(acceptAck.status).toBe('active');
    expect(acceptAck.peers).toContain(aliceId);

    const endedPromise = waitFor(socketB, 'call:ended');
    const endAck = await new Promise((resolve) => {
      socketA.emit('call:end', { callId }, (res) => resolve(res));
    });
    expect(endAck.ended).toBe(true);
    const ended = await endedPromise;
    expect(ended.callId).toBe(callId);

    // History: participant sees it, conversation history lists it,
    // non-participant gets 403.
    const history = await request(app).get('/api/calls/history').set(auth(aliceToken));
    expect(history.status).toBe(200);
    const row = history.body.items.find((c) => c.id === callId);
    expect(row).toBeTruthy();
    expect(row.status).toBe('ended');
    expect(row.kind).toBe('video');
    const convCalls = await request(app)
      .get(`/api/conversations/${convId}/calls`)
      .set(auth(bobToken));
    expect(convCalls.body.items.some((c) => c.id === callId)).toBe(true);
    const carolLogin = await login('carol@test.local', 'Carol123!');
    const forbidden = await request(app)
      .get(`/api/calls/${callId}`)
      .set(auth(carolLogin.body.accessToken));
    expect(forbidden.status).toBe(403);
  }, 30000);

  it('stale ringing call expires and unblocks a new invite', async () => {
    const callsSvc = requireCjs('../server/src/services/calls.js');
    // Simulate a call whose ring timer was lost (restart/crash).
    const stale = await callsSvc.createCallRecord(db, {
      conversationId: convId, initiatorId: aliceId, kind: 'voice', inviteeIds: [bobId],
    });
    await db.call.update({
      where: { id: stale.id },
      data: { started_at: new Date(Date.now() - 10 * 60_000) },
    });
    callsSvc.activeCalls.delete(stale.id);
    const expired = await callsSvc.expireStaleCalls(db, { conversationId: convId });
    expect(expired.some((c) => c.id === stale.id && c.status === 'missed')).toBe(true);
    const row = await db.call.findUnique({ where: { id: stale.id } });
    expect(row.status).toBe('missed');
    expect(row.ended_at).toBeTruthy();
    // New invite in the same conversation is no longer blocked.
    const incomingPromise = waitFor(socketB, 'call:incoming');
    const ack = await new Promise((resolve) => {
      socketA.emit('call:invite', { conversationId: convId, kind: 'voice' }, resolve);
    });
    expect(ack.error).toBeUndefined();
    expect(ack.callId).toBeTruthy();
    const incoming = await incomingPromise;
    expect(incoming.initiator.username).toBeTruthy(); // caller identity, not Unknown
    // Callee declines -> call ends as rejected, caller notified.
    const rejectedPromise = waitFor(socketA, 'call:rejected');
    const rejAck = await new Promise((resolve) => {
      socketB.emit('call:reject', { callId: ack.callId }, resolve);
    });
    expect(rejAck.rejected).toBe(true);
    await rejectedPromise;
    const rejRow = await db.call.findUnique({ where: { id: ack.callId } });
    expect(rejRow.status).toBe('rejected');
  }, 30000);

  it('caller disconnect while ringing finalizes as missed (invitees do not keep it alive)', async () => {
    const url = `http://127.0.0.1:${port}`;
    const sockC = ioClient(url, { auth: { token: aliceToken }, transports: ['websocket'] });
    await waitFor(sockC, 'connect');
    const incomingPromise = waitFor(socketB, 'call:incoming');
    const ack = await new Promise((resolve) => {
      sockC.emit('call:invite', { conversationId: convId, kind: 'voice' }, resolve);
    });
    expect(ack.callId).toBeTruthy();
    await incomingPromise;
    const endedPromise = waitFor(socketB, 'call:ended');
    sockC.disconnect();
    const ended = await endedPromise;
    expect(ended.callId).toBe(ack.callId);
    // Give the disconnect handler a moment to persist.
    await new Promise((r) => setTimeout(r, 500));
    const row = await db.call.findUnique({ where: { id: ack.callId } });
    expect(row.status).toBe('missed');
    expect(row.ended_at).toBeTruthy();
  }, 30000);

  it('callee offline at invite: pending endpoint + reconnect re-emit, then accept works', async () => {
    const url = `http://127.0.0.1:${port}`;
    // Callee (bob) goes fully offline before the invite.
    socketB.disconnect();
    await new Promise((r) => setTimeout(r, 300));
    const ack = await new Promise((resolve) => {
      socketA.emit('call:invite', { conversationId: convId, kind: 'voice' }, resolve);
    });
    expect(ack.error).toBeUndefined();
    expect(ack.callId).toBeTruthy();
    // Honest caller status: callee has no live socket right now.
    expect(ack.calleeOnline).toBe(false);
    // Pending endpoint surfaces the ringing call for focus polling.
    const pending = await request(app).get('/api/calls/pending').set(auth(bobToken));
    expect(pending.status).toBe(200);
    const inv = pending.body.items.find((c) => c.callId === ack.callId);
    expect(inv).toBeTruthy();
    expect(inv.initiatorId).toBe(aliceId);
    expect(inv.conversationId).toBe(convId);
    // History row exposes ringing status + conversation for row actions.
    const hist = await request(app).get('/api/calls/history').set(auth(bobToken));
    const row = hist.body.items.find((c) => c.id === ack.callId);
    expect(row.status).toBe('ringing');
    expect(row.direction).toBe('incoming');
    expect(row.conversationId).toBe(convId);
    // Callee reconnects within the ring window -> incoming re-emitted.
    socketB = ioClient(url, { auth: { token: bobToken }, transports: ['websocket'] });
    const incoming = await waitFor(socketB, 'call:incoming');
    expect(incoming.callId).toBe(ack.callId);
    const acceptAck = await new Promise((resolve) => {
      socketB.emit('call:accept', { callId: ack.callId }, resolve);
    });
    expect(acceptAck.error).toBeUndefined();
    expect(acceptAck.status).toBe('active');
    const endAck = await new Promise((resolve) => {
      socketA.emit('call:end', { callId: ack.callId }, resolve);
    });
    expect(endAck.ended).toBe(true);
  }, 30000);

  it('push is honestly unconfigured without VAPID keys (503, not a fake success)', async () => {
    const key = await request(app).get('/api/push/vapid-public-key');
    expect(key.status).toBe(503);
    expect(key.body.error.code).toBe('PUSH_NOT_CONFIGURED');
    const sub = await request(app)
      .post('/api/push/subscribe')
      .set(auth(aliceToken))
      .send({
        subscription: {
          endpoint: 'https://example.com/push/abc',
          keys: { p256dh: 'x', auth: 'y' },
        },
      });
    expect(sub.status).toBe(503);
  });

  it('uploaded video reports a transcode status via /api/media/:id/status', async () => {
    const post = await request(app).get('/api/videos/foryou').set(auth(bobToken));
    const video = post.body.items[0];
    expect(video).toBeTruthy();
    const full = await request(app).get(`/api/posts/${video.id}`).set(auth(bobToken));
    const mediaId = full.body.media[0].id;
    const status = await request(app)
      .get(`/api/media/${mediaId}/status`)
      .set(auth(bobToken));
    expect(status.status).toBe(200);
    expect(['ready', 'processing', 'failed']).toContain(status.body.status);
    expect(status.body.url).toBeTruthy();
    // A stranger cannot probe media they cannot see.
    const carolLogin = await login('carol@test.local', 'Carol123!');
    const hidden = await request(app)
      .get('/api/media/999999/status')
      .set(auth(carolLogin.body.accessToken));
    expect(hidden.status).toBe(404);
  });
});

// ============================================================ verification
describe('verification badge — paid request flow', () => {
  let payer; let admin; let second;

  beforeAll(async () => {
    payer = await register('payer', 'payer@test.local', 'Payer123!');
    second = await register('secondpayer', 'second@test.local', 'Second123!');
    admin = await register('verifadmin', 'verifadmin@test.local', 'Verif123!');
    await db.user.update({ where: { id: admin.id }, data: { role: 'super_admin' } });
  });

  it('info shows defaults; submit works; duplicate pending blocked; non-admin cannot approve', async () => {
    const info = await request(app).get('/api/verification').set(auth(payer.token));
    expect(info.status).toBe(200);
    expect(info.body.is_verified).toBe(false);
    expect(info.body.request).toBeNull();
    expect(typeof info.body.instructions).toBe('string');

    const submit = await request(app).post('/api/verification/request')
      .set(auth(payer.token)).send({ note: 'VF-CASH-12345' });
    expect(submit.status).toBe(201);
    expect(submit.body.status).toBe('pending');
    expect(submit.body.note).toBe('VF-CASH-12345');

    const dup = await request(app).post('/api/verification/request')
      .set(auth(payer.token)).send({ note: 'again' });
    expect(dup.status).toBe(409);

    // Admin got notified; a plain user cannot list or approve.
    const notif = await db.notification.findFirst({
      where: { user_id: admin.id, type: 'verification_request', actor_id: payer.id },
    });
    expect(notif).toBeTruthy();
    expect((await request(app).get('/api/verification/admin/requests').set(auth(payer.token))).status).toBe(403);
    expect((await request(app).post(`/api/verification/admin/requests/${submit.body.id}/approve`).set(auth(payer.token))).status).toBe(403);
    expect((await request(app).put('/api/verification/admin/settings').set(auth(payer.token)).send({ price: 'x' })).status).toBe(403);

    const queue = await request(app).get('/api/verification/admin/requests?status=pending').set(auth(admin.token));
    expect(queue.status).toBe(200);
    const row = queue.body.items.find((r) => r.id === submit.body.id);
    expect(row).toBeTruthy();
    expect(row.user.username).toBe('payer');
    expect(row.note).toBe('VF-CASH-12345');
  });

  it('admin settings round-trip; approve sets badge + notifies; re-review blocked', async () => {
    const put = await request(app).put('/api/verification/admin/settings')
      .set(auth(admin.token)).send({ price: '100 EGP', instructions: 'Pay then send reference' });
    expect(put.status).toBe(200);
    expect(put.body.price).toBe('100 EGP');
    const info = await request(app).get('/api/verification').set(auth(second.token));
    expect(info.body.price).toBe('100 EGP');
    expect(info.body.instructions).toContain('Pay then');
    // Promo defaults on; admin can toggle + set headline; info exposes both.
    expect(info.body.promo).toEqual({ enabled: true, headline: '' });
    const promoPut = await request(app).put('/api/verification/admin/settings')
      .set(auth(admin.token)).send({ promo_enabled: false, promo_headline: 'وثّق حسابك دلوقتي' });
    expect(promoPut.body.promo_enabled).toBe(false);
    expect(promoPut.body.promo_headline).toBe('وثّق حسابك دلوقتي');
    expect(promoPut.body.price).toBe('100 EGP'); // untouched fields survive
    const info2 = await request(app).get('/api/verification').set(auth(second.token));
    expect(info2.body.promo).toEqual({ enabled: false, headline: 'وثّق حسابك دلوقتي' });
    await request(app).put('/api/verification/admin/settings')
      .set(auth(admin.token)).send({ promo_enabled: true, promo_headline: '' });

    const pending = await db.verificationRequest.findFirst({ where: { user_id: payer.id, status: 'pending' } });
    const approve = await request(app)
      .post(`/api/verification/admin/requests/${pending.id}/approve`).set(auth(admin.token));
    expect(approve.status).toBe(200);
    expect(approve.body.status).toBe('approved');
    expect(approve.body.user.is_verified).toBe(true);

    const profile = await request(app).get('/api/users/payer').set(auth(second.token));
    expect(profile.body.is_verified).toBe(true);
    const notif = await db.notification.findFirst({
      where: { user_id: payer.id, type: 'verification_approved' },
    });
    expect(notif).toBeTruthy();

    const again = await request(app)
      .post(`/api/verification/admin/requests/${pending.id}/reject`).set(auth(admin.token));
    expect(again.status).toBe(409);
    // Already verified cannot apply again.
    const reapply = await request(app).post('/api/verification/request')
      .set(auth(payer.token)).send({ note: 'more' });
    expect(reapply.status).toBe(400);
  });

  it('reject notifies and allows re-apply; revoke and grant work', async () => {
    const submit = await request(app).post('/api/verification/request')
      .set(auth(second.token)).send({ note: 'INSTAPAY-9' });
    expect(submit.status).toBe(201);
    const reject = await request(app)
      .post(`/api/verification/admin/requests/${submit.body.id}/reject`).set(auth(admin.token));
    expect(reject.status).toBe(200);
    expect(reject.body.status).toBe('rejected');
    const notif = await db.notification.findFirst({
      where: { user_id: second.id, type: 'verification_rejected' },
    });
    expect(notif).toBeTruthy();
    const info = await request(app).get('/api/verification').set(auth(second.token));
    expect(info.body.request.status).toBe('rejected');
    expect(info.body.is_verified).toBe(false);

    // Re-apply after rejection is allowed.
    const reapply = await request(app).post('/api/verification/request')
      .set(auth(second.token)).send({ note: 'INSTAPAY-10' });
    expect(reapply.status).toBe(201);

    // Revoke payer's badge, then grant it back directly.
    const revoke = await request(app)
      .post(`/api/verification/admin/users/${payer.id}/revoke`).set(auth(admin.token));
    expect(revoke.status).toBe(200);
    expect(revoke.body.is_verified).toBe(false);
    const grant = await request(app)
      .post(`/api/verification/admin/users/${payer.id}/grant`).set(auth(admin.token));
    expect(grant.status).toBe(200);
    expect(grant.body.is_verified).toBe(true);
    // Non-admin cannot revoke.
    expect((await request(app)
      .post(`/api/verification/admin/users/${payer.id}/revoke`).set(auth(second.token))).status).toBe(403);
  });

  it('admin is notified even for his own request; pending-count works', async () => {
    const submit = await request(app).post('/api/verification/request')
      .set(auth(admin.token)).send({ note: 'owner self test' });
    expect(submit.status).toBe(201);
    const notif = await db.notification.findFirst({
      where: { user_id: admin.id, type: 'verification_request', actor_id: admin.id },
    });
    expect(notif).toBeTruthy();
    const count = await request(app).get('/api/verification/admin/pending-count').set(auth(admin.token));
    expect(count.status).toBe(200);
    expect(count.body.pending).toBeGreaterThanOrEqual(1);
    // Clean up the owner's own test request.
    const reject = await request(app)
      .post(`/api/verification/admin/requests/${submit.body.id}/reject`).set(auth(admin.token));
    expect(reject.status).toBe(200);
  });

  it('free week: activate once, badge shows, expiry removes it, cannot reuse', async () => {
    const trialUser = await register('trialuser', 'trial@test.local', 'Trial123!');
    // Pending request blocks the trial (second still has one pending).
    expect((await request(app).post('/api/verification/trial').set(auth(second.token))).status).toBe(409);

    const info0 = await request(app).get('/api/verification').set(auth(trialUser.token));
    expect(info0.body.trial.available).toBe(true);
    expect(info0.body.trial.days).toBe(7);

    const start = await request(app).post('/api/verification/trial').set(auth(trialUser.token));
    expect(start.status).toBe(201);
    expect(start.body.is_verified).toBe(true);
    expect(start.body.trial.active).toBe(true);
    expect(start.body.trial.days_left).toBe(7);

    const profile = await request(app).get('/api/users/trialuser').set(auth(second.token));
    expect(profile.body.is_verified).toBe(true);
    // Admin heard about the trial activation.
    const adminNotif = await db.notification.findFirst({
      where: { user_id: admin.id, type: 'verification_trial_started', actor_id: trialUser.id },
    });
    expect(adminNotif).toBeTruthy();

    // Once ever: second activation rejected while active…
    expect((await request(app).post('/api/verification/trial').set(auth(trialUser.token))).status).toBe(409);

    // …and after expiry the badge is gone everywhere + notice sent.
    await db.user.update({
      where: { id: trialUser.id },
      data: { verification_trial_ends_at: new Date(Date.now() - 1000) },
    });
    const info1 = await request(app).get('/api/verification').set(auth(trialUser.token));
    expect(info1.body.is_verified).toBe(false);
    expect(info1.body.trial.active).toBe(false);
    expect(info1.body.trial.used).toBe(true);
    expect(info1.body.trial.available).toBe(false);
    const profile2 = await request(app).get('/api/users/trialuser').set(auth(second.token));
    expect(profile2.body.is_verified).toBe(false);
    const expiredNotif = await db.notification.findFirst({
      where: { user_id: trialUser.id, type: 'verification_trial_expired' },
    });
    expect(expiredNotif).toBeTruthy();
    expect((await request(app).post('/api/verification/trial').set(auth(trialUser.token))).status).toBe(409);

    // Admin can list trial users and toggle availability off/on.
    const trials = await request(app).get('/api/verification/admin/trials').set(auth(admin.token));
    expect(trials.status).toBe(200);
    expect(trials.body.items.some((u) => u.id === trialUser.id)).toBe(true);
    await request(app).put('/api/verification/admin/settings')
      .set(auth(admin.token)).send({ trial_enabled: false });
    const late = await register('latetrial', 'late@test.local', 'Late123!');
    expect((await request(app).post('/api/verification/trial').set(auth(late.token))).status).toBe(403);
    await request(app).put('/api/verification/admin/settings')
      .set(auth(admin.token)).send({ trial_enabled: true });
  });

  it('tray unseen flips back when author posts a new story after being seen', async () => {
    const author = await register('trayauthor', 'trayauthor@test.local', 'Tray123!');
    const viewer = await register('trayviewer', 'trayviewer@test.local', 'Tray123!');
    await request(app).post(`/api/users/${author.id}/follow`).set(auth(viewer.token));
    const s1 = await request(app).post('/api/stories').set(auth(author.token))
      .send({ media_url: '/uploads/images/tray1.png', media_kind: 'image' });
    expect(s1.status).toBe(201);
    await request(app).post(`/api/stories/${s1.body.id}/view`).set(auth(viewer.token));
    let feed = await request(app).get('/api/stories/feed').set(auth(viewer.token));
    let item = feed.body.items.find((x) => x.id === s1.body.id);
    expect(item.author_has_unseen).toBe(false);
    expect(item.author_all_viewed).toBe(true);

    const s2 = await request(app).post('/api/stories').set(auth(author.token))
      .send({ media_url: '/uploads/images/tray2.png', media_kind: 'image' });
    expect(s2.status).toBe(201);
    feed = await request(app).get('/api/stories/feed').set(auth(viewer.token));
    item = feed.body.items.find((x) => x.id === s2.body.id);
    expect(item.viewed).toBe(false);
    expect(item.author_has_unseen).toBe(true);
    expect(item.author_all_viewed).toBe(false);
    // The older story's row also reports the author as having unseen.
    const old = feed.body.items.find((x) => x.id === s1.body.id);
    expect(old.author_has_unseen).toBe(true);
  });
});

// ================================================================ GIF search
describe('gifs — GIPHY proxy search/trending', () => {
  const giphyService = requireCjs('../server/src/services/giphy.js');
  const fakeUpstream = (url) => {
    const u = new URL(url);
    expect(u.hostname).toBe('api.giphy.com');
    expect(u.searchParams.get('api_key')).toBe('test-giphy-key');
    expect(u.searchParams.get('rating')).toBe('pg-13');
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => ({
        data: [{
          id: 'abc123',
          title: 'Cat GIF',
          images: {
            fixed_width: { url: 'https://media2.giphy.com/media/abc123/200w.gif', width: '200', height: '150' },
            downsized_medium: { url: 'https://media2.giphy.com/media/abc123/giphy.gif', width: '480', height: '360' },
            original: { url: 'https://media2.giphy.com/media/abc123/giphy.gif', width: '480', height: '360' },
          },
        }],
        pagination: { total_count: 42, count: 1, offset: 0 },
      }),
    });
  };

  it('requires auth', async () => {
    expect((await request(app).get('/api/gifs/trending')).status).toBe(401);
    expect((await request(app).get('/api/gifs/search?q=cat')).status).toBe(401);
  });

  it('503 with bilingual error when key is not configured', async () => {
    delete process.env.GIPHY_API_KEY;
    giphyService._clearCache();
    const res = await request(app).get('/api/gifs/trending').set(auth(aliceToken));
    expect(res.status).toBe(503);
    expect(res.body.error.message).toContain('GIF');
  });

  it('trending + search return trimmed results (mocked upstream)', async () => {
    process.env.GIPHY_API_KEY = 'test-giphy-key';
    giphyService._setFetch(fakeUpstream);
    giphyService._clearCache();
    try {
      const trending = await request(app).get('/api/gifs/trending').set(auth(aliceToken));
      expect(trending.status).toBe(200);
      expect(trending.body.items).toHaveLength(1);
      expect(trending.body.items[0]).toMatchObject({
        id: 'abc123',
        preview_url: 'https://media2.giphy.com/media/abc123/200w.gif',
        url: 'https://media2.giphy.com/media/abc123/giphy.gif',
        width: 480,
        height: 360,
      });
      expect(trending.body.total).toBe(42);

      const search = await request(app).get('/api/gifs/search?q=cat').set(auth(aliceToken));
      expect(search.status).toBe(200);
      expect(search.body.items[0].id).toBe('abc123');

      const noQuery = await request(app).get('/api/gifs/search').set(auth(aliceToken));
      expect(noQuery.status).toBe(400);
    } finally {
      delete process.env.GIPHY_API_KEY;
      giphyService._clearCache();
    }
  });

  it('502 when upstream fails', async () => {
    process.env.GIPHY_API_KEY = 'test-giphy-key';
    giphyService._setFetch(() => Promise.resolve({ ok: false, status: 500, json: async () => ({}) }));
    giphyService._clearCache();
    try {
      const res = await request(app).get('/api/gifs/search?q=dog').set(auth(aliceToken));
      expect(res.status).toBe(502);
    } finally {
      delete process.env.GIPHY_API_KEY;
      giphyService._clearCache();
    }
  });

  it('accepts mediaN.giphy.com GIF message URLs, rejects evil hosts', async () => {
    const conv = await request(app).post('/api/conversations').set(auth(aliceToken))
      .send({ userId: bobId });
    expect([200, 201]).toContain(conv.status);
    const convId = conv.body.id;
    const ok = await request(app).post(`/api/conversations/${convId}/messages`)
      .set(auth(aliceToken))
      .send({ kind: 'gif', media_url: 'https://media3.giphy.com/media/abc123/giphy.gif' });
    expect(ok.status).toBe(201);
    expect(ok.body.kind).toBe('gif');
    const evil = await request(app).post(`/api/conversations/${convId}/messages`)
      .set(auth(aliceToken))
      .send({ kind: 'gif', media_url: 'https://media3.giphy.com.evil.example/x.gif' });
    expect(evil.status).toBe(400);
  });
});

// ================================================================ session security
describe('session security — profile links, CSRF, reuse, revoke, password change', () => {
  it('a copied profile link carries no session: clean client stays logged out', async () => {
    const profile = await request(app).get('/api/users/alice');
    expect(profile.status).toBe(200);
    expect(profile.body.username).toBe('alice');
    expect(profile.headers['set-cookie']).toBeFalsy();

    const me = await request(app).get('/api/users/me');
    expect(me.status).toBe(401);
    const refresh = await request(app).post('/api/auth/refresh').set(csrf);
    expect(refresh.status).toBe(401);

    // Even a real access token is refused when presented in a URL.
    const inUrl = await request(app).get(`/api/users/me?access_token=${aliceToken}`);
    expect(inUrl.status).toBe(400);
    expect(inUrl.body.error.code).toBe('TOKEN_IN_URL_FORBIDDEN');
    const inUrlWithHeader = await request(app)
      .get(`/api/users/me?refresh_token=whatever`)
      .set(auth(aliceToken));
    expect(inUrlWithHeader.status).toBe(400);
  });

  it('cookie refresh requires CSRF header and same-site Origin', async () => {
    const u = await register('csrfuser', 'csrf@test.local', 'Csrf1234!');
    const noHeader = await request(app).post('/api/auth/refresh').set('Cookie', u.cookie);
    expect(noHeader.status).toBe(403);
    expect(noHeader.body.error.code).toBe('CSRF_BLOCKED');

    const evilOrigin = await refreshWith(u.cookie, { Origin: 'https://evil.example' });
    expect(evilOrigin.status).toBe(403);
    expect(evilOrigin.body.error.code).toBe('CSRF_BLOCKED');

    // Neither blocked attempt consumed/rotated the token.
    const ok = await refreshWith(u.cookie, { Origin: 'http://localhost:5173' });
    expect(ok.status).toBe(200);
    expect(ok.body.accessToken).toBeTruthy();
  });

  it('revoking another session kills its access and refresh tokens immediately', async () => {
    const first = await register('revokeuser', 'revoke@test.local', 'Revoke123!');
    const secondLogin = await login('revoke@test.local', 'Revoke123!');
    expect(secondLogin.status).toBe(200);
    const secondCookie = refreshCookieFrom(secondLogin);

    const list = await request(app).get('/api/auth/sessions').set(auth(first.token));
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(2);
    expect(list.body.items.filter((s) => s.current)).toHaveLength(1);
    const other = list.body.items.find((s) => !s.current);
    expect(other).toBeTruthy();

    const del = await request(app)
      .delete(`/api/auth/sessions/${other.id}`)
      .set(auth(first.token));
    expect(del.status).toBe(200);
    expect((await request(app).get('/api/users/me').set(auth(secondLogin.body.accessToken))).status).toBe(401);
    expect((await refreshWith(secondCookie)).status).toBe(401);
    expect((await request(app).get('/api/users/me').set(auth(first.token))).status).toBe(200);

    // Logout-others keeps the current family and kills a fresh login.
    const thirdLogin = await login('revoke@test.local', 'Revoke123!');
    const thirdCookie = refreshCookieFrom(thirdLogin);
    const outOthers = await request(app).post('/api/auth/logout-others').set(auth(first.token));
    expect(outOthers.status).toBe(200);
    expect(outOthers.body.revoked).toBeGreaterThanOrEqual(1);
    expect((await request(app).get('/api/users/me').set(auth(thirdLogin.body.accessToken))).status).toBe(401);
    expect((await refreshWith(thirdCookie)).status).toBe(401);
    expect((await request(app).get('/api/users/me').set(auth(first.token))).status).toBe(200);
  });

  it('change password revokes other sessions and issues a fresh current session', async () => {
    const first = await register('changepw', 'changepw@test.local', 'Change123!');
    const otherLogin = await login('changepw@test.local', 'Change123!');
    const otherCookie = refreshCookieFrom(otherLogin);

    const wrong = await request(app)
      .post('/api/auth/change-password')
      .set(auth(first.token))
      .send({ currentPassword: 'wrong-password', newPassword: 'Changed123!' });
    expect(wrong.status).toBe(401);

    const changed = await request(app)
      .post('/api/auth/change-password')
      .set(auth(first.token))
      .send({ currentPassword: 'Change123!', newPassword: 'Changed123!' });
    expect(changed.status).toBe(200);
    expect(changed.body.accessToken).toBeTruthy();
    const freshCookie = refreshCookieFrom(changed);
    expect(freshCookie).toBeTruthy();

    // Old current token, other browser token, and both old cookies are dead.
    expect((await request(app).get('/api/users/me').set(auth(first.token))).status).toBe(401);
    expect((await request(app).get('/api/users/me').set(auth(otherLogin.body.accessToken))).status).toBe(401);
    expect((await refreshWith(first.cookie)).status).toBe(401);
    expect((await refreshWith(otherCookie)).status).toBe(401);

    // Fresh current session works; old password fails, new password works.
    expect((await request(app).get('/api/users/me').set(auth(changed.body.accessToken))).status).toBe(200);
    expect((await login('changepw@test.local', 'Change123!')).status).toBe(401);
    expect((await login('changepw@test.local', 'Changed123!')).status).toBe(200);
  });

  it('profile website only accepts http(s) URLs', async () => {
    const u = await register('websiteuser', 'website@test.local', 'Website123!');
    const bad = await request(app)
      .patch('/api/users/me')
      .set(auth(u.token))
      .send({ website: 'javascript:alert(1)' });
    expect(bad.status).toBe(400);
    const good = await request(app)
      .patch('/api/users/me')
      .set(auth(u.token))
      .send({ website: 'https://example.com/profile' });
    expect(good.status).toBe(200);
    expect(good.body.website).toBe('https://example.com/profile');
  });

  it('security headers are present; authenticated API is no-store, public health may cache briefly', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.headers['x-powered-by']).toBeFalsy();
    expect(res.headers['cache-control']).toContain('public');
    const priv = await request(app).get('/api/users/me');
    expect(priv.headers['cache-control']).toContain('no-store');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['content-security-policy']).toContain("object-src 'none'");
  });

  it('production refresh cookie uses __Host- prefix with Secure/HttpOnly/SameSite/Path=/', async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const res = await login('alice@test.local', 'Alice123!');
      expect(res.status).toBe(200);
      const cookie = (res.headers['set-cookie'] || []).find((c) => c.startsWith('__Host-refresh_token='));
      expect(cookie).toBeTruthy();
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('Secure');
      expect(cookie).toContain('SameSite=Lax');
      expect(cookie).toContain('Path=/');
      expect(cookie).not.toContain('Domain=');
    } finally {
      process.env.NODE_ENV = previous;
    }
  });
});

// ============================================================ reports + admin profile actions
describe('reports — facebook-style flow, grouping, auto-hide, outcomes', () => {
  let admin; let author; let reporter; let reporter2; let post;

  beforeAll(async () => {
    admin = await register('reportadmin', 'reportadmin@test.local', 'Report123!');
    await db.user.update({ where: { id: admin.id }, data: { role: 'super_admin' } });
    author = await register('reportauthor', 'reportauthor@test.local', 'Report123!');
    reporter = await register('reporter1', 'reporter1@test.local', 'Report123!');
    reporter2 = await register('reporter2', 'reporter2@test.local', 'Report123!');
    post = await createTextPost(author.token, 'reported post caption');
  });

  it('admin grant/revoke/trial/role from profile endpoints; non-admin 403', async () => {
    expect((await request(app).post(`/api/verification/admin/users/${author.id}/grant`).set(auth(reporter.token))).status).toBe(403);
    expect((await request(app).post(`/api/admin/users/${author.id}/activate-trial`).set(auth(reporter.token))).status).toBe(403);
    expect((await request(app).post(`/api/admin/users/${author.id}/role`).set(auth(reporter.token)).send({ role: 'admin' })).status).toBe(403);

    const trial = await request(app).post(`/api/admin/users/${author.id}/activate-trial`).set(auth(admin.token));
    expect(trial.status).toBe(200);
    expect(trial.body.is_verified).toBe(true);

    const grant = await request(app).post(`/api/verification/admin/users/${author.id}/grant`).set(auth(admin.token));
    expect(grant.status).toBe(200);
    expect(grant.body.is_verified).toBe(true);
    const revoke = await request(app).post(`/api/verification/admin/users/${author.id}/revoke`).set(auth(admin.token));
    expect(revoke.status).toBe(200);
    expect(revoke.body.is_verified).toBe(false);

    const role = await request(app).post(`/api/admin/users/${reporter2.id}/role`).set(auth(admin.token)).send({ role: 'moderator' });
    expect(role.status).toBe(200);
    expect(role.body.role).toBe('moderator');
    await request(app).post(`/api/admin/users/${reporter2.id}/role`).set(auth(admin.token)).send({ role: 'user' });
  });

  it('report create + dedupe + self-report blocked + admin notified', async () => {
    const first = await request(app).post('/api/reports').set(auth(reporter.token))
      .send({ target_type: 'post', target_id: post.id, category: 'spam', details: 'looks like spam' });
    expect(first.status).toBe(201);
    const dup = await request(app).post('/api/reports').set(auth(reporter.token))
      .send({ target_type: 'post', target_id: post.id, category: 'scam' });
    expect(dup.status).toBe(200);
    expect(dup.body.duplicate).toBe(true);
    expect(dup.body.id).toBe(first.body.id);

    const self = await request(app).post('/api/reports').set(auth(author.token))
      .send({ target_type: 'post', target_id: post.id, category: 'spam' });
    expect(self.status).toBe(400);

    const adminNotifs = await db.notification.count({
      where: { user_id: admin.id, type: 'report_new' },
    });
    expect(adminNotifs).toBeGreaterThan(0);
    // Reporter identity never goes to the author.
    const authorNotifs = await db.notification.count({
      where: { user_id: author.id, type: 'report_new' },
    });
    expect(authorNotifs).toBe(0);
  });

  it('grouped queue shows target once with reporter count; dismiss notifies reporters', async () => {
    await request(app).post('/api/reports').set(auth(reporter2.token))
      .send({ target_type: 'post', target_id: post.id, category: 'harassment' });
    const queue = await request(app).get('/api/admin/reports/grouped?status=open&type=post').set(auth(admin.token));
    expect(queue.status).toBe(200);
    const group = queue.body.items.find((g) => g.target_id === post.id);
    expect(group).toBeTruthy();
    expect(group.report_count).toBe(2);
    expect(group.reporter_count).toBe(2);
    expect(group.preview.title).toContain('reported post');
    expect(group.owner.id).toBe(author.id);

    const act = await request(app).post('/api/admin/reports/action').set(auth(admin.token))
      .send({ target_type: 'post', target_id: post.id, action: 'dismiss' });
    expect(act.status).toBe(200);
    expect(act.body.reports_resolved).toBe(2);
    for (const r of [reporter, reporter2]) {
      const outcome = await db.notification.count({
        where: { user_id: r.id, type: 'report_outcome' },
      });
      expect(outcome).toBeGreaterThan(0);
    }
    const openLeft = await db.report.count({
      where: { target_type: 'post', target_id: post.id, status: 'open' },
    });
    expect(openLeft).toBe(0);
  });

  it('auto-hide at threshold hides content pending review; remove + restore work', async () => {
    const put = await request(app).put('/api/admin/reports/settings').set(auth(admin.token))
      .send({ auto_hide_threshold: 2 });
    expect(put.status).toBe(200);
    const p2 = await createTextPost(author.token, 'auto hide me');
    await request(app).post('/api/reports').set(auth(reporter.token))
      .send({ target_type: 'post', target_id: p2.id, category: 'violence' });
    let row = await db.post.findUnique({ where: { id: p2.id } });
    expect(row.moderation_hidden).toBe(false); // never on a single report
    await request(app).post('/api/reports').set(auth(reporter2.token))
      .send({ target_type: 'post', target_id: p2.id, category: 'violence' });
    row = await db.post.findUnique({ where: { id: p2.id } });
    expect(row.moderation_hidden).toBe(true);
    // Hidden from other viewers, visible to author.
    expect((await request(app).get(`/api/posts/${p2.id}`).set(auth(reporter.token))).status).not.toBe(200);
    expect((await request(app).get(`/api/posts/${p2.id}`).set(auth(author.token))).status).toBe(200);

    const restore = await request(app).post('/api/admin/reports/action').set(auth(admin.token))
      .send({ target_type: 'post', target_id: p2.id, action: 'restore_content' });
    expect(restore.status).toBe(200);
    row = await db.post.findUnique({ where: { id: p2.id } });
    expect(row.moderation_hidden).toBe(false);
    await request(app).put('/api/admin/reports/settings').set(auth(admin.token))
      .send({ auto_hide_threshold: 5 });
  });

  it('report account + comment targets work via unified endpoint', async () => {
    const acc = await request(app).post('/api/reports').set(auth(reporter.token))
      .send({ target_type: 'user', target_id: author.id, category: 'impersonation' });
    expect(acc.status).toBe(201);
    const commentRes = await request(app).post(`/api/posts/${post.id}/comments`)
      .set(auth(author.token)).send({ body: 'reported comment' });
    expect(commentRes.status).toBe(201);
    const crep = await request(app).post('/api/reports').set(auth(reporter.token))
      .send({ target_type: 'comment', target_id: commentRes.body.id, category: 'harassment' });
    expect(crep.status).toBe(201);
    // Video/reel target (regression: legacy CHECK constraint rejected 'video').
    const reel = await db.post.create({
      data: { user_id: author.id, caption: 'reported reel', media_type: 'video' },
    });
    const vrep = await request(app).post('/api/reports').set(auth(reporter.token))
      .send({ target_type: 'video', target_id: reel.id, category: 'nudity' });
    expect(vrep.status).toBe(201);
    const mine = await request(app).get('/api/reports/mine').set(auth(reporter.token));
    expect(mine.status).toBe(200);
    expect(mine.body.items.length).toBeGreaterThan(0);
  });
});

describe('admin dashboard — overview KPIs, deleted filter, readable logs', () => {
  let admin; let ghost; let plain;
  beforeAll(async () => {
    admin = await register('dashadmin', 'dashadmin@test.local', 'Dash123!');
    await db.user.update({ where: { id: admin.id }, data: { role: 'super_admin' } });
    ghost = await register('dashghost', 'dashghost@test.local', 'Dash123!');
    plain = await register('dashplain', 'dashplain@test.local', 'Dash123!');
    await db.user.update({ where: { id: ghost.id }, data: { deleted_at: new Date() } });
  });

  it('overview returns numeric KPIs, 30-day series, queues, health', async () => {
    const res = await request(app).get('/api/admin/overview').set(auth(admin.token));
    expect(res.status).toBe(200);
    for (const k of ['users_total', 'new_users_today', 'new_users_week', 'posts', 'comments',
      'likes', 'reports_open', 'verification_pending', 'trials_active']) {
      expect(typeof res.body.kpis[k]).toBe('number');
    }
    expect(res.body.series).toHaveLength(30);
    expect(res.body.series[29]).toHaveProperty('signups');
    expect(res.body.health.db).toBe('ok');
    expect(Array.isArray(res.body.recent_activity)).toBe(true);
    const denied = await request(app).get('/api/admin/overview').set(auth(plain.token));
    expect(denied.status).toBe(403);
  });

  it('users list hides deleted by default, include_deleted shows them', async () => {
    const def = await request(app).get('/api/admin/users?limit=100').set(auth(admin.token));
    expect(def.body.items.some((u) => u.id === ghost.id)).toBe(false);
    const inc = await request(app).get('/api/admin/users?limit=100&include_deleted=1').set(auth(admin.token));
    expect(inc.body.items.some((u) => u.id === ghost.id)).toBe(true);
  });

  it('audit logs are enriched with actor/target and parsed details', async () => {
    await request(app).post(`/api/admin/users/${plain.id}/activate-trial`).set(auth(admin.token));
    const res = await request(app).get('/api/admin/audit-logs').set(auth(admin.token));
    expect(res.status).toBe(200);
    const row = res.body.items.find((l) => l.action === 'admin.user.activate_trial');
    expect(row).toBeTruthy();
    expect(row.actor.username).toBe('dashadmin');
    expect(row.target.username).toBe('dashplain');
    expect(typeof row.details).toBe('object');
  });

  it('overview returns deltas, category breakdown, verification funnel, top content', async () => {
    const res = await request(app).get('/api/admin/overview').set(auth(admin.token));
    expect(res.status).toBe(200);
    for (const k of ['users', 'posts', 'comments', 'likes']) {
      expect(typeof res.body.deltas[k].current).toBe('number');
      expect(typeof res.body.deltas[k].previous).toBe('number');
      expect(typeof res.body.deltas[k].pct).toBe('number');
    }
    expect(res.body.series[29]).toHaveProperty('comments');
    expect(res.body.series[29]).toHaveProperty('likes');
    expect(Array.isArray(res.body.reports_by_category)).toBe(true);
    for (const k of ['pending', 'approved', 'rejected', 'trials_active', 'trials_total', 'verified_total']) {
      expect(typeof res.body.verification[k]).toBe('number');
    }
    expect(Array.isArray(res.body.top_content)).toBe(true);
    for (const post of res.body.top_content) {
      expect(typeof post.likes).toBe('number');
      expect(typeof post.comments).toBe('number');
    }
  });

  it('system notifications carry platform identity, never Unknown', async () => {
    // report_outcome + report_new are created with actor_id null.
    await db.notification.create({
      data: {
        user_id: plain.id, actor_id: null, type: 'report_outcome',
        entity_type: 'report', entity_id: 1,
        body: 'راجعنا بلاغك · We reviewed your report', is_read: false,
      },
    });
    await db.notification.create({
      data: {
        user_id: admin.id, actor_id: null, type: 'report_new',
        entity_type: 'report', entity_id: 1,
        body: 'بلاغ جديد · New report', is_read: false,
      },
    });
    // Deleted actor -> "Deleted user", not the anonymised username.
    await db.notification.create({
      data: {
        user_id: plain.id, actor_id: ghost.id, type: 'like',
        entity_type: 'post', entity_id: 1, body: 'liked your post', is_read: false,
      },
    });
    const mine = await request(app).get('/api/notifications?limit=50').set(auth(plain.token));
    expect(mine.status).toBe(200);
    const outcome = mine.body.items.find((n) => n.type === 'report_outcome');
    expect(outcome.actor).toBeTruthy();
    expect(outcome.actor.is_system).toBe(true);
    expect(outcome.actor.display_name).toBe('Social');
    const deleted = mine.body.items.find((n) => n.type === 'like' && n.actor_id === ghost.id);
    expect(deleted.actor.is_deleted).toBe(true);
    expect(deleted.actor.display_name).toBe('Deleted user');
    for (const n of mine.body.items) {
      expect(n.actor).toBeTruthy();
      expect(n.actor.display_name || n.actor.username).toBeTruthy();
      expect(n.actor.display_name).not.toBe('Unknown');
    }
    const adminNotifs = await request(app).get('/api/notifications?limit=50').set(auth(admin.token));
    const fresh = adminNotifs.body.items.find((n) => n.type === 'report_new');
    expect(fresh.actor.is_system).toBe(true);
    expect(fresh.actor.display_name).toContain('Social');
  });
});

// ================================================================ reels live counts
describe('reels — payload counts/state + live post:counts + user:follow events', () => {
  let server;
  let port;
  let reel;
  let viewer;
  const waitFor = (socket, event, timeoutMs = 8000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), timeoutMs);
      socket.once(event, (payload) => { clearTimeout(timer); resolve(payload); });
    });

  beforeAll(async () => {
    const { initSocket } = await import('../server/src/socket.js');
    server = http.createServer(app);
    initSocket(server);
    await new Promise((r) => server.listen(0, r));
    port = server.address().port;
    reel = await createVideoPost(aliceToken, 'reel live counts');
    viewer = await register('reelviewer', 'reelviewer@test.local', 'Reel1234!');
  }, 30000);

  afterAll(async () => {
    if (server) await new Promise((r) => server.close(r));
  });

  it('foryou payload carries flat counts + viewer like/save/follow state', async () => {
    await request(app).post(`/api/posts/${reel.id}/like`).set(auth(viewer.token));
    await request(app).post(`/api/posts/${reel.id}/save`).set(auth(viewer.token));
    const res = await request(app).get('/api/videos/foryou').set(auth(viewer.token));
    expect(res.status).toBe(200);
    const row = res.body.items.find((v) => v.id === reel.id);
    expect(row).toBeTruthy();
    expect(row.like_count).toBe(1);
    expect(row.comment_count).toBe(0);
    expect(row.share_count).toBe(0);
    expect(row.save_count).toBe(1);
    expect(row.is_liked).toBe(true);
    expect(row.is_saved).toBe(true);
    expect(row.is_following).toBe(false);
  });

  it('like/comment/share/save broadcast post:counts to the post room; follow broadcasts user:follow', async () => {
    const url = `http://127.0.0.1:${port}`;
    const sViewer = ioClient(url, { auth: { token: viewer.token }, transports: ['websocket'] });
    await waitFor(sViewer, 'connect');
    sViewer.emit('post:join', { postId: reel.id });
    await new Promise((r) => setTimeout(r, 300));

    // Bob likes -> viewer sees like_count 2 live.
    let p = waitFor(sViewer, 'post:counts');
    await request(app).post(`/api/posts/${reel.id}/like`).set(auth(bobToken));
    let ev = await p;
    expect(ev.postId).toBe(reel.id);
    expect(ev.like_count).toBe(2);
    expect(ev.kind).toBe('like');

    // Bob comments -> comment_count 1.
    p = waitFor(sViewer, 'post:counts');
    const c = await request(app).post(`/api/posts/${reel.id}/comments`).set(auth(bobToken)).send({ body: 'nice reel' });
    expect(c.status).toBe(201);
    ev = await p;
    expect(ev.comment_count).toBe(1);

    // Bob shares -> share_count 1.
    p = waitFor(sViewer, 'post:counts');
    await request(app).post(`/api/posts/${reel.id}/share`).set(auth(bobToken));
    ev = await p;
    expect(ev.share_count).toBe(1);

    // Bob saves -> save_count 2 (viewer + bob).
    p = waitFor(sViewer, 'post:counts');
    await request(app).post(`/api/posts/${reel.id}/save`).set(auth(bobToken));
    ev = await p;
    expect(ev.save_count).toBe(2);

    // Viewer follows alice -> user:follow to viewer's own room.
    p = waitFor(sViewer, 'user:follow');
    await request(app).post(`/api/users/${aliceId}/follow`).set(auth(viewer.token));
    ev = await p;
    expect(ev.followingId).toBe(aliceId);
    expect(ev.status).toBe('following');

    sViewer.disconnect();
  }, 30000);
});

// ================================================================ sounds + studio
describe('sounds — original registration, reuse, sound page, studio edit_meta', () => {
  let creator; let reuser; let reel; let soundId;

  beforeAll(async () => {
    creator = await register('soundcreator', 'soundcreator@test.local', 'Sound123!');
    reuser = await register('soundreuser', 'soundreuser@test.local', 'Sound123!');
  });

  it('publishing a reel registers its original sound with identity', async () => {
    reel = await createVideoPost(creator.token, 'my original reel #soundtest');
    expect(reel.sound).toBeTruthy();
    expect(reel.sound.title).toContain('@soundcreator');
    expect(reel.sound.creator.username).toBe('soundcreator');
    expect(reel.sound.is_original_for_post).toBe(true);
    expect(reel.sound.usage_count).toBe(1);
    expect(reel.sound_id).toBe(reel.sound.id);
    soundId = reel.sound.id;
  });

  it('sound page returns identity + reels using it; trending + search find it', async () => {
    const page = await request(app).get(`/api/sounds/${soundId}`).set(auth(reuser.token));
    expect(page.status).toBe(200);
    expect(page.body.sound.id).toBe(soundId);
    expect(page.body.sound.usage_count).toBe(1);
    expect(page.body.reels.items.map((r) => r.id)).toContain(reel.id);

    const trending = await request(app).get('/api/sounds/trending').set(auth(reuser.token));
    expect(trending.status).toBe(200);
    expect(trending.body.items.some((s) => s.id === soundId)).toBe(true);

    const search = await request(app).get('/api/sounds/search?q=soundcreator').set(auth(reuser.token));
    expect(search.status).toBe(200);
    expect(search.body.items.some((s) => s.id === soundId)).toBe(true);

    const missing = await request(app).get('/api/sounds/999999').set(auth(reuser.token));
    expect(missing.status).toBe(404);
  });

  it('sound page reels + single post carry viewer like/save/follow state (heart stays red on re-enter)', async () => {
    await request(app).post(`/api/posts/${reel.id}/like`).set(auth(reuser.token));
    await request(app).post(`/api/posts/${reel.id}/save`).set(auth(reuser.token));
    await request(app).post(`/api/users/${creator.id}/follow`).set(auth(reuser.token));

    const page = await request(app).get(`/api/sounds/${soundId}`).set(auth(reuser.token));
    const row = page.body.reels.items.find((r) => r.id === reel.id);
    expect(row.is_liked).toBe(true);
    expect(row.liked).toBe(true);
    expect(row.is_saved).toBe(true);
    expect(row.is_following).toBe(true);
    expect(row.like_count).toBeGreaterThanOrEqual(1);
    expect(typeof row.share_count).toBe('number');
    expect(typeof row.save_count).toBe('number');

    const single = await request(app).get(`/api/posts/${reel.id}`).set(auth(reuser.token));
    expect(single.body.is_liked).toBe(true);
    expect(single.body.is_saved).toBe(true);
    expect(single.body.is_following).toBe(true);

    const followingFeed = await request(app).get('/api/videos/following?limit=50').set(auth(reuser.token));
    const frow = followingFeed.body.items.find((r) => r.id === reel.id);
    expect(frow.is_liked).toBe(true);
    expect(frow.is_saved).toBe(true);
    expect(frow.is_following).toBe(true);
  });

  it('reusing a sound links the new reel, bumps usage, keeps edit_meta', async () => {
    const editMeta = JSON.stringify({
      trim_start: 1, trim_end: 8, speed: 1.5, filter: 'vivid',
      overlays: [{ type: 'text', text: 'hello', x: 50, y: 20, size: 32, color: '#ff0000' }],
      sound_volume: 0.8, original_volume: 0.2, cover_time: 2,
    });
    const res = await request(app)
      .post('/api/posts')
      .set(auth(reuser.token))
      .field('caption', 'reusing the sound')
      .field('sound_id', String(soundId))
      .field('edit_meta', editMeta)
      .field('allow_comments', 'false')
      .attach('media', FAKE_MP4, { filename: 'reuse.mp4', contentType: 'video/mp4' });
    expect(res.status).toBe(201);
    expect(res.body.sound.id).toBe(soundId);
    expect(res.body.sound.is_original_for_post).toBe(false);
    expect(res.body.sound.creator.username).toBe('soundcreator');
    expect(res.body.edit_meta.filter).toBe('vivid');
    expect(res.body.edit_meta.overlays[0].text).toBe('hello');
    expect(res.body.allow_comments).toBe(false);

    const page = await request(app).get(`/api/sounds/${soundId}`).set(auth(creator.token));
    expect(page.body.sound.usage_count).toBe(2);
    expect(page.body.reels.total).toBe(2);

    // Comments off is enforced for non-authors.
    const blocked = await request(app)
      .post(`/api/posts/${res.body.id}/comments`)
      .set(auth(creator.token))
      .send({ body: 'should be blocked' });
    expect(blocked.status).toBe(403);
  });

  it('unknown sound_id is rejected; reels feed carries sound identity', async () => {
    const bad = await request(app)
      .post('/api/posts')
      .set(auth(reuser.token))
      .field('caption', 'bad sound')
      .field('sound_id', '999999')
      .attach('media', FAKE_MP4, { filename: 'bad.mp4', contentType: 'video/mp4' });
    expect(bad.status).toBe(400);

    const feed = await request(app).get('/api/videos/foryou?limit=50').set(auth(reuser.token));
    expect(feed.status).toBe(200);
    const mine = feed.body.items.find((p) => p.id === reel.id);
    expect(mine.sound.id).toBe(soundId);
  });
});

// ================================================================ studio v2 + algorithm + audience
describe('studio v2, recommendation algorithm, trending sounds, audience insights', () => {
  let admin; let creator; let viewer; let optedOut;
  let fitnessReel; let comedyReel; let generatedSound;

  beforeAll(async () => {
    admin = await register('algoadmin', 'algoadmin@test.local', 'Algo1234!');
    creator = await register('algocreator', 'algocreator@test.local', 'Algo1234!');
    viewer = await register('algoviewer', 'algoviewer@test.local', 'Algo1234!');
    optedOut = await register('algooptout', 'algooptout@test.local', 'Algo1234!');
    await db.user.update({ where: { id: admin.id }, data: { role: 'super_admin' } });
    fitnessReel = await createVideoPost(creator.token, 'gym workout fitness تمرين جيم #fitness');
    comedyReel = await createVideoPost(creator.token, 'funny comedy meme ضحك كوميديا #comedy');
  });

  it('watch events are ingested in batches and personalize For You order + reasons', async () => {
    const watch = await request(app)
      .post('/api/videos/watch-events')
      .set(auth(viewer.token))
      .send({
        session_id: 'test-session-1',
        events: [
          { post_id: fitnessReel.id, watch_seconds: 28, duration_seconds: 20, replay_count: 2, completed: true },
          { post_id: comedyReel.id, watch_seconds: 0.7, duration_seconds: 20, skipped: true },
        ],
      });
    expect(watch.status).toBe(200);
    expect(watch.body.recorded).toBe(2);
    expect(await db.reelWatchEvent.count({ where: { user_id: viewer.id } })).toBe(2);

    await request(app).post(`/api/posts/${fitnessReel.id}/like`).set(auth(viewer.token));
    await request(app).post(`/api/posts/${fitnessReel.id}/save`).set(auth(viewer.token));
    await request(app).get('/api/search?q=gym%20workout').set(auth(viewer.token));

    const feed = await request(app)
      .get('/api/videos/foryou?limit=50&session_id=test-session-2')
      .set(auth(viewer.token));
    expect(feed.status).toBe(200);
    const ids = feed.body.items.map((p) => p.id);
    expect(ids.indexOf(fitnessReel.id)).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf(fitnessReel.id)).toBeLessThan(ids.indexOf(comedyReel.id));
    const fitness = feed.body.items.find((p) => p.id === fitnessReel.id);
    expect(fitness.recommendation_reasons.length).toBeGreaterThan(0);
    expect(fitness.score).toBeGreaterThan(
      feed.body.items.find((p) => p.id === comedyReel.id).score,
    );
  });

  it('trending sounds include generated royalty-free loops, velocity, rising and favorites', async () => {
    const trending = await request(app)
      .get('/api/sounds/trending?source_type=generated')
      .set(auth(viewer.token));
    expect(trending.status).toBe(200);
    expect(trending.body.items.length).toBeGreaterThanOrEqual(8);
    generatedSound = trending.body.items[0];
    expect(generatedSound.is_generated).toBe(true);
    expect(generatedSound.audio_url).toMatch(/^generated:\/\//);
    expect(generatedSound.license).toContain('royalty-free');
    expect(generatedSound.rank).toBe(1);

    for (let i = 0; i < 3; i += 1) {
      const res = await request(app)
        .post('/api/posts')
        .set(auth(creator.token))
        .field('caption', `generated loop use ${i}`)
        .field('sound_id', String(generatedSound.id))
        .attach('media', FAKE_MP4, { filename: `loop-${i}.mp4`, contentType: 'video/mp4' });
      expect(res.status).toBe(201);
    }
    const fav = await request(app)
      .post(`/api/sounds/${generatedSound.id}/favorite`)
      .set(auth(viewer.token));
    expect(fav.status).toBe(200);
    expect(fav.body.favorited).toBe(true);

    const favorites = await request(app).get('/api/sounds/favorites').set(auth(viewer.token));
    expect(favorites.body.items.some((s) => s.id === generatedSound.id && s.is_favorited)).toBe(true);

    const page = await request(app).get(`/api/sounds/${generatedSound.id}`).set(auth(viewer.token));
    expect(page.body.sound.usage_count).toBe(3);
    expect(page.body.sound.recent_uses_7d).toBe(3);
    expect(page.body.sound.rising).toBe(true);
    expect(page.body.sound.next_milestone).toBe(10);
  });

  it('studio publishes multi-clip timeline + voiceover + rich edit_meta as a reel', async () => {
    const editMeta = JSON.stringify({
      version: 2,
      clips: [
        { media_index: 0, trim_start: 0, trim_end: 4, speed: 1, transition: 'none', filter: 'vivid' },
        { media_index: 1, trim_start: 1, trim_end: 6, speed: 1.5, transition: 'zoom', filter: 'golden' },
      ],
      overlays: [{
        type: 'text', text: 'Timeline!', x: 50, y: 25, size: 40, color: '#ffffff',
        background: '#000000', font: 'rounded', animation: 'typewriter', start: 0, end: 5,
      }],
      drawing: [{ color: '#ff2d55', width: 6, points: [{ x: 10, y: 10 }, { x: 40, y: 30 }] }],
      effect: 'sparkle', beauty: 0.6, zoom: 1.2,
      speed_ramp: { from: 0.5, to: 1.5 },
      voice_effect: 'deep', cover_text: 'Watch this',
      sound_volume: 0.7, original_volume: 0.1, voiceover_volume: 1,
    });
    const res = await request(app)
      .post('/api/posts')
      .set(auth(creator.token))
      .field('caption', 'multi clip studio reel #fitness')
      .field('sound_id', String(generatedSound.id))
      .field('edit_meta', editMeta)
      .attach('media', FAKE_MP4, { filename: 'clip-a.mp4', contentType: 'video/mp4' })
      .attach('media', FAKE_MP4, { filename: 'clip-b.mp4', contentType: 'video/mp4' })
      .attach('voiceover', Buffer.from('fake-audio'), { filename: 'voice.webm', contentType: 'audio/webm' });
    expect(res.status).toBe(201);
    expect(res.body.media_type).toBe('video');
    expect(res.body.media).toHaveLength(3);
    expect(res.body.edit_meta.clips).toHaveLength(2);
    expect(res.body.edit_meta.clips[1].transition).toBe('zoom');
    expect(res.body.edit_meta.overlays[0].animation).toBe('typewriter');
    expect(res.body.edit_meta.drawing[0].points).toHaveLength(2);
    expect(res.body.edit_meta.effect).toBe('sparkle');
    expect(res.body.edit_meta.voiceover_url).toBeTruthy();
    expect(res.body.sound.id).toBe(generatedSound.id);
  });

  it('admin audience insights score interests, build segments, export minimal CSV and audit', async () => {
    const forbidden = await request(app).get('/api/admin/audience').set(auth(viewer.token));
    expect(forbidden.status).toBe(403);
    const forbiddenInsights = await request(app)
      .get(`/api/admin/users/${viewer.id}/insights`)
      .set(auth(viewer.token));
    expect(forbiddenInsights.status).toBe(403);

    const insights = await request(app)
      .get(`/api/admin/users/${viewer.id}/insights`)
      .set(auth(admin.token));
    expect(insights.status).toBe(200);
    expect(insights.body.opted_out).toBe(false);
    expect(insights.body.interests[0].key).toBe('fitness');
    expect(insights.body.interests[0].score).toBeGreaterThan(0);
    expect(insights.body.engagement.watch_events).toBeGreaterThanOrEqual(2);
    expect(insights.body.content_types.reels).toBeGreaterThan(0);

    const audience = await request(app)
      .get('/api/admin/audience?interest=fitness&min_score=1')
      .set(auth(admin.token));
    expect(audience.status).toBe(200);
    expect(audience.body.users.some((u) => u.user.id === viewer.id)).toBe(true);
    expect(audience.body.segments.some((s) => s.key === 'fitness' && s.size >= 1)).toBe(true);

    const exported = await request(app)
      .get('/api/admin/audience/export?interest=fitness&min_score=1')
      .set(auth(admin.token));
    expect(exported.status).toBe(200);
    expect(exported.headers['content-type']).toContain('text/csv');
    expect(exported.text).toContain('algoviewer');
    expect(exported.text).not.toContain('algoviewer@test.local');
    expect(exported.text.toLowerCase()).not.toContain('password');

    const audits = await db.auditLog.findMany({
      where: { user_id: admin.id, action: { in: ['admin.audience.view', 'admin.user_insights.view', 'admin.audience.export'] } },
    });
    expect(audits.length).toBeGreaterThanOrEqual(3);
  });

  it('opted-out users are excluded from segments/export; reset clears interest signals', async () => {
    await request(app)
      .post('/api/videos/watch-events')
      .set(auth(optedOut.token))
      .send({
        session_id: 'optout-session',
        events: [{ post_id: fitnessReel.id, watch_seconds: 30, duration_seconds: 20, completed: true }],
      });
    const settings = await request(app)
      .patch('/api/users/me/settings')
      .set(auth(optedOut.token))
      .send({ personalized_ads: false });
    expect(settings.status).toBe(200);
    expect(settings.body.personalized_ads).toBe(false);

    const insights = await request(app)
      .get(`/api/admin/users/${optedOut.id}/insights`)
      .set(auth(admin.token));
    expect(insights.body.opted_out).toBe(true);
    expect(insights.body.interests).toEqual([]);

    const audience = await request(app)
      .get('/api/admin/audience?interest=fitness&min_score=1')
      .set(auth(admin.token));
    expect(audience.body.users.some((u) => u.user.id === optedOut.id)).toBe(false);

    const reset = await request(app)
      .post('/api/videos/interests/reset')
      .set(auth(viewer.token))
      .send({});
    expect(reset.status).toBe(200);
    const afterReset = await request(app)
      .get(`/api/admin/users/${viewer.id}/insights`)
      .set(auth(admin.token));
    expect(afterReset.body.interests).toEqual([]);
  });
});

// ================================================================ developer API (/api/v1)
describe('developer API platform', () => {
  let devUser; let apiKey; let appId; let readOnlyKey;

  it('creates an app + key (shown once, hashed at rest)', async () => {
    devUser = await register('devagent', 'devagent@test.local', 'DevAgent123!');
    const res = await request(app)
      .post('/api/developer/apps')
      .set(auth(devUser.token))
      .send({ name: 'Test AI Agent', scopes: ['read_profile', 'read_feed', 'publish_posts', 'comments', 'admin_moderation'] });
    expect(res.status).toBe(201);
    expect(res.body.api_key).toMatch(/^sk_live_[0-9a-f]+\./);
    // Non-admin owner: admin scope dropped at creation.
    expect(res.body.scopes).not.toContain('admin_moderation');
    apiKey = res.body.api_key;
    appId = res.body.id;
    const row = await db.apiKey.findFirst({ where: { app_id: appId } });
    expect(row.key_hash).not.toContain(apiKey.split('.')[1]);
    expect(row.key_hash).toHaveLength(64);
    // Listing never returns the key again.
    const list = await request(app).get('/api/developer/apps').set(auth(devUser.token));
    expect(JSON.stringify(list.body)).not.toContain(apiKey);
  });

  it('authenticates with the API key: me + feed envelope + rate headers', async () => {
    const me = await request(app).get('/api/v1/me').set(auth(apiKey));
    expect(me.status).toBe(200);
    expect(me.body.data.username).toBe('devagent');
    expect(me.headers['x-ratelimit-limit']).toBeTruthy();
    expect(me.headers['x-ratelimit-remaining']).toBeTruthy();
    const feed = await request(app).get('/api/v1/feed?limit=5').set(auth(apiKey));
    expect(feed.status).toBe(200);
    expect(Array.isArray(feed.body.data)).toBe(true);
    expect(feed.body.paging).toBeTruthy();
    const noKey = await request(app).get('/api/v1/me');
    expect(noKey.status).toBe(401);
    expect(noKey.body.error.code).toBe('MISSING_API_KEY');
    const badKey = await request(app).get('/api/v1/me').set(auth('sk_live_deadbeef.nope'));
    expect(badKey.status).toBe(401);
  });

  it('publishes a post and comments via API', async () => {
    const post = await request(app)
      .post('/api/v1/posts').set(auth(apiKey))
      .send({ caption: 'Hello from an AI agent #api' });
    expect(post.status).toBe(201);
    expect(post.body.data.caption).toContain('AI agent');
    const comment = await request(app)
      .post(`/api/v1/posts/${post.body.data.id}/comments`).set(auth(apiKey))
      .send({ body: 'First comment via API' });
    expect(comment.status).toBe(201);
    const list = await request(app)
      .get(`/api/v1/posts/${post.body.data.id}/comments`).set(auth(apiKey));
    expect(list.body.data.some((c) => c.body === 'First comment via API')).toBe(true);
  });

  it('enforces scopes: read-only key cannot publish or use admin endpoints', async () => {
    const res = await request(app)
      .post('/api/developer/apps').set(auth(devUser.token))
      .send({ name: 'Read Only', scopes: ['read_profile', 'read_feed'] });
    expect(res.status).toBe(201);
    readOnlyKey = res.body.api_key;
    const denied = await request(app)
      .post('/api/v1/posts').set(auth(readOnlyKey)).send({ caption: 'should fail' });
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('INSUFFICIENT_SCOPE');
    expect(denied.body.error.required_scope).toBe('publish_posts');
    const adminDenied = await request(app).get('/api/v1/admin/overview').set(auth(apiKey));
    expect(adminDenied.status).toBe(403);
  });

  it('OAuth client_credentials token works and dies with the key', async () => {
    const tok = await request(app).post('/api/v1/oauth/token').send({
      grant_type: 'client_credentials',
      client_id: apiKey.split('.')[0],
      client_secret: apiKey,
    });
    expect(tok.status).toBe(200);
    expect(tok.body.access_token).toBeTruthy();
    expect(tok.body.expires_in).toBe(3600);
    const me = await request(app).get('/api/v1/me').set(auth(tok.body.access_token));
    expect(me.status).toBe(200);
    expect(me.body.data.username).toBe('devagent');
  });

  it('pagination cursor + field selection', async () => {
    for (let i = 0; i < 3; i++) {
      await request(app).post('/api/v1/posts').set(auth(apiKey)).send({ caption: `paging ${i}` });
    }
    const page1 = await request(app).get('/api/v1/feed?limit=2&fields=id,caption').set(auth(apiKey));
    expect(page1.status).toBe(200);
    expect(page1.body.data.length).toBeLessThanOrEqual(2);
    if (page1.body.data[0]) {
      expect(Object.keys(page1.body.data[0]).sort()).toEqual(['caption', 'id']);
    }
    if (page1.body.paging.cursors.after) {
      const page2 = await request(app)
        .get(`/api/v1/feed?limit=2&cursor=${encodeURIComponent(page1.body.paging.cursors.after)}`)
        .set(auth(apiKey));
      expect(page2.status).toBe(200);
      const ids1 = page1.body.data.map((p) => p.id);
      expect(page2.body.data.some((p) => ids1.includes(p.id))).toBe(false);
    }
  });

  it('webhook delivers signed payload on post.created', async () => {
    const http = await import('node:http');
    const crypto = await import('node:crypto');
    const received = [];
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        received.push({ headers: req.headers, raw });
        res.writeHead(200); res.end('ok');
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    try {
      const hook = await request(app)
        .post(`/api/developer/apps/${appId}/webhooks`).set(auth(devUser.token))
        .send({ url: `http://127.0.0.1:${port}/hook`, events: ['post.created'] });
      expect(hook.status).toBe(201);
      expect(hook.body.secret).toMatch(/^whsec_/);
      const post = await request(app)
        .post('/api/v1/posts').set(auth(apiKey)).send({ caption: 'webhook trigger' });
      expect(post.status).toBe(201);
      const deadline = Date.now() + 5000;
      while (received.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(received.length).toBeGreaterThanOrEqual(1);
      const { headers, raw } = received[0];
      expect(headers['x-social-event']).toBe('post.created');
      const expected = 'sha256=' + crypto.createHmac('sha256', hook.body.secret).update(raw).digest('hex');
      expect(headers['x-social-signature']).toBe(expected);
      expect(JSON.parse(raw).data.post_id).toBe(post.body.data.id);
    } finally {
      server.close();
    }
  });

  it('openapi spec is public and describes endpoints + scopes', async () => {
    const spec = await request(app).get('/api/v1/openapi.json');
    expect(spec.status).toBe(200);
    expect(spec.body.openapi).toBe('3.0.3');
    expect(spec.body.paths['/api/v1/posts'].post.description).toContain('publish_posts');
    expect(spec.body.paths['/api/v1/oauth/token']).toBeTruthy();
  });

  it('revoked key returns 401; usage is tracked', async () => {
    const usage = await request(app)
      .get(`/api/developer/apps/${appId}/usage`).set(auth(devUser.token));
    expect(usage.status).toBe(200);
    expect(usage.body.total_requests).toBeGreaterThan(0);
    const apps = await request(app).get('/api/developer/apps').set(auth(devUser.token));
    const keyId = apps.body.items.find((a) => a.id === appId).keys.find((k) => !k.revoked_at).id;
    const revoke = await request(app)
      .delete(`/api/developer/apps/${appId}/keys/${keyId}`).set(auth(devUser.token));
    expect(revoke.status).toBe(200);
    const after = await request(app).get('/api/v1/me').set(auth(apiKey));
    expect(after.status).toBe(401);
  });
});

// ================================================================ login approvals
describe('login approvals (trusted devices)', () => {
  const UA_A = 'Mozilla/5.0 (Linux; Android 14) Chrome/120.0 Mobile Safari/537.36';
  const UA_B = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/121.0';
  let owner;

  const loginAs = (email, password, ua, cookie) => {
    let r = request(app).post('/api/auth/login').set('User-Agent', ua);
    if (cookie) r = r.set('Cookie', cookie);
    return r.send({ email, password });
  };
  const deviceCookieFrom = (res) => {
    const c = (res.headers['set-cookie'] || []).find((x) => x.startsWith('device_token='));
    return c ? c.split(';')[0] : null;
  };

  it('first device is trusted; same device logs in normally', async () => {
    owner = await register('guardian', 'guardian@test.local', 'Guardian123!');
    const again = await loginAs('guardian@test.local', 'Guardian123!', UA_A);
    // UA differs from registration UA but IP+UA fingerprint was stored at
    // verify time under the test UA; a fresh UA with no cookie must pend.
    // (Registration device is trusted; this proves new-device detection.)
    expect([200, 202]).toContain(again.status);
    if (again.status === 202) {
      const list = await request(app).get('/api/auth/login-approvals').set(auth(owner.token));
      expect(list.body.items.length).toBe(1);
      await request(app).post(`/api/auth/login-approvals/${list.body.items[0].id}/approve`).set(auth(owner.token));
      const done = await request(app).post('/api/auth/login-approval/status')
        .set('User-Agent', UA_A).send({ pendingToken: again.body.pendingToken });
      expect(done.body.status).toBe('approved');
      expect(done.body.accessToken).toBeTruthy();
      owner.deviceCookie = deviceCookieFrom(done);
    }
    // Now UA_A + same IP is a trusted fingerprint: plain login works.
    const plain = await loginAs('guardian@test.local', 'Guardian123!', UA_A);
    expect(plain.status).toBe(200);
    expect(plain.body.accessToken).toBeTruthy();
    owner.deviceCookie = deviceCookieFrom(plain) || owner.deviceCookie;
    expect(owner.deviceCookie).toBeTruthy();
  });

  it('new device is held pending; approve from existing device completes it', async () => {
    const held = await loginAs('guardian@test.local', 'Guardian123!', UA_B);
    expect(held.status).toBe(202);
    expect(held.body.approvalRequired).toBe(true);
    expect(held.body.accessToken).toBeFalsy();
    expect(held.body.pendingToken).toBeTruthy();

    const waiting = await request(app).post('/api/auth/login-approval/status')
      .set('User-Agent', UA_B).send({ pendingToken: held.body.pendingToken });
    expect(waiting.body.status).toBe('pending');

    // Owner was notified.
    const notifs = await request(app).get('/api/notifications').set(auth(owner.token));
    const items = notifs.body.items || notifs.body;
    expect(items.some((n) => n.type === 'login_approval')).toBe(true);

    const list = await request(app).get('/api/auth/login-approvals').set(auth(owner.token));
    expect(list.body.items.length).toBe(1);
    expect(list.body.items[0].device_label).toContain('Firefox');
    const approve = await request(app)
      .post(`/api/auth/login-approvals/${list.body.items[0].id}/approve`).set(auth(owner.token));
    expect(approve.status).toBe(200);

    const done = await request(app).post('/api/auth/login-approval/status')
      .set('User-Agent', UA_B).send({ pendingToken: held.body.pendingToken });
    expect(done.body.status).toBe('approved');
    expect(done.body.accessToken).toBeTruthy();
    // Single-use: polling again cannot mint another session.
    const replay = await request(app).post('/api/auth/login-approval/status')
      .set('User-Agent', UA_B).send({ pendingToken: held.body.pendingToken });
    expect(replay.body.status).toBe('expired');
    expect(replay.body.accessToken).toBeFalsy();
    // Device B is trusted now.
    const plain = await loginAs('guardian@test.local', 'Guardian123!', UA_B);
    expect(plain.status).toBe(200);
  });

  it('deny blocks the login and is recorded in history + audit', async () => {
    const UA_C = 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Safari/17.0';
    const held = await loginAs('guardian@test.local', 'Guardian123!', UA_C);
    expect(held.status).toBe(202);
    const list = await request(app).get('/api/auth/login-approvals').set(auth(owner.token));
    const deny = await request(app)
      .post(`/api/auth/login-approvals/${list.body.items[0].id}/deny`).set(auth(owner.token));
    expect(deny.status).toBe(200);
    expect(deny.body.suggestPasswordChange).toBe(true);
    const status = await request(app).post('/api/auth/login-approval/status')
      .set('User-Agent', UA_C).send({ pendingToken: held.body.pendingToken });
    expect(status.body.status).toBe('denied');
    expect(status.body.accessToken).toBeFalsy();

    const history = await request(app).get('/api/auth/login-history').set(auth(owner.token));
    const outcomes = (history.body.items || []).map((h) => h.outcome);
    expect(outcomes).toContain('pending_approval');
    expect(outcomes).toContain('denied');
    expect(history.body.approvals.some((a) => a.status === 'denied')).toBe(true);
    const audit = await db.auditLog.findMany({ where: { user_id: owner.id } });
    const actions = audit.map((a) => a.action);
    expect(actions).toContain('auth.login_approval_requested');
    expect(actions).toContain('auth.login_approval_approved');
    expect(actions).toContain('auth.login_approval_denied');
  });

  it('email code fallback completes a pending login; wrong codes are capped', async () => {
    const UA_D = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/17.0';
    const { out: held, seen } = await withMailCapture(() =>
      loginAs('guardian@test.local', 'Guardian123!', UA_D));
    expect(held.status).toBe(202);
    const m = seen.join('\n').match(/(\d{6})\s*\n\s*The code is valid for 10 minutes/);
    expect(m).toBeTruthy();
    const wrong = await request(app).post('/api/auth/login-approval/email-code')
      .set('User-Agent', UA_D).send({ pendingToken: held.body.pendingToken, code: '000000' === m[1] ? '111111' : '000000' });
    expect(wrong.status).toBe(400);
    const done = await request(app).post('/api/auth/login-approval/email-code')
      .set('User-Agent', UA_D).send({ pendingToken: held.body.pendingToken, code: m[1] });
    expect(done.body.status).toBe('approved');
    expect(done.body.accessToken).toBeTruthy();
  });

  it('pending request expires after its window', async () => {
    const UA_E = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/120.0 Safari/537.36';
    const held = await loginAs('guardian@test.local', 'Guardian123!', UA_E);
    expect(held.status).toBe(202);
    await db.loginApproval.updateMany({
      where: { user_id: owner.id, status: 'pending' },
      data: { expires_at: new Date(Date.now() - 1000) },
    });
    const status = await request(app).post('/api/auth/login-approval/status')
      .set('User-Agent', UA_E).send({ pendingToken: held.body.pendingToken });
    expect(status.body.status).toBe('expired');
    const list = await request(app).get('/api/auth/login-approvals').set(auth(owner.token));
    expect(list.body.items.length).toBe(0);
  });

  it('trusted-device cookie is recognized even from a new place/UA', async () => {
    const res = await loginAs('guardian@test.local', 'Guardian123!', 'Totally/1.0 Different', owner.deviceCookie);
    expect(res.status).toBe(200);
    expect(res.body.accessToken).toBeTruthy();
  });

  it('trusted devices list + revoke; revoked device must be approved again', async () => {
    const list = await request(app).get('/api/auth/trusted-devices').set(auth(owner.token));
    expect(list.body.items.length).toBeGreaterThan(1);
    const firefox = list.body.items.find((d) => (d.label || '').includes('Firefox'));
    expect(firefox).toBeTruthy();
    const revoke = await request(app).delete(`/api/auth/trusted-devices/${firefox.id}`).set(auth(owner.token));
    expect(revoke.status).toBe(200);
    const held = await loginAs('guardian@test.local', 'Guardian123!', UA_B);
    expect(held.status).toBe(202);
    // Clean up the pending request.
    const pending = await request(app).get('/api/auth/login-approvals').set(auth(owner.token));
    await request(app).post(`/api/auth/login-approvals/${pending.body.items[0].id}/deny`).set(auth(owner.token));
  });

  it('toggle off lets new devices in; admins cannot turn it off', async () => {
    const off = await request(app).patch('/api/users/me/settings')
      .set(auth(owner.token)).send({ login_approval_enabled: false });
    expect(off.status).toBe(200);
    const plain = await loginAs('guardian@test.local', 'Guardian123!', 'NewDevice/2.0');
    expect(plain.status).toBe(200);
    const on = await request(app).patch('/api/users/me/settings')
      .set(auth(owner.token)).send({ login_approval_enabled: true });
    expect(on.status).toBe(200);

    const admin = await register('guardadmin', 'guardadmin@test.local', 'GuardAdmin123!');
    await db.user.update({ where: { id: admin.id }, data: { role: 'super_admin' } });
    const relogin = await login('guardadmin@test.local', 'GuardAdmin123!');
    const adminToken = relogin.body.accessToken;
    const blocked = await request(app).patch('/api/users/me/settings')
      .set(auth(adminToken)).send({ login_approval_enabled: false });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('LOGIN_APPROVAL_REQUIRED');
    // Even with the setting forced off in DB, admin logins still pend.
    await db.userSetting.update({ where: { user_id: admin.id }, data: { login_approval_enabled: false } });
    const held = await loginAs('guardadmin@test.local', 'GuardAdmin123!', UA_B);
    expect(held.status).toBe(202);
  });

  it('grandfathers a pre-feature active session device instead of locking out', async () => {
    const legacy = await register('legacyuser', 'legacy@test.local', 'Legacy123!');
    // Simulate pre-feature account: active session exists, no trusted devices.
    await db.trustedDevice.deleteMany({ where: { user_id: legacy.id } });
    const plain = await login('legacy@test.local', 'Legacy123!');
    expect(plain.status).toBe(200);
    expect(plain.body.accessToken).toBeTruthy();
    const devices = await db.trustedDevice.count({ where: { user_id: legacy.id, revoked: false } });
    expect(devices).toBe(1);
  });

  it('another user cannot approve or deny someone else\'s request', async () => {
    const held = await loginAs('guardian@test.local', 'Guardian123!', 'Stranger/9.0');
    expect(held.status).toBe(202);
    const list = await request(app).get('/api/auth/login-approvals').set(auth(owner.token));
    const id = list.body.items[0].id;
    const asBob = await request(app).post(`/api/auth/login-approvals/${id}/approve`).set(auth(bobToken));
    expect(asBob.status).toBe(404);
    const denyBob = await request(app).post(`/api/auth/login-approvals/${id}/deny`).set(auth(bobToken));
    expect(denyBob.status).toBe(404);
    await request(app).post(`/api/auth/login-approvals/${id}/deny`).set(auth(owner.token));
  });
});

// ---------------------------------------------------------- feed suggestions
describe('feed suggestions — people you may know + suggested group posts', () => {
  let viewer; let m1; let m2; let cand; let cand2; let followed; let blockedUser;
  const follow = async (from, to) => {
    const r = await request(app).post(`/api/users/${to.id}/follow`).set(auth(from.token));
    expect(r.status).toBe(200);
  };

  beforeAll(async () => {
    viewer = await register('sugviewer', 'sugviewer@test.local', 'SugView123!');
    m1 = await register('sugmutual1', 'sugm1@test.local', 'SugMutual123!');
    m2 = await register('sugmutual2', 'sugm2@test.local', 'SugMutual123!');
    cand = await register('sugcand', 'sugcand@test.local', 'SugCand123!');
    cand2 = await register('sugcand2', 'sugcand2@test.local', 'SugCand123!');
    followed = await register('sugfollowed', 'sugfollowed@test.local', 'SugFoll123!');
    blockedUser = await register('sugblocked', 'sugblocked@test.local', 'SugBlock123!');
    await follow(viewer, m1);
    await follow(viewer, m2);
    await follow(viewer, followed);
    await follow(m1, cand);
    await follow(m2, cand); // cand: 2 mutual connections
    await follow(m1, cand2); // cand2: 1 mutual connection
    await follow(m1, followed);
    await follow(m1, blockedUser);
    const blk = await request(app).post(`/api/users/${blockedUser.id}/block`).set(auth(viewer.token));
    expect([200, 201]).toContain(blk.status);
  });

  it('ranks people by mutual connections and excludes followed/blocked/self', async () => {
    const res = await request(app).get('/api/suggestions/people?limit=50').set(auth(viewer.token));
    expect(res.status).toBe(200);
    expect(res.body.section_dismissed).toBe(false);
    const ids = res.body.items.map((u) => u.id);
    expect(ids).toContain(cand.id);
    expect(ids).toContain(cand2.id);
    expect(ids).not.toContain(followed.id);
    expect(ids).not.toContain(blockedUser.id);
    expect(ids).not.toContain(viewer.id);
    expect(ids).not.toContain(m1.id);
    const top = res.body.items.find((u) => u.id === cand.id);
    expect(top.mutual_count).toBe(2);
    expect(top.mutual_friends).toHaveLength(2);
    expect(top.reason).toContain('2 mutual connections');
    expect(ids.indexOf(cand.id)).toBeLessThan(ids.indexOf(cand2.id));
  });

  it('Remove dismisses a person persistently; section dismiss hides the carousel', async () => {
    const rm = await request(app).post('/api/suggestions/dismiss').set(auth(viewer.token))
      .send({ kind: 'person', target_id: cand2.id });
    expect(rm.status).toBe(200);
    let res = await request(app).get('/api/suggestions/people?limit=50').set(auth(viewer.token));
    expect(res.body.items.map((u) => u.id)).not.toContain(cand2.id);
    expect(res.body.items.map((u) => u.id)).toContain(cand.id);

    const bad = await request(app).post('/api/suggestions/dismiss').set(auth(viewer.token))
      .send({ kind: 'nope', target_id: 1 });
    expect(bad.status).toBe(400);

    await request(app).post('/api/suggestions/dismiss').set(auth(viewer.token))
      .send({ kind: 'people_section', target_id: 0 });
    res = await request(app).get('/api/suggestions/people').set(auth(viewer.token));
    expect(res.body.section_dismissed).toBe(true);
    expect(res.body.items).toHaveLength(0);
    // Clean up so later tests/users are unaffected (viewer is local to here).
    await db.suggestionDismissal.deleteMany({ where: { user_id: viewer.id } });
  });

  it('suggests public-group posts by friends in group, never private/joined groups', async () => {
    const owner = await register('suggroupowner', 'suggo@test.local', 'SugGroup123!');
    const mk = async (name, privacy) => {
      const r = await request(app).post('/api/groups').set(auth(owner.token))
        .send({ name, description: 'fitness gym workout', privacy });
      expect(r.status).toBe(201);
      return r.body;
    };
    const pub = await mk('Sug Fitness Club', 'public');
    const priv = await mk('Sug Private Club', 'private');
    const joined = await mk('Sug Joined Club', 'public');
    // A person the viewer follows is in the public group.
    const joinM1 = await request(app).post(`/api/groups/${pub.id}/join`).set(auth(m1.token));
    expect([200, 201]).toContain(joinM1.status);
    const joinViewer = await request(app).post(`/api/groups/${joined.id}/join`).set(auth(viewer.token));
    expect([200, 201]).toContain(joinViewer.status);

    const postIn = async (gid, caption) => {
      const r = await request(app).post(`/api/groups/${gid}/posts`).set(auth(owner.token))
        .field('caption', caption);
      expect(r.status).toBe(201);
      return r.body;
    };
    const pubPost = await postIn(pub.id, 'gym workout fitness tips');
    await postIn(priv.id, 'secret gym workout');
    await postIn(joined.id, 'already joined gym post');

    const res = await request(app).get('/api/suggestions/group-posts?limit=10').set(auth(viewer.token));
    expect(res.status).toBe(200);
    const groupIds = res.body.items.map((x) => x.group.id);
    expect(groupIds).toContain(pub.id);
    expect(groupIds).not.toContain(priv.id);
    expect(groupIds).not.toContain(joined.id);
    const hit = res.body.items.find((x) => x.group.id === pub.id);
    expect(hit.post.id).toBe(pubPost.id);
    expect(hit.friends_in_group).toBe(1);
    expect(hit.friend_members[0].id).toBe(m1.id);
    expect(hit.reason).toContain('you follow');
    expect(hit.group.member_count).toBeGreaterThanOrEqual(2);

    // Dismiss (X) removes it persistently.
    await request(app).post('/api/suggestions/dismiss').set(auth(viewer.token))
      .send({ kind: 'group_post', target_id: pubPost.id });
    const after = await request(app).get('/api/suggestions/group-posts?limit=10').set(auth(viewer.token));
    expect(after.body.items.map((x) => x.post.id)).not.toContain(pubPost.id);
  });

  it('suggestions require auth', async () => {
    const res = await request(app).get('/api/suggestions/people');
    expect(res.status).toBe(401);
  });
});

describe('home feed ranking + register existing email', () => {
  let viewer; let friend; let fitAuthor; let stranger;
  let fitPost; let friendPost; let strangerPost;
  const follow = async (from, to) => {
    const r = await request(app).post(`/api/users/${to.id}/follow`).set(auth(from.token));
    expect(r.status).toBe(200);
  };

  beforeAll(async () => {
    viewer = await register('feedviewer', 'feedviewer@test.local', 'FeedView123!');
    friend = await register('feedfriend', 'feedfriend@test.local', 'FeedFriend123!');
    fitAuthor = await register('feedfit', 'feedfit@test.local', 'FeedFit123!');
    stranger = await register('feedstranger', 'feedstranger@test.local', 'FeedStr123!');
    // Mutual follow = friend.
    await follow(viewer, friend);
    await follow(friend, viewer);
    // Interest signal: viewer likes several fitness posts.
    for (let i = 0; i < 4; i += 1) {
      const p = await createTextPost(fitAuthor.token, `gym workout fitness muscle protein day ${i}`);
      const like = await request(app).post(`/api/posts/${p.id}/like`).set(auth(viewer.token));
      expect(like.status).toBe(200);
    }
    // Candidate posts: fitness + friend first, stranger unrelated LAST
    // (newest) — ranking must still put interest/friend above it.
    fitPost = await createTextPost(fitAuthor.token, 'gym workout fitness tips for muscle');
    friendPost = await createTextPost(friend.token, 'hello everyone nice day');
    strangerPost = await createTextPost(stranger.token, 'random unrelated thoughts about nothing');
  });

  it('For You ranks interest + friend posts above a newer unrelated stranger post', async () => {
    const res = await request(app)
      .get('/api/posts/feed?tab=foryou&limit=50&session_id=feedtest1')
      .set(auth(viewer.token));
    expect(res.status).toBe(200);
    expect(res.body.tab).toBe('foryou');
    const ids = res.body.items.map((p) => p.id);
    expect(ids).toContain(fitPost.id);
    expect(ids).toContain(friendPost.id);
    expect(ids).toContain(strangerPost.id);
    expect(ids.indexOf(fitPost.id)).toBeLessThan(ids.indexOf(strangerPost.id));
    expect(ids.indexOf(friendPost.id)).toBeLessThan(ids.indexOf(strangerPost.id));
    const fit = res.body.items.find((p) => p.id === fitPost.id);
    expect(fit.recommendation.reasons.length).toBeGreaterThan(0);
    const fr = res.body.items.find((p) => p.id === friendPost.id);
    expect(fr.recommendation.reasons.map((r) => r.code)).toContain('friend');
  });

  it('pagination is stable with no duplicates across pages', async () => {
    const p1 = await request(app)
      .get('/api/posts/feed?tab=foryou&limit=5&page=1&session_id=feedtest1')
      .set(auth(viewer.token));
    const p2 = await request(app)
      .get('/api/posts/feed?tab=foryou&limit=5&page=2&session_id=feedtest1')
      .set(auth(viewer.token));
    expect(p1.status).toBe(200);
    expect(p2.status).toBe(200);
    const ids1 = p1.body.items.map((p) => p.id);
    const ids2 = p2.body.items.map((p) => p.id);
    expect(ids1.filter((id) => ids2.includes(id))).toHaveLength(0);
    // Same session seed => page 1 order is repeatable.
    const again = await request(app)
      .get('/api/posts/feed?tab=foryou&limit=5&page=1&session_id=feedtest1')
      .set(auth(viewer.token));
    expect(again.body.items.map((p) => p.id)).toEqual(ids1);
  });

  it('Following tab is chronological and only followed authors + own', async () => {
    const res = await request(app)
      .get('/api/posts/feed?tab=following&limit=50')
      .set(auth(viewer.token));
    expect(res.status).toBe(200);
    expect(res.body.tab).toBe('following');
    const ids = res.body.items.map((p) => p.id);
    expect(ids).toContain(friendPost.id);
    expect(ids).not.toContain(strangerPost.id);
    expect(ids).not.toContain(fitPost.id);
  });

  it('registering with an existing email returns EMAIL_TAKEN (client redirects to login prefilled)', async () => {
    const { res } = await registerRaw('feeddupe', 'feedviewer@test.local', 'FeedDupe123!');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });
});

describe('admin site settings — all site controls enforced', () => {
  let admin; let member;
  const put = (token, body) => request(app).put('/api/admin/site-settings').set(auth(token)).send(body);

  beforeAll(async () => {
    admin = await register('siteadmin', 'siteadmin@test.local', 'SiteAdmin123!');
    member = await register('sitemember', 'sitemember@test.local', 'SiteMember123!');
    await db.user.update({ where: { id: admin.id }, data: { role: 'admin' } });
    // Fresh token carrying the admin role.
    const login = await request(app).post('/api/auth/login')
      .send({ email: 'siteadmin@test.local', password: 'SiteAdmin123!' });
    expect(login.status).toBe(200);
    admin.token = login.body.accessToken;
  });

  afterAll(async () => {
    await put(admin.token, {
      site_name: 'Social', registration_open: true, email_verification_required: true,
      maintenance_mode: false, announcement_enabled: false, announcement_text: '',
      max_upload_mb: 50, feed_algorithm_enabled: true, reels_algorithm_enabled: true,
    });
  });

  it('public settings are readable without login; admin settings are admin-only', async () => {
    const pub = await request(app).get('/api/site-settings');
    expect(pub.status).toBe(200);
    expect(pub.body.site_name).toBeTruthy();
    expect(pub.body.registration_open).toBe(true);
    expect((await request(app).get('/api/admin/site-settings').set(auth(member.token))).status).toBe(403);
    expect((await put(member.token, { site_name: 'Hacked' })).status).toBe(403);
    const full = await request(app).get('/api/admin/site-settings').set(auth(admin.token));
    expect(full.status).toBe(200);
    expect(full.body).toHaveProperty('verification_price');
    expect(full.body).toHaveProperty('report_auto_hide_threshold');
  });

  it('admin updates name + announcement banner, visible publicly', async () => {
    const res = await put(admin.token, {
      site_name: 'Social Test', announcement_enabled: true, announcement_text: 'Hello banner',
    });
    expect(res.status).toBe(200);
    const pub = await request(app).get('/api/site-settings');
    expect(pub.body.site_name).toBe('Social Test');
    expect(pub.body.announcement_text).toBe('Hello banner');
    const log = await db.auditLog.findFirst({
      where: { action: 'admin.site_settings.update' }, orderBy: { id: 'desc' },
    });
    expect(log).toBeTruthy();
  });

  it('closing registration blocks sign-up with REGISTRATION_CLOSED', async () => {
    await put(admin.token, { registration_open: false });
    const { res } = await registerRaw('closeduser', 'closeduser@test.local', 'Closed123!');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('REGISTRATION_CLOSED');
    await put(admin.token, { registration_open: true });
  });

  it('email verification off: register activates immediately and login works', async () => {
    await put(admin.token, { email_verification_required: false });
    const { res } = await registerRaw('noverify', 'noverify@test.local', 'NoVerify123!');
    expect(res.status).toBe(201);
    expect(res.body.verificationRequired).toBe(false);
    const login = await request(app).post('/api/auth/login')
      .send({ email: 'noverify@test.local', password: 'NoVerify123!' });
    expect(login.status).toBe(200);
    expect(login.body.accessToken).toBeTruthy();
    await put(admin.token, { email_verification_required: true });
  });

  it('maintenance mode blocks non-admins, allows admins and auth', async () => {
    await put(admin.token, { maintenance_mode: true, maintenance_message: 'Back soon test' });
    const blocked = await request(app).get('/api/posts/feed').set(auth(member.token));
    expect(blocked.status).toBe(503);
    expect(blocked.body.error.code).toBe('MAINTENANCE');
    expect(blocked.body.error.message).toContain('Back soon');
    const adminOk = await request(app).get('/api/admin/site-settings').set(auth(admin.token));
    expect(adminOk.status).toBe(200);
    const pub = await request(app).get('/api/site-settings');
    expect(pub.body.maintenance_mode).toBe(true);
    await put(admin.token, { maintenance_mode: false });
    const after = await request(app).get('/api/posts/feed').set(auth(member.token));
    expect(after.status).toBe(200);
  });

  it('invalid values are rejected', async () => {
    expect((await put(admin.token, { max_upload_mb: 9999 })).status).toBe(400);
    expect((await put(admin.token, { site_name: '' })).status).toBe(400);
    expect((await put(admin.token, { registration_open: 'yes' })).status).toBe(400);
  });
});

describe('profile posts — group visibility (super admin / shared group / others)', () => {
  it('super admin sees all, shared-group member sees shared, outsider sees none of group posts; counts match', async () => {
    const author = await register('gp_author', 'gp_author@test.local', 'GpAuthor123!');
    const mate = await register('gp_mate', 'gp_mate@test.local', 'GpMate123!');
    const outsider = await register('gp_out', 'gp_out@test.local', 'GpOut1234!');
    const boss = await register('gp_boss', 'gp_boss@test.local', 'GpBoss123!');
    await db.user.update({ where: { id: boss.id }, data: { role: 'super_admin' } });

    await createTextPost(author.token, 'regular profile post');
    const g = await request(app).post('/api/groups').set(auth(author.token))
      .send({ name: 'GP Shared', description: 'x', privacy: 'private' });
    expect(g.status).toBe(201);
    const join = await request(app).post(`/api/groups/${g.body.id}/join`).set(auth(mate.token));
    expect(join.status).toBe(201);
    const approve = await request(app).post(`/api/groups/${g.body.id}/members/${mate.id}/approve`).set(auth(author.token));
    expect(approve.status).toBe(200);
    const gp = await request(app).post(`/api/groups/${g.body.id}/posts`).set(auth(author.token))
      .send({ caption: 'group only post' });
    expect(gp.status).toBe(201);
    // Second group the mate is NOT in.
    const g2 = await request(app).post('/api/groups').set(auth(author.token))
      .send({ name: 'GP Secret', description: 'x', privacy: 'private' });
    const gp2 = await request(app).post(`/api/groups/${g2.body.id}/posts`).set(auth(author.token))
      .send({ caption: 'secret group post' });
    expect(gp2.status).toBe(201);

    const captions = async (token) => {
      const r = await request(app).get(`/api/users/${author.id}/posts`).set(auth(token));
      expect(r.status).toBe(200);
      return r.body;
    };
    const asBoss = await captions(boss.token);
    expect(asBoss.items.map((p) => p.caption).sort()).toEqual(['group only post', 'regular profile post', 'secret group post']);
    expect(asBoss.items.find((p) => p.caption === 'group only post').group).toEqual({ id: g.body.id, name: 'GP Shared' });
    const asMate = await captions(mate.token);
    expect(asMate.items.map((p) => p.caption).sort()).toEqual(['group only post', 'regular profile post']);
    const asOut = await captions(outsider.token);
    expect(asOut.items.map((p) => p.caption)).toEqual(['regular profile post']);
    const anon = await request(app).get(`/api/users/${author.id}/posts`);
    expect(anon.body.items.map((p) => p.caption)).toEqual(['regular profile post']);

    // Counts consistent with visible posts.
    const countFor = async (token) => {
      const r = await request(app).get('/api/users/gp_author').set(auth(token));
      expect(r.status).toBe(200);
      return r.body.counts.posts;
    };
    expect(await countFor(boss.token)).toBe(3);
    expect(await countFor(mate.token)).toBe(2);
    expect(await countFor(outsider.token)).toBe(1);

    // Suspended author: admins still see posts, outsiders get 404.
    await db.user.update({ where: { id: author.id }, data: { is_active: false } });
    const bossAfter = await captions(boss.token);
    expect(bossAfter.items.length).toBe(3);
    const outAfter = await request(app).get(`/api/users/${author.id}/posts`).set(auth(outsider.token));
    expect(outAfter.status).toBe(404);
    await db.user.update({ where: { id: author.id }, data: { is_active: true } });
  });
});

describe('chat realtime — no room join needed (personal-room delivery)', () => {
  it('sender echo + receiver message/typing arrive without conversation:join; clientTempId echoed', async () => {
    const { initSocket } = await import('../server/src/socket.js');
    const server = http.createServer(app);
    initSocket(server);
    await new Promise((r) => server.listen(0, r));
    const port = server.address().port;
    const ua = await register('chat_a', 'chat_a@test.local', 'ChatA123!');
    const ub = await register('chat_b', 'chat_b@test.local', 'ChatB123!');
    const conv = await request(app).post('/api/conversations').set(auth(ua.token)).send({ userId: ub.id });
    const convId = conv.body.id;
    const waitFor = (socket, event, timeoutMs = 8000) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), timeoutMs);
      socket.once(event, (payload) => { clearTimeout(timer); resolve(payload); });
    });
    const url = `http://127.0.0.1:${port}`;
    const a = ioClient(url, { auth: { token: ua.token }, transports: ['websocket'] });
    const b = ioClient(url, { auth: { token: ub.token }, transports: ['websocket'] });
    try {
      await Promise.all([waitFor(a, 'connect'), waitFor(b, 'connect')]);
      // Deliberately NO conversation:join — the old bug.
      const typingP = waitFor(b, 'typing');
      a.emit('typing:start', { conversationId: convId });
      const typing = await typingP;
      expect(typing).toMatchObject({ conversationId: convId, userId: ua.id, typing: true });

      const echoP = waitFor(a, 'message:new');
      const recvP = waitFor(b, 'message:new');
      const ack = await new Promise((resolve) => {
        a.emit('message:send', { conversationId: convId, body: 'no-join hello', clientTempId: 'tmp-test-1' }, resolve);
      });
      expect(ack.error).toBeUndefined();
      expect(ack.message.clientTempId).toBe('tmp-test-1');
      const echo = await echoP;
      expect(echo.body).toBe('no-join hello');
      expect(echo.clientTempId).toBe('tmp-test-1');
      const recv = await recvP;
      expect(recv.id).toBe(echo.id);
    } finally {
      a.disconnect(); b.disconnect();
      await new Promise((r) => server.close(r));
    }
  }, 30000);
});

describe('regression — reel heart + counters (9 Dec 2026)', () => {
  it('liked + reacted reel keeps is_liked/my_reaction and exact counts on refetch', async () => {
    const author = await register('heart_a', 'heart_a@test.local', 'HeartA123!');
    const viewer = await register('heart_b', 'heart_b@test.local', 'HeartB123!');
    const reel = await createVideoPost(author.token, 'heart regression reel');

    // Plain like, then refetch the reels feed: heart must stay red.
    const like = await request(app).post(`/api/posts/${reel.id}/like`).set(auth(viewer.token));
    expect(like.body).toMatchObject({ liked: true, like_count: 1 });
    let fy = await request(app).get('/api/videos/foryou').set(auth(viewer.token));
    let item = fy.body.items.find((v) => v.id === reel.id);
    expect(item.is_liked).toBe(true);
    expect(item.like_count).toBe(1);
    expect(item.my_reaction).toBeNull();
    expect(item.reaction_count).toBe(0);

    // Reaction from the feed: reels payload must carry it (white-heart bug).
    const react = await request(app).post(`/api/posts/${reel.id}/react`)
      .set(auth(viewer.token)).send({ type: 'love' });
    expect(react.body).toMatchObject({ my_reaction: 'love', reaction_count: 1, like_count: 1 });
    expect(react.body.reactions).toEqual({ love: 1 });
    fy = await request(app).get('/api/videos/foryou').set(auth(viewer.token));
    item = fy.body.items.find((v) => v.id === reel.id);
    expect(item.is_liked).toBe(true);
    expect(item.my_reaction).toBe('love');
    expect(item.reactions).toEqual({ love: 1 });
    expect(item.reaction_count).toBe(1);

    // Change reaction: replaces, total stays 1 (never counts as 2 people).
    const change = await request(app).post(`/api/posts/${reel.id}/react`)
      .set(auth(viewer.token)).send({ type: 'haha' });
    expect(change.body.reactions).toEqual({ haha: 1 });
    expect(change.body.reaction_count).toBe(1);

    // Remove reaction: exact zero, like untouched.
    const un = await request(app).delete(`/api/posts/${reel.id}/react`).set(auth(viewer.token));
    expect(un.body).toMatchObject({ my_reaction: null, reaction_count: 0, like_count: 1 });
    expect(un.body.reactions).toEqual({});

    // Unlike: exact zero on refetch.
    const unlike = await request(app).delete(`/api/posts/${reel.id}/like`).set(auth(viewer.token));
    expect(unlike.body).toMatchObject({ liked: false, like_count: 0 });
    fy = await request(app).get('/api/videos/foryou').set(auth(viewer.token));
    item = fy.body.items.find((v) => v.id === reel.id);
    expect(item.is_liked).toBe(false);
    expect(item.like_count).toBe(0);
  });

  it('post:counts socket events carry absolute counts incl. reactions', async () => {
    const { initSocket } = await import('../server/src/socket.js');
    const server = http.createServer(app);
    initSocket(server);
    await new Promise((r) => server.listen(0, r));
    const port = server.address().port;
    const author = await register('cnt_a', 'cnt_a@test.local', 'CntA12345!');
    const viewer = await register('cnt_b', 'cnt_b@test.local', 'CntB12345!');
    const post = await createTextPost(author.token, 'counts socket post');
    const waitFor = (socket, event, timeoutMs = 8000) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), timeoutMs);
      socket.once(event, (payload) => { clearTimeout(timer); resolve(payload); });
    });
    const s = ioClient(`http://127.0.0.1:${port}`, { auth: { token: viewer.token }, transports: ['websocket'] });
    try {
      await waitFor(s, 'connect');
      s.emit('post:join', { postId: post.id });
      await new Promise((r) => setTimeout(r, 300));
      const likeP = waitFor(s, 'post:counts');
      await request(app).post(`/api/posts/${post.id}/like`).set(auth(viewer.token));
      const likeEvt = await likeP;
      expect(likeEvt).toMatchObject({ postId: post.id, like_count: 1, reaction_count: 0 });
      const reactP = waitFor(s, 'post:counts');
      await request(app).post(`/api/posts/${post.id}/react`).set(auth(viewer.token)).send({ type: 'love' });
      const reactEvt = await reactP;
      // Absolute values: re-applying this event cannot double-count.
      expect(reactEvt).toMatchObject({ postId: post.id, like_count: 1, reaction_count: 1 });
      expect(reactEvt.reactions).toEqual({ love: 1 });
      expect(typeof reactEvt.at).toBe('number');
    } finally {
      s.disconnect();
      await new Promise((r) => server.close(r));
    }
  }, 30000);
});
