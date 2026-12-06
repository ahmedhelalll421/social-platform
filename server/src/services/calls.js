// Calls — shared state + DB helpers for voice/video calls.
// Active-call state lives in memory (this module); history persists in the
// `calls` / `call_participants` tables (migration 005). Socket signaling
// lives in socketHandlers/calls.js; REST history in routes/calls.js.
// Signaling is a dumb relay: the server validates membership/blocks and
// forwards `call:signal` payloads (SDP/ICE) without ever inspecting media.
//
// Prisma edition (2026-12-01): all DB helpers are async and take the
// Prisma client as the first argument (or omit it to use the singleton).
'use strict';

const { getDb, nowIso, isBlocked } = require('./_shims');
const presence = require('./presence');

const RING_TIMEOUT_MS = 45_000;
const RING_STALE_MS = 55_000; // sweeper grace past the ring timer
const HEARTBEAT_STALE_MS = 90_000; // active call, nobody heartbeating
const ORPHAN_ACTIVE_MS = 15 * 60_000; // active in DB, unknown to this process
const MAX_CALL_MS = 4 * 60 * 60_000;

// callId -> { id, conversationId, initiatorId, kind, status, participants: Map<userId, {joinedAt, socketId}> }
const activeCalls = new Map();

function getDbSafe() {
  return getDb();
}

async function isMember(db, conversationId, userId) {
  const prisma = db || getDb();
  const row = await prisma.conversationMember.findUnique({
    where: {
      conversation_id_user_id: { conversation_id: conversationId, user_id: userId },
    },
    select: { id: true },
  });
  return !!row;
}

async function blockedBetween(db, aId, bId) {
  return isBlocked(db, aId, bId);
}

function callDurationSec(row) {
  if (!row.answered_at || !row.ended_at) return null;
  return Math.max(0, Math.round((new Date(row.ended_at) - new Date(row.answered_at)) / 1000));
}

async function serializeCall(db, row, viewerId) {
  if (!row) return null;
  const prisma = db || getDb();
  let participants = await prisma.callParticipant.findMany({
    where: { call_id: row.id },
    include: {
      user: { select: { username: true, display_name: true, avatar_url: true } },
    },
    orderBy: { id: 'asc' },
  });
  // Legacy calls (before invitee rows existed) only have the initiator as
  // a participant, which rendered as "Unknown" in the Calls tab. Fill in
  // the other conversation members so history always names the peer.
  if (participants.length < 2 && row.conversation_id) {
    const members = await prisma.conversationMember.findMany({
      where: { conversation_id: row.conversation_id },
      include: { user: { select: { username: true, display_name: true, avatar_url: true } } },
    });
    const known = new Set(participants.map((x) => x.user_id));
    for (const m of members) {
      if (!known.has(m.user_id)) {
        participants.push({ user_id: m.user_id, user: m.user, joined_at: null, left_at: null });
      }
    }
  }
  const initiator = await prisma.user.findUnique({
    where: { id: row.initiator_id },
    select: { id: true, username: true, display_name: true, avatar_url: true },
  });
  return {
    id: row.id,
    conversationId: row.conversation_id,
    initiatorId: row.initiator_id,
    initiator,
    kind: row.kind,
    status: row.status,
    // Messenger-style classification for the viewer.
    direction: viewerId == null ? null : (row.initiator_id === Number(viewerId) ? 'outgoing' : 'incoming'),
    missed: row.status === 'missed',
    durationSec: callDurationSec(row),
    startedAt: row.started_at,
    answeredAt: row.answered_at || null,
    endedAt: row.ended_at,
    createdAt: row.created_at,
    participants: participants.map((p) => ({
      userId: p.user_id,
      username: p.user.username,
      displayName: p.user.display_name,
      avatarUrl: p.user.avatar_url,
      joinedAt: p.joined_at,
      leftAt: p.left_at,
    })),
  };
}

async function createCallRecord(db, { conversationId, initiatorId, kind, inviteeIds, socketId }) {
  const prisma = db || getDb();
  const now = new Date(nowIso());
  const created = await prisma.call.create({
    data: {
      conversation_id: conversationId || null,
      initiator_id: initiatorId,
      kind,
      status: 'ringing',
      started_at: now,
    },
  });
  await prisma.callParticipant.create({
    data: { call_id: created.id, user_id: initiatorId, joined_at: now },
  });
  // Invitees get participant rows up front (joined_at null) so the call
  // shows in their history even if they never answer — that's what makes
  // missed calls visible to the callee.
  const invitees = [...new Set((inviteeIds || []).map(Number))].filter((id) => id && id !== initiatorId);
  if (invitees.length) {
    await prisma.callParticipant.createMany({
      data: invitees.map((user_id) => ({ call_id: created.id, user_id, joined_at: null })),
      skipDuplicates: true,
    });
  }
  const call = {
    id: created.id,
    conversationId: conversationId || null,
    initiatorId,
    kind,
    status: 'ringing',
    participants: new Map([[initiatorId, {
      joinedAt: now.toISOString(),
      socketIds: new Set(socketId ? [socketId] : []),
      lastSeenAt: Date.now(),
    }]]),
    lastHeartbeatAt: Date.now(),
  };
  activeCalls.set(created.id, call);
  return call;
}

