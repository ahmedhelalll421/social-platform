# PostgreSQL migration path

The v1 database is SQLite (`server/data/app.db`, better-sqlite3). This
document describes moving to PostgreSQL with **the same tables, columns and
semantics** — no schema redesign, no data-model change. It is a plan, not
an automatic migration: run it once, on a staging copy first.

## 1. What changes

| Area | SQLite (now) | PostgreSQL (target) |
| --- | --- | --- |
| Driver | `better-sqlite3` (sync) | `pg` (`Pool`, async) |
| PKs | `INTEGER PRIMARY KEY AUTOINCREMENT` | `SERIAL PRIMARY KEY` (or `GENERATED ALWAYS AS IDENTITY`) |
| Booleans | `INTEGER 0/1` | `BOOLEAN DEFAULT FALSE` — app code must map 0/1 ↔ false/true |
| Timestamps | `TEXT` ISO strings | `TIMESTAMPTZ` (store UTC; the API still returns ISO strings) |
| Placeholders | `?` | `$1, $2, …` |
| Upserts | `INSERT OR IGNORE / OR REPLACE` | `INSERT … ON CONFLICT (…) DO NOTHING / DO UPDATE` |
| `lastInsertRowid` | available | use `RETURNING id` |
| FK enforcement | `PRAGMA foreign_keys=ON` | on by default |

All table/column names stay identical, so the REST contract, the
Socket.IO events and the recommendation formula do not change.

## 2. Schema translation

Take `server/src/db/schema.sql` and apply mechanically:

1. `INTEGER PRIMARY KEY AUTOINCREMENT` → `SERIAL PRIMARY KEY`.
2. `INTEGER DEFAULT 0/1` flag columns (`is_private`, `is_verified`,
   `is_active`, `is_banned`, `is_draft`, `is_highlight`,
   `close_friends_only`, `is_read`, `is_announcement`, `muted`,
   `archived`, `pinned`, `completed`, `replay`, `used`, `revoked`,
   `totp_enabled`, `email_verified`, `notify_*`) → `BOOLEAN DEFAULT FALSE`
   (or `TRUE` where the SQLite default is 1).
3. `TEXT` timestamp columns (`created_at`, `updated_at`, `expires_at`,
   `starts_at`, `last_seen_at`, `deleted_at`, `edited_at`, `read_at`,
   `attempted_at`) → `TIMESTAMPTZ`.
4. `CHECK(role IN (...))` / `CHECK(privacy IN (...))` etc. carry over verbatim.
5. `UNIQUE(...)` constraints and all indexes from the contract carry over
   verbatim (index names must be unique per schema in Postgres — prefix
   them with the table name where the SQLite schema reuses a name).
6. `TEXT` stays `TEXT`. `REAL` (`watch_seconds`, `duration`) stays
   `REAL`/`DOUBLE PRECISION`.

Keep a `schema_migrations` table with the same shape so the numbered
migrations in `server/src/db/migrations/` can be replayed in order;
record each applied file there.

## 3. Driver swap (`server/src/db/db.js`)

Replace the better-sqlite3 singleton with a `pg` Pool, keeping the same
module interface (`getDb()` / exported singleton) so route files do not
change their import:

```js
// server/src/db/db.js (Postgres version)
const { Pool } = require('pg');
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
module.exports = pool; // callers use pool.query(...)
```

Consequences for application code — every query site must be converted:

- `db.prepare(sql).get(...params)` → `await pool.query(sql, params)` and
  read `result.rows[0]`.
- `db.prepare(sql).all(...params)` → `result.rows`.
- `db.prepare(sql).run(...params)` → `result.rowCount` (+ `RETURNING id`
  where the new id is needed).
- `db.transaction(fn)` → explicit `BEGIN / COMMIT / ROLLBACK` with a
  dedicated client from `pool.connect()` (use `try/finally` + `release()`).
- `?` placeholders → `$1, $2, …` (numbered in order).
- `INSERT OR IGNORE` → `ON CONFLICT DO NOTHING`; `INSERT OR REPLACE` →
  `ON CONFLICT (…) DO UPDATE SET …` (reactions tables) or `DO NOTHING`.
- Boolean reads: `row.is_read` is now a real boolean; remove `!!` coercion
  where it was only papering over 0/1, and stop comparing `= 1` in SQL
  (use `= TRUE` / `IS TRUE`).
- Timestamps come back as `Date` objects; serialise with
  `.toISOString()` before sending JSON (the API contract requires ISO
  strings). `new Date(row.created_at)` comparisons in JS still work.

Because better-sqlite3 is synchronous and `pg` is async, this is a
mechanical but **touch-every-route** change: wrap handlers in
`asyncHandler` (already the case) and `await` every query. Do it in one
branch, with the test suite green before and after.

## 4. Data migration (one-off)

1. Dump SQLite: `sqlite3 server/data/app.db .dump` (or use `pgloader`,
   which understands SQLite → Postgres directly:
   `pgloader sqlite:///path/app.db postgresql:///dbname`).
2. With a manual dump: strip SQLite pragmas, translate types per §2,
   then `psql $DATABASE_URL < dump.sql`.
3. Verify row counts per table against SQLite, then fix sequences:
   `SELECT setval(pg_get_serial_sequence('users','id'), (SELECT MAX(id) FROM users));`
   for every table (pgloader does this automatically).
4. Spot-check: log in as a demo account, list the feed, open a
   conversation, check `notifications` unread counts — the same checks
   used for the SQLite build.

## 5. Environment & deployment

```env
DATABASE_URL=postgres://user:password@host:5432/social_platform
# DATABASE_PATH is ignored once the pg driver is active.
```

- Set `PGSSLMODE=require` in production (or `ssl: { rejectUnauthorized: false }`
  only behind a trusted proxy — prefer a real CA).
- Pool sizing: `max: 20` is a sane default for a single Node process;
  raise it only if you run multiple processes behind a load balancer,
  and use PgBouncer in transaction mode if you scale past that.
- Keep SQLite as the local-dev default: gate the driver on
  `DATABASE_URL` (present → `pg`, absent → better-sqlite3) so developers
  without Postgres can still run the app, and CI can run both backends
  against the same test suite.
- Backups: `pg_dump` on a schedule; test restores, not just dumps.

## 6. What is deliberately NOT changed

- No full-text search index is added in this step (the contract notes
  FTS as future work; `LIKE` queries carry over as-is). If search load
  grows, add a `tsvector` column + GIN index per searchable table in a
  later migration.
- No new tables. `admin_roles` stays unused (roles live on `users.role`).
- The recommendation formula is DB-agnostic (computed from the same
  counts); only the aggregation SQL placeholder style changes.
