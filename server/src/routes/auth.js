const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const speakeasy = require('speakeasy');
const jwt = require('jsonwebtoken');
const prisma = require('../db/prisma');
const { z, validateBody } = require('../middleware/validate');
const { requireAuth, signAccessToken } = require('../middleware/auth');
const { authLimiter, loginLimiter, usernameCheckLimiter, approvalPollLimiter } = require('../middleware/rateLimit');
const { requireCookieCsrfProtection } = require('../middleware/security');
const { disconnectSessionSockets } = require('../socket');
const { writeAudit } = require('../middleware/audit');
const { hashToken, randomToken, expiresIn, isExpired } = require('../utils/tokens');
const { publicUser } = require('../utils/users');
const { sendVerificationCodeEmail, sendPasswordResetEmail, sendLoginApprovalEmail, sendLoginDeniedEmail } = require('../services/mail');
const { createNotification, getSocketIo } = require('../services/notifications');
const { ApiError, badRequest, unauthorized, forbidden, notFound, conflict } = require('../middleware/errorHandler');
const { parsePagination, pageResponse } = require('../utils/pagination');
const { getSiteSettings } = require('../services/siteSettings');

const router = express.Router();

const LEGACY_REFRESH_COOKIE = 'refresh_token';
const REFRESH_DAYS = 7;
const LOCKOUT_THRESHOLD = 5; // failed attempts
const LOCKOUT_WINDOW_MIN = 15;
// Valid-format dummy hash so unknown-email logins do the same bcrypt work
// as wrong-password logins (no timing-based account enumeration).
const DUMMY_PASSWORD_HASH = '$2b$12$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234';

const passwordSchema = z.string().min(8, 'Password must be at least 8 characters');

function refreshCookieName() {
  // __Host- prefix (production/HTTPS): Secure + Path=/ + no Domain, so a
  // subdomain cannot plant or overwrite the session cookie.
  return process.env.NODE_ENV === 'production' ? '__Host-refresh_token' : LEGACY_REFRESH_COOKIE;
}

function requestIsSecure(req) {
  return (
    process.env.NODE_ENV === 'production' ||
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https'
  );
}

function setRefreshCookie(req, res, token) {
  res.cookie(refreshCookieName(), token, {
    httpOnly: true,
    secure: requestIsSecure(req),
    sameSite: 'lax',
    path: '/',
    maxAge: REFRESH_DAYS * 24 * 60 * 60 * 1000,
  });
  // Migration cleanup: remove the pre-hardening cookie name/path.
  if (refreshCookieName() !== LEGACY_REFRESH_COOKIE) {
    res.clearCookie(LEGACY_REFRESH_COOKIE, { path: '/api/auth' });
    res.clearCookie(LEGACY_REFRESH_COOKIE, { path: '/' });
  }
}

function clearRefreshCookie(req, res) {
  const secure = requestIsSecure(req);
  res.clearCookie(refreshCookieName(), {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
  });
  res.clearCookie(LEGACY_REFRESH_COOKIE, { path: '/api/auth' });
  res.clearCookie(LEGACY_REFRESH_COOKIE, { path: '/' });
}

function readRefreshCookie(req) {
  const cookies = req.cookies || {};
  return cookies[refreshCookieName()] || cookies[LEGACY_REFRESH_COOKIE] || null;
}

function sessionFamilyId(session) {
  return session.family_id || `legacy-${session.id}`;
}

/** Creates a session row in a login family + returns raw token and row. */
async function createSession(userId, req, tx, familyId = crypto.randomUUID(), trustedDeviceId = null) {
  const raw = randomToken();
  const client = tx || prisma;
  const session = await client.session.create({
    data: {
      user_id: userId,
      refresh_token_hash: hashToken(raw),
      family_id: familyId,
      device_info: req.headers['user-agent'] || null,
      ip: req.ip || null,
      trusted_device_id: trustedDeviceId,
      expires_at: new Date(expiresIn(REFRESH_DAYS * 24 * 60)),
      last_used_at: new Date(),
    },
  });
  return { raw, session };
}

async function issueTokens(user, req, res, trustedDeviceId = null) {
  const { raw, session } = await createSession(user.id, req, null, crypto.randomUUID(), trustedDeviceId);
  setRefreshCookie(req, res, raw);
  return { accessToken: signAccessToken(user, session.id), session };
}

/** Revoke every row in one login family and drop its live sockets. */
async function revokeSessionFamily(userId, familyId, reason, tx) {
  const client = tx || prisma;
  const where = familyId.startsWith('legacy-')
    ? { user_id: userId, id: Number(familyId.slice('legacy-'.length)) }
    : { user_id: userId, family_id: familyId };
  const result = await client.session.updateMany({
    where: { ...where, revoked: false },
    data: { revoked: true, revoked_reason: reason },
  });
  if (!tx) disconnectSessionSockets({ userId, familyIds: [familyId] });
  return result.count;
}

/** Revoke all of a user's sessions (password reset/change, logout-all). */
async function revokeAllSessions(userId, reason, tx, exceptFamilyId = null) {
  const client = tx || prisma;
  const active = await client.session.findMany({
    where: { user_id: userId, revoked: false },
    select: { id: true, family_id: true },
  });
  const ids = active
    .filter((s) => sessionFamilyId(s) !== exceptFamilyId)
    .map((s) => s.id);
  if (ids.length) {
    await client.session.updateMany({
      where: { id: { in: ids } },
      data: { revoked: true, revoked_reason: reason },
    });
  }
  if (!tx) disconnectSessionSockets({ userId, exceptFamilyId });
  return ids.length;
}

async function recordLoginAttempt(email, ip, success, details = {}) {
  await prisma.loginAttempt.create({
    data: {
      email: email ? email.toLowerCase() : null,
      ip: ip || null,
      success: !!success,
      device_info: details.device_info || null,
      location: details.location || null,
      outcome: details.outcome || (success ? 'success' : 'failed'),
    },
  });
}

async function failedAttemptsInWindow(email) {
  return prisma.loginAttempt.count({
    where: {
      email: email.toLowerCase(),
      success: false,
      // A correct-password login held for approval (or denied/expired by
      // the owner) is not a brute-force failure and must not lock the
      // account. Only plain failed attempts count.
      OR: [{ outcome: null }, { outcome: 'failed' }],
      attempted_at: { gte: new Date(Date.now() - LOCKOUT_WINDOW_MIN * 60 * 1000) },
    },
  });
}

const VERIFY_CODE_TTL_MIN = 15;
const VERIFY_RESEND_COOLDOWN_SEC = 60;

/** Sends a fresh 6-digit verification code (invalidates earlier unused ones). */
async function createEmailVerificationCode(user) {
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await prisma.emailVerification.updateMany({
    where: { user_id: user.id, used: false },
    data: { used: true },
  });
  await prisma.emailVerification.create({
    data: {
      user_id: user.id,
      token_hash: hashToken(`${user.id}:verify:${code}`),
      expires_at: new Date(expiresIn(VERIFY_CODE_TTL_MIN)),
    },
  });
  const mail = await sendVerificationCodeEmail(user, code);
  return { code, mail };
}

