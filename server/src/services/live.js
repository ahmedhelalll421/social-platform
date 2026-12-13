// TikTok-style LIVE service — shared by routes/live.js (REST) and
// socketHandlers/live.js (WebRTC signaling + room events) so join /
// leave / chat / like / end behave identically on both transports.
//
// Media is peer-to-peer WebRTC: the host offers to each viewer/guest;
// this service only owns state (participants, chat, moderation, guest
// requests, counters) and Socket.IO room emits (room `live:<id>`).
// Viewer count is the active LiveParticipant row count; disconnect
// cleanup in the socket handler marks rows left, so REST and socket
// counts agree. There is no server-side recording: save_replay is a
// stored preference and replay_post_id stays null until a replay post
// exists — nothing here fabricates a replay.
'use strict';

const { getDb, isBlocked } = require('./_shims');
const M = require('./monetization');
const { createNotification, getSocketIo } = require('./notifications');

class LiveError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const USER_SELECT = {
  id: true, username: true, display_name: true, avatar_url: true, is_verified: true,
};

async function userSummaries(db, ids) {
  const unique = [...new Set((ids || []).filter(Boolean))];
  if (!unique.length) return new Map();
  const users = await db.user.findMany({ where: { id: { in: unique } }, select: USER_SELECT });
  return new Map(users.map((u) => [u.id, u]));
}

async function userSummary(db, id) {
  if (!id) return null;
  return db.user.findUnique({ where: { id }, select: USER_SELECT });
}

// ------------------------------------------------------------------ emits
function io() {
  try { return getSocketIo(); } catch (_) { return null; }
}
function emitToLive(liveId, event, payload) {
  const s = io();
  if (s) s.to(`live:${liveId}`).emit(event, payload);
}
function emitToUser(userId, event, payload) {
  const s = io();
  if (s) s.to(`user:${userId}`).emit(event, payload);
}
/** Gift overlay emit (used by the monetization gift route). */
function emitLiveGift(liveId, payload) {
  emitToLive(liveId, 'live:gift', { liveId, live_id: liveId, ...payload });
}

// ------------------------------------------------------------------ serializers
// Snake_case is the wire format everywhere else in this API; camelCase
// aliases ride along for the LIVE/Ads frontend.
function liveJson(row, { host = null, viewerCount = null, extra = {} } = {}) {
  if (!row) return null;
  const durationSec = row.started_at
    ? Math.max(0, Math.floor(((row.ended_at ? new Date(row.ended_at) : new Date()) - new Date(row.started_at)) / 1000))
    : 0;
  return {
    id: row.id,
    host_id: row.host_id,
    hostId: row.host_id,
    host,
    title: row.title,
    cover_url: row.cover_url,
    coverUrl: row.cover_url,
    category: row.category,
    tags: Array.isArray(row.tags) ? row.tags : [],
    status: row.status,
    is_live: row.status === 'live',
    scheduled_at: row.scheduled_at,
    scheduledAt: row.scheduled_at,
    started_at: row.started_at,
    startedAt: row.started_at,
    ended_at: row.ended_at,
    endedAt: row.ended_at,
    duration_sec: durationSec,
    viewer_count: viewerCount,
    viewerCount,
    peak_viewers: row.peak_viewers,
    peakViewers: row.peak_viewers,
    total_joins: row.total_joins,
    totalJoins: row.total_joins,
    likes_count: row.likes_count,
    likesCount: row.likes_count,
    gifts_coins: row.gifts_coins,
    giftsCoins: row.gifts_coins,
    gift_coins: row.gifts_coins,
    giftCoins: row.gifts_coins,
    earnings_piastres: row.earnings_piastres,
    earningsPiasters: row.earnings_piastres,
    earnings_egp: (row.earnings_piastres || 0) / 100,
    followers_gained: row.followers_gained,
    followersGained: row.followers_gained,
    pinned_message: row.pinned_message,
    pinnedMessage: row.pinned_message,
    pinned: row.pinned_message ? { body: row.pinned_message, pinned: true } : null,
    slow_mode_sec: row.slow_mode_sec,
    slowModeSec: row.slow_mode_sec,
    slowmode_seconds: row.slow_mode_sec,
    slowmodeSeconds: row.slow_mode_sec,
    save_replay: row.save_replay,
    saveReplay: row.save_replay,
    replay_post_id: row.replay_post_id,
    replayPostId: row.replay_post_id,
    created_at: row.created_at,
    createdAt: row.created_at,
    ...extra,
  };
}

