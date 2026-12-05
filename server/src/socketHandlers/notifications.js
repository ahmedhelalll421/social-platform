// Socket.IO notifications handler.
// Auto-loaded by the core worker's socket bootstrap (same defensive export
// shape as chat.js: the function itself, .register and .default).
// On connect the socket joins its personal `user:<id>` room so the server
// can push `notification:new` / `notification:count` to it. The emit
// helpers are also exported for reuse by the notifications service and
// other socket handlers.
'use strict';

const { getUnreadCount, emitNotification, emitUnreadCount } = require('../services/notifications');

function detect(ioOrSocket, socketOrIo, ctx) {
  const isSocket = (x) => x && typeof x.on === 'function' && typeof x.join === 'function' && typeof x.id === 'string';
  if (isSocket(socketOrIo)) return { io: ioOrSocket, socket: socketOrIo };
  if (isSocket(ioOrSocket)) return { io: (ctx && ctx.io) || socketOrIo || ioOrSocket.server || null, socket: ioOrSocket };
  if (isSocket(ctx)) return { io: ioOrSocket, socket: ctx };
  return { io: null, socket: null };
}

function userIdOf(socket, ctx) {
  if (ctx && (ctx.userId || ctx.user_id)) return ctx.userId || ctx.user_id;
  if (socket.data && socket.data.userId) return socket.data.userId;
  if (socket.data && socket.data.user && socket.data.user.id) return socket.data.user.id;
  if (socket.user && socket.user.id) return socket.user.id;
  return null;
}

function register(ioOrSocket, socketOrIo, ctx) {
  const { io, socket } = detect(ioOrSocket, socketOrIo, ctx);
  if (!socket) return;
  // Attach io for live emission (see chat.js — same reason).
  if (io) {
    try {
      const notifSvc = require('../services/notifications');
      if (notifSvc.setSocketIo) notifSvc.setSocketIo(io);
    } catch (e) { /* ignore */ }
  }
  const userId = userIdOf(socket, ctx);
  if (!userId) return;
  socket.join(`user:${userId}`);
  // Push the current unread count on (re)connect so the badge is correct.
  if (io) {
    try { emitUnreadCount(io, userId); } catch (e) { /* DB may not be up yet */ }
  }
  // No client->server notification events are defined by the contract;
  // this handler exists to own the user room + count push.
}

function emitNotificationToUser(io, userId, notification) {
  if (!io) return;
  emitNotification(io, { ...notification, user_id: notification.userId || notification.user_id || userId });
}

function emitCountToUser(io, userId) {
  if (!io) return;
  emitUnreadCount(io, userId);
}

module.exports = register;
module.exports.register = register;
module.exports.default = register;
module.exports.emitNotificationToUser = emitNotificationToUser;
module.exports.emitCountToUser = emitCountToUser;
module.exports.getUnreadCount = getUnreadCount;