/** Seconds until a new code may be sent (0 = allowed now). */
async function verificationResendWaitSec(userId) {
  const last = await prisma.emailVerification.findFirst({
    where: { user_id: userId },
    orderBy: { created_at: 'desc' },
    select: { created_at: true },
  });
  if (!last) return 0;
  const elapsed = (Date.now() - new Date(last.created_at).getTime()) / 1000;
  return Math.max(0, Math.ceil(VERIFY_RESEND_COOLDOWN_SEC - elapsed));
}


// ------------------------------------------------- login approvals
// Facebook-style: a correct-password login from an unrecognized device is
// held pending until the owner approves from an existing signed-in device
// or enters the code emailed to the account address. Recognized devices
// carry a long-lived httpOnly device-token cookie (hash stored server-side).
const APPROVAL_TTL_MIN = 10;
const DEVICE_COOKIE_DAYS = 365;

function deviceCookieName() {
  return process.env.NODE_ENV === 'production' ? '__Host-device_token' : 'device_token';
}
function setDeviceCookie(req, res, raw) {
  res.cookie(deviceCookieName(), raw, {
    httpOnly: true,
    secure: requestIsSecure(req),
    sameSite: 'lax',
    path: '/',
    maxAge: DEVICE_COOKIE_DAYS * 24 * 60 * 60 * 1000,
  });
}
function readDeviceCookie(req) {
  const cookies = req.cookies || {};
  return cookies[deviceCookieName()] || cookies.device_token || null;
}

/** Human label like "Chrome on Android" from a user-agent string. */
function deviceLabel(ua) {
  const s = String(ua || '');
  const browser = /Edg\//.test(s) ? 'Edge'
    : /OPR\/|Opera/.test(s) ? 'Opera'
    : /Firefox\//.test(s) ? 'Firefox'
    : /CriOS|Chrome\//.test(s) ? 'Chrome'
    : /Safari\//.test(s) ? 'Safari'
    : 'Browser';
  const os = /Android/.test(s) ? 'Android'
    : /iPhone|iPad|iOS/.test(s) ? 'iOS'
    : /Windows/.test(s) ? 'Windows'
    : /Mac OS X|Macintosh/.test(s) ? 'Mac'
    : /Linux/.test(s) ? 'Linux'
    : null;
  return os ? `${browser} on ${os}` : browser;
}

/** Approximate location from CDN/proxy geo headers when present. */
function locationFromReq(req) {
  const h = req.headers || {};
  const city = h['x-vercel-ip-city'] || h['cf-ipcity'] || null;
  const country = h['cf-ipcountry'] || h['x-vercel-ip-country'] || h['x-country-code'] || null;
  const parts = [city ? decodeURIComponent(String(city)) : null, country ? String(country).toUpperCase() : null]
    .filter((x) => x && x !== 'XX');
  return parts.length ? parts.join(', ') : null;
}

function isAdminUser(user) {
  return user && (user.role === 'admin' || user.role === 'super_admin');
}

/** Admins/super-admins can never turn login approvals off. */
async function loginApprovalEnabled(user) {
  if (isAdminUser(user)) return true;
  const settings = await prisma.userSetting.findUnique({
    where: { user_id: user.id },
    select: { login_approval_enabled: true },
  }).catch(() => null);
  return !settings || settings.login_approval_enabled !== false;
}

/**
 * Recognize this device for the user, or null when it is new.
 *  1. Device-token cookie matches a non-revoked trusted device.
 *  2. Cookie missing/cleared but user-agent + IP exactly match a trusted
 *     device (same browser, same place) — token is rotated and reissued.
 *  3. Grandfathering: the user has no trusted devices yet (pre-feature
 *     account) and an already-active session exists from this exact
 *     user-agent — that browser was signed in before approvals existed,
 *     so it becomes trusted instead of locking the owner out.
 */
async function recognizeDevice(user, req, res) {
  const ua = req.headers['user-agent'] || 'unknown';
  const raw = readDeviceCookie(req);
  if (raw) {
    const device = await prisma.trustedDevice.findUnique({
      where: { device_token_hash: hashToken(raw) },
    });
    if (device && device.user_id === user.id && !device.revoked) {
      await prisma.trustedDevice.update({
        where: { id: device.id },
        data: { last_used_at: new Date(), ip: req.ip || device.ip, location: locationFromReq(req) || device.location },
      }).catch(() => {});
      return device;
    }
  }
  if (ua && req.ip) {
    const match = await prisma.trustedDevice.findFirst({
      where: { user_id: user.id, revoked: false, user_agent: ua, ip: req.ip },
      orderBy: { last_used_at: 'desc' },
    });
    if (match) {
      const fresh = randomToken();
      const updated = await prisma.trustedDevice.update({
        where: { id: match.id },
        data: { device_token_hash: hashToken(fresh), last_used_at: new Date(), location: locationFromReq(req) || match.location },
      });
      setDeviceCookie(req, res, fresh);
      return updated;
    }
  }
  const trustedCount = await prisma.trustedDevice.count({ where: { user_id: user.id } });
  if (trustedCount === 0) {
    const active = await prisma.session.findFirst({
      where: {
        user_id: user.id, revoked: false, expires_at: { gt: new Date() },
        OR: [{ device_info: ua }, ...(ua === 'unknown' ? [{ device_info: null }] : [])],
      },
      select: { id: true },
    });
    if (active) return trustCurrentDevice(user, req, res);
  }
  return null;
}

/** Mark this browser as trusted: create the row + set the device cookie. */
async function trustCurrentDevice(user, req, res) {
  const raw = randomToken();
  const ua = req.headers['user-agent'] || 'unknown';
  const device = await prisma.trustedDevice.create({
    data: {
      user_id: user.id,
      device_token_hash: hashToken(raw),
      label: deviceLabel(ua),
      user_agent: ua,
      ip: req.ip || null,
      location: locationFromReq(req),
      last_used_at: new Date(),
    },
  });
  setDeviceCookie(req, res, raw);
  return device;
}

/** Finish a login: history, audit, session tokens. Returns access token. */
async function completeLogin(user, req, res, device, outcome = 'success') {
  await recordLoginAttempt(user.email, req.ip, true, {
    device_info: req.headers['user-agent'] || null,
    location: locationFromReq(req),
    outcome,
  });
  writeAudit(user.id, 'auth.login', { outcome }, req.ip);
  const { accessToken } = await issueTokens(user, req, res, device ? device.id : null);
  return accessToken;
}

function approvalJson(row) {
  return {
    id: row.id,
    status: row.status,
    device_label: row.device_label,
    user_agent: row.user_agent,
    ip: row.ip,
    location: row.location,
    decided_via: row.decided_via,
    decided_at: row.decided_at,
    expires_at: row.expires_at,
    created_at: row.created_at,
  };
}

