const crypto = require('crypto');

/** SHA-256 hex of a token (what is stored in the DB; raw tokens never persist). */
function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** Cryptographically random URL-safe token (64 hex chars). */
function randomToken() {
  return crypto.randomBytes(32).toString('hex');
}

/** ISO timestamp `minutes` from now. */
function expiresIn(minutes) {
  return new Date(Date.now() + minutes * 60 * 1000).toISOString();
}

function nowIso() {
  return new Date().toISOString();
}

/** true when the ISO timestamp is in the past. */
function isExpired(iso) {
  return !iso || new Date(iso).getTime() <= Date.now();
}

module.exports = { hashToken, randomToken, expiresIn, nowIso, isExpired };
