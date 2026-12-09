// Rate limiting (auth 30/15min/IP, login failed-only 10/15min/IP+email
// + 60/15min/IP, general API 1200/15min/user-or-IP). When REDIS_URL is set the counters live in Redis
// (rate-limit-redis) so limits are shared across instances; otherwise the
// built-in in-memory store is used. If Redis goes down after boot the
// store fails OPEN (requests are allowed, error logged once a minute)
// rather than 500ing the whole API — a degraded limiter is better than a
// down API; the outage is visible in logs and in /api/health via Redis.
const rateLimit = require('express-rate-limit');

function limitError(req, res) {
  const reset = req.rateLimit && req.rateLimit.resetTime;
  const retryAfterSec = reset ? Math.max(1, Math.ceil((new Date(reset) - Date.now()) / 1000)) : 60;
  res.set('Retry-After', String(retryAfterSec));
  const mins = Math.ceil(retryAfterSec / 60);
  res.status(429).json({
    error: {
      code: 'RATE_LIMITED',
      message: `Too many attempts. Please try again in ${mins} minute${mins === 1 ? '' : 's'}.`,
      retryAfterSec,
    },
  });
}

/**
 * Real client IP behind Cloudflare + Render. With `trust proxy: 1`,
 * req.ip can resolve to a shared Cloudflare edge / proxy address, so
 * unrelated users (and whole mobile-carrier CGNAT pools) share one
 * rate-limit bucket and lock each other out — the 9 Dec 2026 login
 * lockout. Cloudflare sets CF-Connecting-IP to the true client; prefer
 * it, fall back to req.ip. IPv6 addresses are bucketed by /64 so a
 * client cannot rotate through its own subnet to evade limits.
 * (Header spoofing only weakens the per-IP layer; the per-account DB
 * lockout in routes/auth.js still caps guessing per email.)
 */
function clientIp(req) {
  const cf = req.headers && req.headers['cf-connecting-ip'];
  const raw = (typeof cf === 'string' && cf.trim()) || req.ip || 'unknown';
  const ip = String(raw).trim().toLowerCase();
  if (ip.includes(':')) return ip.split(':').slice(0, 4).join(':') + '::/64';
  return ip;
}

const ipKey = (req) => clientIp(req);
const ipEmailKey = (req) => {
  const email = req.body && typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  return email ? `${clientIp(req)}|${email}` : clientIp(req);
};

// Tests (NODE_ENV=test) run many requests from one IP in seconds; the
// lockout test in particular needs >5 login attempts. Rate limiting is a
// production guard, not test behaviour, so it is skipped in test env.
const skipInTest = () => process.env.NODE_ENV === 'test';

let redisStoreLogged = false;

/**
 * Build a Redis-backed store, or null when Redis is not configured.
 * Each limiter gets its OWN key prefix: the three limiters (auth 10,
 * login 5, general 300) have different maxima, so sharing one counter
 * would make the strictest limit fire for every route.
 */
function redisStore(prefix) {
  if (process.env.NODE_ENV === 'test' || !process.env.REDIS_URL) return null;
  try {
    // eslint-disable-next-line global-require
    const { RedisStore } = require('rate-limit-redis');
    // eslint-disable-next-line global-require
    const { getRedisClient } = require('../services/redis');
    const client = getRedisClient();
    if (!client) return null;
    let lastErrorLog = 0;
    return new RedisStore({
      prefix,
      sendCommand: async (...args) => {
        try {
          return await client.call(...args);
        } catch (e) {
          // Fail open: Redis down must not take the API down. The Lua
          // increment script returns [totalHits, resetTimeMs]; returning
          // [1, now+window] makes the request look like the first hit.
          const now = Date.now();
          if (now - lastErrorLog > 60 * 1000) {
            lastErrorLog = now;
            console.error('[rateLimit] Redis store error, failing open:', e.message);
          }
          const cmd = String(args[0] || '').toUpperCase();
          if (cmd === 'EVALSHA' || cmd === 'EVAL') return [1, now + 15 * 60 * 1000];
          if (cmd === 'SCRIPT') return '0';
          return 1;
        }
      },
    });
  } catch (e) {
    if (!redisStoreLogged) {
      redisStoreLogged = true;
      console.error('[rateLimit] Redis store unavailable, using in-memory store:', e.message);
    }
    return null;
  }
}

function limiterOptions(extra, prefix) {
  const store = redisStore(prefix);
  return { standardHeaders: true, legacyHeaders: false, handler: limitError, ...(store ? { store } : {}), ...extra };
}

/**
 * Auth endpoints (register, forgot/reset password, verify code):
 * 30 req / 15 min per client IP. Was 10 per (possibly shared proxy)
 * IP, which locked out legitimate users behind CGNAT/Cloudflare.
 */
const authLimiter = rateLimit(limiterOptions({
  windowMs: 15 * 60 * 1000,
  max: 30,
  skip: skipInTest,
  keyGenerator: ipKey,
}, 'rl:auth:'));

/**
 * Login: two layers, FAILED attempts only (successful logins never
 * count — previously 5 total attempts/15min per shared IP, successes
 * included, locked the owner out after installing the PWA).
 *  - per IP+email: 10 failed / 15 min (credential guessing vs one account)
 *  - per IP: 60 failed / 15 min (credential stuffing across accounts)
 * The DB account lockout (5 failed / 15 min per email, routes/auth.js)
 * remains the strictest per-account guard.
 */
const loginAccountLimiter = rateLimit(limiterOptions({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skip: skipInTest,
  skipSuccessfulRequests: true,
  keyGenerator: ipEmailKey,
}, 'rl:login:'));
const loginIpLimiter = rateLimit(limiterOptions({
  windowMs: 15 * 60 * 1000,
  max: 60,
  skip: skipInTest,
  skipSuccessfulRequests: true,
  keyGenerator: ipKey,
}, 'rl:login-ip:'));
const loginLimiter = [loginIpLimiter, loginAccountLimiter];

/** General API: 1200 req / 15 min per user/IP (polling-heavy app). */
const apiLimiter = rateLimit(limiterOptions({
  windowMs: 15 * 60 * 1000,
  max: 1200,
  skip: skipInTest,
  keyGenerator: (req) => {
    // Key on the authenticated user id when a Bearer token is present.
    // (Do NOT slice the token: all JWTs share the same base64 header,
    // so a prefix slice puts every user in one bucket. Decoding here is
    // keying only — real verification happens in the auth middleware.)
    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) {
      try {
        // eslint-disable-next-line global-require
        const jwt = require('jsonwebtoken');
        const payload = jwt.decode(auth.slice(7));
        if (payload && (payload.id || payload.userId || payload.sub)) {
          return `user:${payload.id || payload.userId || payload.sub}`;
        }
      } catch (_) { /* fall through to IP keying */ }
      return `token:${auth.slice(7, 27)}`;
    }
    return clientIp(req);
  },
}, 'rl:api:'));

/** Public username-availability check on the register page (debounced typing). */
const usernameCheckLimiter = rateLimit(limiterOptions({
  windowMs: 15 * 60 * 1000,
  max: 120,
  skip: skipInTest,
  keyGenerator: ipKey,
}, 'rl:username-check:'));

/** Login-approval polling from the waiting device (every ~3s, max 10 min). */
const approvalPollLimiter = rateLimit(limiterOptions({
  windowMs: 15 * 60 * 1000,
  max: 300,
  skip: skipInTest,
  keyGenerator: ipKey,
}, 'rl:approval-poll:'));

module.exports = { authLimiter, loginLimiter, apiLimiter, usernameCheckLimiter, approvalPollLimiter };
