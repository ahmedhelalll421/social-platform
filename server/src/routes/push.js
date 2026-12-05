// Web Push subscriptions — VAPID.
//   GET    /api/push/vapid-public-key   (public; the client needs it to subscribe)
//   POST   /api/push/subscribe         {subscription: {endpoint, keys:{p256dh, auth}}}
//   DELETE /api/push/unsubscribe       {endpoint}
//   GET    /api/push/subscriptions     (list your own — debugging/management)
// Subscriptions are per-user; endpoint is globally UNIQUE (one browser
// endpoint belongs to one user at a time — re-subscribing moves it).
// Sending happens in services/push.js, triggered from the notifications
// service whenever a notification is created for a subscribed user.
'use strict';

const express = require('express');
const {
  getDb, fail, asyncHandler, nowIso, requireAuth,
} = require('../services/_shims');
const { getVapidPublicKey, isPushConfigured } = require('../services/push');

const router = express.Router();

// Public key first — the browser needs it before it can subscribe, and
// this endpoint must work without auth.
router.get('/vapid-public-key', (req, res) => {
  const key = getVapidPublicKey();
  if (!key) {
    return fail(res, 503, 'push_not_configured', 'Web Push is not configured on this server (VAPID keys missing — see server/PUSH_SETUP.md)');
  }
  return res.json({ publicKey: key, configured: true });
});

router.use(requireAuth);

function validSubscription(s) {
  return (
    s && typeof s === 'object' &&
    typeof s.endpoint === 'string' && s.endpoint.startsWith('https://') &&
    s.keys && typeof s.keys.p256dh === 'string' && s.keys.p256dh.length > 0 &&
    typeof s.keys.auth === 'string' && s.keys.auth.length > 0
  );
}

// POST /push/subscribe
router.post('/subscribe', asyncHandler(async (req, res) => {
  const prisma = getDb();
  if (!isPushConfigured()) {
    return fail(res, 503, 'push_not_configured', 'Web Push is not configured on this server (VAPID keys missing — see server/PUSH_SETUP.md)');
  }
  const sub = req.body && req.body.subscription;
  if (!validSubscription(sub)) {
    return fail(res, 400, 'validation_error', 'subscription must be a PushSubscription {endpoint, keys:{p256dh, auth}} with an https endpoint');
  }
  // One endpoint belongs to one user: re-subscribing moves it.
  await prisma.pushSubscription.deleteMany({ where: { endpoint: sub.endpoint } });
  const created = await prisma.pushSubscription.create({
    data: {
      user_id: req.user.id,
      endpoint: sub.endpoint,
      p256dh: sub.keys.p256dh,
      auth: sub.keys.auth,
    },
  });
  return res.status(201).json({ id: created.id, subscribed: true, endpoint: sub.endpoint });
}));

// DELETE /push/unsubscribe — {endpoint} (or all of the user's if omitted)
router.delete('/unsubscribe', asyncHandler(async (req, res) => {
  const prisma = getDb();
  const endpoint = req.body && typeof req.body.endpoint === 'string' ? req.body.endpoint : null;
  const info = await prisma.pushSubscription.deleteMany({
    where: endpoint
      ? { user_id: req.user.id, endpoint }
      : { user_id: req.user.id },
  });
  return res.json({ unsubscribed: true, removed: info.count });
}));

// GET /push/subscriptions — your own subscriptions (endpoint truncated for display)
router.get('/subscriptions', asyncHandler(async (req, res) => {
  const prisma = getDb();
  const rows = await prisma.pushSubscription.findMany({
    where: { user_id: req.user.id },
    select: { id: true, endpoint: true, created_at: true },
    orderBy: { created_at: 'desc' },
  });
  return res.json({
    items: rows.map((r) => ({
      id: r.id,
      endpoint: `${r.endpoint.slice(0, 48)}…`,
      createdAt: r.created_at,
    })),
    total: rows.length,
  });
}));

module.exports = router;
module.exports.router = router;