function chatJson(row, user = null) {
  return {
    id: row.id,
    live_id: row.live_id,
    liveId: row.live_id,
    user_id: row.user_id,
    userId: row.user_id,
    user,
    body: row.body,
    created_at: row.created_at,
    createdAt: row.created_at,
  };
}

function participantJson(row, user = null) {
  return {
    id: row.id,
    live_id: row.live_id,
    liveId: row.live_id,
    user_id: row.user_id,
    userId: row.user_id,
    user,
    role: row.role,
    joined_at: row.joined_at,
    joinedAt: row.joined_at,
    left_at: row.left_at,
    leftAt: row.left_at,
  };
}

function guestRequestJson(row, user = null) {
  return {
    id: row.id,
    live_id: row.live_id,
    liveId: row.live_id,
    user_id: row.user_id,
    userId: row.user_id,
    user,
    status: row.status,
    created_at: row.created_at,
    createdAt: row.created_at,
  };
}

// ------------------------------------------------------------------ helpers
function isLiveBanned(user, now = new Date()) {
  return !!(user && user.live_banned_until && new Date(user.live_banned_until) > now);
}

async function getLive(db, liveId) {
  if (!liveId) return null;
  return db.liveStream.findUnique({ where: { id: liveId } });
}

async function requireLive(db, liveId) {
  const live = await getLive(db, liveId);
  if (!live) throw new LiveError(404, 'NOT_FOUND', 'Live stream not found');
  return live;
}

/** Active (unexpired) moderation rows of the given types for a user in a live. */
async function activeModerations(db, liveId, userId, types = null) {
  const now = new Date();
  return db.liveModeration.findMany({
    where: {
      live_id: liveId,
      user_id: userId,
      ...(types ? { type: { in: types } } : {}),
      OR: [{ expires_at: null }, { expires_at: { gt: now } }],
    },
    orderBy: [{ created_at: 'desc' }],
  });
}

async function viewerCount(db, liveId) {
  return db.liveParticipant.count({ where: { live_id: liveId, left_at: null } });
}

async function activeParticipant(db, liveId, userId) {
  return db.liveParticipant.findFirst({
    where: { live_id: liveId, user_id: userId, left_at: null },
    orderBy: [{ joined_at: 'desc' }],
  });
}

/** Follows created while the stream was (or is) running. */
async function followersGained(db, live) {
  if (!live.started_at) return 0;
  return db.follow.count({
    where: {
      following_id: live.host_id,
      created_at: {
        gte: live.started_at,
        ...(live.ended_at ? { lte: live.ended_at } : {}),
      },
    },
  });
}

async function topGifters(db, liveId, limit = 10) {
  const rows = await db.giftSend.groupBy({
    by: ['sender_id'],
    where: { live_id: liveId },
    _sum: { coins: true, creator_earnings_piastres: true },
    _count: { _all: true },
    orderBy: { _sum: { coins: 'desc' } },
    take: limit,
  });
  if (!rows.length) return [];
  const users = await userSummaries(db, rows.map((r) => r.sender_id));
  return rows.map((r) => ({
    user: users.get(r.sender_id) || { id: r.sender_id },
    user_id: r.sender_id,
    coins: r._sum.coins || 0,
    gifts: r._count._all,
    creator_earnings_piastres: r._sum.creator_earnings_piastres || 0,
  }));
}

/** Notify the host's followers that the stream started (type live_started). */
async function notifyFollowersLiveStarted(db, live) {
  const CAP = 1000;
  const follows = await db.follow.findMany({
    where: { following_id: live.host_id },
    select: { follower_id: true },
    orderBy: [{ created_at: 'desc' }],
    take: CAP,
  });
  for (let i = 0; i < follows.length; i += 50) {
    // eslint-disable-next-line no-await-in-loop
    await Promise.all(follows.slice(i, i + 50).map((f) => createNotification({
      recipientId: f.follower_id,
      actorId: live.host_id,
      type: 'live_started',
      entityType: 'live',
      entityId: live.id,
      body: `is live now: ${live.title}`,
    }).catch(() => null)));
  }
  return follows.length;
}

// ------------------------------------------------------------------ join / leave
/**
 * Join a live stream as a viewer. Host joins are a no-op (the host is
 * not a participant row and does not count against the viewer cap).
 * Throws LiveError LIVE_FULL / LIVE_BLOCKED / NOT_LIVE.
 */
