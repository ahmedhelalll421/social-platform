const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');
const { verifyAccessToken } = require('./middleware/auth');
const { isAllowedOrigin } = require('./utils/origins');
const prisma = require('./db/prisma');

const HANDLERS_DIR = path.join(__dirname, 'socketHandlers');

/**
 * Creates the Socket.IO server, authenticates every connection with the
 * access JWT from handshake.auth.token, joins the user:<id> room, and
 * AUTO-LOADs handler modules from src/socketHandlers/:
 * each module exports either register(io, socket) or an object of
 * { eventName: handler(socket, io) } functions.
 */
function initSocket(server) {
  const io = new Server(server, {
    // Tighter heartbeat so presence (green dot) and call delivery reflect
    // reality quickly when a mobile tab dies/throttles instead of the
    // default ~45s of stale "online".
    pingInterval: 10_000,
    pingTimeout: 10_000,
    cors: {
      // See utils/origins.js: tunnel subdomains rotate.
      origin: (origin, cb) => cb(null, isAllowedOrigin(origin)),
      credentials: true,
    },
  });

  io.use(async (socket, next) => {
    const token = socket.handshake.auth && socket.handshake.auth.token;
    if (!token) return next(new Error('Missing auth token'));
    try {
      const payload = verifyAccessToken(token);
      const user = await prisma.user.findUnique({ where: { id: payload.sub } });
      if (!user || !user.is_active || user.is_banned || user.deleted_at) {
        return next(new Error('Account unavailable'));
      }
      socket.userId = user.id;
      socket.user = user;
      return next();
    } catch (err) {
      return next(new Error('Invalid or expired token'));
    }
  });

  io.on('connection', (socket) => {
    socket.join(`user:${socket.userId}`);
    console.log(`[socket] user ${socket.userId} connected (${socket.id})`);

    // Load handler modules (skip .gitkeep / non-js files).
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

module.exports = { initSocket };