/** Lazily expire a pending approval whose window has passed. */
async function expireApprovalIfNeeded(row) {
  if (row && row.status === 'pending' && isExpired(row.expires_at)) {
    const updated = await prisma.loginApproval.update({
      where: { id: row.id },
      data: { status: 'expired', decided_at: new Date() },
    });
    const user = await prisma.user.findUnique({ where: { id: row.user_id }, select: { email: true } });
    if (user) {
      await recordLoginAttempt(user.email, row.ip, false, {
        device_info: row.user_agent, location: row.location, outcome: 'expired',
      }).catch(() => {});
    }
    writeAudit(row.user_id, 'auth.login_approval_expired', { approvalId: row.id }, row.ip);
    return updated;
  }
  return row;
}

// ------------------------------------------------- public username check
// Used by the register page (no account yet, so no requireAuth like
// /api/users/check-username). Same rules/response shape as the authed one.
router.get('/check-username', usernameCheckLimiter, async (req, res, next) => {
  try {
    const username = typeof req.query.username === 'string' ? req.query.username.trim() : '';
    if (!/^[a-zA-Z0-9_]{3,30}$/.test(username)) {
      return res.json({ available: false, reason: 'Username must be 3–30 letters, numbers or _' });
    }
    const taken = await prisma.user.findUnique({ where: { username }, select: { id: true } });
    res.json({ available: !taken });
  } catch (err) {
    next(err);
  }
});

// Fake/reserved domains (example.com, *.test, *.local) can never receive
// mail; every code sent to one bounces and damages the sender reputation
// (Brevo deactivated the SMTP account after bounce spikes from test
// signups). Reject them in production only — local tests use @test.local.
function isUndeliverableEmail(email) {
  if (process.env.NODE_ENV !== 'production') return false;
  const domain = String(email).toLowerCase().split('@')[1] || '';
  return (
    domain === 'localhost' ||
    domain === 'example.com' || domain === 'example.org' || domain === 'example.net' ||
    domain.endsWith('.example.com') || domain.endsWith('.example.org') || domain.endsWith('.example.net') ||
    domain.endsWith('.test') || domain.endsWith('.local') || domain.endsWith('.invalid') ||
    domain.endsWith('.example')
  );
}

// ---------------------------------------------------------------- register
router.post(
  '/register',
  authLimiter,
  validateBody(
    z.object({
      username: z
        .string()
        .min(3, 'Username must be 3–30 letters, numbers or _')
        .max(30, 'Username must be 3–30 letters, numbers or _')
        .regex(/^[a-zA-Z0-9_]+$/, 'Username must be 3–30 letters, numbers or _'),
      email: z.string().email('Enter a valid email address'),
      password: passwordSchema,
      display_name: z.string().max(80, 'Display name must be 80 characters or less').optional(),
    })
  ),
  async (req, res, next) => {
    try {
      const { username, email, password, display_name } = req.body;
      const site = await getSiteSettings();
      if (!site.registration_open) {
        throw forbidden('Registration is currently closed. Please try again later.', 'REGISTRATION_CLOSED');
      }
      if (isUndeliverableEmail(email)) {
        throw badRequest('Enter a real email address — this domain cannot receive mail', 'EMAIL_UNDELIVERABLE');
      }
      if (await prisma.user.findUnique({ where: { username }, select: { id: true } })) {
        throw conflict('Username is already taken', 'USERNAME_TAKEN');
      }
      if (await prisma.user.findUnique({ where: { email: email.toLowerCase() }, select: { id: true } })) {
        throw conflict('Email is already registered', 'EMAIL_TAKEN');
      }
      const password_hash = await bcrypt.hash(password, 12);
      const user = await prisma.user.create({
        data: {
          username,
          email: email.toLowerCase(),
          password_hash,
          display_name: display_name || username,
          email_verified: !site.email_verification_required,
        },
      });
      await prisma.userSetting.upsert({
        where: { user_id: user.id },
        update: {},
        create: { user_id: user.id },
      });
      const { mail } = site.email_verification_required
        ? await createEmailVerificationCode(user) : { mail: null };
      writeAudit(user.id, 'auth.register', { username }, req.ip);
      if (!site.email_verification_required) {
        return res.status(201).json({
          user: publicUser(user),
          verificationRequired: false,
          email: user.email,
          message: 'Account created. You can sign in now.',
        });
      }
      // No session until the email code is verified. If the mail provider
      // rejected the send, say so plainly instead of leaving the user
      // waiting for a code that will never arrive.
      const emailSent = !!mail?.sent;
      res.status(201).json({
        user: publicUser(user),
        verificationRequired: true,
        email: user.email,
        emailSent,
        message: emailSent
          ? 'Account created. Enter the 6-digit code sent to your email to activate it.'
          : 'Account created, but the verification email could not be sent right now. Use "Resend code" in a few minutes, or contact the admin to activate your account.',
      });
    } catch (err) {
      next(err);
    }
  }
);

