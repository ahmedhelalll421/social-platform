// TikTok-style LIVE over Socket.IO (JWT-authenticated by the socket
// bootstrap; socket.userId is set before handlers load). Auto-loaded by
// socket.js from this directory — no wiring edit needed there.
//
// Client -> server:
//   live:join         {liveId}                 join room live:<id>
//   live:leave        {liveId}
//   live:signal       {liveId, toUserId, data} WebRTC SDP/ICE passthrough;
//                                              server never inspects `data`
//   live:chat         {liveId, body}           same rules as REST chat
//   live:like         {liveId}
// Server -> client:
//   live:joined            {liveId, viewerCount, hostId, role}
//   live:full              {liveId, viewerCount, maxViewers}
//   live:viewer-count      {liveId, viewerCount}
//   live:viewer-joined     {liveId, userId, user, viewerCount}  (to host:
//                                              create a WebRTC offer)
//   live:viewer-left       {liveId, userId, viewerCount}        (to host)
//   live:signal            {liveId, fromUserId, data}
//   live:chat              {liveId, message}
//   live:like              {liveId, userId, likesCount}
//   live:gift              {liveId, gift, sender, coins, ...}    (overlay)
//   live:pinned            {liveId, pinnedMessage}
//   live:slow-mode         {liveId, slowModeSec}
//   live:moderation        {liveId, userId, type}
//   live:kicked            {liveId, type}       (to the removed user)
//   live:guest-request     {liveId, userId, user}               (to host)
//   live:guest-accepted    {liveId, userId}     (room + guest)
//   live:guest-rejected    {liveId}             (to guest)
//   live:guest-ended       {liveId, userId}
//   live:ended             {liveId, forced, live}
//   live:error             {code, message}
//
// Authorization: signaling relays only between members of the same live
// room, and only when at least one side is the host or an accepted
// guest (viewer<->viewer mesh is never needed). Viewer cap comes from
// the monetization setting live_max_viewers (default 50); joining past
// it emits live:full. Disconnect marks the participant left (unless the
// same user still has another socket in the room) and re-emits counts.
'use strict';

const { getDb } = require('../services/_shims');
const L = require('../services/live');
const M = require('../services/monetization');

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

