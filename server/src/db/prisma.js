/**
 * PrismaClient singleton (PostgreSQL).
 *
 * Every module that touches the database imports this file:
 *   const prisma = require('../db/prisma');
 *
 * DATABASE_URL is read from the environment (server/.env via
 * src/utils/env.js, loaded first). In tests the test file sets
 * DATABASE_URL to the social_platform_test database before importing
 * the app, so the same singleton transparently points at the test DB.
 *
 * The client is cached on globalThis in non-production so `node --watch`
 * reloads and repeated requires in tests don't exhaust the pool.
 */
require('../utils/env');
const fs = require('fs');
const path = require('path');
const { PrismaClient } = require('@prisma/client');

// The sandbox's egress proxy resets Node's fetch to binaries.prisma.sh,
// so Prisma cannot download its engines on demand. The engine binaries
// were downloaded once with curl into node_modules/@prisma/engines (see
// server/POSTGRES_SETUP.md). Point the client at the local copy when it
// exists and the caller did not override the path.
const QUERY_ENGINE_LIB = path.join(
  __dirname, '..', '..', 'node_modules', '@prisma', 'engines',
  'libquery_engine-debian-openssl-3.0.x.so.node'
);
if (!process.env.PRISMA_QUERY_ENGINE_LIBRARY && fs.existsSync(QUERY_ENGINE_LIB)) {
  process.env.PRISMA_QUERY_ENGINE_LIBRARY = QUERY_ENGINE_LIB;
}

/**
 * Connection pooling (millions-of-users readiness):
 *  - Point DATABASE_URL at Neon's POOLED endpoint (host contains
 *    "-pooler") in production; PgBouncer then multiplexes many app
 *    instances onto few Postgres connections. Migrations must use the
 *    DIRECT endpoint — set DIRECT_URL for `prisma migrate deploy`
 *    (see docs/SCALING.md); the runtime client never migrates.
 *  - connection_limit is per instance: total DB connections ≈
 *    instances × DB_CONNECTION_LIMIT. Default 10 suits a small paid
 *    instance; raise with instance size, keep the product under the
 *    Neon plan's connection ceiling.
 *  - pgbouncer=true is auto-added for -pooler hosts (Prisma needs it:
 *    disables prepared statements PgBouncer transaction mode can't do).
 * Existing params in DATABASE_URL always win.
 */
function pooledDatabaseUrl(raw) {
  if (!raw) return raw;
  try {
    const url = new URL(raw);
    if (!url.searchParams.has('connection_limit')) {
      url.searchParams.set('connection_limit', process.env.DB_CONNECTION_LIMIT || '10');
    }
    if (!url.searchParams.has('pool_timeout')) {
      url.searchParams.set('pool_timeout', process.env.DB_POOL_TIMEOUT || '20');
    }
    if (url.hostname.includes('-pooler') && !url.searchParams.has('pgbouncer')) {
      url.searchParams.set('pgbouncer', 'true');
    }
    return url.toString();
  } catch (_) {
    return raw; // never break boot over URL parsing
  }
}

const prisma =
  globalThis.__socialPrisma ||
  new PrismaClient({
    ...(process.env.DATABASE_URL
      ? { datasources: { db: { url: pooledDatabaseUrl(process.env.DATABASE_URL) } } }
      : {}),
    log: [{ emit: 'event', level: 'error' }],
  });

if (process.env.NODE_ENV !== 'production') {
  globalThis.__socialPrisma = prisma;
}

prisma.$on('error', (e) => {
  console.error('[prisma] error:', e.message);
});

module.exports = prisma;
module.exports.prisma = prisma;
module.exports.default = prisma;