// ---------------------------------------------------------------- login
router.post(
  '/login',
  loginLimiter,
  validateBody(
    z.object({
      email: z.string().email(),
      password: z.string().min(1),
      totpCode: z.string().optional(),
    })
  ),
  async (req, res, next) => {
    try {
      const { email, password, totpCode } = req.body;
      const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });

      if ((await failedAttemptsInWindow(email)) >= LOCKOUT_THRESHOLD) {
        throw new ApiError(
          423,
          'ACCOUNT_LOCKED',
          'Too many failed login attempts. Try again in 15 minutes.'
        );
      }

      const passwordOk = await bcrypt.compare(password, user ? user.password_hash : DUMMY_PASSWORD_HASH);
      if (!user || !passwordOk) {
        await recordLoginAttempt(email, req.ip, false);
        writeAudit(user ? user.id : null, 'auth.login_failed', { email }, req.ip);
        throw unauthorized('Invalid email or password');
      }
      if (!user.is_active || user.deleted_at) {
        await recordLoginAttempt(email, req.ip, false);
        throw unauthorized('Account is deactivated', 'ACCOUNT_DEACTIVATED');
      }
      if (user.is_banned) {
        await recordLoginAttempt(email, req.ip, false);
        throw forbidden('Account is banned', 'ACCOUNT_BANNED');
      }

      if (!user.email_verified && !(await getSiteSettings()).email_verification_required) {
        // Admin turned email verification off: activate on sign-in.
        user.email_verified = true;
        await prisma.user.update({ where: { id: user.id }, data: { email_verified: true } }).catch(() => {});
      }
      if (!user.email_verified) {
        // Correct password but email not verified yet: no session.
        // Send a fresh code if the cooldown allows, then tell the
        // client to show the code-entry screen.
        if ((await verificationResendWaitSec(user.id)) === 0) {
          await createEmailVerificationCode(user);
        }
        writeAudit(user.id, 'auth.login_unverified', {}, req.ip);
        throw forbidden(
          'Please verify your email first — enter the code sent to your email.',
          'EMAIL_NOT_VERIFIED'
        );
      }

      if (user.totp_enabled) {
        if (!totpCode) {
          return res.status(401).json({
            error: { code: 'TOTP_REQUIRED', message: 'Two-factor code required' },
            totpRequired: true,
          });
        }
        const valid = speakeasy.totp.verify({
          secret: user.totp_secret,
          encoding: 'base32',
          token: totpCode,
          window: 1,
        });
        if (!valid) {
          await recordLoginAttempt(email, req.ip, false);
          throw unauthorized('Invalid two-factor code', 'INVALID_TOTP');
        }
      }

      // Login approval gate: recognized device (or approvals off) signs
      // in normally. A brand-new account's first login becomes its first
      // trusted device. Anything else is held pending owner approval.
      const recognized = await recognizeDevice(user, req, res);
      if (recognized || !(await loginApprovalEnabled(user))) {
        const device = recognized || (await trustCurrentDevice(user, req, res));
        const accessToken = await completeLogin(user, req, res, device);
        return res.json({ user: publicUser(user), accessToken });
      }
      const [trustedCount, priorSuccess] = await Promise.all([
        prisma.trustedDevice.count({ where: { user_id: user.id } }),
        prisma.loginAttempt.count({ where: { email: user.email, success: true } }),
      ]);
      if (trustedCount === 0 && priorSuccess === 0) {
        const device = await trustCurrentDevice(user, req, res);
        const accessToken = await completeLogin(user, req, res, device);
        return res.json({ user: publicUser(user), accessToken });
      }

      // New device: hold the login, alert every existing device + email.
      await prisma.loginApproval.updateMany({
        where: { user_id: user.id, status: 'pending' },
        data: { status: 'expired', decided_at: new Date() },
      });
      const pendingRaw = randomToken();
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      const ua = req.headers['user-agent'] || 'unknown';
      const label = deviceLabel(ua);
      const location = locationFromReq(req);
      const approval = await prisma.loginApproval.create({
        data: {
          user_id: user.id,
          token_hash: hashToken(pendingRaw),
          device_label: label,
          user_agent: ua,
          ip: req.ip || null,
          location,
          email_code_hash: hashToken(`${user.id}:login-approval:${code}`),
          expires_at: new Date(expiresIn(APPROVAL_TTL_MIN)),
        },
      });
      await recordLoginAttempt(email, req.ip, false, {
        device_info: ua, location, outcome: 'pending_approval',
      });
      writeAudit(user.id, 'auth.login_approval_requested', { approvalId: approval.id, device: label }, req.ip);
      const where = [label, location].filter(Boolean).join(' · ');
      await createNotification({
        recipientId: user.id,
        actorId: null,
        type: 'login_approval',
        entityType: 'login_approval',
        entityId: approval.id,
        body: `New login attempt from ${where || 'a new device'} — approve or deny it`,
        allowSelf: true,
      }).catch(() => null);
      const io = getSocketIo();
      if (io) io.to(`user:${user.id}`).emit('login:approval', approvalJson(approval));
      await sendLoginApprovalEmail(user, code, {
        deviceLabel: label, location, ip: req.ip, time: new Date().toUTCString(),
      }).catch(() => null);
      return res.status(202).json({
        approvalRequired: true,
        pendingToken: pendingRaw,
        expiresAt: approval.expires_at,
        deviceLabel: label,
        location,
        message: 'New device detected. Approve this login from a device where you are already signed in, or enter the code sent to your email.',
      });
    } catch (err) {
      next(err);
    }
  }
);


// ------------------------------------------------- login approval endpoints
// Waiting device: poll with the single-use pending token it was given.
router.post(
  '/login-approval/status',
  approvalPollLimiter,
  validateBody(z.object({ pendingToken: z.string().min(10) })),
  async (req, res, next) => {
    try {
      let row = await prisma.loginApproval.findUnique({
        where: { token_hash: hashToken(req.body.pendingToken) },
      });
      if (!row) throw unauthorized('Invalid or expired login request', 'APPROVAL_NOT_FOUND');
      // Bind the pending token to the browser that started the login.
      if (row.user_agent && row.user_agent !== (req.headers['user-agent'] || 'unknown')) {
        throw unauthorized('Invalid or expired login request', 'APPROVAL_NOT_FOUND');
      }
      row = await expireApprovalIfNeeded(row);
      if (row.status === 'pending') {
        return res.json({ status: 'pending', expiresAt: row.expires_at });
      }
      if (row.status === 'denied') return res.json({ status: 'denied' });
      if (row.status === 'expired' || row.status === 'consumed') {
        return res.json({ status: 'expired' });
      }
      // approved → consume exactly once and complete the login here.
      const claimed = await prisma.loginApproval.updateMany({
        where: { id: row.id, status: 'approved' },
        data: { status: 'consumed' },
      });
      if (claimed.count !== 1) return res.json({ status: 'expired' });
      const user = await prisma.user.findUnique({ where: { id: row.user_id } });
      if (!user || !user.is_active || user.deleted_at || user.is_banned) {
        throw unauthorized('Account unavailable');
      }
      const device = await trustCurrentDevice(user, req, res);
      const accessToken = await completeLogin(user, req, res, device, 'approved');
      writeAudit(user.id, 'auth.login_approval_completed', { approvalId: row.id, via: row.decided_via }, req.ip);
      return res.json({ status: 'approved', user: publicUser(user), accessToken });
    } catch (err) {
      next(err);
    }
  }
);

// Waiting device fallback: the 6-digit code emailed to the account owner,
// so nobody is locked out when no other device is signed in.
router.post(
  '/login-approval/email-code',
  authLimiter,
  validateBody(z.object({ pendingToken: z.string().min(10), code: z.string().regex(/^\d{6}$/) })),
  async (req, res, next) => {
    try {
      let row = await prisma.loginApproval.findUnique({
        where: { token_hash: hashToken(req.body.pendingToken) },
      });
      if (!row) throw unauthorized('Invalid or expired login request', 'APPROVAL_NOT_FOUND');
      if (row.user_agent && row.user_agent !== (req.headers['user-agent'] || 'unknown')) {
        throw unauthorized('Invalid or expired login request', 'APPROVAL_NOT_FOUND');
      }
      row = await expireApprovalIfNeeded(row);
      if (row.status !== 'pending') {
        throw badRequest('This login request is no longer pending', 'APPROVAL_NOT_PENDING');
      }
      if (row.email_attempts >= 5) {
        throw badRequest('Too many incorrect codes — start the login again', 'APPROVAL_CODE_LOCKED');
      }
      const expected = hashToken(`${row.user_id}:login-approval:${req.body.code}`);
      const ok = row.email_code_hash
        && crypto.timingSafeEqual(Buffer.from(row.email_code_hash), Buffer.from(expected));
      if (!ok) {
        await prisma.loginApproval.update({
          where: { id: row.id },
          data: { email_attempts: { increment: 1 } },
        });
        writeAudit(row.user_id, 'auth.login_approval_code_failed', { approvalId: row.id }, req.ip);
        throw badRequest('Invalid code', 'INVALID_APPROVAL_CODE');
      }
      const claimed = await prisma.loginApproval.updateMany({
        where: { id: row.id, status: 'pending' },
        data: { status: 'consumed', decided_via: 'email_code', decided_at: new Date() },
      });
      if (claimed.count !== 1) throw badRequest('This login request is no longer pending', 'APPROVAL_NOT_PENDING');
      const user = await prisma.user.findUnique({ where: { id: row.user_id } });
      if (!user || !user.is_active || user.deleted_at || user.is_banned) {
        throw unauthorized('Account unavailable');
      }
      const device = await trustCurrentDevice(user, req, res);
      const accessToken = await completeLogin(user, req, res, device, 'approved');
      writeAudit(user.id, 'auth.login_approval_completed', { approvalId: row.id, via: 'email_code' }, req.ip);
      return res.json({ status: 'approved', user: publicUser(user), accessToken });
    } catch (err) {
      next(err);
    }
  }
);

