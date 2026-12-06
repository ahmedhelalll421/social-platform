const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const speakeasy = require('speakeasy');
const jwt = require('jsonwebtoken');
const prisma = require('../db/prisma');
const { z, validateBody } = require('../middleware/validate');
const { requireAuth, signAccessToken } = require('../middleware/auth');
const { authLimiter, loginLimiter, usernameCheckLimiter } = require('../middleware/rateLimit');
const { writeAudit } = require('../middleware/audit');
const { hashToken, randomToken, expiresIn, isExpired } = require('../utils/tokens');
const { publicUser } = require('../utils/users');
const { sendVerificationCodeEmail, sendPasswordResetEmail } = require('../services/mail');
const { ApiError, badRequest, unauthorized, forbidden, notFound, conflict } = require('../middleware/errorHandler');
const { parsePagination, pageResponse } = require('../utils/pagination');

const router = express.Router();

const REFRESH_COOKIE = 'refresh_token';
const REFRESH_DAYS = 7;
const LOCKOUT_THRESHOLD = 5; // failed attempts
const LOCKOUT_WINDOW_MIN = 15;

const passwordSchema = z.string().min(8, 'Password must be at least 8 characters');

function setRefreshCookie(res, token) {
  res.cookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/api/auth',
    maxAge: REFRESH_DAYS * 24 * 60 * 60 * 1000,
  });
}

function clearRefreshCookie(res) {
  res.clearCookie(REFRESH_COOKIE, { path: '/api/auth' });
}

/** Creates a session row + returns the raw refresh token. */
async function createSession(userId, req, tx) {
  const raw = randomToken();
  const client = tx || prisma;
  await client.session.create({
    data: {
      user_id: userId,
      refresh_token_hash: hashToken(raw),
      device_info: req.headers['user-agent'] || null,
      ip: req.ip || null,
      expires_at: new Date(expiresIn(REFRESH_DAYS * 24 * 60)),
    },
  });
  return raw;
}

async function issueTokens(user, req, res) {
  const accessToken = signAccessToken(user);
  const refreshToken = await createSession(user.id, req);
  setRefreshCookie(res, refreshToken);
  return { accessToken };
}

async function recordLoginAttempt(email, ip, success) {
  await prisma.loginAttempt.create({
    data: {
      email: email ? email.toLowerCase() : null,
      ip: ip || null,
      success: !!success,
    },
  });
}

