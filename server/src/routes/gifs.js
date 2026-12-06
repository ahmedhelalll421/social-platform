// GIF search (GIPHY proxy) — mounted at /api/gifs by app.js auto-loader.
//   GET /api/gifs/trending?limit=&offset=
//   GET /api/gifs/search?q=&limit=&offset=
// Auth required; per-user rate limit protects the shared upstream quota.
'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { fail, asyncHandler, requireAuth } = require('../services/_shims');
const giphy = require('../services/giphy');

const router = express.Router();
router.use(requireAuth);

const gifLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
  keyGenerator: (req) => `user:${req.user?.id ?? req.ip}`,
  handler: (_req, res) => fail(res, 429, 'RATE_LIMITED',
    'Too many GIF searches, slow down a bit · بحث GIF كتير، استنى شوية'),
});
router.use(gifLimiter);

function handle(fn) {
  return asyncHandler(async (req, res) => {
    try {
      const data = await fn(req);
      res.json(data);
    } catch (err) {
      if (err.code === 'GIF_BAD_QUERY') {
        return fail(res, 400, 'VALIDATION', 'Type something to search · اكتب حاجة تدور عليها');
      }
      if (err.code === 'GIF_NOT_CONFIGURED') {
        return fail(res, 503, 'GIF_UNAVAILABLE',
          'GIF search is not set up yet · بحث الـ GIF لسه مش متفعل');
      }
      console.error('[gifs]', err.message);
      return fail(res, 502, 'GIF_UNAVAILABLE',
        'GIF search is unavailable right now, try again · بحث الـ GIF غير متاح دلوقتي، حاول تاني');
    }
  });
}

router.get('/trending', handle((req) =>
  giphy.trending({ limit: req.query.limit, offset: req.query.offset })));

router.get('/search', handle((req) => {
  const q = String(req.query.q || '').trim();
  if (!q) {
    const err = new Error('Missing q');
    err.code = 'GIF_BAD_QUERY';
    throw err;
  }
  return giphy.search({ q, limit: req.query.limit, offset: req.query.offset });
}));

module.exports = router;
