/**
 * Migration runner — Prisma (PostgreSQL).
 *
 * `runMigrations()` applies every pending migration in
 * server/prisma/migrations/ with `prisma migrate deploy`. It is
 * synchronous on purpose: server/src/index.js calls it at boot before
 * listening, and the test suite calls it in beforeAll before importing
 * the app. It shells out to the local `prisma` CLI binary (no network,
 * no shadow database — deploy only ever applies already-generated SQL).
 *
 * `resetDatabaseForTests()` is test-only: it drops the `public` schema
 * (all tables) and re-applies the migrations, so a test run always
 * starts from an empty database. It refuses to run unless
 * NODE_ENV=test and the DATABASE_URL points at a database whose name
 * ends in `_test` — it must never touch the dev database.
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

// Load server/.env so standalone `npm run migrate` works without an
// exported DATABASE_URL (index.js and the tests set it in-process instead).
require('../utils/env');

const SERVER_ROOT = path.join(__dirname, '..', '..');

function prismaBin() {
  const local = path.join(SERVER_ROOT, 'node_modules', '.bin', 'prisma');
  if (fs.existsSync(local)) return `"${local}"`;
  return 'npx prisma';
}

/**
 * Env for Prisma CLI invocations. The sandbox's egress proxy resets
 * Node's fetch to binaries.prisma.sh, so the CLI cannot download its
 * engines on demand; the binaries were downloaded once with curl into
 * node_modules/@prisma/engines (see server/POSTGRES_SETUP.md). Point
 * the CLI at the local copies when they exist and the caller did not
 * override the paths.
 */
function prismaEnv() {
  const env = { ...process.env };
  const enginesDir = path.join(SERVER_ROOT, 'node_modules', '@prisma', 'engines');
  const schemaEngine = path.join(enginesDir, 'schema-engine-debian-openssl-3.0.x');
  const queryEngine = path.join(enginesDir, 'libquery_engine-debian-openssl-3.0.x.so.node');
  if (!env.PRISMA_SCHEMA_ENGINE_BINARY && fs.existsSync(schemaEngine)) {
    env.PRISMA_SCHEMA_ENGINE_BINARY = schemaEngine;
  }
  if (!env.PRISMA_QUERY_ENGINE_LIBRARY && fs.existsSync(queryEngine)) {
    env.PRISMA_QUERY_ENGINE_LIBRARY = queryEngine;
  }
  return env;
}

/** Runs `prisma migrate deploy` against process.env.DATABASE_URL. */
function runMigrations() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error(
      '[migrate] DATABASE_URL is not set. Copy server/.env.example to server/.env ' +
        'and set DATABASE_URL (see server/POSTGRES_SETUP.md).'
    );
    throw new Error(
      '[migrate] DATABASE_URL is not set. Copy server/.env.example to server/.env ' +
        'and set DATABASE_URL (see server/POSTGRES_SETUP.md).'
    );
  }
  try {
    execSync(`${prismaBin()} migrate deploy`, {
      cwd: SERVER_ROOT,
      env: prismaEnv(),
      stdio: 'pipe',
    });
    console.log('[migrate] prisma migrate deploy: done');
  } catch (err) {
    const out = [err.stdout, err.stderr].filter(Boolean).join('\n');
    console.error('[migrate] prisma migrate deploy failed:', out || err.message);
    throw err;
  }
}

/**
 * Test-only database reset: DROP SCHEMA public CASCADE, recreate it,
 * then runMigrations(). Guards: NODE_ENV=test and a *_test database.
 */
async function resetDatabaseForTests() {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('[migrate] resetDatabaseForTests() is only allowed with NODE_ENV=test');
  }
  const databaseUrl = process.env.DATABASE_URL || '';
  const dbName = databaseUrl.split('/').pop().split('?')[0];
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `[migrate] refusing to reset non-test database "${dbName}" (expected a *_test database)`
    );
  }
  const prisma = require('./prisma');
  // Two separate calls: Prisma uses prepared statements, which reject
  // multiple commands in one query (Postgres error 42601).
  await prisma.$executeRawUnsafe('DROP SCHEMA public CASCADE;');
  await prisma.$executeRawUnsafe('CREATE SCHEMA public;');
  runMigrations();
}

if (require.main === module) {
  try {
    runMigrations();
  } catch (err) {
    process.exit(1);
  }
}

module.exports = { runMigrations, resetDatabaseForTests };
