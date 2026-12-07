'use strict';
/**
 * Developer API platform core: scopes, API keys, OAuth-style tokens,
 * per-key rate limiting, and signed webhook delivery.
 *
 * Security model (Facebook-Graph-style):
 * - An app belongs to one user. Its API keys act AS that user and can
 *   never exceed the owner's own permissions.
 * - Every endpoint requires a scope; admin scopes only work when the
 *   app owner is actually an admin/super_admin.
 * - Keys are shown once at creation and stored only as SHA-256 hashes.
 */
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const prisma = require('../db/prisma');

const SCOPES = {
  read_profile: 'Read profiles, followers and following lists',
  read_feed: 'Read the home feed, explore and search results',
  publish_posts: 'Create, edit and delete posts',
  publish_reels: 'Publish reels/videos and manage sounds',
  comments: 'Read and write comments and replies',
  reactions: 'Like, react, share and save posts',
  stories: 'Read and publish stories',
  groups: 'Read groups, join/leave and post in groups',
  messages: 'Read and send direct messages (sensitive)',
  notifications: 'Read and mark notifications',
  follows: 'Follow/unfollow and manage follow requests',
  sounds: 'Browse trending sounds and favorites',
  media_upload: 'Upload media files',
  insights: 'Read your own account insights',
  reports: 'Report content and view your reports',
  verification: 'Request verification / free-week trial',
  admin_insights: 'ADMIN: audience insights and platform stats',
  admin_moderation: 'ADMIN: reports queue and user moderation',
  admin_verification: 'ADMIN: verification requests and badge grants',
};
const ADMIN_SCOPES = ['admin_insights', 'admin_moderation', 'admin_verification'];
const DEFAULT_SCOPES = ['read_profile', 'read_feed', 'publish_posts', 'comments', 'reactions', 'notifications', 'follows', 'search' in SCOPES ? 'search' : 'read_feed'].filter((s, i, a) => SCOPES[s] && a.indexOf(s) === i);

const WEBHOOK_EVENTS = [
  'post.created', 'comment.created', 'follow.created', 'message.received',
  'report.created', 'verification.requested', 'story.created', 'reaction.created',
];

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const timingSafeEqualHex = (a, b) => {
  const ba = Buffer.from(String(a)); const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
};

function generateApiKey() {
  const prefix = `sk_live_${crypto.randomBytes(4).toString('hex')}`;
  const secret = crypto.randomBytes(24).toString('base64url');
  const key = `${prefix}.${secret}`;
  return { key, prefix, hash: sha256(key) };
}

function parseScopes(raw) {
  try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v.filter((s) => SCOPES[s]) : []; }
  catch { return []; }
}

function validateScopes(requested, owner) {
  const scopes = [...new Set((requested || []).filter((s) => SCOPES[s]))];
  const isAdmin = owner && ['admin', 'super_admin'].includes(owner.role);
  // Admin scopes are silently dropped for non-admin owners at creation,
  // and re-checked on every request (role may change later).
  return isAdmin ? scopes : scopes.filter((s) => !ADMIN_SCOPES.includes(s));
}

function effectiveScopes(app, owner) {
  return validateScopes(parseScopes(app.scopes), owner);
}

/**
 * Resolve an API credential to { app, key, owner, scopes } or null.
 * Accepts: full API key (sk_live_...) or an OAuth access token (JWT with
 * an `akid` claim issued by POST /api/v1/oauth/token).
 */
async function authenticateApiCredential(credential) {
  if (!credential || typeof credential !== 'string') return null;
  let keyRow = null;
  if (credential.startsWith('sk_live_')) {
    const prefix = credential.split('.')[0];
    keyRow = await prisma.apiKey.findUnique({
      where: { key_prefix: prefix },
      include: { app: { include: { owner: true } } },
    });
    if (!keyRow || !timingSafeEqualHex(keyRow.key_hash, sha256(credential))) return null;
  } else {
    let payload;
    try {
      payload = jwt.verify(credential, process.env.JWT_ACCESS_SECRET || 'dev-access-secret-change-me', { algorithms: ['HS256'] });
    } catch { return null; }
    if (!payload.akid) return null;
    keyRow = await prisma.apiKey.findUnique({
      where: { id: Number(payload.akid) },
      include: { app: { include: { owner: true } } },
    });
    if (!keyRow) return null;
  }
  const app = keyRow.app;
  const owner = app && app.owner;
  if (!app || !app.is_active || !owner) return null;
  if (keyRow.revoked_at) return null;
  if (keyRow.expires_at && new Date(keyRow.expires_at).getTime() <= Date.now()) return null;
  if (!owner.is_active || owner.deleted_at || owner.is_banned || !owner.email_verified) return null;
  return { app, key: keyRow, owner, scopes: effectiveScopes(app, owner) };
}

