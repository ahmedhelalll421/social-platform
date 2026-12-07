require('./utils/env');
const http = require('http');
const { createApp } = require('./app');
const { runMigrations } = require('./db/migrate');
const { bootstrap } = require('./db/bootstrap');
const { initSocket } = require('./socket');
const { startStoryJanitor } = require('./services/storyJanitor');
const { startVerificationTrialSweeper } = require('./services/verificationTrial');
const { startJobWorker, stopJobWorker } = require('./services/jobs');
const { closeRedis } = require('./services/redis');

const PORT = parseInt(process.env.PORT || '4000', 10);

// Production must never sign tokens with the dev fallback secret
// (middleware/auth.js). Render generates JWT_ACCESS_SECRET via the
// Blueprint; this guard turns a missing env var into a loud boot
// failure instead of silently forgeable sessions.
if (
  process.env.NODE_ENV === 'production' &&
  (!process.env.JWT_ACCESS_SECRET || process.env.JWT_ACCESS_SECRET.startsWith('dev-'))
) {
  console.error('[server] JWT_ACCESS_SECRET must be set to a long random value in production');
  process.exit(1);
}

runMigrations();
// First-boot admin/demo bootstrap on an empty DB (env opt-in, no-op otherwise).
bootstrap().catch((err) => console.error('[bootstrap] failed:', err.message));

const app = createApp();
const server = http.createServer(app);
initSocket(server);

// Background jobs: BullMQ worker when Redis is configured (it owns the
// repeating story-expiry job); otherwise fall back to the setInterval
// storyJanitor so expiry still runs on a single instance without Redis.
if (!startJobWorker()) {
  startStoryJanitor();
}
// Free-week verification trials: reminder + expiry (badge removal).
startVerificationTrialSweeper();

server.listen(PORT, () => {
  console.log(`[server] listening on http://localhost:${PORT}`);
  console.log(`[server] client origin: ${process.env.CLIENT_ORIGIN || 'http://localhost:5173'}`);
});

async function shutdown(signal) {
  console.log(`[server] ${signal} — shutting down`);
  server.close(async () => {
    try { await stopJobWorker(); } catch (_) { /* ignore */ }
    try { await closeRedis(); } catch (_) { /* ignore */ }
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10 * 1000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
