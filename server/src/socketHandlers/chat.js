// Socket.IO chat handler.
// Auto-loaded by the core worker's socket bootstrap. The loader's calling
// convention is unknown, so this module is defensive: it exports the
// register function directly, as .register and as .default, and register()
// accepts (io, socket, ctx) in either order — the socket is detected by the
// presence of .join + .id (a Server has no .join).
// Events (contract): client -> message:send, message:read, typing:start,
// typing:stop, presence:online, conversation:join/leave.
// Server -> message:new, message:updated, message:deleted, typing,
// presence, notification:new, notification:count.
// Authorization: only conversation members join rooms or send/read/typing;
// every event re-checks membership in the DB.
'use strict';

const { getDb, nowIso } = require('../services/_shims');
const { createNotification } = require('../services/notifications');

function detect(ioOrSocket, socketOrIo, ctx) {
  let io = null;
  let socket = null;
  const isSocket = (x) => x && typeof x.on === 'function' && typeof x.join === 'function' && typeof x.id === 'string';
  const isServer = (x) => x && typeof x.on === 'function' && typeof x.to === 'function' && typeof x.emit === 'function';
  if (isSocket(socketOrIo)) { io = ioOrSocket; socket = socketOrIo; }
  else if (isSocket(ioOrSocket)) { socket = ioOrSocket; io = socketOrIo && isServer(socketOrIo) ? socketOrIo : (ctx && ctx.io) || (socket.server || null); }
  else if (isSocket(ctx)) { socket = ctx; io = ioOrSocket; }
  return { io, socket };
}

function userIdOf(socket, ctx) {
  if (ctx && (ctx.userId || ctx.user_id)) return ctx.userId || ctx.user_id;
  if (socket.data && socket.data.userId) return socket.data.userId;
  if (socket.data && socket.data.user && socket.data.user.id) return socket.data.user.id;
  if (socket.user && socket.user.id) return socket.user.id;
  if (socket.handshake && socket.handshake.auth && socket.handshake.auth.userId) return socket.handshake.auth.userId;
  return null;
}

async function isMember(db, conversationId, userId) {
  const row = await db.conversationMember.findUnique({
    where: { conversation_id_user_id: { conversation_id: conversationId, user_id: userId } },
    select: { id: true },
  });
  return !!row;
}

