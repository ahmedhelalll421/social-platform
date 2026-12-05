const jwt = require('jsonwebtoken');
const prisma = require('../db/prisma');
const { unauthorized, forbidden } = require('./errorHandler');

function accessSecret() {
  return process.env.JWT_ACCESS_SECRET || 'dev-access-secret-change-me';
}

function signAccessToken(user) {
  return jwt.sign(
    { sub: user.id, username: user.username, role: user.role },
    accessSecret(),
    { expiresIn: '15m' }
  );
}

function verifyAccessToken(token) {
  return jwt.verify(token, accessSecret());
}

/** Loads req.user from a Bearer access JWT. */
async function requireAuth(req, _res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return next(unauthorized('Missing access token'));
  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch (err) {
    return next(unauthorized('Invalid or expired access token'));
  }
  try {
    const user = await prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user) return next(unauthorized('User not found'));
    if (!user.is_active || user.deleted_at) {
      return next(unauthorized('Account is deactivated', 'ACCOUNT_DEACTIVATED'));
    }
    if (user.is_banned) return next(forbidden('Account is banned', 'ACCOUNT_BANNED'));
    req.user = user;
    req.userId = user.id;
    // Best-effort presence stamp; never blocks the request.
    prisma.user
      .update({ where: { id: user.id }, data: { last_seen_at: new Date() } })
      .catch(() => {});
    return next();
  } catch (err) {
    return next(err);
  }
}

/** Like requireAuth, but a missing/invalid token just leaves req.user unset. */
async function optionalAuth(req, _res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return next();
  try {
    const payload = verifyAccessToken(token);
    const user = await prisma.user.findUnique({ where: { id: payload.sub } });
    if (user && user.is_active && !user.is_banned && !user.deleted_at) {
      req.user = user;
      req.userId = user.id;
    }
  } catch (_) {
    // ignore invalid token for optional auth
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

module.exports = { requireAuth, optionalAuth, requireRole, signAccessToken, verifyAccessToken };
