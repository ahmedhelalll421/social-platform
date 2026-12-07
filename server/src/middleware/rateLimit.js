// Rate limiting (contract: auth 10/15min, login 5/15min, general API
// 300/15min). When REDIS_URL is set the counters live in Redis
// (rate-limit-redis) so limits are shared across instances; otherwise the
// built-in in-memory store is used. If Redis goes down after boot the
// store fails OPEN (requests are allowed, error logged once a minute)
// rather than 500ing the whole API — a degraded limiter is better than a
// down API; the outage is visible in logs and in /api/health via Redis.
const rateLimit = require('express-rate-limit');

function limitError(_req, res) {
  res.status(429).json({
    error: { code: 'RATE_LIMITED', message: 'Too many requests, please try again later' },
  });
}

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

/** Contract: auth endpoints 10 req / 15 min per IP. */
const authLimiter = rateLimit(limiterOptions({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skip: skipInTest,
}, 'rl:auth:'));

/** Contract: login 5 req / 15 min per IP. */
const loginLimiter = rateLimit(limiterOptions({
  windowMs: 15 * 60 * 1000,
  max: 5,
  skip: skipInTest,
}, 'rl:login:'));

/** Contract: general API 300 req / 15 min per user/IP. */
const apiLimiter = rateLimit(limiterOptions({
  windowMs: 15 * 60 * 1000,
  max: 300,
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
    return req.ip;
  },
}, 'rl:api:'));

/** Public username-availability check on the register page (debounced typing). */
const usernameCheckLimiter = rateLimit(limiterOptions({
  windowMs: 15 * 60 * 1000,
  max: 120,
  skip: skipInTest,
}, 'rl:username-check:'));

/** Login-approval polling from the waiting device (every ~3s, max 10 min). */
const approvalPollLimiter = rateLimit(limiterOptions({
  windowMs: 15 * 60 * 1000,
  max: 300,
  skip: skipInTest,
}, 'rl:approval-poll:'));

module.exports = { authLimiter, loginLimiter, apiLimiter, usernameCheckLimiter, approvalPollLimiter };