function issueOAuthToken(keyRow, app, owner) {
  const scopes = effectiveScopes(app, owner);
  const token = jwt.sign(
    { sub: owner.id, akid: keyRow.id, app_id: app.id, scope: scopes.join(' ') },
    process.env.JWT_ACCESS_SECRET || 'dev-access-secret-change-me',
    { expiresIn: '1h', algorithm: 'HS256' }
  );
  return { access_token: token, token_type: 'Bearer', expires_in: 3600, scope: scopes.join(' ') };
}

// ------------------------------------------------------------- rate limit
const buckets = new Map(); // keyId -> { windowStart, count }
function checkRateLimit(keyId, limitPerMin) {
  const now = Date.now();
  const windowMs = 60_000;
  let b = buckets.get(keyId);
  if (!b || now - b.windowStart >= windowMs) {
    b = { windowStart: now, count: 0 };
    buckets.set(keyId, b);
  }
  b.count += 1;
  const remaining = Math.max(0, limitPerMin - b.count);
  const reset = Math.ceil((b.windowStart + windowMs) / 1000);
  return { allowed: b.count <= limitPerMin, limit: limitPerMin, remaining, reset };
}

// ------------------------------------------------------------- webhooks
function isSafeWebhookUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return false; }
  const host = u.hostname.toLowerCase();
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (isLocal) return process.env.NODE_ENV === 'test';
  if (u.protocol !== 'https:') return false;
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.)/.test(host)) return false;
  if (host.endsWith('.local') || host.endsWith('.internal')) return false;
  return true;
}

function signWebhook(secret, bodyString) {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(bodyString).digest('hex');
}

async function deliverWebhook(webhook, event, payload, attempt = 1) {
  const body = JSON.stringify({ event, created_at: new Date().toISOString(), data: payload });
  const delivery = await prisma.webhookDelivery.create({
    data: { webhook_id: webhook.id, event, payload: body, attempts: attempt },
  }).catch(() => null);
  let status = null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(webhook.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Social-Event': event,
        'X-Social-Signature': signWebhook(webhook.secret, body),
        'X-Social-Delivery': String(delivery ? delivery.id : ''),
      },
      body,
      signal: ctrl.signal,
      redirect: 'manual',
    });
    clearTimeout(timer);
    status = res.status;
  } catch { status = null; }
  const ok = status !== null && status >= 200 && status < 300;
  if (delivery) {
    await prisma.webhookDelivery.update({
      where: { id: delivery.id },
      data: { status: ok ? 'delivered' : 'failed', response_status: status },
    }).catch(() => {});
  }
  await prisma.webhook.update({
    where: { id: webhook.id },
    data: ok
      ? { last_delivered_at: new Date(), last_status: status, failure_count: 0 }
      : { last_status: status, failure_count: { increment: 1 } },
  }).catch(() => {});
  if (!ok && attempt < 3) {
    const delay = attempt * 5000;
    const t = setTimeout(() => { deliverWebhook(webhook, event, payload, attempt + 1).catch(() => {}); }, delay);
    if (t.unref) t.unref();
  }
  return ok;
}

/**
 * Fire an event to every active webhook whose app owner is involved
 * (actor or target) or is an admin for moderation events. Fire-and-forget:
 * never blocks or breaks the originating request.
 */
function emitWebhookEvent(event, involvedUserIds, payload, { admins = false } = {}) {
  (async () => {
    const ownerIds = [...new Set((involvedUserIds || []).filter(Boolean))];
    const where = { is_active: true, app: { is_active: true } };
    const hooks = await prisma.webhook.findMany({
      where,
      include: { app: { select: { owner_id: true, owner: { select: { role: true } } } } },
    });
    for (const hook of hooks) {
      let events = [];
      try { events = JSON.parse(hook.events || '[]'); } catch { events = []; }
      if (!events.includes(event)) continue;
      const ownerId = hook.app.owner_id;
      const ownerIsAdmin = ['admin', 'super_admin'].includes(hook.app.owner.role);
      if (!ownerIds.includes(ownerId) && !(admins && ownerIsAdmin)) continue;
      deliverWebhook(hook, event, payload).catch(() => {});
    }
  })().catch(() => {});
}

module.exports = {
  SCOPES, ADMIN_SCOPES, DEFAULT_SCOPES, WEBHOOK_EVENTS,
  sha256, generateApiKey, parseScopes, validateScopes, effectiveScopes,
  authenticateApiCredential, issueOAuthToken, checkRateLimit,
  isSafeWebhookUrl, signWebhook, deliverWebhook, emitWebhookEvent,
};
