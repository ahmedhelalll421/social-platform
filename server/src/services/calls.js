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
  const participants = await prisma.callParticipant.findMany({
    where: { call_id: row.id },
    include: {
      user: { select: { username: true, display_name: true, avatar_url: true } },
    },
    orderBy: { id: 'asc' },
  });
  return {
    id: row.id,
    conversationId: row.conversation_id,
    initiatorId: row.initiator_id,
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

async function createCallRecord(db, { conversationId, initiatorId, kind, inviteeIds }) {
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
    participants: new Map([[initiatorId, { joinedAt: now.toISOString(), socketId: null }]]),
  };
  activeCalls.set(created.id, call);
  return call;
}

async function getCallRow(db, callId) {
  const prisma = db || getDb();
  return (await prisma.call.findUnique({ where: { id: Number(callId) } })) || null;
}

async function markParticipantJoined(db, callId, userId, socketId) {
  const prisma = db || getDb();
  const now = new Date(nowIso());
  await prisma.callParticipant.upsert({
    where: { call_id_user_id: { call_id: Number(callId), user_id: userId } },
    update: { joined_at: now, left_at: null },
    create: { call_id: Number(callId), user_id: userId, joined_at: now },
  });
  const call = activeCalls.get(Number(callId));
  if (call) {
    call.participants.set(userId, { joinedAt: now.toISOString(), socketId: socketId || null });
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
};
