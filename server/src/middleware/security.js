const { ApiError, forbidden } = require('./errorHandler');
const { isAllowedOrigin } = require('../utils/origins');

const SESSION_TOKEN_QUERY_PARAMS = new Set([
  'access_token',
  'accesstoken',
  'refresh_token',
  'refreshtoken',
  'auth_token',
  'authtoken',
  'session_token',
  'sessiontoken',
  'jwt',
]);

/**
 * Session credentials must never travel in a URL: URLs get copied, logged,
 * synced, previewed and leaked through Referer. Reject API requests that
 * try to present one in the query string instead of silently ignoring the
 * dangerous pattern. (One-time email/reset codes are sent in POST bodies,
 * not session-token query parameters.)
 */
function rejectSessionTokensInUrl(req, _res, next) {
  const query = req.query || {};
  for (const key of Object.keys(query)) {
    if (SESSION_TOKEN_QUERY_PARAMS.has(key.toLowerCase())) {
      return next(
        new ApiError(
          400,
          'TOKEN_IN_URL_FORBIDDEN',
          'Session tokens must not be sent in URLs'
        )
      );
    }
  }
  return next();
}

function requestOrigin(req) {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin) return origin;
  const referer = req.headers.referer || req.headers.referrer;
  if (typeof referer === 'string' && referer) {
    try {
      return new URL(referer).origin;
    } catch (_) {
      return 'invalid';
    }
  }
  return null;
}

/**
 * CSRF guard for the only ambient-credential endpoints (refresh/logout,
 * authenticated by the httpOnly refresh cookie). Bearer-token API calls are
 * not ambient and do not need this.
 *
 * A cross-site HTML form cannot set X-Requested-With, and browsers cannot
 * forge Origin/Referer. SameSite=Lax on the cookie is the first layer;
 * this is defence in depth, including same-site subdomain attacks.
 */
function requireCookieCsrfProtection(req, _res, next) {
  const origin = requestOrigin(req);
  if (origin && !isAllowedOrigin(origin)) {
    return next(forbidden('Cross-site request blocked', 'CSRF_BLOCKED'));
  }
  const customHeader = req.headers['x-requested-with'];
  const csrfHeader = req.headers['x-csrf-protection'];
  if (customHeader !== 'XMLHttpRequest' && csrfHeader !== '1') {
    return next(forbidden('Missing CSRF protection header', 'CSRF_BLOCKED'));
  }
  return next();
}

module.exports = { rejectSessionTokensInUrl, requireCookieCsrfProtection };
