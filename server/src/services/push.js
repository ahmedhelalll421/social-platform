// Web Push (VAPID) — server side.
// Keys come from env only (never hardcoded): VAPID_PUBLIC_KEY,
// VAPID_PRIVATE_KEY, VAPID_SUBJECT (a mailto: URL identifying the sender).
// Generate a pair with:  npm run push:keys
// When keys are missing, web-push is simply disabled (sending is a no-op
// and GET /api/push/vapid-public-key returns 503) — the app still works,
// just without browser push. Setup: server/PUSH_SETUP.md
'use strict';

const prisma = require('../db/prisma');
const { nowIso } = require('./_shims');

let webPush = null;
let configured = false;

function initWebPush() {
  if (configured) return webPush;
  configured = true;
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = process.env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY || !VAPID_SUBJECT) {
    console.log('[push] VAPID keys not configured — web push disabled (see server/PUSH_SETUP.md)');
    return null;
  }
  try {
    webPush = require('web-push');
    webPush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
    return webPush;
  } catch (err) {
    console.error('[push] web-push init failed:', err.message);
    return null;
  }
}

function isPushConfigured() {
  return !!initWebPush();
}

function getVapidPublicKey() {
  return process.env.VAPID_PUBLIC_KEY || null;
}

/** All push subscriptions of a user. `db` is accepted for backward
 * compatibility and ignored — storage is the Prisma client. */
async function listSubscriptions(db, userId) {
  try {
    return await prisma.pushSubscription.findMany({ where: { user_id: userId } });
  } catch (e) {
    return []; // table may not exist yet if migrations haven't run
  }
}

async function deleteSubscription(db, endpoint) {
  try {
    await prisma.pushSubscription.deleteMany({ where: { endpoint } });
  } catch (e) {
    console.error('[push] failed to prune subscription:', e.message);
  }
}

/**
 * Send one push to one subscription object. Returns true on success.
 * 404/410 (expired/unsubscribed endpoint) prunes the subscription row.
 */
async function sendToSubscription(db, sub, payload) {
  const push = initWebPush();
  if (!push) return false;
  try {
    await push.sendNotification(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      JSON.stringify(payload)
    );
    return true;
  } catch (err) {
    const status = err && err.statusCode;
    if (status === 404 || status === 410) {
      console.log(`[push] pruning dead subscription (HTTP ${status}): ${String(sub.endpoint).slice(0, 60)}…`);
      await deleteSubscription(db, sub.endpoint);
    } else {
      console.error('[push] send failed:', err && err.message ? err.message : err);
    }
    return false;
  }
}

/**
 * Fire-and-forget push to every subscription of `userId`. The caller
 * (notifications service) has already checked the user's notify_* preference
 * for this notification type. Never throws — push must never break the
 * notification insert it follows.
 */
async function sendPushToUser(userId, payload) {
  try {
    const push = initWebPush();
    if (!push) return 0;
    const subs = await listSubscriptions(null, userId);
    if (!subs.length) return 0;
    const full = {
      title: payload.title || 'Social',
      body: payload.body || '',
      url: payload.url || '/',
      tag: payload.tag || undefined,
      type: payload.type || undefined,
      entityType: payload.entityType || undefined,
      entityId: payload.entityId || undefined,
      createdAt: nowIso(),
    };
    let sent = 0;
    for (const sub of subs) {
      if (await sendToSubscription(null, sub, full)) sent += 1;
    }
    return sent;
  } catch (err) {
    console.error('[push] sendPushToUser failed:', err.message);
    return 0;
  }
}

/** Generate a fresh VAPID key pair (used by the push:keys script). */
function generateVapidKeys() {
  const webPushLib = require('web-push');
  return webPushLib.generateVAPIDKeys();
}

module.exports = {
  initWebPush,
  isPushConfigured,
  getVapidPublicKey,
  listSubscriptions,
  deleteSubscription,
  sendToSubscription,
  sendPushToUser,
  generateVapidKeys,
};
