const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');
const { authenticateBearer } = require('./middleware/auth');
const { isAllowedOrigin } = require('./utils/origins');

const HANDLERS_DIR = path.join(__dirname, 'socketHandlers');
let ioInstance = null;

/**
 * Disconnect live sockets belonging to revoked sessions. Refresh rotation
 * does not call this (the family continues); logout/session revoke/password
 * change do, so a revoked browser cannot keep receiving realtime data.
 */
function disconnectSessionSockets({ userId, familyIds = null, exceptFamilyId = null } = {}) {
  if (!ioInstance || !userId) return 0;
  const families = familyIds ? new Set(familyIds) : null;
  let disconnected = 0;
  for (const socket of ioInstance.sockets.sockets.values()) {
    if (socket.userId !== userId) continue;
    if (families && !families.has(socket.sessionFamilyId)) continue;
    if (exceptFamilyId && socket.sessionFamilyId === exceptFamilyId) continue;
    socket.disconnect(true);
    disconnected += 1;
  }
  return disconnected;
}

/**
 * Creates the Socket.IO server, authenticates every connection with the
 * session-bound access JWT from handshake.auth.token (never a URL/query
 * token), joins the user:<id> room, and AUTO-LOADs handler modules.
 */
function initSocket(server) {
  const io = new Server(server, {
    pingInterval: 10_000,
    pingTimeout: 10_000,
    cors: {
      origin: (origin, cb) => cb(null, isAllowedOrigin(origin)),
      credentials: true,
      methods: ['GET', 'POST'],
      allowedHeaders: ['Authorization', 'Content-Type', 'X-Requested-With'],
    },
  });
  ioInstance = io;

  io.use(async (socket, next) => {
    const query = socket.handshake.query || {};
    if (query.token || query.access_token || query.refresh_token) {
      return next(new Error('Session tokens must not be sent in URLs'));
    }
    const token = socket.handshake.auth && socket.handshake.auth.token;
    if (!token) return next(new Error('Missing auth token'));
    try {
      const { user, session } = await authenticateBearer(token);
      socket.userId = user.id;
      socket.user = user;
      socket.sessionId = session.id;
      socket.sessionFamilyId = session.family_id || `legacy-${session.id}`;
      return next();
    } catch (err) {
      return next(new Error('Invalid, expired or revoked token'));
    }
  });

  io.on('connection', (socket) => {
    socket.join(`user:${socket.userId}`);
    console.log(`[socket] user ${socket.userId} connected (${socket.id})`);

    if (fs.existsSync(HANDLERS_DIR)) {
      for (const file of fs.readdirSync(HANDLERS_DIR).filter((f) => f.endsWith('.js')).sort()) {
        try {
          // eslint-disable-next-line global-require, import/no-dynamic-require
          const mod = require(path.join(HANDLERS_DIR, file));
          if (typeof mod.register === 'function') {
            mod.register(io, socket);
          } else if (mod && typeof mod === 'object') {
            for (const [event, handler] of Object.entries(mod)) {
              if (typeof handler === 'function') {
                socket.on(event, (...args) => handler(socket, io, ...args));
              }
            }
          }
        } catch (err) {
          console.error(`[socket] failed to load handler ${file}:`, err.message);
        }
      }
    }

    socket.on('disconnect', () => {
      console.log(`[socket] user ${socket.userId} disconnected`);
    });
  });

  return io;
}

module.exports = { initSocket, disconnectSessionSockets };
