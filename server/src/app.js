const fs = require('fs');
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');

const { apiLimiter } = require('./middleware/rateLimit');
const { rejectSessionTokensInUrl } = require('./middleware/security');
const { compressApi } = require('./middleware/compress');
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');
const { isAllowedOrigin } = require('./utils/origins');
const { serveClient, findClientDist } = require('./middleware/serveClient');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  // Helmet's default CSP is img-src 'self' data: — that blocks every
  // Cloudinary-hosted photo/video (avatars, covers, posts, stories) and
  // blob: upload previews in the browser, even though the URLs load fine
  // server-side. Allow the media CDN + blob previews explicitly.
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          objectSrc: ["'none'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:', 'https://res.cloudinary.com', 'https://media.tenor.com', 'https://*.giphy.com'],
          mediaSrc: ["'self'", 'blob:', 'https://res.cloudinary.com'],
          connectSrc: ["'self'", 'wss:', 'https://res.cloudinary.com'],
          workerSrc: ["'self'", 'blob:'],
        },
      },
      referrerPolicy: { policy: 'no-referrer' },
      crossOriginResourcePolicy: { policy: 'same-site' },
    })
  );
  app.use((req, res, next) => {
    // Public developer API: Bearer-key auth, no cookies — any origin may
    // call it (AI agents, server-side integrations, browser apps).
    if (req.path.startsWith('/api/v1')) {
      return cors({
        origin: true,
        credentials: false,
        methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        allowedHeaders: ['Authorization', 'Content-Type', 'X-Api-Key'],
        exposedHeaders: ['X-RateLimit-Limit', 'X-RateLimit-Remaining', 'X-RateLimit-Reset'],
        maxAge: 600,
      })(req, res, next);
    }
    return cors({
      // See utils/origins.js: tunnel subdomains rotate, so any
      // *.app.lhr.life origin is accepted (dev/demo only).
      origin: (origin, cb) => cb(null, isAllowedOrigin(origin)),
      credentials: true,
      methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Authorization', 'Content-Type', 'X-Requested-With', 'X-CSRF-Protection'],
      maxAge: 600,
    })(req, res, next);
  });
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser());

  // Uploaded files, served at /uploads/<type>/<file>
  const uploadDir = process.env.UPLOAD_DIR
    ? path.resolve(process.env.UPLOAD_DIR)
    : path.join(__dirname, '..', '..', 'uploads');
  fs.mkdirSync(uploadDir, { recursive: true });
  app.use('/uploads', express.static(uploadDir, { maxAge: '30d', immutable: true }));

  app.use('/api', rejectSessionTokensInUrl);
  // Expired free-week verification trials lose the badge before any API
  // response is built (throttled to one sweep / 15s).
  app.use('/api', (_req, _res, next) => {
    // Fire-and-forget: the 60s interval also sweeps; no request should
    // ever wait on trial expiry work.
    try {
      const { sweepVerificationTrialsThrottled } = require('./services/verificationTrial');
      void sweepVerificationTrialsThrottled().catch(() => {});
    } catch (_) { /* never block the request on the sweeper */ }
    next();
  });
  app.use('/api', (req, res, next) => {
    // Authenticated API responses must never be stored by shared/browser
    // caches. Public media under /uploads keeps its immutable caching.
    // The two truly public, non-personal GETs may cache briefly — every
    // page load asks for site settings, and a 30s cache spares the DB.
    if (req.method === 'GET' && (req.path === '/site-settings' || req.path === '/health')) {
      res.setHeader('Cache-Control', 'public, max-age=30');
    } else {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, status: 'healthy', time: new Date().toISOString() });
  });

  // Maintenance mode (admin site setting): non-admins get 503 on the API.
  // Auth + public site settings stay open so admins can sign in and turn
  // it off; a valid admin/super_admin token passes through.
  app.use('/api', async (req, res, next) => {
    try {
      if (req.path.startsWith('/auth') || req.path.startsWith('/site-settings') || req.path === '/health') return next();
      const { getSiteSettings } = require('./services/siteSettings');
      const site = await getSiteSettings();
      if (!site.maintenance_mode) return next();
      const header = req.headers.authorization || '';
      if (header.startsWith('Bearer ')) {
        try {
          const { verifyAccessToken } = require('./middleware/auth');
          const payload = verifyAccessToken(header.slice(7));
          if (['admin', 'super_admin'].includes(payload.role)) return next();
        } catch (_) { /* fall through to maintenance response */ }
      }
      return res.status(503).json({
        error: { code: 'MAINTENANCE', message: site.maintenance_message || 'The site is under maintenance.' },
      });
    } catch (_) { return next(); }
  });

  app.use('/api', compressApi);
  app.use('/api', apiLimiter);

  // Public developer API /api/v1/* — API-key auth + scopes, then dispatch
  // to the internal routers below by rewriting req.url.
  app.use(require('./middleware/v1').v1Middleware);

  // AUTO-LOAD route modules: every src/routes/<name>.js mounts at /api/<name>.
  // Other workers' route files plug in without editing this file.
  const routesDir = path.join(__dirname, 'routes');
  if (fs.existsSync(routesDir)) {
    for (const file of fs.readdirSync(routesDir).filter((f) => f.endsWith('.js')).sort()) {
      const name = path.basename(file, '.js');
      // eslint-disable-next-line global-require, import/no-dynamic-require
      const router = require(path.join(routesDir, file));
      app.use(`/api/${name}`, router);
      console.log(`[routes] mounted /api/${name} from ${file}`);
    }
  }

  app.use('/api', notFoundHandler);

  // Single-service deployment (Render): serve the built SPA from this
  // process when client/dist exists (see middleware/serveClient.js).
  const clientMw = serveClient();
  if (clientMw) {
    console.log(`[client] serving SPA from ${findClientDist()}`);
    app.use(clientMw);
  }

  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
