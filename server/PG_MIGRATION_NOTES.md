# PostgreSQL / Prisma migration — handoff note (1 Dec 2026)

The data layer is now **PostgreSQL 16 + Prisma 6.19.3**. There is no SQLite
code left in the server outside the read-only archive
`server/src/db/sqlite-legacy/` (old `db.js` / `migrate.js` / `schema.sql` /
`migrations/001–005`). No endpoint behavior changed except the DB layer;
the REST/Socket.IO contract is unchanged.

## What changed

- **Schema:** `server/prisma/schema.prisma` — all 43 tables from the
  contract (users … calls/call_participants, incl. migration-005 tables and
  media `status`/`renditions`/`error`, stories/messages transcode columns).
  Scalar fields are **snake_case** (exact DB column names: `user_id`,
  `created_at`, …) so spreading a Prisma row preserves the old JSON wire
  format; relation fields are camelCase. Booleans are real Postgres
  `BOOLEAN`s.
- **Migrations:** `server/prisma/migrations/20261201172548_init/migration.sql`
  (created with `prisma migrate dev --create-only`, then the 17 CHECK
  constraints from the SQLite schema appended by hand — Prisma's DSL cannot
  express them). Applied with `prisma migrate deploy`. `server/src/db/migrate.js`
  shells out to `migrate deploy` synchronously at boot (`runMigrations()`);
  `resetDatabaseForTests()` (test-only, guarded by `NODE_ENV=test` + a
  `*_test` database name) drops the `public` schema and re-applies.
- **Data layer:** `server/src/db/prisma.js` exports the PrismaClient
  singleton; `server/src/db/db.js` re-exports it. Every route / service /
  middleware / socket handler was converted from `db.prepare(...).get/.all/.run`
  to Prisma calls. `server/src/db/seed.js` uses Prisma (same demo accounts).
- **Error mapping** (`middleware/errorHandler.js`): Prisma `P2002` → 409
  CONFLICT, `P2025` → 404 NOT_FOUND, `P2003` → 400 BAD_REQUEST.
- **Tests:** `tests/api.test.js` now sets
  `DATABASE_URL=postgresql://social:<pw>@localhost:5432/social_platform_test`
  and calls `resetDatabaseForTests()` in `beforeAll`; the three direct-DB
  statements (promote to super_admin, backdate a post, expire a story)
  are Prisma updates. Tests never touch the dev DB.
- **Env:** `server/.env.example` documents `DATABASE_URL` (no more
  `DATABASE_PATH`). `server/.env` holds the real local password
  (gitignored; also embedded in `tests/api.test.js` — local dev only).

## Wire-format notes (things that look odd but are deliberate)

- `is_highlight` (stories), `is_announcement` (group posts) and the
  `notify_*` settings flags serialize as **0/1 integers**, not booleans —
  the tests pin them with `toBe(1)` and the old SQLite wire was 0/1.
  Same for `is_read` in notification JSON and `is_draft` in the
  search/admin post serializers. Everywhere else booleans are booleans
  (e.g. `serializePost` coerces `is_draft` with `!!`).
- `POST /notifications/read-all` returns `updated` = the Prisma
  `updateMany` count.
- `notify()` / `createNotification()` are async and **must be awaited**
  at call sites (un-awaited calls race the like→unread-count and lockout
  tests). `writeAudit()` stays fire-and-forget.
- Private accounts are followers-only for posts, **whatever the post
  visibility** (`posts.js` `canView` / `visibilityWhere`,
  `_shims.js` `canViewPost`) — this matches the SQLite behavior the
  authorization tests pin.
- `aggregateVideoStats` / `followedAuthorIds` and the `_shims` DB helpers
  (`isBlocked`, `follows`, `canViewPost`, `postCounts`, `authorSummary`)
  are async and take the Prisma client as first arg (ignored by some,
  kept so call sites read the same as before).

## Prisma engine binaries (sandbox workaround)

The sandbox egress proxy resets Node's fetch to `binaries.prisma.sh`, so
Prisma cannot download engines on demand. They were fetched once with
curl into `server/node_modules/@prisma/engines/` (also mirrored in
`~/.cache/prisma/master/c2990dca591cba766e3b7ef5d9e8a84796e47ab7/debian-openssl-3.0.x/`):

```
https://binaries.prisma.sh/all_commits/c2990dca591cba766e3b7ef5d9e8a84796e47ab7/debian-openssl-3.0.x/schema-engine.gz
https://binaries.prisma.sh/all_commits/c2990dca591cba766e3b7ef5d9e8a84796e47ab7/debian-openssl-3.0.x/libquery-engine.gz
```

(decompress with `gunzip`; also fetch the matching `.sha256` files — the
CLI verifies cached engines against them). Then run the CLI only via
`server/scripts/prisma.sh` (or `npm run prisma -- …`); `postinstall`
already uses the wrapper. `prisma.js` / `migrate.js` set the
`PRISMA_SCHEMA_ENGINE_BINARY` / `PRISMA_QUERY_ENGINE_LIBRARY` env vars
themselves, so the app and `npm run migrate` work without the wrapper.

## Known environment quirks

- `apt-get update` stalls on `mirror.cogentco.com` — keep only the Azure
  mirror in `/etc/apt/sources.list.d/ubuntu.sources`.
- `npm install` is flaky (ECONNRESET on `@prisma/engines` postinstall) —
  use `npm install --ignore-scripts --prefer-offline`, then the wrapper.
- The VM can be replaced: `/etc`, `/tmp` and the Postgres installation
  are lost, `~/workspace` survives. See `server/POSTGRES_SETUP.md` §6 for
  the recovery procedure (password survives in `server/.env`).
- `ffprobe`/`ffmpeg`: the transcode pipeline shells out to the system
  binaries; test runs log `[transcode] media N failed: ffprobe failed`
  for the fake video file the upload tests use — that is expected (the
  media row is marked `failed`, the test only asserts the upload path).

## Verification (1 Dec 2026, after a VM replacement forced a full
PostgreSQL reinstall — see `server/POSTGRES_SETUP.md` §6)

- `psql --version` → `psql (PostgreSQL) 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1)`;
  `pg_lsclusters` → `16 main 5432 online`.
- `npm run migrate` (`prisma migrate deploy`) from a clean cluster:
  **43 tables + 17 CHECK constraints** present (verified via `psql` on
  `information_schema` / `pg_constraint`).
- `npm run seed`: created `admin@demo.local` (super_admin),
  `alice@demo.local`, `bob@demo.local`, `carol@demo.local`.
- `npm start` boots; `curl http://localhost:4000/api/health` →
  `200 {"ok":true,"status":"healthy","time":"2026-12-01T17:43:18.197Z"}`.
- Curl smoke flow against Postgres: register `201` → login `200` →
  create post `201` (id 5) → like `200 {liked:true, like_count:1}` →
  comment `201` → follow `200 {status:"following"}` → feed `200`
  (contains the post) → get post `200 {like_count:1, comment_count:1}`.
- `npm test`: **60 passed (60), 0 failed** in 33.09s
  (`Test Files 1 passed (1)`), against `social_platform_test` only.
  (One benign stderr note appears: `Response from the Engine was empty`
  at shutdown — no test fails because of it.)
