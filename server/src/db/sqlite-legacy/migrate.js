// ARCHIVED — SQLite numbered-migration runner (pre-PostgreSQL migration).
// Kept for reference only; nothing imports this file anymore.
// The live migration runner is server/src/db/migrate.js (Prisma).
const fs = require('fs');
const path = require('path');
const db = require('./db');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

function ensureVersionTable() {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
}

/** Returns the list of migration filenames sorted in order. */
function listMigrations() {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

function runMigrations() {
  ensureVersionTable();
  const applied = new Set(
    db.prepare('SELECT version FROM schema_migrations').all().map((r) => r.version)
  );
  for (const file of listMigrations()) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    const run = db.transaction(() => {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (version) VALUES (?)').run(file);
    });
    run();
    console.log(`[migrate] applied ${file}`);
  }
}

if (require.main === module) {
  try {
    runMigrations();
    console.log('[migrate] done');
  } catch (err) {
    console.error('[migrate] failed:', err.message);
    process.exit(1);
  }
}

module.exports = { runMigrations, listMigrations };
