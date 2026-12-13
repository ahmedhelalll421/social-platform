// TikTok-style LIVE — mounted at /api/live (auto-loaded by app.js).
//
//   POST /live                          create + start (or schedule with
//                                       scheduled_at in the future)
//   GET  /live                          discovery {live, scheduled, items}
//   GET  /live/:id                      detail + guests + recent chat
//   POST /live/:id/start                start a scheduled stream
//   POST /live/:id/end                  host/admin end
//   POST /live/:id/join | /leave | /like
//   GET  /live/:id/chat                 recent messages (chronological)
//   POST /live/:id/chat                 {body} slow-mode + mute aware
//   POST /live/:id/moderate             host: mute|block|kick|unmute|
//                                       unblock|pin|unpin|slowmode
//   POST /live/:id/guest-request        ask to join as guest
//   GET  /live/:id/guest-requests       host: pending requests
//   POST /live/:id/guest/:userId/accept|reject|end   host only
//   POST /live/:id/report               report the stream (reports pipeline)
//   GET  /live/:id/analytics            host/admin
//   GET  /live/mine/history             my streams
//   POST /live/admin/:id/force-end      admin
//   POST /live/admin/users/:id/live-ban admin {duration_hours, reason}
//
// Following the host uses the existing POST /users/:id/follow endpoint.
// Realtime (room live:<id>, WebRTC signaling) lives in
// socketHandlers/live.js; chat/like/join/leave/end emit from the shared
// services/live.js so REST and socket clients stay in sync.
// Input accepts snake_case and camelCase aliases; responses carry both.
'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const {
  getDb, fail, asyncHandler, parseId, requireAuth, requireRole, isBlocked,
} = require('../services/_shims');
const L = require('../services/live');
const { getSocketIo } = require('../services/notifications');

const router = express.Router();
router.use(requireAuth);
const adminOnly = requireRole('admin', 'super_admin');
const MAX_GUESTS = 8;

function limiter(name, max, windowMs = 60 * 1000) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => process.env.NODE_ENV === 'test',
    keyGenerator: (req) => `live:${name}:${req.user ? req.user.id : req.ip}`,
    handler: (req, res) => fail(res, 429, 'rate_limited', 'Too many requests. Please try again later.'),
  });
}
const createLimiter = limiter('create', 20, 60 * 60 * 1000);
const chatLimiter = limiter('chat', 120);
const likeLimiter = limiter('like', 600);
const joinLimiter = limiter('join', 300);