function register(ioOrSocket, socketOrIo, ctx) {
  const { io, socket } = detect(ioOrSocket, socketOrIo, ctx);
  if (!socket) return;
  // The core socket bootstrap does not call setSocketIo() anywhere, so the
  // first chat connection attaches io here: HTTP message sends and
  // createNotification() can then emit live `message:new` /
  // `notification:new` events. Idempotent and safe to repeat.
  if (io) {
    try {
      const notifSvc = require('../services/notifications');
      if (notifSvc.setSocketIo) notifSvc.setSocketIo(io);
    } catch (e) { /* notifications service unavailable */ }
    try {
      const msgRoutes = require('../routes/messages');
      if (msgRoutes.setSocketIo) msgRoutes.setSocketIo(io);
    } catch (e) { /* messages router unavailable */ }
  }
  const userId = userIdOf(socket, ctx);
  if (!userId) { socket.disconnect(true); return; }
  socket.data.userId = userId;

  // Join the personal room; presence:online is announced to followers.
  socket.join(`user:${userId}`);
  const db = () => getDb();

  async function markOnline(online) {
    try {
      const d = db();
      await d.user.update({ where: { id: userId }, data: { last_seen_at: new Date() } });
      const followers = await d.follow.findMany({
        where: { following_id: userId },
        select: { follower_id: true },
      });
      const payload = { userId, online };
      for (const f of followers) {
        if (io) io.to(`user:${f.follower_id}`).emit('presence', payload);
      }
      socket.broadcast.emit('presence', payload);
    } catch (e) {
      console.error('[socket/chat] presence failed:', e.message);
    }
  }

  socket.on('presence:online', () => markOnline(true));

  socket.on('conversation:join', async (data) => {
    const conversationId = data && (data.conversationId || data.id);
    if (!conversationId) return;
    try {
      if (!(await isMember(db(), conversationId, userId))) return socket.emit('error', { code: 'forbidden', message: 'Not a member of this conversation' });
      socket.join(`conversation:${conversationId}`);
    } catch (e) { console.error('[socket/chat] join failed:', e.message); }
  });

  socket.on('conversation:leave', (data) => {
    const conversationId = data && (data.conversationId || data.id);
    if (conversationId) socket.leave(`conversation:${conversationId}`);
  });

  socket.on('message:send', async (data, ack) => {
    const conversationId = data && (data.conversationId || data.conversation_id);
    const body = typeof data.body === 'string' ? data.body.trim() : '';
    const mediaUrl = typeof data.mediaUrl === 'string' ? data.mediaUrl : (typeof data.media_url === 'string' ? data.media_url : null);
    const replyToId = data.replyToId || data.reply_to_id || null;
    const fail = (msg) => { if (typeof ack === 'function') ack({ error: { code: 'validation_error', message: msg } }); };
    if (!conversationId) return fail('conversationId is required');
    if (!body && !mediaUrl) return fail('Message body or media is required');
    if (body && body.length > 5000) return fail('Message body too long');
    try {
      const d = db();
      if (!(await isMember(d, conversationId, userId))) return fail('Not a member of this conversation');
      if (replyToId) {
        const target = await d.message.findFirst({
          where: { id: replyToId, conversation_id: conversationId },
          select: { id: true },
        });
        if (!target) return fail('replyToId must reference a message in this conversation');
      }
      const now = new Date();
      const msg = await d.message.create({
        data: {
          conversation_id: conversationId,
          sender_id: userId,
          body: body || null,
          media_url: mediaUrl,
          media_kind: null,
          reply_to_id: replyToId,
        },
      });
      await d.conversation.update({ where: { id: conversationId }, data: { updated_at: now } });
      const payload = { ...msg, senderId: msg.sender_id, conversationId: msg.conversation_id };
      if (io) io.to(`conversation:${conversationId}`).emit('message:new', payload);
      else socket.to(`conversation:${conversationId}`).emit('message:new', payload);
      const others = await d.conversationMember.findMany({
        where: { conversation_id: conversationId, user_id: { not: userId } },
        select: { user_id: true },
      });
      for (const o of others) {
        await createNotification({ recipientId: o.user_id, actorId: userId, type: 'message', entityType: 'conversation', entityId: conversationId, body: body ? body.slice(0, 120) : 'sent you media', io: io || undefined });
      }
      if (typeof ack === 'function') ack({ message: payload });
    } catch (e) {
      console.error('[socket/chat] message:send failed:', e.message);
      fail('Failed to send message');
    }
  });

  socket.on('message:read', async (data) => {
    const conversationId = data && (data.conversationId || data.conversation_id);
    if (!conversationId) return;
    try {
      const d = db();
      if (!(await isMember(d, conversationId, userId))) return;
      const now = new Date();
      const unread = await d.message.findMany({
        where: {
          conversation_id: conversationId,
          sender_id: { not: userId },
          deleted_at: null,
          reads: { none: { user_id: userId } },
        },
        select: { id: true },
      });
      if (unread.length) {
        await d.messageRead.createMany({
          data: unread.map((m) => ({ message_id: m.id, user_id: userId, read_at: now })),
          skipDuplicates: true,
        });
      }
      await d.conversationMember.update({
        where: { conversation_id_user_id: { conversation_id: conversationId, user_id: userId } },
        data: { last_read_at: now },
      });
      if (io) io.to(`conversation:${conversationId}`).emit('message:read', { conversationId, userId, readAt: now.toISOString() });
    } catch (e) { console.error('[socket/chat] message:read failed:', e.message); }
  });

  const typing = (isTyping) => async (data) => {
    const conversationId = data && (data.conversationId || data.conversation_id);
    if (!conversationId) return;
    try {
      if (!(await isMember(db(), conversationId, userId))) return;
      socket.to(`conversation:${conversationId}`).emit('typing', { conversationId, userId, typing: isTyping });
    } catch (e) { console.error('[socket/chat] typing failed:', e.message); }
  };
  socket.on('typing:start', typing(true));
  socket.on('typing:stop', typing(false));

  socket.on('disconnect', () => markOnline(false));
}

module.exports = register;
module.exports.register = register;
module.exports.default = register;
