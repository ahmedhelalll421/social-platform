/**
 * Backwards-compatible re-export of the Prisma client.
 *
 * The SQLite/better-sqlite3 singleton that used to live here was replaced
 * by Prisma (PostgreSQL) — see server/src/db/prisma.js. This module keeps
 * the old import path (`require('../db/db')`) working: it exports the
 * PrismaClient singleton directly, so `db.user.findMany(...)` etc. work.
 *
 * The SQLite implementation is preserved for reference under
 * server/src/db/sqlite-legacy/ (db.js, migrate.js, schema.sql, the
 * numbered SQL migrations). It is NOT loaded or used anywhere.
 */
const prisma = require('./prisma');

module.exports = prisma;
module.exports.prisma = prisma;
module.exports.default = prisma;