function pick(body, ...names) {
  for (const n of names) if (body && body[n] !== undefined) return body[n];
  return undefined;
}
function cleanString(v, max) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}
function cleanUrl(v) {
  const s = cleanString(v, 1000);
  if (!s) return null;
  return /^(https?:\/\/|\/)/.test(s) ? s : null;
}
function parseTags(v) {
  let arr = [];
  if (Array.isArray(v)) arr = v;
  else if (typeof v === 'string') arr = v.split(',');
  return arr.map((t) => String(t).trim().replace(/^#/, '').slice(0, 30)).filter(Boolean).slice(0, 10);
}
function isAdmin(req) {
  return ['admin', 'super_admin'].includes(req.user.role);
}
function handleLiveError(res, e) {
  if (e instanceof L.LiveError) {
    return res.status(e.status).json({ error: { code: e.code, message: e.message, ...(e.extra || {}) } });
  }
  throw e;
}

/** liveJson + host summary + viewer count for a list of rows. */
async function serializeMany(db, rows, viewerId) {
  if (!rows.length) return [];
  const [hosts, counts, following] = await Promise.all([
    L.userSummaries(db, rows.map((r) => r.host_id)),
    db.liveParticipant.groupBy({
      by: ['live_id'],
      where: { live_id: { in: rows.map((r) => r.id) }, left_at: null },
      _count: { _all: true },
    }),
    viewerId
      ? db.follow.findMany({
        where: { follower_id: viewerId, following_id: { in: rows.map((r) => r.host_id) } },
        select: { following_id: true },
      })
      : Promise.resolve([]),
  ]);
  const countBy = new Map(counts.map((c) => [c.live_id, c._count._all]));
  const followingSet = new Set(following.map((f) => f.following_id));
  return rows.map((row) => L.liveJson(row, {
    host: hosts.get(row.host_id) || null,
    viewerCount: countBy.get(row.id) || 0,
    extra: { is_following_host: followingSet.has(row.host_id) },
  }));
}

async function serializeOne(db, row, viewerId, extra = {}) {
  const [host, count] = await Promise.all([
    L.userSummary(db, row.host_id),
    L.viewerCount(db, row.id),
  ]);
  const json = L.liveJson(row, { host, viewerCount: count, extra });
  // Nested `live` carries the same extras (guests, chat, gifters) so
  // clients that unwrap either shape see the full detail payload.
  return { ...json, live: json };
}

function broadcastStarted(live, host) {
  const s = getSocketIo();
  if (s) {
    s.emit('live:started', {
      liveId: live.id, live_id: live.id, hostId: live.host_id,
      live: L.liveJson(live, { host, viewerCount: 0 }),
    });
  }
}

// ---------------------------------------------------------------- create / start
router.post('/', createLimiter, asyncHandler(async (req, res) => {
  const db = getDb();
  if (L.isLiveBanned(req.user)) {
    return fail(res, 403, 'live_banned',
      `You are banned from going live${req.user.live_ban_reason ? `: ${req.user.live_ban_reason}` : ''} until ${new Date(req.user.live_banned_until).toISOString()}`);
  }
  const title = cleanString(pick(req.body, 'title'), 120);
  if (!title) return fail(res, 400, 'validation_error', 'title is required');
  const coverUrl = cleanUrl(pick(req.body, 'cover_url', 'coverUrl'));
  if (pick(req.body, 'cover_url', 'coverUrl') && !coverUrl) {
    return fail(res, 400, 'validation_error', 'cover_url is invalid');
  }
  const scheduledRaw = pick(req.body, 'scheduled_at', 'scheduledAt', 'starts_at', 'startsAt');
  let scheduledAt = null;
  if (scheduledRaw) {
    scheduledAt = new Date(scheduledRaw);
    if (Number.isNaN(scheduledAt.getTime())) return fail(res, 400, 'validation_error', 'scheduled_at is invalid');
  }
  const slowMode = Number(pick(req.body, 'slow_mode_sec', 'slowModeSec') ?? 0);
  if (!Number.isInteger(slowMode) || slowMode < 0 || slowMode > 300) {
    return fail(res, 400, 'validation_error', 'slow_mode_sec must be an integer between 0 and 300');
  }
  const isScheduled = scheduledAt && scheduledAt.getTime() > Date.now() + 60 * 1000;
  if (!isScheduled) {
    const existing = await db.liveStream.findFirst({
      where: { host_id: req.user.id, status: 'live' },
      select: { id: true },
    });
    if (existing) {
      return res.status(409).json({
        error: { code: 'ALREADY_LIVE', message: 'You already have a live stream running', live_id: existing.id },
      });
    }
  }
  let row;
  try {
    row = await db.liveStream.create({
      data: {
        host_id: req.user.id,
        title,
        cover_url: coverUrl,
        category: cleanString(pick(req.body, 'category'), 40) || null,
        tags: parseTags(pick(req.body, 'tags')),
        status: isScheduled ? 'scheduled' : 'live',
        scheduled_at: scheduledAt,
        started_at: isScheduled ? null : new Date(),
        slow_mode_sec: slowMode,
        save_replay: pick(req.body, 'save_replay', 'saveReplay') === true,
      },
    });
  } catch (e) {
    if (e && e.code === 'P2002') {
      const existing = await db.liveStream.findFirst({
        where: { host_id: req.user.id, status: 'live' }, select: { id: true },
      });
      return res.status(409).json({
        error: { code: 'ALREADY_LIVE', message: 'You already have a live stream running', live_id: existing && existing.id },
      });
    }
    throw e;
  }
  if (row.status === 'live') {
    await L.notifyFollowersLiveStarted(db, row).catch((e) => console.error('[live] follower notify failed:', e.message));
    broadcastStarted(row, await L.userSummary(db, req.user.id));
  }
  return res.status(201).json(await serializeOne(db, row, req.user.id));
}));

router.post('/:id/start', createLimiter, asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid live id');
  const live = await L.getLive(db, id);
  if (!live) return fail(res, 404, 'not_found', 'Live stream not found');
  if (live.host_id !== req.user.id) return fail(res, 403, 'forbidden', 'Only the host can start this live stream');
  if (live.status === 'live') return res.json(await serializeOne(db, live, req.user.id));
  if (live.status !== 'scheduled') return fail(res, 409, 'not_scheduled', 'This live stream cannot be started');
  if (L.isLiveBanned(req.user)) return fail(res, 403, 'live_banned', 'You are banned from going live');
  const existing = await db.liveStream.findFirst({
    where: { host_id: req.user.id, status: 'live', id: { not: id } }, select: { id: true },
  });
  if (existing) {
    return res.status(409).json({
      error: { code: 'ALREADY_LIVE', message: 'You already have a live stream running', live_id: existing.id },
    });
  }
  let row;
  try {
    row = await db.liveStream.update({
      where: { id },
      data: { status: 'live', started_at: new Date() },
    });
  } catch (e) {
    if (e && e.code === 'P2002') return fail(res, 409, 'already_live', 'You already have a live stream running');
    throw e;
  }
  await L.notifyFollowersLiveStarted(db, row).catch((e) => console.error('[live] follower notify failed:', e.message));
  broadcastStarted(row, await L.userSummary(db, req.user.id));
  return res.json(await serializeOne(db, row, req.user.id));
}));