async function getCallRow(db, callId) {
  const prisma = db || getDb();
  return (await prisma.call.findUnique({ where: { id: Number(callId) } })) || null;
}

/**
 * Calls currently ringing FOR this user (invited, not yet joined/left).
 * Used to recover incoming calls whose socket emit was missed (callee
 * offline/backgrounded at invite time): re-emitted on socket reconnect
 * and served by GET /api/calls/pending for client focus polling.
 * Returns invite payloads in the same shape as `call:incoming`.
 */
async function pendingIncomingCalls(db, userId) {
  const prisma = db || getDb();
  await expireStaleCalls(prisma, {});
  const rows = await prisma.call.findMany({
    where: {
      status: 'ringing',
      initiator_id: { not: Number(userId) },
      participants: { some: { user_id: Number(userId), joined_at: null, left_at: null } },
    },
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    take: 5,
  });
  const out = [];
  for (const row of rows) {
    const initiator = await prisma.user.findUnique({
      where: { id: row.initiator_id },
      select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
    });
    out.push({
      callId: row.id,
      conversationId: row.conversation_id,
      initiatorId: row.initiator_id,
      kind: row.kind,
      initiator,
      startedAt: row.started_at,
    });
  }
  return out;
}

async function markParticipantJoined(db, callId, userId, socketId) {
  const prisma = db || getDb();
  const now = new Date(nowIso());
  await prisma.callParticipant.upsert({
    where: { call_id_user_id: { call_id: Number(callId), user_id: userId } },
    update: { joined_at: now, left_at: null },
    create: { call_id: Number(callId), user_id: userId, joined_at: now },
  });
  let call = activeCalls.get(Number(callId));
  if (!call) {
    // Server restarted mid-call: rebuild in-memory state from the DB so
    // the call can continue instead of being orphaned.
    const row = await getCallRow(prisma, callId);
    if (row && (row.status === 'ringing' || row.status === 'active')) {
      call = {
        id: row.id, conversationId: row.conversation_id, initiatorId: row.initiator_id,
        kind: row.kind, status: row.status, participants: new Map(), lastHeartbeatAt: Date.now(),
      };
      const joined = await prisma.callParticipant.findMany({
        where: { call_id: row.id, joined_at: { not: null }, left_at: null },
        select: { user_id: true, joined_at: true },
      });
      for (const j of joined) {
        call.participants.set(j.user_id, { joinedAt: j.joined_at, socketIds: new Set(), lastSeenAt: Date.now() });
      }
      activeCalls.set(row.id, call);
    }
  }
  if (call) {
    const prev = call.participants.get(userId);
    const socketIds = prev && prev.socketIds ? prev.socketIds : new Set();
    if (socketId) socketIds.add(socketId);
    call.participants.set(userId, { joinedAt: now.toISOString(), socketIds, lastSeenAt: Date.now() });
    call.lastHeartbeatAt = Date.now();
    if (call.status === 'ringing') call.status = 'active';
  }
  await prisma.call.updateMany({
    where: { id: Number(callId), status: 'ringing' },
    data: { status: 'active', answered_at: now },
  });
}

async function markParticipantLeft(db, callId, userId) {
  const prisma = db || getDb();
  const now = new Date(nowIso());
  await prisma.callParticipant.updateMany({
    where: { call_id: Number(callId), user_id: userId, left_at: null },
    data: { left_at: now },
  });
  const call = activeCalls.get(Number(callId));
  if (call) call.participants.delete(userId);
}

async function endCallRecord(db, callId, status) {
  const prisma = db || getDb();
  const now = new Date(nowIso());
  const finalStatus = status || 'ended';
  await prisma.call.updateMany({
    where: { id: Number(callId), ended_at: null },
    data: { status: finalStatus, ended_at: now },
  });
  await prisma.callParticipant.updateMany({
    where: { call_id: Number(callId), left_at: null },
    data: { left_at: now },
  });
  activeCalls.delete(Number(callId));
  return getCallRow(prisma, callId);
}

/** All user ids that should be rung / notified for a call in this conversation. */
async function conversationMemberIds(db, conversationId, exceptUserId) {
  const prisma = db || getDb();
  const rows = await prisma.conversationMember.findMany({
    where: { conversation_id: conversationId, user_id: { not: exceptUserId || -1 } },
    select: { user_id: true },
  });
  return rows.map((r) => r.user_id);
}



/** Joined-and-still-in participant count (invitees who never answered
 *  have joined_at null and must NOT keep a call alive). */
async function joinedRemaining(db, callId) {
  const prisma = db || getDb();
  return prisma.callParticipant.count({
    where: { call_id: Number(callId), joined_at: { not: null }, left_at: null },
  });
}

