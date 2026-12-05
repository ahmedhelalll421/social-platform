// Allowed browser origins for CORS (HTTP + Socket.IO).
//
// The public link is a free localhost.run tunnel whose subdomain rotates:
// every reconnect assigns a new https://<random>.app.lhr.life, and the
// backend cannot be restarted on every rotation. So CORS accepts any
// current *.app.lhr.life tunnel origin, plus the configured CLIENT_ORIGIN
// and local dev origins. This is a dev/demo deployment only — a real
// production deployment should pin a fixed domain.
function isAllowedOrigin(origin) {
  if (!origin) return true
  const fixed = [
    process.env.CLIENT_ORIGIN,
    // Render injects the service's public URL; on the single-service
    // deployment the SPA is same-origin, so this is the client origin
    // even before CLIENT_ORIGIN is set by hand.
    process.env.RENDER_EXTERNAL_URL,
    'http://localhost:5173',
    'http://localhost:4000',
  ].filter(Boolean)
  if (fixed.includes(origin)) return true
  // Tunnel origins are a dev/demo convenience only — never in production
  // (Render serves the SPA same-origin; CLIENT_ORIGIN pins the domain).
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_TUNNEL_ORIGINS !== '1') {
    return false
  }
  return /^https:\/\/[a-z0-9-]+\.app\.lhr\.life$/.test(origin)
}

module.exports = { isAllowedOrigin }