// ---------------------------------------------------------------- discovery / detail
router.get('/', asyncHandler(async (req, res) => {
  const db = getDb();
  const category = cleanString(req.query.category, 40);
  const where = category ? { category } : {};
  const [liveRows, scheduledRows] = await Promise.all([
    db.liveStream.findMany({
      where: { ...where, status: 'live' },
      orderBy: [{ peak_viewers: 'desc' }, { started_at: 'desc' }],
      take: 50,
    }),
    db.liveStream.findMany({
      where: { ...where, status: 'scheduled', scheduled_at: { gte: new Date(Date.now() - 60 * 60 * 1000) } },
      orderBy: [{ scheduled_at: 'asc' }],
      take: 50,
    }),
  ]);
  // Hide streams whose host blocked / is blocked by the viewer.
  const hostIds = [...new Set([...liveRows, ...scheduledRows].map((r) => r.host_id))];
  const blocks = hostIds.length
    ? await db.block.findMany({
      where: {
        OR: [
          { blocker_id: req.user.id, blocked_id: { in: hostIds } },
          { blocked_id: req.user.id, blocker_id: { in: hostIds } },
        ],
      },
      select: { blocker_id: true, blocked_id: true },
    })
    : [];
  const blockedHosts = new Set(blocks.map((b) => (b.blocker_id === req.user.id ? b.blocked_id : b.blocker_id)));
  const visible = (rows) => rows.filter((r) => r.host_id === req.user.id || !blockedHosts.has(r.host_id));
  const [live, scheduled] = await Promise.all([
    serializeMany(db, visible(liveRows), req.user.id),
    serializeMany(db, visible(scheduledRows), req.user.id),
  ]);
  return res.json({ live, scheduled, items: live, total: live.length });
}));

router.get('/mine/history', asyncHandler(async (req, res) => {
  const db = getDb();
  const rows = await db.liveStream.findMany({
    where: { host_id: req.user.id },
    orderBy: [{ created_at: 'desc' }],
    take: 50,
  });
  const items = await serializeMany(db, rows, req.user.id);
  return res.json({ items, total: items.length });
}));

router.get('/:id', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid live id');
  const live = await L.getLive(db, id);
  if (!live) return fail(res, 404, 'not_found', 'Live stream not found');
  const isHost = live.host_id === req.user.id;
  if (!isHost && !isAdmin(req) && (await isBlocked(db, req.user.id, live.host_id))) {
    return fail(res, 404, 'not_found', 'Live stream not found');
  }
  const [guests, myParticipant, myGuestRequest, pendingRequests, recentChat, topGifters, following, myMods] = await Promise.all([
    db.liveParticipant.findMany({ where: { live_id: id, left_at: null, role: 'guest' }, orderBy: [{ joined_at: 'asc' }] }),
    L.activeParticipant(db, id, req.user.id),
    db.liveGuestRequest.findFirst({
      where: { live_id: id, user_id: req.user.id, status: { in: ['pending', 'accepted'] } },
      orderBy: [{ created_at: 'desc' }],
    }),
    (isHost || isAdmin(req))
      ? db.liveGuestRequest.findMany({ where: { live_id: id, status: 'pending' }, orderBy: [{ created_at: 'asc' }], take: 50 })
      : Promise.resolve([]),
    db.liveChatMessage.findMany({
      where: { live_id: id, deleted_at: null },
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      take: 50,
    }),
    L.topGifters(db, id),
    db.follow.findUnique({
      where: { follower_id_following_id: { follower_id: req.user.id, following_id: live.host_id } },
      select: { id: true },
    }).catch(() => null),
    L.activeModerations(db, id, req.user.id),
  ]);
  const users = await L.userSummaries(db, [
    ...guests.map((g) => g.user_id),
    ...pendingRequests.map((g) => g.user_id),
    ...recentChat.map((m) => m.user_id),
  ]);
  return res.json(await serializeOne(db, live, req.user.id, {
    is_host: isHost,
    is_following_host: !!following,
    my_role: isHost ? 'host' : (myParticipant ? myParticipant.role : null),
    my_participant: myParticipant ? L.participantJson(myParticipant) : null,
    my_guest_request: myGuestRequest ? L.guestRequestJson(myGuestRequest) : null,
    my_moderations: myMods.map((m) => ({ type: m.type, expires_at: m.expires_at })),
    guests: guests.map((g) => L.participantJson(g, users.get(g.user_id) || null)),
    guest_requests: pendingRequests.map((g) => L.guestRequestJson(g, users.get(g.user_id) || null)),
    recent_chat: recentChat.reverse().map((m) => L.chatJson(m, users.get(m.user_id) || null)),
    top_gifters: topGifters,
  }));
}));