// Signed-in owner: list pending requests to approve/deny.
router.get('/login-approvals', requireAuth, async (req, res, next) => {
  try {
    const rows = await prisma.loginApproval.findMany({
      where: { user_id: req.userId, status: 'pending' },
      orderBy: { created_at: 'desc' },
      take: 10,
    });
    const items = [];
    for (const row of rows) {
      const fresh = await expireApprovalIfNeeded(row);
      if (fresh.status === 'pending') items.push(approvalJson(fresh));
    }
    res.json({ items });
  } catch (err) {
    next(err);
  }
});

router.post('/login-approvals/:id/approve', requireAuth, async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) throw badRequest('Invalid approval id');
    let row = await prisma.loginApproval.findFirst({ where: { id, user_id: req.userId } });
    if (!row) throw notFound('Login request not found');
    row = await expireApprovalIfNeeded(row);
    if (row.status !== 'pending') throw badRequest('This login request is no longer pending', 'APPROVAL_NOT_PENDING');
    const claimed = await prisma.loginApproval.updateMany({
      where: { id: row.id, status: 'pending' },
      data: { status: 'approved', decided_via: 'session', decided_at: new Date() },
    });
    if (claimed.count !== 1) throw badRequest('This login request is no longer pending', 'APPROVAL_NOT_PENDING');
    writeAudit(req.userId, 'auth.login_approval_approved', { approvalId: id }, req.ip);
    res.json({ ok: true, status: 'approved' });
  } catch (err) {
    next(err);
  }
});

router.post('/login-approvals/:id/deny', requireAuth, async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) throw badRequest('Invalid approval id');
    let row = await prisma.loginApproval.findFirst({ where: { id, user_id: req.userId } });
    if (!row) throw notFound('Login request not found');
    row = await expireApprovalIfNeeded(row);
    if (row.status !== 'pending') throw badRequest('This login request is no longer pending', 'APPROVAL_NOT_PENDING');
    const claimed = await prisma.loginApproval.updateMany({
      where: { id: row.id, status: 'pending' },
      data: { status: 'denied', decided_via: 'session', decided_at: new Date() },
    });
    if (claimed.count !== 1) throw badRequest('This login request is no longer pending', 'APPROVAL_NOT_PENDING');
    await recordLoginAttempt(req.user.email, row.ip, false, {
      device_info: row.user_agent, location: row.location, outcome: 'denied',
    });
    writeAudit(req.userId, 'auth.login_approval_denied', { approvalId: id }, req.ip);
    await createNotification({
      recipientId: req.userId,
      actorId: null,
      type: 'login_denied',
      entityType: 'login_approval',
      entityId: id,
      body: 'A login attempt was denied. If this was not you, change your password.',
      allowSelf: true,
    }).catch(() => null);
    await sendLoginDeniedEmail(req.user, {
      deviceLabel: row.device_label, location: row.location, ip: row.ip,
    }).catch(() => null);
    res.json({ ok: true, status: 'denied', suggestPasswordChange: true });
  } catch (err) {
    next(err);
  }
});

