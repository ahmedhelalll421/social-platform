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
const presence = require('../services/presence');
const { validateMessageKind } = require('../services/stickers');
const { canSharePost, sharedPostJson, shareLabel } = require('../services/sharedPost');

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

  // Presence: online while any socket for this user is connected
  // (multi-tab safe). Broadcast to followers + conversation partners,
  // respecting show_online_status. last_seen_at is stamped on the
  // final disconnect (and on connect, so "active Xm ago" stays sane
  // if the process dies without a disconnect event).
  if (presence.register(userId, socket.id)) {
    db().user.update({ where: { id: userId }, data: { last_seen_at: new Date() } }).catch(() => {});
    presence.broadcastPresence(io, userId, true);
  }
  socket.on('presence:online', () => {
    if (presence.register(userId, socket.id)) presence.broadcastPresence(io, userId, true);
  });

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
    let body = typeof data.body === 'string' ? data.body.trim() : '';
    let mediaUrl = typeof data.mediaUrl === 'string' ? data.mediaUrl : (typeof data.media_url === 'string' ? data.media_url : null);
    const replyToId = data.replyToId || data.reply_to_id || null;
    const fail = (msg) => { if (typeof ack === 'function') ack({ error: { code: 'validation_error', message: msg } }); };
    if (!conversationId) return fail('conversationId is required');
    const validated = validateMessageKind({
      kind: typeof data.kind === 'string' ? data.kind : 'text',
      body, mediaUrl, mediaKind: data.mediaKind || data.media_kind || null,
    });
    if (validated.error) return fail(validated.error);
    const kind = validated.kind;
    body = validated.body || '';
    mediaUrl = validated.mediaUrl;
    const mediaKind = validated.mediaKind;
    const sharedPostId = data.sharedPostId || data.shared_post_id || null;
    if (!body && !mediaUrl && kind !== 'post_share') return fail('Message body or media is required');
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
      let sharedPost = null;
      if (kind === 'post_share') {
        if (!sharedPostId) return fail('shared_post_id is required');
        const check = await canSharePost(d, sharedPostId, userId);
        if (!check.post) return fail('Post not found');
        if (!check.ok) return fail('You cannot share this post');
        sharedPost = await sharedPostJson(d, sharedPostId, userId);
      }
      const now = new Date();
      const msg = await d.message.create({
        data: {
          conversation_id: conversationId,
          sender_id: userId,
          body: body || null,
          kind,
          media_url: mediaUrl,
          media_kind: mediaKind,
          reply_to_id: replyToId,
          shared_post_id: kind === 'post_share' ? sharedPostId : null,
        },
      });
      await d.conversation.update({ where: { id: conversationId }, data: { updated_at: now } });
      const sender = await d.user.findUnique({
        where: { id: userId },
        select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
      });
      const payload = {
        ...msg, senderId: msg.sender_id, conversationId: msg.conversation_id,
        sender, reactions: [], myReactions: [], readBy: [], shared_post: sharedPost,
        clientTempId: typeof data.clientTempId === 'string' ? data.clientTempId : undefined,
      };
      const others = await d.conversationMember.findMany({
        where: { conversation_id: conversationId, user_id: { not: userId } },
        select: { user_id: true },
      });
      // Room + every member's personal room: clients that never joined
      // the conversation room (list page, sender) still get it live.
      // Clients dedupe by message id.
      if (io) {
        if (kind === 'post_share') {
          io.to(`user:${userId}`).emit('message:new', payload);
          for (const o of others) {
            io.to(`user:${o.user_id}`).emit('message:new', {
              ...payload, shared_post: await sharedPostJson(d, sharedPostId, o.user_id),
            });
          }
        } else {
          io.to(`conversation:${conversationId}`).emit('message:new', payload);
          io.to(`user:${userId}`).emit('message:new', payload);
          for (const o of others) io.to(`user:${o.user_id}`).emit('message:new', payload);
        }
      } else socket.to(`conversation:${conversationId}`).emit('message:new', payload);
      for (const o of others) {
        await createNotification({ recipientId: o.user_id, actorId: userId, type: 'message', entityType: 'conversation', entityId: conversationId, body: kind === 'post_share' ? shareLabel(sharedPost) : kind === 'sticker' ? 'sent a sticker' : kind === 'gif' ? 'sent a GIF' : body ? body.slice(0, 120) : 'sent you media', io: io || undefined });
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
      if (io) {
        const payload = { conversationId, userId, readAt: now.toISOString() };
        io.to(`conversation:${conversationId}`).emit('message:read', payload);
        io.to(`user:${userId}`).emit('message:read', payload);
        const members = await d.conversationMember.findMany({
          where: { conversation_id: conversationId, user_id: { not: userId } },
          select: { user_id: true },
        });
        for (const m of members) io.to(`user:${m.user_id}`).emit('message:read', payload);
      }
    } catch (e) { console.error('[socket/chat] message:read failed:', e.message); }
  });

  const typing = (isTyping) => async (data) => {
    const conversationId = data && (data.conversationId || data.conversation_id);
    if (!conversationId) return;
    try {
      const d = db();
      if (!(await isMember(d, conversationId, userId))) return;
      const payload = { conversationId, userId, typing: isTyping };
      socket.to(`conversation:${conversationId}`).emit('typing', payload);
      // Personal rooms too, so the conversation list shows typing live.
      if (io) {
        const others = await d.conversationMember.findMany({
          where: { conversation_id: conversationId, user_id: { not: userId } },
          select: { user_id: true },
        });
        for (const o of others) io.to(`user:${o.user_id}`).emit('typing', payload);
      }
    } catch (e) { console.error('[socket/chat] typing failed:', e.message); }
  };
  socket.on('typing:start', typing(true));
  socket.on('typing:stop', typing(false));

  socket.on('disconnect', async () => {
    if (!presence.unregister(userId, socket.id)) return; // other tabs still online
    try {
      await db().user.update({ where: { id: userId }, data: { last_seen_at: new Date() } });
    } catch (e) { /* user row gone */ }
    presence.broadcastPresence(io, userId, false);
  });
}

module.exports = register;
module.exports.register = register;
module.exports.default = register;