// ---------------------------------------------------------------- end / join / leave / like
router.post('/:id/end', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid live id');
  const live = await L.getLive(db, id);
  if (!live) return fail(res, 404, 'not_found', 'Live stream not found');
  const isHost = live.host_id === req.user.id;
  if (!isHost && !isAdmin(req)) return fail(res, 403, 'forbidden', 'Only the host can end this live stream');
  const { live: ended, alreadyEnded } = await L.endLive(db, live, { forced: !isHost });
  return res.json({ ...(await serializeOne(db, ended, req.user.id)), ended: true, already_ended: alreadyEnded });
}));

router.post('/:id/join', joinLimiter, asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid live id');
  try {
    const live = await L.requireLive(db, id);
    const joined = await L.joinLive(db, live, req.user.id);
    return res.json({
      joined: true,
      live_id: id,
      host_id: live.host_id,
      role: joined.host ? 'host' : (joined.participant && joined.participant.role) || 'viewer',
      already_joined: joined.already,
      viewer_count: joined.viewerCount,
      viewerCount: joined.viewerCount,
      participant: joined.participant ? L.participantJson(joined.participant) : null,
      live: (await serializeOne(db, await L.getLive(db, id), req.user.id)).live,
    });
  } catch (e) { return handleLiveError(res, e); }
}));

router.post('/:id/leave', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid live id');
  const live = await L.getLive(db, id);
  if (!live) return fail(res, 404, 'not_found', 'Live stream not found');
  const { left, viewerCount } = await L.leaveLive(db, id, req.user.id);
  return res.json({ left, live_id: id, viewer_count: viewerCount, viewerCount });
}));

router.post('/:id/like', likeLimiter, asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid live id');
  try {
    const live = await L.requireLive(db, id);
    const likesCount = await L.likeLive(db, live, req.user.id, pick(req.body, 'count'));
    return res.json({ live_id: id, likes_count: likesCount, likesCount });
  } catch (e) { return handleLiveError(res, e); }
}));

// ---------------------------------------------------------------- chat
router.get('/:id/chat', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid live id');
  const live = await L.getLive(db, id);
  if (!live) return fail(res, 404, 'not_found', 'Live stream not found');
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const beforeId = parseId(req.query.before_id);
  const rows = await db.liveChatMessage.findMany({
    where: { live_id: id, deleted_at: null, ...(beforeId ? { id: { lt: beforeId } } : {}) },
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    take: limit,
  });
  const users = await L.userSummaries(db, rows.map((m) => m.user_id));
  const items = rows.reverse().map((m) => L.chatJson(m, users.get(m.user_id) || null));
  return res.json({
    items,
    total: items.length,
    pinned_message: live.pinned_message,
    slow_mode_sec: live.slow_mode_sec,
  });
}));

router.post('/:id/chat', chatLimiter, asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid live id');
  try {
    const live = await L.requireLive(db, id);
    const message = await L.postChat(db, live, req.user.id, pick(req.body, 'body', 'message', 'text'));
    return res.status(201).json({ message, ...message });
  } catch (e) { return handleLiveError(res, e); }
}));