function parseLiveId(data) {
  const n = parseInt(data && (data.liveId ?? data.live_id ?? data.id), 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function register(ioOrSocket, socketOrIo, ctx) {
  const { io, socket } = detect(ioOrSocket, socketOrIo, ctx);
  if (!socket) return;
  const userId = userIdOf(socket);
  if (!userId) { socket.disconnect(true); return; }
  socket.data.userId = userId;
  if (!socket.data.liveIds) socket.data.liveIds = new Set();
  const db = () => getDb();

  const err = (code, message, ack, extra = {}) => {
    if (typeof ack === 'function') ack({ error: { code, message, ...extra } });
    else socket.emit('live:error', { code, message, ...extra });
  };
  const liveErr = (e, ack) => {
    if (e instanceof L.LiveError) return err(e.code, e.message, ack, e.extra || {});
    console.error('[socket/live] failed:', e.message);
    return err('SERVER_ERROR', 'Live request failed', ack);
  };

  async function leaveRoom(liveId) {
    socket.data.liveIds.delete(liveId);
    socket.leave(`live:${liveId}`);
    // Only mark the participant left when no other socket of this user
    // remains in the room (multi-tab / reconnect overlap).
    let stillPresent = false;
    if (io) {
      try {
        const sockets = await io.in(`live:${liveId}`).fetchSockets();
        stillPresent = sockets.some((s) => s.id !== socket.id
          && (s.data?.userId === userId || s.userId === userId));
      } catch (_) { stillPresent = false; }
    }
    if (!stillPresent) await L.leaveLive(db(), liveId, userId).catch(() => {});
  }

  socket.on('live:join', async (data, ack) => {
    const liveId = parseLiveId(data);
    if (!liveId) return err('VALIDATION_ERROR', 'liveId is required', ack);
    try {
      const live = await L.requireLive(db(), liveId);
      const joined = await L.joinLive(db(), live, userId);
      socket.join(`live:${liveId}`);
      socket.data.liveIds.add(liveId);
      if (!joined.host && joined.already) {
        // REST join created the participant row before this socket
        // arrived; the host still needs the viewer-joined trigger to
        // create its WebRTC offer for this socket.
        const user = await L.userSummary(db(), userId);
        L.emitToUser(live.host_id, 'live:viewer-joined', {
          liveId, live_id: liveId, userId, user_id: userId, user,
          viewerCount: joined.viewerCount,
        });
      }
      const role = joined.host ? 'host' : (joined.participant && joined.participant.role) || 'viewer';
      const payload = {
        liveId, live_id: liveId, hostId: live.host_id, host_id: live.host_id,
        role, viewerCount: joined.viewerCount, viewer_count: joined.viewerCount,
        live: L.liveJson(live, { viewerCount: joined.viewerCount }),
      };
      socket.emit('live:joined', payload);
      if (typeof ack === 'function') ack({ ok: true, ...payload });
      return undefined;
    } catch (e) {
      if (e instanceof L.LiveError && e.code === 'LIVE_FULL') {
        const settings = await M.getSettings(db()).catch(() => ({ live_max_viewers: 50 }));
        socket.emit('live:full', {
          liveId, live_id: liveId,
          viewerCount: e.extra.viewer_count ?? null,
          maxViewers: settings.live_max_viewers,
          cap: settings.live_max_viewers,
        });
      }
      return liveErr(e, ack);
    }
  });

  socket.on('live:leave', async (data, ack) => {
    const liveId = parseLiveId(data);
    if (!liveId) return err('VALIDATION_ERROR', 'liveId is required', ack);
    try {
      await leaveRoom(liveId);
      if (typeof ack === 'function') ack({ ok: true, liveId });
    } catch (e) { liveErr(e, ack); }
    return undefined;
  });

  socket.on('live:signal', async (data, ack) => {
    const liveId = parseLiveId(data);
    const toUserId = parseInt(data && (data.toUserId ?? data.to_user_id ?? data.to), 10);
    if (!liveId || !Number.isInteger(toUserId) || toUserId <= 0) {
      return err('VALIDATION_ERROR', 'liveId and toUserId are required', ack);
    }
    if (!data || data.data === undefined) return err('VALIDATION_ERROR', 'data is required', ack);
    if (toUserId === userId) return err('VALIDATION_ERROR', 'Cannot signal yourself', ack);
    try {
      if (!socket.rooms.has(`live:${liveId}`)) {
        return err('FORBIDDEN', 'Join the live stream before signaling', ack);
      }
      const d = db();
      const live = await L.requireLive(d, liveId);
      if (live.status !== 'live') return err('NOT_LIVE', 'This live stream is not live', ack);
      const [me, peer] = await Promise.all([
        L.activeParticipant(d, liveId, userId),
        L.activeParticipant(d, liveId, toUserId),
      ]);
      const meIsHost = userId === live.host_id;
      const peerIsHost = toUserId === live.host_id;
      if (!meIsHost && !me) return err('FORBIDDEN', 'You are not in this live stream', ack);
      if (!peerIsHost && !peer) return err('FORBIDDEN', 'That user is not in this live stream', ack);
      const mePublishes = meIsHost || (me && me.role === 'guest');
      const peerPublishes = peerIsHost || (peer && peer.role === 'guest');
      if (!mePublishes && !peerPublishes) {
        return err('FORBIDDEN', 'Viewers can only signal with the host or a guest', ack);
      }
      const payload = {
        liveId, live_id: liveId,
        fromUserId: userId, from_user_id: userId, from: userId,
        data: data.data,
      };
      if (io) io.to(`user:${toUserId}`).emit('live:signal', payload);
      else socket.to(`user:${toUserId}`).emit('live:signal', payload);
      if (typeof ack === 'function') ack({ ok: true, relayed: true });
    } catch (e) { liveErr(e, ack); }
    return undefined;
  });

  socket.on('live:chat', async (data, ack) => {
    const liveId = parseLiveId(data);
    if (!liveId) return err('VALIDATION_ERROR', 'liveId is required', ack);
    try {
      const live = await L.requireLive(db(), liveId);
      const message = await L.postChat(db(), live, userId, data && data.body);
      if (typeof ack === 'function') ack({ ok: true, message });
    } catch (e) { liveErr(e, ack); }
    return undefined;
  });

  socket.on('live:like', async (data, ack) => {
    const liveId = parseLiveId(data);
    if (!liveId) return err('VALIDATION_ERROR', 'liveId is required', ack);
    try {
      const live = await L.requireLive(db(), liveId);
      const likesCount = await L.likeLive(db(), live, userId, data && data.count);
      if (typeof ack === 'function') ack({ ok: true, liveId, likesCount });
    } catch (e) { liveErr(e, ack); }
    return undefined;
  });

  socket.on('disconnect', async () => {
    const ids = [...(socket.data.liveIds || [])];
    socket.data.liveIds = new Set();
    for (const liveId of ids) {
      // eslint-disable-next-line no-await-in-loop
      await leaveRoom(liveId).catch(() => {});
    }
  });
}

module.exports = register;
module.exports.register = register;
module.exports.default = register;
// Overlay emit helper for the monetization gift route (and any other
// server code that needs to push into a live room).
module.exports.emitLiveGift = L.emitLiveGift;
module.exports.emitToLive = L.emitToLive;
module.exports.emitToUser = L.emitToUser;