async function joinLive(db, live, userId) {
  if (live.status !== 'live') {
    throw new LiveError(409, 'NOT_LIVE', live.status === 'scheduled'
      ? 'This live stream has not started yet'
      : 'This live stream has ended');
  }
  if (userId === live.host_id) {
    return { participant: null, host: true, already: true, viewerCount: await viewerCount(db, live.id) };
  }
  if (await isBlocked(db, userId, live.host_id)) {
    throw new LiveError(403, 'BLOCKED', 'You cannot join this live stream');
  }
  const mods = await activeModerations(db, live.id, userId, ['block', 'kick']);
  if (mods.length) {
    throw new LiveError(403, 'LIVE_BLOCKED', 'You were removed from this live stream');
  }
  const existing = await activeParticipant(db, live.id, userId);
  if (existing) {
    return { participant: existing, host: false, already: true, viewerCount: await viewerCount(db, live.id) };
  }
  const settings = await M.getSettings(db);
  const current = await viewerCount(db, live.id);
  if (current >= settings.live_max_viewers) {
    throw new LiveError(409, 'LIVE_FULL', 'This live stream is full', { viewer_count: current, max_viewers: settings.live_max_viewers });
  }
  let participant;
  try {
    participant = await db.liveParticipant.create({
      data: { live_id: live.id, user_id: userId, role: 'viewer' },
    });
  } catch (e) {
    if (e && e.code === 'P2002') {
      const row = await activeParticipant(db, live.id, userId);
      return { participant: row, host: false, already: true, viewerCount: await viewerCount(db, live.id) };
    }
    throw e;
  }
  const count = await viewerCount(db, live.id);
  await db.liveStream.update({
    where: { id: live.id },
    data: {
      total_joins: { increment: 1 },
      ...(count > live.peak_viewers ? { peak_viewers: count } : {}),
    },
  }).catch(() => {});
  const user = await userSummary(db, userId);
  emitToLive(live.id, 'live:viewer-count', { liveId: live.id, live_id: live.id, viewerCount: count, viewer_count: count, count });
  // Host creates a WebRTC offer for the new viewer.
  emitToUser(live.host_id, 'live:viewer-joined', { liveId: live.id, live_id: live.id, userId, user_id: userId, user, viewerCount: count });
  return { participant, host: false, already: false, viewerCount: count };
}

async function leaveLive(db, liveId, userId) {
  const updated = await db.liveParticipant.updateMany({
    where: { live_id: liveId, user_id: userId, left_at: null },
    data: { left_at: new Date() },
  });
  const count = await viewerCount(db, liveId);
  if (updated.count > 0) {
    emitToLive(liveId, 'live:viewer-count', { liveId, live_id: liveId, viewerCount: count, viewer_count: count, count });
    const live = await getLive(db, liveId).catch(() => null);
    if (live && live.host_id !== userId) {
      emitToUser(live.host_id, 'live:viewer-left', { liveId, live_id: liveId, userId, user_id: userId, viewerCount: count });
    }
  }
  return { left: updated.count > 0, viewerCount: count };
}

// ------------------------------------------------------------------ chat / like
async function postChat(db, live, userId, rawBody) {
  const body = typeof rawBody === 'string' ? rawBody.trim().slice(0, 500) : '';
  if (!body) throw new LiveError(400, 'VALIDATION_ERROR', 'Message is required');
  if (live.status !== 'live') throw new LiveError(409, 'NOT_LIVE', 'This live stream is not live');
  const isHost = userId === live.host_id;
  if (!isHost) {
    const mods = await activeModerations(db, live.id, userId, ['mute', 'block', 'kick']);
    if (mods.length) {
      throw new LiveError(403, mods[0].type === 'mute' ? 'LIVE_MUTED' : 'LIVE_BLOCKED',
        mods[0].type === 'mute' ? 'You are muted in this live stream' : 'You cannot chat in this live stream');
    }
    if (live.slow_mode_sec > 0) {
      const last = await db.liveChatMessage.findFirst({
        where: { live_id: live.id, user_id: userId, deleted_at: null },
        orderBy: [{ created_at: 'desc' }],
        select: { created_at: true },
      });
      if (last) {
        const elapsed = (Date.now() - new Date(last.created_at).getTime()) / 1000;
        if (elapsed < live.slow_mode_sec) {
          const retry = Math.ceil(live.slow_mode_sec - elapsed);
          throw new LiveError(429, 'SLOW_MODE', `Slow mode is on — wait ${retry}s before sending another message`,
            { retry_after_sec: retry, slow_mode_sec: live.slow_mode_sec });
        }
      }
    }
  }
  const row = await db.liveChatMessage.create({
    data: { live_id: live.id, user_id: userId, body },
  });
  const user = await userSummary(db, userId);
  const message = chatJson(row, user);
  emitToLive(live.id, 'live:chat', { liveId: live.id, live_id: live.id, message });
  return message;
}