// ---------------------------------------------------------------- moderation
router.post('/:id/moderate', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid live id');
  const live = await L.getLive(db, id);
  if (!live) return fail(res, 404, 'not_found', 'Live stream not found');
  if (live.host_id !== req.user.id && !isAdmin(req)) {
    return fail(res, 403, 'forbidden', 'Only the host can moderate this live stream');
  }
  const action = cleanString(pick(req.body, 'action', 'type'), 30).toLowerCase();

  if (action === 'pin' || action === 'unpin') {
    let pinned = null;
    if (action === 'pin') {
      pinned = cleanString(pick(req.body, 'message', 'pinned_message', 'pinnedMessage', 'body'), 500);
      const messageId = parseId(pick(req.body, 'message_id', 'messageId'));
      if (!pinned && messageId) {
        const msg = await db.liveChatMessage.findFirst({ where: { id: messageId, live_id: id, deleted_at: null } });
        if (!msg) return fail(res, 404, 'not_found', 'Chat message not found');
        pinned = msg.body;
      }
      if (!pinned) return fail(res, 400, 'validation_error', 'message is required to pin');
    }
    const updated = await db.liveStream.update({ where: { id }, data: { pinned_message: pinned } });
    L.emitToLive(id, 'live:pinned', { liveId: id, live_id: id, pinnedMessage: pinned, pinned_message: pinned, message: pinned ? { body: pinned, pinned: true } : null });
    return res.json({ ok: true, action, pinned_message: updated.pinned_message, pinnedMessage: updated.pinned_message });
  }

  if (action === 'slowmode' || action === 'slow_mode' || action === 'slow-mode') {
    const sec = Number(pick(req.body, 'slow_mode_sec', 'slowModeSec', 'seconds', 'value'));
    if (!Number.isInteger(sec) || sec < 0 || sec > 300) {
      return fail(res, 400, 'validation_error', 'slow_mode_sec must be an integer between 0 and 300');
    }
    const updated = await db.liveStream.update({ where: { id }, data: { slow_mode_sec: sec } });
    L.emitToLive(id, 'live:slow-mode', { liveId: id, live_id: id, slowModeSec: sec, slow_mode_sec: sec, slowmodeSeconds: sec });
    return res.json({ ok: true, action: 'slowmode', slow_mode_sec: updated.slow_mode_sec, slowModeSec: updated.slow_mode_sec });
  }

  if (!['mute', 'block', 'kick', 'unmute', 'unblock'].includes(action)) {
    return fail(res, 400, 'validation_error', 'action must be mute, block, kick, unmute, unblock, pin, unpin or slowmode');
  }
  const targetId = parseId(pick(req.body, 'user_id', 'userId', 'target_id', 'targetId'));
  if (!targetId) return fail(res, 400, 'validation_error', 'user_id is required');
  if (targetId === live.host_id) return fail(res, 400, 'validation_error', 'The host cannot be moderated');
  const target = await db.user.findUnique({ where: { id: targetId }, select: { id: true, deleted_at: true } });
  if (!target || target.deleted_at) return fail(res, 404, 'not_found', 'User not found');

  if (action === 'unmute' || action === 'unblock') {
    const type = action === 'unmute' ? 'mute' : 'block';
    await db.liveModeration.updateMany({
      where: {
        live_id: id, user_id: targetId, type,
        OR: [{ expires_at: null }, { expires_at: { gt: new Date() } }],
      },
      data: { expires_at: new Date() },
    });
    L.emitToLive(id, 'live:moderation', { liveId: id, live_id: id, userId: targetId, user_id: targetId, type: action });
    return res.json({ ok: true, action, user_id: targetId });
  }

  const durationMin = Number(pick(req.body, 'duration_minutes', 'durationMinutes', 'minutes'));
  let expiresAt = null;
  if (Number.isFinite(durationMin) && durationMin > 0) {
    expiresAt = new Date(Date.now() + Math.min(durationMin, 60 * 24 * 30) * 60 * 1000);
  } else if (action === 'mute') expiresAt = new Date(Date.now() + 10 * 60 * 1000);
  else if (action === 'kick') expiresAt = new Date(Date.now() + 60 * 60 * 1000);
  // block with no duration lasts for the rest of the stream.
  const row = await db.liveModeration.create({
    data: { live_id: id, user_id: targetId, type: action, expires_at: expiresAt, by_id: req.user.id },
  });
  if (action === 'kick' || action === 'block') {
    await db.liveGuestRequest.updateMany({
      where: { live_id: id, user_id: targetId, status: { in: ['pending', 'accepted'] } },
      data: { status: 'ended' },
    });
    await L.leaveLive(db, id, targetId);
    // Remove the user's sockets from the room so they stop receiving it.
    const s = getSocketIo();
    if (s) {
      try {
        const sockets = await s.in(`user:${targetId}`).fetchSockets();
        for (const sock of sockets) {
          sock.leave(`live:${id}`);
          if (sock.data && sock.data.liveIds) sock.data.liveIds.delete(id);
        }
      } catch (_) { /* room cleanup is best effort; DB state already blocks rejoin */ }
    }
    L.emitToUser(targetId, 'live:kicked', { liveId: id, live_id: id, type: action });
  }
  L.emitToLive(id, 'live:moderation', { liveId: id, live_id: id, userId: targetId, user_id: targetId, type: action });
  return res.status(201).json({
    ok: true, action, user_id: targetId,
    moderation: { id: row.id, type: row.type, expires_at: row.expires_at, by_id: row.by_id },
  });
}));

