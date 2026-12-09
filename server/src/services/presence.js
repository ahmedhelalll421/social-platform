// Presence registry — who is online right now (Messenger green dot).
// Multi-tab safe: a user is online while at least one of their sockets
// is connected. Local sockets are tracked in memory; when REDIS_URL is
// set every register/unregister is also written through to a Redis set
// (presence:user:<id>, 2 min TTL refreshed on connect) so onlineSet()
// sees users connected to OTHER instances. isOnline() stays synchronous
// and local (hot socket paths); list endpoints use onlineSet().
// Privacy: user_settings.show_online_status=false hides both the green
// dot and last-seen from everyone else.
'use strict';

const { getDb } = require('./_shims');

// userId -> Set<socketId>
const socketsByUser = new Map();

function redisPresence(op, userId, socketId) {
  if (process.env.NODE_ENV === 'test') return;
  try {
    const { getRedisClient } = require('./redis');
    const c = getRedisClient();
    if (!c) return;
    const key = `presence:user:${Number(userId)}`;
    if (op === 'add') c.sadd(key, socketId).then(() => c.expire(key, 120)).catch(() => {});
    else c.srem(key, socketId).catch(() => {});
  } catch (_) { /* presence must never break sockets */ }
}

/** Set of online userIds among `userIds`, across all instances. */
async function onlineSet(userIds) {
  const ids = [...new Set(userIds.map(Number))];
  const online = new Set(ids.filter((id) => isOnline(id)));
  if (process.env.NODE_ENV === 'test') return online;
  try {
    const { getRedisClient } = require('./redis');
    const c = getRedisClient();
    if (c && ids.length) {
      const pipe = c.pipeline();
      for (const id of ids) pipe.scard(`presence:user:${id}`);
      const results = await pipe.exec();
      results.forEach(([err, count], i) => { if (!err && count > 0) online.add(ids[i]); });
    }
  } catch (_) { /* fall back to local view */ }
  return online;
}

function register(userId, socketId) {
  const id = Number(userId);
  if (!socketsByUser.has(id)) socketsByUser.set(id, new Set());
  const set = socketsByUser.get(id);
  const wasOffline = set.size === 0;
  set.add(socketId);
  redisPresence('add', id, socketId);
  return wasOffline; // true => transitioned offline -> online
}

function unregister(userId, socketId) {
  const id = Number(userId);
  const set = socketsByUser.get(id);
  if (!set) return false;
  set.delete(socketId);
  redisPresence('rem', id, socketId);
  if (set.size === 0) {
    socketsByUser.delete(id);
    return true; // transitioned online -> offline
  }
  return false;
}

function isOnline(userId) {
  const set = socketsByUser.get(Number(userId));
  return !!set && set.size > 0;
}

/** Map of userId -> show_online_status (default true when no row). */
async function visibilityFor(db, userIds) {
  const prisma = db || getDb();
  const ids = [...new Set(userIds.map(Number))];
  const rows = ids.length
    ? await prisma.userSetting.findMany({
        where: { user_id: { in: ids } },
        select: { user_id: true, show_online_status: true },
      })
    : [];
  const map = new Map(rows.map((r) => [r.user_id, r.show_online_status !== false]));
  return (userId) => map.get(Number(userId)) !== false;
}

/**
 * Presence payload for one user as seen by a viewer.
 * Hidden users always look offline with no last-seen; you always see
 * your own true state.
 */
function presenceFor(user, viewerId, visible, onlineOverride) {
  const online = onlineOverride !== undefined ? !!onlineOverride : isOnline(user.id);
  if (Number(viewerId) !== Number(user.id) && !visible) {
    return { online: false, last_seen_at: null };
  }
  return {
    online,
    last_seen_at: online ? null : (user.last_seen_at || null),
  };
}

/**
 * Broadcast a presence change to everyone who should see it: followers
 * and conversation partners. Respects show_online_status — when hidden,
 * nothing is broadcast (the user simply never appears online).
 */
async function broadcastPresence(io, userId, online) {
  if (!io) return;
  try {
    const prisma = getDb();
    const visible = await visibilityFor(prisma, [userId]);
    if (!visible(userId)) return;
    const user = await prisma.user.findUnique({
      where: { id: Number(userId) },
      select: { last_seen_at: true },
    });
    const payload = {
      userId: Number(userId),
      online: !!online,
      lastSeenAt: online ? null : (user && user.last_seen_at ? user.last_seen_at.toISOString() : new Date().toISOString()),
    };
    const [followers, partners] = await Promise.all([
      prisma.follow.findMany({ where: { following_id: Number(userId) }, select: { follower_id: true } }),
      prisma.conversationMember.findMany({
        where: { conversation: { members: { some: { user_id: Number(userId) } } }, user_id: { not: Number(userId) } },
        select: { user_id: true },
        distinct: ['user_id'],
      }),
    ]);
    const targets = new Set([
      ...followers.map((f) => f.follower_id),
      ...partners.map((p) => p.user_id),
    ]);
    // Fan-out cap: a celebrity with millions of followers must not turn
    // one connect into millions of emits. Conversation partners are
    // always included first; followers beyond the cap simply see the
    // dot on next list load (onlineSet), not live.
    const CAP = parseInt(process.env.PRESENCE_BROADCAST_CAP || '5000', 10);
    const ordered = [...partners.map((x) => x.user_id), ...followers.map((f) => f.follower_id)];
    let sent = 0;
    for (const targetId of ordered) {
      if (sent >= CAP) break;
      if (!targets.has(targetId)) continue;
      targets.delete(targetId);
      io.to(`user:${targetId}`).emit('presence', payload);
      sent += 1;
    }
  } catch (e) {
    console.error('[presence] broadcast failed:', e.message);
  }
}

module.exports = { register, unregister, isOnline, onlineSet, visibilityFor, presenceFor, broadcastPresence };