async function likeLive(db, live, userId, rawCount = 1) {
  if (live.status !== 'live') throw new LiveError(409, 'NOT_LIVE', 'This live stream is not live');
  if (userId !== live.host_id) {
    const mods = await activeModerations(db, live.id, userId, ['block', 'kick']);
    if (mods.length) throw new LiveError(403, 'LIVE_BLOCKED', 'You cannot interact with this live stream');
  }
  const count = Math.min(100, Math.max(1, parseInt(rawCount, 10) || 1));
  const updated = await db.liveStream.update({
    where: { id: live.id },
    data: { likes_count: { increment: count } },
    select: { likes_count: true },
  });
  emitToLive(live.id, 'live:like', {
    liveId: live.id, live_id: live.id, userId, user_id: userId,
    likesCount: updated.likes_count, likes_count: updated.likes_count, count,
  });
  return updated.likes_count;
}

// ------------------------------------------------------------------ end
/**
 * End a stream (host end, or admin force-end with forced=true).
 * Idempotent: ending an already-ended stream returns it unchanged.
 * Active boost_live campaigns for this stream complete and unspent
 * coins are refunded to the advertiser's wallet via the ledger.
 */
async function endLive(db, live, { forced = false } = {}) {
  if (['ended', 'forced'].includes(live.status)) return { live, alreadyEnded: true };
  const now = new Date();
  const gained = await followersGained(db, { ...live, ended_at: now }).catch(() => live.followers_gained || 0);
  const settings = await M.getSettings(db);
  const updated = await db.$transaction(async (tx) => {
    const claimed = await tx.liveStream.updateMany({
      where: { id: live.id, status: { in: ['live', 'scheduled'] } },
      data: {
        status: forced ? 'forced' : 'ended',
        ended_at: now,
        followers_gained: gained,
        pinned_message: null,
      },
    });
    if (claimed.count === 0) return tx.liveStream.findUnique({ where: { id: live.id } });
    await tx.liveParticipant.updateMany({
      where: { live_id: live.id, left_at: null },
      data: { left_at: now },
    });
    await tx.liveGuestRequest.updateMany({
      where: { live_id: live.id, status: { in: ['pending', 'accepted'] } },
      data: { status: 'ended' },
    });
    const boosts = await tx.adCampaign.findMany({
      where: { live_id: live.id, type: 'boost_live', status: { in: ['active', 'paused'] } },
    });
    for (const campaign of boosts) {
      // eslint-disable-next-line no-await-in-loop
      const done = await tx.adCampaign.updateMany({
        where: { id: campaign.id, status: { in: ['active', 'paused'] } },
        data: { status: 'completed' },
      });
      if (done.count === 1) {
        const refundCoins = Math.floor(
          Math.max(0, campaign.budget_piastres - campaign.spent_piastres) / settings.coin_value_piastres
        );
        if (refundCoins > 0) {
          // eslint-disable-next-line no-await-in-loop
          await M.applyLedger(tx, {
            userId: campaign.advertiser_id, kind: 'ad_boost_refund',
            coinsDelta: refundCoins, refType: 'ad_campaign', refId: campaign.id,
            idempotencyKey: `ad-boost:${campaign.id}:refund`,
            meta: { live_id: live.id, unspent_piastres: campaign.budget_piastres - campaign.spent_piastres },
          });
        }
      }
    }
    return tx.liveStream.findUnique({ where: { id: live.id } });
  });
  const alreadyEnded = ['ended', 'forced'].includes(live.status);
  if (!alreadyEnded) {
    emitToLive(live.id, 'live:ended', {
      liveId: live.id, live_id: live.id, forced, status: updated.status,
      live: liveJson(updated, { viewerCount: 0 }),
    });
  }
  return { live: updated, alreadyEnded };
}

module.exports = {
  LiveError,
  USER_SELECT,
  userSummaries,
  userSummary,
  emitToLive,
  emitToUser,
  emitLiveGift,
  liveJson,
  chatJson,
  participantJson,
  guestRequestJson,
  isLiveBanned,
  getLive,
  requireLive,
  activeModerations,
  viewerCount,
  activeParticipant,
  followersGained,
  topGifters,
  notifyFollowersLiveStarted,
  joinLive,
  leaveLive,
  postChat,
  likeLive,
  endLive,
  getDb,
};