// ---------------------------------------------------------------- guests
router.post('/:id/guest-request', joinLimiter, asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid live id');
  const live = await L.getLive(db, id);
  if (!live) return fail(res, 404, 'not_found', 'Live stream not found');
  if (live.status !== 'live') return fail(res, 409, 'not_live', 'This live stream is not live');
  if (live.host_id === req.user.id) return fail(res, 400, 'validation_error', 'The host cannot request to be a guest');
  if (await isBlocked(db, req.user.id, live.host_id)) return fail(res, 403, 'blocked', 'You cannot join this live stream');
  const mods = await L.activeModerations(db, id, req.user.id, ['block', 'kick']);
  if (mods.length) return fail(res, 403, 'live_blocked', 'You were removed from this live stream');
  const existing = await db.liveGuestRequest.findFirst({
    where: { live_id: id, user_id: req.user.id, status: { in: ['pending', 'accepted'] } },
    orderBy: [{ created_at: 'desc' }],
  });
  if (existing) {
    return res.json({ guest_request: L.guestRequestJson(existing), duplicate: true });
  }
  let row;
  try {
    row = await db.liveGuestRequest.create({ data: { live_id: id, user_id: req.user.id } });
  } catch (e) {
    if (e && e.code === 'P2002') {
      const dup = await db.liveGuestRequest.findFirst({
        where: { live_id: id, user_id: req.user.id, status: 'pending' },
      });
      return res.json({ guest_request: L.guestRequestJson(dup), duplicate: true });
    }
    throw e;
  }
  const user = await L.userSummary(db, req.user.id);
  L.emitToUser(live.host_id, 'live:guest-request', {
    liveId: id, live_id: id, userId: req.user.id, user_id: req.user.id, user,
    guest_request: L.guestRequestJson(row, user),
  });
  return res.status(201).json({ guest_request: L.guestRequestJson(row, user) });
}));

router.get('/:id/guest-requests', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid live id');
  const live = await L.getLive(db, id);
  if (!live) return fail(res, 404, 'not_found', 'Live stream not found');
  if (live.host_id !== req.user.id && !isAdmin(req)) {
    return fail(res, 403, 'forbidden', 'Only the host can see guest requests');
  }
  const rows = await db.liveGuestRequest.findMany({
    where: { live_id: id, status: 'pending' },
    orderBy: [{ created_at: 'asc' }],
    take: 50,
  });
  const users = await L.userSummaries(db, rows.map((r) => r.user_id));
  const items = rows.map((r) => L.guestRequestJson(r, users.get(r.user_id) || null));
  return res.json({ items, total: items.length });
}));

