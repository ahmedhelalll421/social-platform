// Allowed browser origins for CORS (HTTP + Socket.IO).
//
// Production is pinned to CLIENT_ORIGIN / RENDER_EXTERNAL_URL only.
// Localhost and rotating tunnel origins are development conveniences and
// are never trusted in production (unless ALLOW_TUNNEL_ORIGINS=1 is set
// explicitly for a temporary demo).
function normalizeOrigin(value) {
  if (!value || typeof value !== 'string') return null;
  try {
    return new URL(value).origin;
  } catch (_) {
    return null;
  }
}

function isAllowedOrigin(origin) {
  if (!origin) return true; // curl/native clients send no Origin.
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;
  const fixed = [
    process.env.CLIENT_ORIGIN,
    process.env.RENDER_EXTERNAL_URL,
    ...(process.env.NODE_ENV === 'production'
      ? []
      : ['http://localhost:5173', 'http://localhost:4000']),
  ]
    .map(normalizeOrigin)
    .filter(Boolean);
  if (fixed.includes(normalized)) return true;
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_TUNNEL_ORIGINS !== '1') {
    return false;
  }
  return /^https:\/\/[a-z0-9-]+\.app\.lhr\.life$/.test(normalized);
}

module.exports = { isAllowedOrigin, normalizeOrigin };
