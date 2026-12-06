// WebRTC call signaling over Socket.IO (JWT-authenticated by the socket
// bootstrap; socket.userId is set before handlers load).
//
// Client -> server:
//   call:invite     {conversationId?, userId?, kind: 'voice'|'video'}
//   call:accept     {callId}
//   call:reject     {callId}
//   call:end        {callId}
//   call:signal     {callId, to, data}   — SDP/ICE passthrough; the server
//                                          NEVER inspects `data`, only relays it
//   call:join-group {callId}
//   call:leave      {callId}
// Server -> client:
//   call:incoming          {callId, conversationId, initiatorId, kind, initiator}
//   call:accepted          {callId, userId}
//   call:rejected          {callId, userId}
//   call:ended             {callId, reason?}
//   call:signal            {callId, from, data}
//   call:participant-joined {callId, userId}
//   call:participant-left   {callId, userId}
//   call:error             {code, message}
// Authorization: the caller must be a conversation member (or, for a 1:1
// invite by userId, the callee must not block / be blocked by the caller).
// Group calls are members-only. Every event re-checks membership in the DB.
//
// Media itself is peer-to-peer WebRTC (STUN only by default; see
// client/src/lib/calls.ts for TURN configuration). The server carries
// signaling only.
'use strict';

const { getDb, nowIso, isBlocked } = require('../services/_shims');
const callsSvc = require('../services/calls');

function detect(ioOrSocket, socketOrIo, ctx) {
  const isSocket = (x) => x && typeof x.on === 'function' && typeof x.join === 'function' && typeof x.id === 'string';
  const isServer = (x) => x && typeof x.on === 'function' && typeof x.to === 'function' && typeof x.emit === 'function';
  if (isSocket(socketOrIo)) return { io: ioOrSocket, socket: socketOrIo };
  if (isSocket(ioOrSocket)) return { io: isServer(socketOrIo) ? socketOrIo : (ctx && ctx.io) || ioOrSocket.server || null, socket: ioOrSocket };
  if (isSocket(ctx)) return { io: ioOrSocket, socket: ctx };
  return { io: null, socket: null };
}

function userIdOf(socket) {
  if (socket.userId) return socket.userId;
  if (socket.data && socket.data.userId) return socket.data.userId;
  if (socket.user && socket.user.id) return socket.user.id;
  return null;
}

