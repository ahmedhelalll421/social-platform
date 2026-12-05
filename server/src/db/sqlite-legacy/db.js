// ARCHIVED — SQLite/better-sqlite3 singleton (pre-PostgreSQL migration).
// Kept for reference only; nothing imports this file anymore.
// The live data layer is Prisma: server/src/db/prisma.js.
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

// Server root = <repo>/server. Relative DATABASE_PATH values resolve against it,
// so `./data/app.db` means `server/data/app.db` regardless of the cwd.
const SERVER_ROOT = path.join(__dirname, '..', '..', '..');

function resolveDbPath() {
  const raw = process.env.DATABASE_PATH || './data/app.db';
  return path.isAbsolute(raw) ? raw : path.join(SERVER_ROOT, raw);
}

const dbPath = resolveDbPath();
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

module.exports = db;
module.exports.dbPath = dbPath;