async function failedAttemptsInWindow(email) {
  return prisma.loginAttempt.count({
    where: {
      email: email.toLowerCase(),
      success: false,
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
  await sendVerificationCodeEmail(user, code);
  return code;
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
        },
      });
      await prisma.userSetting.upsert({
        where: { user_id: user.id },
        update: {},
        create: { user_id: user.id },
      });
      await createEmailVerificationCode(user);
      writeAudit(user.id, 'auth.register', { username }, req.ip);
      // No session until the email code is verified.
      res.status(201).json({
        user: publicUser(user),
        verificationRequired: true,
        email: user.email,
        message:
          'Account created. Enter the 6-digit code sent to your email to activate it. · تم إنشاء الحساب، أدخل الكود المرسل إلى إيميلك لتفعيله',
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

      const passwordOk = user ? await bcrypt.compare(password, user.password_hash) : false;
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

      if (!user.email_verified) {
        // Correct password but email not verified yet: no session.
        // Send a fresh code if the cooldown allows, then tell the
        // client to show the code-entry screen.
        if ((await verificationResendWaitSec(user.id)) === 0) {
          await createEmailVerificationCode(user);
        }
        writeAudit(user.id, 'auth.login_unverified', {}, req.ip);
        throw forbidden(
          'Please verify your email first — enter the code sent to your email. · أكّد إيميلك الأول، أدخل الكود المرسل إليك',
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

      await recordLoginAttempt(email, req.ip, true);
      writeAudit(user.id, 'auth.login', {}, req.ip);
      const { accessToken } = await issueTokens(user, req, res);
      res.json({ user: publicUser(user), accessToken });
    } catch (err) {
      next(err);
    }
  }
);

// ---------------------------------------------------------------- refresh
router.post('/refresh', async (req, res, next) => {
  try {
    const raw = req.cookies && req.cookies[REFRESH_COOKIE];
    if (!raw) throw unauthorized('Missing refresh token');
    const session = await prisma.session.findUnique({
      where: { refresh_token_hash: hashToken(raw) },
    });
    if (!session || session.revoked || isExpired(session.expires_at)) {
      throw unauthorized('Invalid or expired refresh token');
    }
    const user = await prisma.user.findUnique({ where: { id: session.user_id } });
    if (!user || !user.is_active || user.deleted_at || user.is_banned || !user.email_verified) {
      throw unauthorized('Account unavailable');
    }
    // Rotation: revoke the old session, issue a new one.
    const nextRaw = await prisma.$transaction(async (tx) => {
      await tx.session.update({ where: { id: session.id }, data: { revoked: true } });
      return createSession(user.id, req, tx);
    });
    setRefreshCookie(res, nextRaw);
    res.json({ accessToken: signAccessToken(user), user: publicUser(user) });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- logout
router.post('/logout', async (req, res, next) => {
  try {
    const raw = req.cookies && req.cookies[REFRESH_COOKIE];
    if (raw) {
      await prisma.session.updateMany({
        where: { refresh_token_hash: hashToken(raw) },
        data: { revoked: true },
      });
    }
    clearRefreshCookie(res);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post('/logout-all', requireAuth, async (req, res, next) => {
  try {
    await prisma.session.updateMany({
      where: { user_id: req.userId },
      data: { revoked: true },
    });
    clearRefreshCookie(res);
    writeAudit(req.userId, 'auth.logout_all', {}, req.ip);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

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
          'Invalid or expired verification code · الكود غير صحيح أو منتهي الصلاحية',
          'INVALID_VERIFICATION_CODE'
        );
      if (!user || user.deleted_at) throw invalid();
      if (user.email_verified) {
        throw badRequest('Email is already verified — please log in. · الإيميل مؤكد بالفعل، سجّل دخولك', 'EMAIL_ALREADY_VERIFIED');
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
      const { accessToken } = await issueTokens(verified, req, res);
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
              message: `Please wait ${wait} seconds before requesting a new code · استنى ${wait} ثانية قبل طلب كود جديد`,
            },
            retryAfterSeconds: wait,
          });
        }
        await createEmailVerificationCode(user);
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
    await createEmailVerificationCode(req.user);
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
        prisma.session.updateMany({ where: { user_id: row.user_id }, data: { revoked: true } }),
      ]);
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
      if (user.totp_enabled && req.body.token) {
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
    const currentHash = req.cookies && req.cookies[REFRESH_COOKIE] ? hashToken(req.cookies[REFRESH_COOKIE]) : null;
    const rows = await prisma.session.findMany({
      where: { user_id: req.userId },
      select: { id: true, device_info: true, ip: true, created_at: true, expires_at: true, revoked: true, refresh_token_hash: true },
      orderBy: { created_at: 'desc' },
      take: 50,
    });
    // Don't leak the hash; flag the current session instead.
    const sessions = rows.map((s) => ({
      id: s.id,
      device_info: s.device_info,
      ip: s.ip,
      created_at: s.created_at,
      expires_at: s.expires_at,
      revoked: !!s.revoked,
      current: currentHash ? s.refresh_token_hash === currentHash : false,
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
      select: { id: true },
    });
    if (!session) throw notFound('Session not found');
    await prisma.session.update({ where: { id }, data: { revoked: true } });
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
    const [attempts, total, audit] = await Promise.all([
      prisma.loginAttempt.findMany({
        where: { email },
        select: { id: true, email: true, ip: true, success: true, attempted_at: true },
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
    ]);
    res.json({
      ...pageResponse(
        attempts.map((a) => ({ ...a, success: !!a.success })),
        total,
        { page, limit }
      ),
      audit,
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
        prisma.session.updateMany({ where: { user_id: req.userId }, data: { revoked: true } }),
      ]);
      writeAudit(req.userId, 'auth.deactivated', {}, req.ip);
      clearRefreshCookie(res);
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
        prisma.session.updateMany({ where: { user_id: req.userId }, data: { revoked: true } }),
        prisma.emailVerification.deleteMany({ where: { user_id: req.userId } }),
        prisma.passwordReset.deleteMany({ where: { user_id: req.userId } }),
      ]);
      writeAudit(null, 'auth.account_deleted', { userId: req.userId }, req.ip);
      clearRefreshCookie(res);
      res.json({ ok: true, message: 'Account deleted and anonymized' });
    } catch (err) {
      next(err);
    }
  }
);

module.exports = router;