// Trusted devices list + revoke (revoking also signs out its sessions).
router.get('/trusted-devices', requireAuth, async (req, res, next) => {
  try {
    const rows = await prisma.trustedDevice.findMany({
      where: { user_id: req.userId, revoked: false },
      orderBy: [{ last_used_at: 'desc' }, { created_at: 'desc' }],
      take: 50,
    });
    const raw = readDeviceCookie(req);
    const currentHash = raw ? hashToken(raw) : null;
    res.json({
      items: rows.map((d) => ({
        id: d.id,
        label: d.label,
        user_agent: d.user_agent,
        ip: d.ip,
        location: d.location,
        last_used_at: d.last_used_at,
        created_at: d.created_at,
        current: !!currentHash && d.device_token_hash === currentHash,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.delete('/trusted-devices/:id', requireAuth, async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) throw badRequest('Invalid device id');
    const device = await prisma.trustedDevice.findFirst({
      where: { id, user_id: req.userId, revoked: false },
    });
    if (!device) throw notFound('Trusted device not found');
    await prisma.trustedDevice.update({ where: { id }, data: { revoked: true } });
    const sessions = await prisma.session.findMany({
      where: { user_id: req.userId, trusted_device_id: id, revoked: false },
      select: { id: true, family_id: true },
    });
    const families = [...new Set(sessions.map((s) => sessionFamilyId(s)))];
    for (const familyId of families) {
      // eslint-disable-next-line no-await-in-loop
      await revokeSessionFamily(req.userId, familyId, 'device_revoked');
    }
    writeAudit(req.userId, 'auth.trusted_device_revoked', { deviceId: id }, req.ip);
    res.json({ ok: true, sessionsRevoked: families.length });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- refresh
router.post('/refresh', requireCookieCsrfProtection, async (req, res, next) => {
  try {
    const raw = readRefreshCookie(req);
    if (!raw) throw unauthorized('Missing refresh token');
    const session = await prisma.session.findUnique({
      where: { refresh_token_hash: hashToken(raw) },
    });
    if (!session) {
      clearRefreshCookie(req, res);
      throw unauthorized('Invalid or expired refresh token');
    }
    const familyId = sessionFamilyId(session);

    if (session.revoked) {
      // Reuse detection: a token that was already rotated away must never
      // be presented again. If it is, assume theft/replay and kill the
      // entire login family, including the current successor.
      if (session.revoked_reason === 'rotated' || session.replaced_by_id) {
        await revokeSessionFamily(session.user_id, familyId, 'refresh_reuse_detected');
        writeAudit(session.user_id, 'auth.refresh_reuse_detected', { familyId }, req.ip);
      }
      clearRefreshCookie(req, res);
      throw unauthorized('Invalid or expired refresh token', 'SESSION_REVOKED');
    }
    if (isExpired(session.expires_at)) {
      await revokeSessionFamily(session.user_id, familyId, 'expired');
      clearRefreshCookie(req, res);
      throw unauthorized('Invalid or expired refresh token', 'SESSION_REVOKED');
    }

    const user = await prisma.user.findUnique({ where: { id: session.user_id } });
    if (!user || !user.is_active || user.deleted_at || user.is_banned || !user.email_verified) {
      await revokeSessionFamily(session.user_id, familyId, 'account_unavailable');
      clearRefreshCookie(req, res);
      throw unauthorized('Account unavailable');
    }

    // Atomic rotation claim: exactly one concurrent refresh can win.
    // A loser is indistinguishable from replay, so it triggers the same
    // family revocation; the client serializes refresh across tabs with
    // the Web Locks API to avoid legitimate races.
    let successor;
    try {
      successor = await prisma.$transaction(async (tx) => {
        const claimed = await tx.session.updateMany({
          where: { id: session.id, revoked: false },
          data: { revoked: true, revoked_reason: 'rotated', last_used_at: new Date() },
        });
        if (claimed.count !== 1) {
          const err = new Error('refresh token reuse');
          err.code = 'REFRESH_REUSE';
          throw err;
        }
        const created = await createSession(user.id, req, tx, familyId);
        await tx.session.update({
          where: { id: session.id },
          data: { replaced_by_id: created.session.id },
        });
        return created;
      });
    } catch (err) {
      if (err && err.code === 'REFRESH_REUSE') {
        await revokeSessionFamily(session.user_id, familyId, 'refresh_reuse_detected');
        writeAudit(session.user_id, 'auth.refresh_reuse_detected', { familyId }, req.ip);
        clearRefreshCookie(req, res);
        throw unauthorized('Invalid or expired refresh token', 'SESSION_REVOKED');
      }
      throw err;
    }
    setRefreshCookie(req, res, successor.raw);
    res.json({
      accessToken: signAccessToken(user, successor.session.id),
      user: publicUser(user),
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- logout
router.post('/logout', requireCookieCsrfProtection, async (req, res, next) => {
  try {
    const raw = readRefreshCookie(req);
    if (raw) {
      const session = await prisma.session.findUnique({
        where: { refresh_token_hash: hashToken(raw) },
        select: { id: true, user_id: true, family_id: true },
      });
      if (session) {
        await revokeSessionFamily(session.user_id, sessionFamilyId(session), 'logout');
        writeAudit(session.user_id, 'auth.logout', {}, req.ip);
      }
    }
    clearRefreshCookie(req, res);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post('/logout-all', requireAuth, async (req, res, next) => {
  try {
    await revokeAllSessions(req.userId, 'logout_all');
    clearRefreshCookie(req, res);
    writeAudit(req.userId, 'auth.logout_all', {}, req.ip);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post('/logout-others', requireAuth, async (req, res, next) => {
  try {
    const revoked = await revokeAllSessions(
      req.userId,
      'logout_others',
      null,
      req.sessionFamilyId
    );
    writeAudit(req.userId, 'auth.logout_others', { revoked }, req.ip);
    res.json({ ok: true, revoked });
  } catch (err) {
    next(err);
  }
});

// Change password while logged in: verify the current password, revoke
// every existing session family, then issue one fresh family for this
// browser so the user stays signed in here and is signed out elsewhere.
router.post(
  '/change-password',
  requireAuth,
  authLimiter,
  validateBody(
    z.object({
      currentPassword: z.string().min(1),
      newPassword: passwordSchema,
    })
  ),
  async (req, res, next) => {
    try {
      const user = await prisma.user.findUnique({ where: { id: req.userId } });
      const ok = await bcrypt.compare(req.body.currentPassword, user.password_hash);
      if (!ok) throw unauthorized('Current password is incorrect', 'INVALID_CURRENT_PASSWORD');
      if (await bcrypt.compare(req.body.newPassword, user.password_hash)) {
        throw badRequest('New password must be different from the current password');
      }
      const password_hash = await bcrypt.hash(req.body.newPassword, 12);
      await prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: user.id }, data: { password_hash } });
        await revokeAllSessions(user.id, 'password_changed', tx);
      });
      disconnectSessionSockets({ userId: user.id });
      const device = (await recognizeDevice(user, req, res)) || (await trustCurrentDevice(user, req, res));
      const { accessToken } = await issueTokens(user, req, res, device.id);
      writeAudit(user.id, 'auth.password_changed', {}, req.ip);
      res.json({ ok: true, accessToken, user: publicUser(user), message: 'Password changed. Other sessions were signed out.' });
    } catch (err) {
      next(err);
    }
  }
);

// ---------------------------------------------------------------- email verification
router.post(
  '/verify-email',
  validateBody(z.object({ token: z.string().min(1) })),
  async (req, res, next) => {
    try {
      const row = await prisma.emailVerification.findFirst({
        where: { token_hash: hashToken(req.body.token), used: false },
      });
      if (!row || isExpired(row.expires_at)) throw badRequest('Invalid or expired verification token');
      await prisma.$transaction([
        prisma.emailVerification.update({ where: { id: row.id }, data: { used: true } }),
        prisma.user.update({ where: { id: row.user_id }, data: { email_verified: true } }),
      ]);
      writeAudit(row.user_id, 'auth.email_verified', {}, req.ip);
      res.json({ ok: true, message: 'Email verified' });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/verify-email-code',
  authLimiter,
  validateBody(z.object({ email: z.string().email(), code: z.string().regex(/^\d{6}$/) })),
  async (req, res, next) => {
    try {
      const user = await prisma.user.findUnique({
        where: { email: req.body.email.toLowerCase() },
      });
      const invalid = () =>
        badRequest(
          'Invalid or expired verification code',
          'INVALID_VERIFICATION_CODE'
        );
      if (!user || user.deleted_at) throw invalid();
      if (user.email_verified) {
        throw badRequest('Email is already verified — please log in.', 'EMAIL_ALREADY_VERIFIED');
      }
      const candidate = await prisma.emailVerification.findFirst({
        where: { user_id: user.id, used: false },
        orderBy: { created_at: 'desc' },
      });
      if (!candidate || isExpired(candidate.expires_at)) throw invalid();
      if (candidate.token_hash !== hashToken(`${user.id}:verify:${req.body.code}`)) {
        await prisma.$executeRaw`UPDATE "email_verifications" SET "attempts" = "attempts" + 1, "used" = ("attempts" + 1 >= 5) WHERE "id" = ${candidate.id}`;
        throw invalid();
      }
      const verified = await prisma.$transaction(async (tx) => {
        await tx.emailVerification.update({ where: { id: candidate.id }, data: { used: true } });
        return tx.user.update({ where: { id: user.id }, data: { email_verified: true } });
      });
      writeAudit(user.id, 'auth.email_verified', {}, req.ip);
      const device = await trustCurrentDevice(verified, req, res);
      const { accessToken } = await issueTokens(verified, req, res, device.id);
      res.json({ ok: true, user: publicUser(verified), accessToken, message: 'Email verified' });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/resend-verification-code',
  authLimiter,
  validateBody(z.object({ email: z.string().email() })),
  async (req, res, next) => {
    try {
      const user = await prisma.user.findUnique({
        where: { email: req.body.email.toLowerCase() },
      });
      if (user && !user.email_verified && !user.deleted_at) {
        const wait = await verificationResendWaitSec(user.id);
        if (wait > 0) {
          return res.status(429).json({
            error: {
              code: 'RESEND_COOLDOWN',
              message: `Please wait ${wait} seconds before requesting a new code`,
            },
            retryAfterSeconds: wait,
          });
        }
        const { mail } = await createEmailVerificationCode(user);
        if (!mail?.sent) {
          return res.status(502).json({
            error: {
              code: 'EMAIL_SEND_FAILED',
              message: 'The verification email could not be sent right now. Try again in a few minutes, or contact the admin to activate your account.',
            },
          });
        }
      }
      // Generic response either way (no account-existence leak beyond
      // the cooldown case above, which only triggers for a real
      // unverified account that just received a code).
      res.json({ ok: true, message: 'If that email needs verification, a code was sent.' });
    } catch (err) {
      next(err);
    }
  }
);

router.post('/resend-verification', requireAuth, async (req, res, next) => {
  try {
    if (req.user.email_verified) return res.json({ ok: true, message: 'Email already verified' });
    const { mail } = await createEmailVerificationCode(req.user);
    if (!mail?.sent) {
      return res.status(502).json({
        error: { code: 'EMAIL_SEND_FAILED', message: 'The verification email could not be sent right now. Try again in a few minutes.' },
      });
    }
    res.json({ ok: true, message: 'Verification code sent' });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- password reset
router.post(
  '/forgot-password',
  authLimiter,
  validateBody(z.object({ email: z.string().email() })),
  async (req, res, next) => {
    try {
      const user = await prisma.user.findUnique({
        where: { email: req.body.email.toLowerCase() },
      });
      if (user) {
        const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
        await prisma.passwordReset.updateMany({
          where: { user_id: user.id, used: false },
          data: { used: true },
        });
        await prisma.passwordReset.create({
          data: {
            user_id: user.id,
            token_hash: hashToken(`${user.id}:${code}`),
            expires_at: new Date(expiresIn(15)),
          },
        });
        await sendPasswordResetEmail(user, code);
      }
      res.json({ ok: true, message: 'If an account exists for that email, a reset code was sent.' });
    } catch (err) {
      next(err);
    }
  }
);

// Shared code check for verify-reset-code + reset-password.
// Wrong attempts count toward the same 5-attempt cap; returns the row or null.
async function checkResetCode(email, code) {
  const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
  if (!user) return null;
  const candidate = await prisma.passwordReset.findFirst({
    where: { user_id: user.id, used: false },
    orderBy: { created_at: 'desc' },
  });
  if (!candidate || isExpired(candidate.expires_at)) return null;
  if (candidate.token_hash !== hashToken(`${user.id}:${code}`)) {
    await prisma.$executeRaw`UPDATE "password_resets" SET "attempts" = "attempts" + 1, "used" = ("attempts" + 1 >= 5) WHERE "id" = ${candidate.id}`;
    return null;
  }
  return candidate;
}

// Short-lived single-purpose token issued after the code is verified (step 2 -> 3).
// Single-use: it references the password_resets row, which is marked used on reset.
function signResetToken(row) {
  return jwt.sign(
    { sub: row.user_id, purpose: 'password_reset', rid: row.id },
    process.env.JWT_ACCESS_SECRET || 'dev-access-secret-change-me',
    { expiresIn: '10m' }
  );
}

router.post(
  '/verify-reset-code',
  authLimiter,
  validateBody(z.object({ email: z.string().email(), code: z.string().regex(/^\d{6}$/) })),
  async (req, res, next) => {
    try {
      const row = await checkResetCode(req.body.email, req.body.code);
      if (!row) throw badRequest('Invalid or expired reset code');
      res.json({ ok: true, resetToken: signResetToken(row) });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/reset-password',
  authLimiter,
  validateBody(
    z.object({
      email: z.string().email().optional(),
      code: z.string().regex(/^\d{6}$/).optional(),
      token: z.string().min(1).optional(),
      resetToken: z.string().min(1).optional(),
      password: passwordSchema,
    }).refine((b) => (b.email && b.code) || b.token || b.resetToken, { message: 'Provide email + code' })
  ),
  async (req, res, next) => {
    try {
      let row = null;
      if (req.body.resetToken) {
        let payload;
        try {
          payload = jwt.verify(
            req.body.resetToken,
            process.env.JWT_ACCESS_SECRET || 'dev-access-secret-change-me'
          );
        } catch (e) {
          throw badRequest('Invalid or expired reset token');
        }
        if (payload.purpose !== 'password_reset') throw badRequest('Invalid or expired reset token');
        row = await prisma.passwordReset.findFirst({
          where: { id: payload.rid, user_id: payload.sub, used: false },
        });
        if (!row || isExpired(row.expires_at)) throw badRequest('Invalid or expired reset token');
      } else if (req.body.email && req.body.code) {
        row = await checkResetCode(req.body.email, req.body.code);
        if (!row) throw badRequest('Invalid or expired reset code');
      } else {
        row = await prisma.passwordReset.findFirst({
          where: { token_hash: hashToken(req.body.token), used: false },
        });
        if (!row || isExpired(row.expires_at)) {
          throw badRequest('Invalid or expired reset token');
        }
      }
      const password_hash = await bcrypt.hash(req.body.password, 12);
      await prisma.$transaction([
        prisma.passwordReset.update({ where: { id: row.id }, data: { used: true } }),
        prisma.user.update({ where: { id: row.user_id }, data: { password_hash } }),
        prisma.session.updateMany({ where: { user_id: row.user_id, revoked: false }, data: { revoked: true, revoked_reason: 'password_reset' } }),
        prisma.loginApproval.updateMany({ where: { user_id: row.user_id, status: 'pending' }, data: { status: 'denied', decided_at: new Date() } }),
      ]);
      disconnectSessionSockets({ userId: row.user_id });
      clearRefreshCookie(req, res);
      writeAudit(row.user_id, 'auth.password_reset', {}, req.ip);
      res.json({ ok: true, message: 'Password reset. Please log in again.' });
    } catch (err) {
      next(err);
    }
  }
);

// ---------------------------------------------------------------- 2FA (TOTP)
router.post('/2fa/setup', requireAuth, async (req, res, next) => {
  try {
    if (req.user.totp_enabled) throw conflict('Two-factor authentication is already enabled');
    const secret = speakeasy.generateSecret({
      name: `Social Platform (${req.user.email})`,
      length: 32,
    });
    await prisma.user.update({
      where: { id: req.userId },
      data: { totp_secret: secret.base32 },
    });
    res.json({ secret: secret.base32, otpauth_url: secret.otpauth_url });
  } catch (err) {
    next(err);
  }
});

router.post(
  '/2fa/verify',
  requireAuth,
  validateBody(z.object({ token: z.string().min(6).max(8) })),
  async (req, res, next) => {
    try {
      const user = await prisma.user.findUnique({
        where: { id: req.userId },
        select: { totp_secret: true },
      });
      if (!user.totp_secret) throw badRequest('Run /2fa/setup first');
      const valid = speakeasy.totp.verify({
        secret: user.totp_secret,
        encoding: 'base32',
        token: req.body.token,
        window: 1,
      });
      if (!valid) throw unauthorized('Invalid two-factor code', 'INVALID_TOTP');
      await prisma.user.update({
        where: { id: req.userId },
        data: { totp_enabled: true },
      });
      writeAudit(req.userId, 'auth.2fa_enabled', {}, req.ip);
      res.json({ ok: true, message: 'Two-factor authentication enabled' });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/2fa/disable',
  requireAuth,
  validateBody(z.object({ password: z.string().min(1), token: z.string().min(6).max(8).optional() })),
  async (req, res, next) => {
    try {
      const user = await prisma.user.findUnique({ where: { id: req.userId } });
      const ok = await bcrypt.compare(req.body.password, user.password_hash);
      if (!ok) throw unauthorized('Invalid password');
      if (user.totp_enabled) {
        if (!req.body.token) throw unauthorized('Two-factor code required', 'TOTP_REQUIRED');
        const valid = speakeasy.totp.verify({
          secret: user.totp_secret,
          encoding: 'base32',
          token: req.body.token,
          window: 1,
        });
        if (!valid) throw unauthorized('Invalid two-factor code', 'INVALID_TOTP');
      }
      await prisma.user.update({
        where: { id: req.userId },
        data: { totp_enabled: false, totp_secret: null },
      });
      writeAudit(req.userId, 'auth.2fa_disabled', {}, req.ip);
      res.json({ ok: true, message: 'Two-factor authentication disabled' });
    } catch (err) {
      next(err);
    }
  }
);

// ---------------------------------------------------------------- sessions
router.get('/sessions', requireAuth, async (req, res, next) => {
  try {
    const rows = await prisma.session.findMany({
      where: {
        user_id: req.userId,
        revoked: false,
        expires_at: { gt: new Date() },
      },
      select: {
        id: true,
        family_id: true,
        device_info: true,
        ip: true,
        created_at: true,
        last_used_at: true,
        expires_at: true,
      },
      orderBy: [{ last_used_at: 'desc' }, { created_at: 'desc' }, { id: 'desc' }],
      take: 100,
    });
    // One row per login family (the newest active successor). Never expose
    // token hashes or family ids to the client.
    const byFamily = new Map();
    for (const row of rows) {
      const familyId = sessionFamilyId(row);
      if (!byFamily.has(familyId)) byFamily.set(familyId, { row, familyId });
    }
    const sessions = [...byFamily.values()].map(({ row, familyId }) => ({
      id: row.id,
      device_info: row.device_info,
      ip: row.ip,
      created_at: row.created_at,
      last_used_at: row.last_used_at,
      expires_at: row.expires_at,
      revoked: false,
      current: familyId === req.sessionFamilyId,
    }));
    res.json({ items: sessions });
  } catch (err) {
    next(err);
  }
});

router.delete('/sessions/:id', requireAuth, async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) throw badRequest('Invalid session id');
    const session = await prisma.session.findFirst({
      where: { id, user_id: req.userId },
      select: { id: true, family_id: true },
    });
    if (!session) throw notFound('Session not found');
    const familyId = sessionFamilyId(session);
    await revokeSessionFamily(req.userId, familyId, 'session_revoked');
    if (familyId === req.sessionFamilyId) clearRefreshCookie(req, res);
    writeAudit(req.userId, 'auth.session_revoked', { sessionId: id }, req.ip);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- login history
router.get('/login-history', requireAuth, async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const email = req.user.email;
    const [attempts, total, audit, approvals] = await Promise.all([
      prisma.loginAttempt.findMany({
        where: { email },
        select: { id: true, email: true, ip: true, success: true, device_info: true, location: true, outcome: true, attempted_at: true },
        orderBy: { attempted_at: 'desc' },
        take: limit,
        skip: offset,
      }),
      prisma.loginAttempt.count({ where: { email } }),
      prisma.auditLog.findMany({
        where: { user_id: req.userId, action: { startsWith: 'auth.' } },
        select: { id: true, action: true, details: true, ip: true, created_at: true },
        orderBy: { created_at: 'desc' },
        take: 20,
      }),
      prisma.loginApproval.findMany({
        where: { user_id: req.userId },
        orderBy: { created_at: 'desc' },
        take: 20,
      }),
    ]);
    res.json({
      ...pageResponse(
        attempts.map((a) => ({ ...a, success: !!a.success })),
        total,
        { page, limit }
      ),
      audit,
      approvals: approvals.map(approvalJson),
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- deactivate / delete
router.post(
  '/deactivate',
  requireAuth,
  validateBody(z.object({ password: z.string().min(1) })),
  async (req, res, next) => {
    try {
      const ok = await bcrypt.compare(req.body.password, req.user.password_hash);
      if (!ok) throw unauthorized('Invalid password');
      await prisma.$transaction([
        prisma.user.update({ where: { id: req.userId }, data: { is_active: false } }),
        prisma.session.updateMany({ where: { user_id: req.userId, revoked: false }, data: { revoked: true, revoked_reason: 'account_disabled' } }),
      ]);
      writeAudit(req.userId, 'auth.deactivated', {}, req.ip);
      disconnectSessionSockets({ userId: req.userId });
      clearRefreshCookie(req, res);
      res.json({ ok: true, message: 'Account deactivated' });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/delete-account',
  requireAuth,
  validateBody(z.object({ password: z.string().min(1) })),
  async (req, res, next) => {
    try {
      const ok = await bcrypt.compare(req.body.password, req.user.password_hash);
      if (!ok) throw unauthorized('Invalid password');
      // Anonymize: keep posts/content intact (they are public records) but
      // strip every personal identifier from the account itself.
      const anonEmail = `deleted_${req.userId}@deleted.local`;
      const anonUsername = `deleted_user_${req.userId}`;
      const randomHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 12);
      await prisma.$transaction([
        prisma.user.update({
          where: { id: req.userId },
          data: {
            username: anonUsername,
            email: anonEmail,
            password_hash: randomHash,
            display_name: 'Deleted user',
            bio: null,
            avatar_url: null,
            cover_url: null,
            website: null,
            location: null,
            totp_secret: null,
            totp_enabled: false,
            is_active: false,
            deleted_at: new Date(),
          },
        }),
        prisma.session.updateMany({ where: { user_id: req.userId, revoked: false }, data: { revoked: true, revoked_reason: 'account_disabled' } }),
        prisma.emailVerification.deleteMany({ where: { user_id: req.userId } }),
        prisma.passwordReset.deleteMany({ where: { user_id: req.userId } }),
      ]);
      writeAudit(null, 'auth.account_deleted', { userId: req.userId }, req.ip);
      disconnectSessionSockets({ userId: req.userId });
      clearRefreshCookie(req, res);
      res.json({ ok: true, message: 'Account deleted and anonymized' });
    } catch (err) {
      next(err);
    }
  }
);

module.exports = router;