async function guestAction(req, res, action) {
  const db = getDb();
  const id = parseId(req.params.id);
  const userId = parseId(req.params.userId);
  if (!id || !userId) return fail(res, 400, 'validation_error', 'Invalid live or user id');
  const live = await L.getLive(db, id);
  if (!live) return fail(res, 404, 'not_found', 'Live stream not found');
  if (live.host_id !== req.user.id && !isAdmin(req)) {
    return fail(res, 403, 'forbidden', 'Only the host can manage guests');
  }
  const request = await db.liveGuestRequest.findFirst({
    where: { live_id: id, user_id: userId, status: { in: ['pending', 'accepted'] } },
    orderBy: [{ created_at: 'desc' }],
  });
  if (!request) return fail(res, 404, 'not_found', 'Guest request not found');

  if (action === 'accept') {
    if (live.status !== 'live') return fail(res, 409, 'not_live', 'This live stream is not live');
    if (request.status === 'accepted') {
      return res.json({ guest_request: L.guestRequestJson(request), already_accepted: true });
    }
    const guestCount = await db.liveParticipant.count({
      where: { live_id: id, left_at: null, role: 'guest' },
    });
    if (guestCount >= MAX_GUESTS) return fail(res, 409, 'guest_limit', `At most ${MAX_GUESTS} guests can be on stage`);
    try {
      await L.joinLive(db, live, userId);
    } catch (e) { return handleLiveError(res, e); }
    await db.liveParticipant.updateMany({
      where: { live_id: id, user_id: userId, left_at: null },
      data: { role: 'guest' },
    });
    const updated = await db.liveGuestRequest.update({
      where: { id: request.id }, data: { status: 'accepted' },
    });
    const user = await L.userSummary(db, userId);
    const payload = { liveId: id, live_id: id, userId, user_id: userId, user, hostId: live.host_id };
    L.emitToLive(id, 'live:guest-accepted', payload);
    L.emitToUser(userId, 'live:guest-accepted', payload);
    L.emitToUser(live.host_id, 'live:guest-joined', payload);
    return res.json({ guest_request: L.guestRequestJson(updated, user) });
  }

  if (action === 'reject') {
    if (request.status !== 'pending') return fail(res, 409, 'not_pending', 'This guest request is not pending');
    const updated = await db.liveGuestRequest.update({
      where: { id: request.id }, data: { status: 'rejected' },
    });
    L.emitToUser(userId, 'live:guest-rejected', { liveId: id, live_id: id, userId, user_id: userId });
    return res.json({ guest_request: L.guestRequestJson(updated) });
  }

  // end: guest back to viewer
  const updated = await db.liveGuestRequest.update({
    where: { id: request.id }, data: { status: 'ended' },
  });
  await db.liveParticipant.updateMany({
    where: { live_id: id, user_id: userId, left_at: null },
    data: { role: 'viewer' },
  });
  const payload = { liveId: id, live_id: id, userId, user_id: userId };
  L.emitToLive(id, 'live:guest-ended', payload);
  L.emitToUser(userId, 'live:guest-ended', payload);
  return res.json({ guest_request: L.guestRequestJson(updated) });
}
router.post('/:id/guest/:userId/accept', asyncHandler((req, res) => guestAction(req, res, 'accept')));
router.post('/:id/guest/:userId/reject', asyncHandler((req, res) => guestAction(req, res, 'reject')));
router.post('/:id/guest/:userId/end', asyncHandler((req, res) => guestAction(req, res, 'end')));

// ---------------------------------------------------------------- report / analytics
router.post('/:id/report', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid live id');
  const live = await L.getLive(db, id);
  if (!live) return fail(res, 404, 'not_found', 'Live stream not found');
  if (live.host_id === req.user.id) return fail(res, 400, 'cannot_report_self', 'You cannot report your own live stream');
  const { createReport, ReportError } = require('../services/reports');
  try {
    const details = cleanString(pick(req.body, 'details', 'reason'), 2000);
    const { report, duplicate } = await createReport({
      reporterId: req.user.id,
      targetType: 'user',
      targetId: live.host_id,
      category: cleanString(pick(req.body, 'category'), 40) || 'other',
      reason: cleanString(pick(req.body, 'reason'), 1000) || undefined,
      details: `Live stream #${live.id} "${live.title}" (${live.status}).${details ? ` ${details}` : ''}`,
    });
    return res.status(duplicate ? 200 : 201).json({
      reported: true, duplicate: !!duplicate, live_id: id,
      report: { id: report.id, status: report.status, category: report.category },
    });
  } catch (e) {
    if (e instanceof ReportError) return fail(res, e.status, e.code, e.message);
    throw e;
  }
}));