function touchHeartbeat(callId, userId, socketId) {
  const call = activeCalls.get(Number(callId));
  if (!call) return false;
  call.lastHeartbeatAt = Date.now();
  const p = call.participants.get(Number(userId));
  if (p) {
    p.lastSeenAt = Date.now();
    if (socketId) { if (!p.socketIds) p.socketIds = new Set(); p.socketIds.add(socketId); }
  }
  return true;
}

/** Remove one socket from a participant; true if the user still has
 *  another socket in the call (multi-tab), false if fully gone. */
function removeSocket(callId, userId, socketId) {
  const call = activeCalls.get(Number(callId));
  const p = call && call.participants.get(Number(userId));
  if (!p || !p.socketIds) return false;
  p.socketIds.delete(socketId);
  return p.socketIds.size > 0;
}

function isStale(row, now = Date.now()) {
  const started = new Date(row.started_at).getTime();
  if (row.status === 'ringing') return now - started > RING_STALE_MS;
  if (row.status !== 'active') return false;
  if (now - started > MAX_CALL_MS) return true;
  const mem = activeCalls.get(row.id);
  if (mem) return now - (mem.lastHeartbeatAt || started) > HEARTBEAT_STALE_MS;
  // Unknown to this process (restart/deploy orphan): stale once the
  // initiator is offline and some grace has passed, or after 15 min.
  const answered = row.answered_at ? new Date(row.answered_at).getTime() : started;
  if (now - answered > ORPHAN_ACTIVE_MS) return true;
  return now - answered > 2 * 60_000 && !presence.isOnline(row.initiator_id);
}

/**
 * Expire stale ringing/active calls (lost ring timers, crashed clients,
 * server restarts) so they never block a conversation forever.
 * Returns the expired rows after finalizing each.
 */
async function expireStaleCalls(db, { conversationId } = {}) {
  const prisma = db || getDb();
  const rows = await prisma.call.findMany({
    where: {
      status: { in: ['ringing', 'active'] },
      ...(conversationId ? { conversation_id: conversationId } : {}),
    },
  });
  const expired = [];
  for (const row of rows) {
    if (!isStale(row)) continue;
    const finalStatus = row.status === 'ringing' || !row.answered_at ? 'missed' : 'ended';
    await endCallRecord(prisma, row.id, finalStatus);
    await finalizeCall(prisma, row.id);
    expired.push({ ...row, status: finalStatus });
  }
  return expired;
}

/**
 * Finalize a call that just reached a terminal status: insert the
 * Messenger-style call-log system row into the conversation (emitted
 * live as message:new) and notify callees who never joined about a
 * missed call. Idempotent — a second call for the same call is a no-op
 * because the log row already exists.
 */
async function finalizeCall(db, callId) {
  const prisma = db || getDb();
  const row = await getCallRow(prisma, callId);
  if (!row || !row.ended_at) return null;
  if (row.conversation_id) {
    const existing = await prisma.message.findFirst({
      where: { conversation_id: row.conversation_id, kind: 'call', call_id: row.id },
      select: { id: true },
    });
    if (existing) return row;
    const logMsg = await prisma.message.create({
      data: {
        conversation_id: row.conversation_id,
        sender_id: row.initiator_id,
        kind: 'call',
        call_id: row.id,
        body: null,
      },
    });
    await prisma.conversation.update({
      where: { id: row.conversation_id },
      data: { updated_at: new Date() },
    }).catch(() => {});
    try {
      const { getSocketIo } = require('./notifications');
      const io = getSocketIo();
      if (io) {
        const { serializeCall: ser } = module.exports;
        io.to(`conversation:${row.conversation_id}`).emit('message:new', {
          ...logMsg,
          sender: await prisma.user.findUnique({
            where: { id: row.initiator_id },
            select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
          }),
          reactions: [], myReactions: [], readBy: [],
          call: await ser(prisma, row),
        });
      }
    } catch (e) { console.error('[calls] log emit failed:', e.message); }
  }
  if (row.status === 'missed') {
    try {
      const { createNotification } = require('./notifications');
      const neverJoined = await prisma.callParticipant.findMany({
        where: { call_id: row.id, joined_at: null, user_id: { not: row.initiator_id } },
        select: { user_id: true },
      });
      for (const p of neverJoined) {
        await createNotification({
          recipientId: p.user_id,
          actorId: row.initiator_id,
          type: 'missed_call',
          entityType: 'conversation',
          entityId: row.conversation_id,
          body: row.kind === 'video'
            ? 'Missed video call · مكالمة فيديو فائتة'
            : 'Missed voice call · مكالمة صوتية فائتة',
        });
      }
    } catch (e) { console.error('[calls] missed notification failed:', e.message); }
  }
  return row;
}

module.exports = {
  activeCalls,
  isMember,
  blockedBetween,
  serializeCall,
  createCallRecord,
  getCallRow,
  markParticipantJoined,
  markParticipantLeft,
  endCallRecord,
  conversationMemberIds,
  finalizeCall,
  callDurationSec,
  joinedRemaining,
  touchHeartbeat,
  removeSocket,
  expireStaleCalls,
  pendingIncomingCalls,
  isStale,
  RING_TIMEOUT_MS,
};
