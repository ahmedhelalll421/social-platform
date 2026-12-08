const jwt = require('jsonwebtoken');
const prisma = require('../db/prisma');
const { unauthorized, forbidden } = require('./errorHandler');

function accessSecret() {
  return process.env.JWT_ACCESS_SECRET || 'dev-access-secret-change-me';
}

/**
 * Access tokens are short-lived AND bound to one server-side session row.
 * The `sid` claim is what makes logout / session revoke / password change
 * take effect immediately instead of waiting for the JWT to expire.
 */
function signAccessToken(user, sessionId) {
  if (!Number.isInteger(sessionId)) {
    throw new Error('signAccessToken requires a session id');
  }
  return jwt.sign(
    { sub: user.id, username: user.username, role: user.role, sid: sessionId },
    accessSecret(),
    { expiresIn: '15m', algorithm: 'HS256' }
  );
}

function verifyAccessToken(token) {
  return jwt.verify(token, accessSecret(), { algorithms: ['HS256'] });
}

function bearerToken(req) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7) : null;
}

/**
 * Resolve a Bearer token to { user, session } only when the JWT is valid
 * and its session row is still active for that exact user. Session tokens
 * in URLs/query strings are never accepted here.
 */
async function authenticateBearer(token) {
  const payload = verifyAccessToken(token);
  const userId = Number(payload.sub);
  const sessionId = Number(payload.sid);
  if (!Number.isInteger(userId) || !Number.isInteger(sessionId)) {
    throw unauthorized('Invalid access token');
  }
  const [user, session] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId } }),
    prisma.session.findUnique({ where: { id: sessionId } }),
  ]);
  if (!user) throw unauthorized('User not found');
  if (
    !session ||
    session.user_id !== user.id ||
    session.revoked ||
    new Date(session.expires_at).getTime() <= Date.now()
  ) {
    throw unauthorized('Session revoked or expired', 'SESSION_REVOKED');
  }
  if (!user.is_active || user.deleted_at) {
    throw unauthorized('Account is deactivated', 'ACCOUNT_DEACTIVATED');
  }
  if (user.is_banned) throw forbidden('Account is banned', 'ACCOUNT_BANNED');
  if (!user.email_verified) throw forbidden('Email is not verified', 'EMAIL_NOT_VERIFIED');
  return { user, session, payload };
}

/** Loads req.user from a Bearer access JWT bound to an active session. */
async function requireAuth(req, _res, next) {
  // Developer API (/api/v1) authenticates with API keys and sets
  // req.user/req.userId + req.apiKeyAuth before dispatching here.
  if (req.apiKeyAuth && req.user) return next();
  const token = bearerToken(req);
  if (!token) return next(unauthorized('Missing access token'));
  try {
    const { user, session } = await authenticateBearer(token);
    req.user = user;
    req.userId = user.id;
    req.sessionId = session.id;
    req.sessionFamilyId = session.family_id || `legacy-${session.id}`;
    // Best-effort presence stamp, throttled to once a minute so every
    // authenticated request is not also a write; never blocks.
    if (!user.last_seen_at || Date.now() - new Date(user.last_seen_at).getTime() > 60_000) {
      prisma.user
        .update({ where: { id: user.id }, data: { last_seen_at: new Date() } })
        .catch(() => {});
    }
    return next();
  } catch (err) {
    if (err && err.status) return next(err);
    return next(unauthorized('Invalid or expired access token'));
  }
}

/** Like requireAuth, but a missing/invalid token just leaves req.user unset. */
async function optionalAuth(req, _res, next) {
  if (req.apiKeyAuth && req.user) return next();
  const token = bearerToken(req);
  if (!token) return next();
  try {
    const { user, session } = await authenticateBearer(token);
    req.user = user;
    req.userId = user.id;
    req.sessionId = session.id;
    req.sessionFamilyId = session.family_id || `legacy-${session.id}`;
  } catch (_) {
    // Ignore invalid/revoked tokens for optional auth; never fall back to
    // any token supplied in the URL.
  }
  return next();
}

/** requireAuth + role check. Usage: requireRole('admin', 'super_admin'). */
function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.user) return next(unauthorized('Missing access token'));
    if (!roles.includes(req.user.role)) {
      return next(forbidden(`Requires role: ${roles.join(' or ')}`));
    }
    return next();
  };
}

module.exports = {
  requireAuth,
  optionalAuth,
  requireRole,
  signAccessToken,
  verifyAccessToken,
  authenticateBearer,
};