router.get('/:id/analytics', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid live id');
  const live = await L.getLive(db, id);
  if (!live) return fail(res, 404, 'not_found', 'Live stream not found');
  if (live.host_id !== req.user.id && !isAdmin(req)) {
    return fail(res, 403, 'forbidden', 'Only the host can see live analytics');
  }
  const [viewerCount, uniqueViewers, giftAgg, chatCount, guestCount, gained, topGifters] = await Promise.all([
    L.viewerCount(db, id),
    db.liveParticipant.groupBy({ by: ['user_id'], where: { live_id: id } }).then((r) => r.length),
    db.giftSend.aggregate({
      where: { live_id: id },
      _sum: { coins: true, creator_earnings_piastres: true },
      _count: { _all: true },
    }),
    db.liveChatMessage.count({ where: { live_id: id, deleted_at: null } }),
    db.liveParticipant.count({ where: { live_id: id, role: 'guest' } }),
    L.followersGained(db, live),
    L.topGifters(db, id),
  ]);
  const durationSec = live.started_at
    ? Math.max(0, Math.floor(((live.ended_at ? new Date(live.ended_at) : new Date()) - new Date(live.started_at)) / 1000))
    : 0;
  const analytics = {
    live_id: id,
    status: live.status,
    started_at: live.started_at,
    ended_at: live.ended_at,
    duration_sec: durationSec,
    viewer_count: viewerCount,
    peak_viewers: live.peak_viewers,
    total_joins: live.total_joins,
    unique_viewers: uniqueViewers,
    likes_count: live.likes_count,
    chat_messages: chatCount,
    guests_total: guestCount,
    gifts_count: giftAgg._count._all,
    gifts_coins: giftAgg._sum.coins || 0,
    earnings_piastres: giftAgg._sum.creator_earnings_piastres || 0,
    earnings_egp: (giftAgg._sum.creator_earnings_piastres || 0) / 100,
    followers_gained: gained,
    top_gifters: topGifters,
    viewerCount,
    peakViewers: live.peak_viewers,
    totalJoins: live.total_joins,
    totalViewers: uniqueViewers,
    uniqueViewers,
    likesCount: live.likes_count,
    giftCoins: giftAgg._sum.coins || 0,
    earningsPiastres: giftAgg._sum.creator_earnings_piastres || 0,
    durationSeconds: durationSec,
    followersGained: gained,
    topGifters,
  };
  return res.json({ analytics, ...analytics, live: (await serializeOne(db, live, req.user.id)).live });
}));

// ---------------------------------------------------------------- admin
router.post('/admin/:id/force-end', adminOnly, asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid live id');
  const live = await L.getLive(db, id);
  if (!live) return fail(res, 404, 'not_found', 'Live stream not found');
  const { live: ended, alreadyEnded } = await L.endLive(db, live, { forced: true });
  return res.json({ ...(await serializeOne(db, ended, req.user.id)), ended: true, forced: true, already_ended: alreadyEnded });
}));

router.post('/admin/users/:id/live-ban', adminOnly, asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid user id');
  const target = await db.user.findUnique({
    where: { id },
    select: { id: true, username: true, deleted_at: true, live_banned_until: true, live_ban_reason: true },
  });
  if (!target || target.deleted_at) return fail(res, 404, 'not_found', 'User not found');
  // The platform owner's own account is never modified by admin tooling.
  if (target.username === 'ahmedhelal') {
    return fail(res, 403, 'forbidden', 'This account cannot be live-banned');
  }
  const unban = pick(req.body, 'banned') === false || pick(req.body, 'unban') === true;
  let until = null;
  let reason = null;
  if (!unban) {
    const untilRaw = pick(req.body, 'until', 'live_banned_until', 'liveBannedUntil');
    const hours = Number(pick(req.body, 'duration_hours', 'durationHours', 'hours'));
    const days = Number(pick(req.body, 'duration_days', 'durationDays', 'days'));
    if (untilRaw) {
      until = new Date(untilRaw);
      if (Number.isNaN(until.getTime()) || until <= new Date()) {
        return fail(res, 400, 'validation_error', 'until must be a future date');
      }
    } else if (Number.isFinite(hours) && hours > 0) {
      until = new Date(Date.now() + hours * 60 * 60 * 1000);
    } else if (Number.isFinite(days) && days > 0) {
      until = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
    } else {
      return fail(res, 400, 'validation_error', 'Provide duration_hours, duration_days or until (or banned:false to unban)');
    }
    reason = cleanString(pick(req.body, 'reason', 'live_ban_reason', 'liveBanReason'), 500) || null;
  }
  const updated = await db.user.update({
    where: { id },
    data: { live_banned_until: until, live_ban_reason: reason },
    select: { id: true, username: true, live_banned_until: true, live_ban_reason: true },
  });
  // A live ban also force-ends any stream the user is currently running.
  let forceEnded = null;
  if (until) {
    const active = await db.liveStream.findFirst({ where: { host_id: id, status: 'live' } });
    if (active) {
      const { live: ended } = await L.endLive(db, active, { forced: true });
      forceEnded = ended.id;
    }
  }
  return res.json({
    user_id: updated.id,
    username: updated.username,
    live_banned_until: updated.live_banned_until,
    liveBannedUntil: updated.live_banned_until,
    live_ban_reason: updated.live_ban_reason,
    liveBanReason: updated.live_ban_reason,
    banned: !!until,
    force_ended_live_id: forceEnded,
  });
}));

module.exports = router;