function register(ioOrSocket, socketOrIo, ctx) {
  const { io, socket } = detect(ioOrSocket, socketOrIo, ctx);
  if (!socket) return;
  const userId = userIdOf(socket);
  if (!userId) { socket.disconnect(true); return; }
  socket.data.userId = userId;
  const db = () => getDb();
  const err = (code, message, ack) => {
    socket.emit('call:error', { code, message });
    if (typeof ack === 'function') ack({ error: { code, message } });
  };

  function callRoom(callId) { return `call:${callId}`; }

  function emitToUser(uid, event, payload) {
    if (io) io.to(`user:${uid}`).emit(event, payload);
    else socket.to(`user:${uid}`).emit(event, payload);
  }

  function emitToCall(callId, event, payload, exceptSocket) {
    if (io) {
      const target = io.to(callRoom(callId));
      if (exceptSocket) target.except(exceptSocket.id).emit(event, payload);
      else target.emit(event, payload);
    } else {
      socket.to(callRoom(callId)).emit(event, payload);
    }
  }

  /** Resolve the conversation for an invite: by conversationId, or find-or-create a direct one for userId. */
  async function resolveConversation(data) {
    const d = db();
    const conversationId = data && (data.conversationId || data.conversation_id);
    const targetUserId = data && (data.userId || data.user_id);
    if (conversationId) {
      const conv = await d.conversation.findUnique({ where: { id: conversationId } });
      if (!conv) return { error: 'Conversation not found' };
      if (!(await callsSvc.isMember(d, conversationId, userId))) return { error: 'Not a member of this conversation' };
      return { conversation: conv };
    }
    if (targetUserId) {
      const targetId = Number(targetUserId);
      if (!Number.isInteger(targetId) || targetId <= 0) return { error: 'Invalid userId' };
      if (targetId === userId) return { error: 'Cannot call yourself' };
      const target = await d.user.findUnique({ where: { id: targetId } });
      if (!target || target.deleted_at || !target.is_active || target.is_banned) return { error: 'User not found' };
      if (await isBlocked(d, userId, targetId)) return { error: 'Cannot call this user' };
      // Find an existing direct conversation, else create one (same dedup
      // rule as POST /conversations).
      const mine = await d.conversation.findMany({
        where: { type: 'direct', members: { some: { user_id: userId } } },
        include: { members: { select: { user_id: true } } },
      });
      const existing = mine.find(
        (c) => c.members.length === 2 && c.members.some((m) => m.user_id === targetId)
      );
      if (existing) {
        return { conversation: existing };
      }
      const conv = await d.conversation.create({
        data: {
          type: 'direct',
          title: null,
          created_by: userId,
          members: {
            create: [
              { user_id: userId, role: 'member' },
              { user_id: targetId, role: 'member' },
            ],
          },
        },
      });
      return { conversation: conv };
    }
    return { error: 'conversationId or userId is required' };
  }

  // ---- call:invite -------------------------------------------------------
  socket.on('call:invite', async (data, ack) => {
    const kind = data && data.kind;
    if (kind !== 'voice' && kind !== 'video') return err('validation_error', "kind must be 'voice' or 'video'", ack);
    try {
      const { conversation, error } = await resolveConversation(data);
      if (error) return err('forbidden', error, ack);
      const d = db();
      // Block check against every other member (1:1 and group alike).
      const others = await callsSvc.conversationMemberIds(d, conversation.id, userId);
      if (!others.length) return err('validation_error', 'No one else in this conversation to call', ack);
      for (const otherId of others) {
        if (await isBlocked(d, userId, otherId)) return err('forbidden', 'Cannot call a user who blocked you or whom you blocked', ack);
      }
      // One active call per conversation: end/deny a second invite while ringing/active.
      const busy = await d.call.findFirst({
        where: { conversation_id: conversation.id, status: { in: ['ringing', 'active'] } },
        select: { id: true },
      });
      if (busy) return err('conflict', 'This conversation already has an active call', ack);

      const call = await callsSvc.createCallRecord(d, {
        conversationId: conversation.id, initiatorId: userId, kind, inviteeIds: others,
      });
      // Ring timeout: no answer in 45s => missed call (log row +
      // notification to callees via finalizeCall).
      const ringTimer = setTimeout(async () => {
        try {
          const row = await callsSvc.getCallRow(d, call.id);
          if (!row || row.status !== 'ringing') return;
          await callsSvc.endCallRecord(d, call.id, 'missed');
          emitToCall(call.id, 'call:ended', { callId: call.id, reason: 'missed' });
          emitToUser(userId, 'call:ended', { callId: call.id, reason: 'missed' });
          for (const otherId of others) emitToUser(otherId, 'call:ended', { callId: call.id, reason: 'missed' });
          await callsSvc.finalizeCall(d, call.id);
        } catch (e) { console.error('[socket/calls] ring timeout failed:', e.message); }
      }, 45_000);
      if (ringTimer.unref) ringTimer.unref();
      socket.join(callRoom(call.id));
      const initiator = await d.user.findUnique({
        where: { id: userId },
        select: { id: true, username: true, display_name: true, avatar_url: true },
      });
      const payload = {
        callId: call.id,
        conversationId: conversation.id,
        initiatorId: userId,
        kind,
        initiator,
      };
      for (const otherId of others) emitToUser(otherId, 'call:incoming', payload);
      if (typeof ack === 'function') ack({ callId: call.id, conversationId: conversation.id, kind, status: 'ringing' });
    } catch (e) {
      console.error('[socket/calls] invite failed:', e.message);
      err('server_error', 'Failed to start call', ack);
    }
  });

  // ---- call:accept -------------------------------------------------------
  socket.on('call:accept', async (data, ack) => {
    const callId = data && (data.callId || data.call_id);
    if (!callId) return err('validation_error', 'callId is required', ack);
    try {
      const d = db();
      const row = await callsSvc.getCallRow(d, callId);
      if (!row) return err('not_found', 'Call not found', ack);
      if (row.status === 'ended' || row.status === 'rejected' || row.status === 'missed') {
        return err('conflict', `Call already ${row.status}`, ack);
      }
      if (row.conversation_id && !(await callsSvc.isMember(d, row.conversation_id, userId))) {
        return err('forbidden', 'Not a member of this call', ack);
      }
      const invited = await d.callParticipant.findUnique({
        where: { call_id_user_id: { call_id: Number(callId), user_id: userId } },
        select: { id: true },
      });
      if (!invited && row.initiator_id !== userId) {
        // First-time joiner (group call): must be a conversation member.
        if (!row.conversation_id || !(await callsSvc.isMember(d, row.conversation_id, userId))) {
          return err('forbidden', 'You were not invited to this call', ack);
        }
      }
      await callsSvc.markParticipantJoined(d, callId, userId, socket.id);
      socket.join(callRoom(callId));
      emitToCall(callId, 'call:accepted', { callId, userId }, socket);
      emitToCall(callId, 'call:participant-joined', { callId, userId }, socket);
      // Tell the accepter who is already in the call (for mesh setup).
      const call = callsSvc.activeCalls.get(Number(callId));
      const peers = call ? [...call.participants.keys()].filter((id) => id !== userId) : [];
      if (typeof ack === 'function') {
        ack({ callId: Number(callId), conversationId: row.conversation_id, kind: row.kind, status: 'active', peers });
      }
    } catch (e) {
      console.error('[socket/calls] accept failed:', e.message);
      err('server_error', 'Failed to accept call', ack);
    }
  });

  // ---- call:reject -------------------------------------------------------
  socket.on('call:reject', async (data, ack) => {
    const callId = data && (data.callId || data.call_id);
    if (!callId) return err('validation_error', 'callId is required', ack);
    try {
      const d = db();
      const row = await callsSvc.getCallRow(d, callId);
      if (!row) return err('not_found', 'Call not found', ack);
      if (row.status === 'ended') return err('conflict', 'Call already ended', ack);
      emitToCall(callId, 'call:rejected', { callId, userId }, socket);
      emitToUser(row.initiator_id, 'call:rejected', { callId, userId });
      // Ending rules: a rejected 1:1 call is over (the only callee said no).
      // A rejected GROUP call stays ringing for the other invitees — the
      // initiator (or a disconnect with nobody left) ends it. An active
      // call continues with whoever is still in it.
      const memberCount = row.conversation_id
        ? await d.conversationMember.count({ where: { conversation_id: row.conversation_id } })
        : 2;
      const isDirect = memberCount === 2;
      if (row.status === 'ringing' && userId !== row.initiator_id && isDirect) {
        await callsSvc.markParticipantLeft(d, callId, userId);
        await callsSvc.endCallRecord(d, callId, 'rejected');
        emitToCall(callId, 'call:ended', { callId, reason: 'rejected' });
        await callsSvc.finalizeCall(d, callId);
      } else {
        await callsSvc.markParticipantLeft(d, callId, userId);
        if (userId === row.initiator_id) {
          // Caller cancelled: if nobody had answered yet it's a missed
          // call for the callees; otherwise a normal end.
          await callsSvc.endCallRecord(d, callId, row.status === 'ringing' ? 'missed' : 'ended');
          emitToCall(callId, 'call:ended', { callId, reason: 'rejected' });
          await callsSvc.finalizeCall(d, callId);
        }
      }
      if (typeof ack === 'function') ack({ callId: Number(callId), rejected: true });
    } catch (e) {
      console.error('[socket/calls] reject failed:', e.message);
      err('server_error', 'Failed to reject call', ack);
    }
  });

  // ---- call:end ----------------------------------------------------------
  socket.on('call:end', async (data, ack) => {
    const callId = data && (data.callId || data.call_id);
    if (!callId) return err('validation_error', 'callId is required', ack);
    try {
      const d = db();
      const row = await callsSvc.getCallRow(d, callId);
      if (!row) return err('not_found', 'Call not found', ack);
      const participant = await d.callParticipant.findUnique({
        where: { call_id_user_id: { call_id: Number(callId), user_id: userId } },
        select: { id: true },
      });
      if (!participant) return err('forbidden', 'You did not participate in this call', ack);
      if (row.status === 'ended') {
        if (typeof ack === 'function') ack({ callId: Number(callId), ended: true });
        return;
      }
      emitToCall(callId, 'call:ended', { callId, endedBy: userId });
      emitToUser(row.initiator_id, 'call:ended', { callId, endedBy: userId });
      // Hanging up while still ringing (nobody answered) = missed call
      // for the callees; after an answer it's a normal ended call.
      await callsSvc.endCallRecord(d, callId, row.status === 'ringing' && !row.answered_at ? 'missed' : 'ended');
      await callsSvc.finalizeCall(d, callId);
      socket.leave(callRoom(callId));
      if (typeof ack === 'function') ack({ callId: Number(callId), ended: true });
    } catch (e) {
      console.error('[socket/calls] end failed:', e.message);
      err('server_error', 'Failed to end call', ack);
    }
  });

  // ---- call:signal (SDP/ICE passthrough — server never inspects `data`) --
  socket.on('call:signal', async (data, ack) => {
    const callId = data && (data.callId || data.call_id);
    const to = data && (data.to || data.toUserId);
    if (!callId || !to) return err('validation_error', 'callId and to are required', ack);
    if (data.data === undefined) return err('validation_error', 'data is required', ack);
    try {
      const d = db();
      const row = await callsSvc.getCallRow(d, callId);
      if (!row) return err('not_found', 'Call not found', ack);
      if (row.status === 'ended' || row.status === 'rejected' || row.status === 'missed') {
        return err('conflict', `Call already ${row.status}`, ack);
      }
      const meIn = await d.callParticipant.findFirst({
        where: { call_id: Number(callId), user_id: userId, left_at: null },
        select: { id: true },
      });
      const toIn = await d.callParticipant.findFirst({
        where: { call_id: Number(callId), user_id: Number(to), left_at: null },
        select: { id: true },
      });
      if (!meIn || !toIn) return err('forbidden', 'Both users must be in the call to exchange signals', ack);
      emitToUser(Number(to), 'call:signal', { callId: Number(callId), from: userId, data: data.data });
      if (typeof ack === 'function') ack({ relayed: true });
    } catch (e) {
      console.error('[socket/calls] signal failed:', e.message);
      err('server_error', 'Failed to relay signal', ack);
    }
  });

  // ---- call:join-group / call:leave (group calls) ------------------------
  socket.on('call:join-group', async (data, ack) => {
    const callId = data && (data.callId || data.call_id);
    if (!callId) return err('validation_error', 'callId is required', ack);
    try {
      const d = db();
      const row = await callsSvc.getCallRow(d, callId);
      if (!row) return err('not_found', 'Call not found', ack);
      if (row.status === 'ended' || row.status === 'rejected' || row.status === 'missed') {
        return err('conflict', `Call already ${row.status}`, ack);
      }
      if (!row.conversation_id || !(await callsSvc.isMember(d, row.conversation_id, userId))) {
        return err('forbidden', 'Only conversation members can join a group call', ack);
      }
      await callsSvc.markParticipantJoined(d, callId, userId, socket.id);
      socket.join(callRoom(callId));
      emitToCall(callId, 'call:participant-joined', { callId, userId }, socket);
      const call = callsSvc.activeCalls.get(Number(callId));
      const peers = call ? [...call.participants.keys()].filter((id) => id !== userId) : [];
      if (typeof ack === 'function') {
        ack({ callId: Number(callId), conversationId: row.conversation_id, kind: row.kind, status: 'active', peers });
      }
    } catch (e) {
      console.error('[socket/calls] join-group failed:', e.message);
      err('server_error', 'Failed to join call', ack);
    }
  });

  socket.on('call:leave', async (data, ack) => {
    const callId = data && (data.callId || data.call_id);
    if (!callId) return err('validation_error', 'callId is required', ack);
    try {
      const d = db();
      const row = await callsSvc.getCallRow(d, callId);
      if (!row) return err('not_found', 'Call not found', ack);
      await callsSvc.markParticipantLeft(d, callId, userId);
      socket.leave(callRoom(callId));
      emitToCall(callId, 'call:participant-left', { callId, userId });
      // Last one out ends the call.
      const remaining = await d.callParticipant.count({
        where: { call_id: Number(callId), left_at: null },
      });
      if (remaining === 0 && (row.status === 'active' || row.status === 'ringing')) {
        await callsSvc.endCallRecord(d, callId, row.status === 'ringing' && !row.answered_at ? 'missed' : 'ended');
        emitToCall(callId, 'call:ended', { callId, reason: 'all-left' });
        await callsSvc.finalizeCall(d, callId);
      }
      if (typeof ack === 'function') ack({ callId: Number(callId), left: true });
    } catch (e) {
      console.error('[socket/calls] leave failed:', e.message);
      err('server_error', 'Failed to leave call', ack);
    }
  });

  // ---- disconnect: leave any active calls --------------------------------
  socket.on('disconnect', async () => {
    try {
      const d = db();
      for (const [callId, call] of [...callsSvc.activeCalls.entries()]) {
        if (!call.participants.has(userId)) continue;
        await callsSvc.markParticipantLeft(d, callId, userId);
        emitToCall(callId, 'call:participant-left', { callId, userId });
        const remaining = await d.callParticipant.count({
          where: { call_id: Number(callId), left_at: null },
        });
        if (remaining === 0) {
          const row = await callsSvc.getCallRow(d, callId);
          const status = row && row.status === 'ringing' ? 'missed' : 'ended';
          await callsSvc.endCallRecord(d, callId, status);
          emitToCall(callId, 'call:ended', { callId, reason: 'disconnect' });
          await callsSvc.finalizeCall(d, callId);
        }
      }
    } catch (e) {
      console.error('[socket/calls] disconnect cleanup failed:', e.message);
    }
  });
}

module.exports = register;
module.exports.register = register;
module.exports.default = register;
