# PostgreSQL setup (local dev)

This is the exact procedure used on 1 Dec 2026 (Ubuntu 24.04, PostgreSQL 16).
The database is **PostgreSQL + Prisma** — there is no SQLite fallback anywhere
in the server (the old SQLite implementation is archived read-only under
`server/src/db/sqlite-legacy/`).

## 1. Install PostgreSQL 16

```bash
# The default mirror list includes mirror.cogentco.com, which stalls
# `apt-get update` for minutes. Keep only the Azure mirror:
# edit /etc/apt/sources.list.d/ubuntu.sources so the URIs line reads:
#   URIs: http://azure.archive.ubuntu.com/ubuntu
# (the file is owned by nobody — delete + recreate it if editing fails)
sudo apt-get update
sudo apt-get install -y postgresql
```

Check the version and cluster:

```bash
psql --version            # psql (PostgreSQL) 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1)
pg_lsclusters             # 16 main — online on port 5432
```

If the cluster is not online after install (install-time start can be
denied by policy-rc.d):

```bash
sudo pg_ctlcluster 16 main start
```

## 2. Role + databases

The password lives in `server/.env` (`DATABASE_URL`) — that is the durable
copy. Do **not** invent a new password without updating `server/.env` and
`tests/api.test.js` (the test file embeds the same password in its
`DATABASE_URL`; both are local-only dev credentials).

```bash
PW=$(grep DATABASE_URL server/.env | sed -n 's/.*postgresql:\/\/social:\([^@]*\)@.*/\1/p')
sudo -u postgres psql -v ON_ERROR_STOP=1 <<SQL
CREATE USER social WITH PASSWORD '$PW' CREATEDB;
CREATE DATABASE social_platform OWNER social;
CREATE DATABASE social_platform_test OWNER social;
SQL
```

`CREATEDB` is required: Prisma needs a shadow database for
`migrate dev`. Verify the login:

```bash
PGPASSWORD="$PW" psql -h localhost -U social -d social_platform -c "SELECT current_user;"
```

## 3. Prisma engines (sandbox workaround — read this)

The sandbox's egress proxy **resets Node's fetch to `binaries.prisma.sh`**,
so `prisma` (CLI and client) cannot download its engine binaries on
demand — `prisma version` / `prisma generate` / `migrate deploy` fail with
`ECONNRESET` / `socket hang up` even though the files exist. `curl`
through the same proxy works fine, so the binaries were downloaded once
with curl into `server/node_modules/@prisma/engines/`:

- `schema-engine-debian-openssl-3.0.x` (+ `.sha256`)
- `libquery_engine-debian-openssl-3.0.x.so.node` (+ `.sha256`)
- copies also in `~/.cache/prisma/master/c2990dca591cba766e3b7ef5d9e8a84796e47ab7/debian-openssl-3.0.x/`

Engine binaries are Prisma 6.19.3, commit
`c2990dca591cba766e3b7ef5d9e8a84796e47ab7`, platform `debian-openssl-3.0.x`.

**Never run bare `prisma` / `npx prisma`.** Use the wrapper, which exports
`PRISMA_SCHEMA_ENGINE_BINARY` / `PRISMA_QUERY_ENGINE_LIBRARY` pointing at
the local copies:

```bash
cd server
./scripts/prisma.sh version        # or: npm run prisma -- version
./scripts/prisma.sh migrate deploy # or: npm run migrate
./scripts/prisma.sh generate       # postinstall already uses the wrapper
```

The app itself does not need the wrapper: `server/src/db/prisma.js` sets
`PRISMA_QUERY_ENGINE_LIBRARY` from the local file when unset, and
`server/src/db/migrate.js` sets both vars for the `migrate deploy` it
shells out to. (Note: the Prisma CLI resolves engines **before** loading
`.env`, so putting the vars in `.env` does not help the CLI.)

If `node_modules` is ever wiped, reinstall with
`npm install --ignore-scripts --prefer-offline` (the npm registry is
flaky; tarballs are usually in the npm cache), then re-download the two
binaries with curl (see `server/PG_MIGRATION_NOTES.md` for the URLs) and
re-run `./scripts/prisma.sh generate`.

## 4. Apply migrations + seed + boot

```bash
cd server
npm run migrate   # prisma migrate deploy (applies server/prisma/migrations/*)
npm run seed      # demo accounts (dev only; refused in production unless ALLOW_SEED=1)
npm start         # http://localhost:4000 — boot runs `prisma migrate deploy` first
curl http://localhost:4000/api/health   # {"ok":true,...}
```

Migrations are in `server/prisma/migrations/`; the schema is
`server/prisma/schema.prisma`. The initial migration
(`20261201172548_init`) creates all 43 tables plus 17 CHECK constraints
(role/visibility/status enums, no-self-follow, likes one-target rule)
that Prisma's DSL cannot express — they are appended to the migration SQL.

## 5. Tests (Postgres test DB)

```bash
cd server
npm test   # vitest; beforeAll resets social_platform_test via
           # resetDatabaseForTests() (DROP SCHEMA public + migrate deploy)
           # — tests never touch the dev database.
```

## 6. VM replacement caveat

The home directory (`~`, including `~/workspace`) survives VM restarts and
replacements; `/etc`, `/tmp` and the system disk do **not**. A replacement
wipes the PostgreSQL installation, the cluster data, the apt-sources fix
and `/tmp/social_pw.txt`. When that happens:

1. Wait for the runtime's apt-intent replay to finish (it holds the apt
   lock after a replacement and may reinstall PostgreSQL itself — check
   `dpkg -l postgresql` and `pg_lsclusters` before installing manually).
2. If PostgreSQL is gone, repeat steps 1–2 above, reusing the password
   from `server/.env` (it survives — it is the durable copy).
3. Re-apply migrations to the dev DB (`npm run migrate`); the test DB is
   rebuilt by `npm test`.

The Prisma engine binaries live in `node_modules` (workspace, survives),
so step 3 of the engine workaround normally does not need repeating.
