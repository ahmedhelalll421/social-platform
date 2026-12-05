# Social Platform

A full-stack social network: TikTok-style vertical video (Reels / For You),
Instagram-style profiles, stories and highlights, Facebook-style groups,
Messenger-style direct + group chat with voice/video calls, notifications,
search and an admin panel.

- **Server:** Node.js + Express 4 + PostgreSQL 16 + Prisma 6, Socket.IO,
  JWT access (15 min) + rotating refresh tokens in httpOnly cookies,
  bcrypt (cost 12), TOTP 2FA, multer uploads, ffmpeg transcoding,
  Web Push (VAPID), Zod validation, Helmet + CORS, rate limits.
- **Client:** Vite 6 + React 19 + TypeScript + Tailwind 4 + React Router 7,
  Socket.IO client, WebRTC calls (P2P, STUN by default, optional TURN),
  service-worker push (`client/public/sw.js`).

> **Status note (1 Dec 2026):** the PostgreSQL/Prisma migration is
> **complete** — the server boots against PostgreSQL 16, `npm test` passes
> 60/60 against an isolated Postgres test DB, and the seed + smoke flow
> (register → login → post → like → comment → follow → feed) are verified.
> See `server/POSTGRES_SETUP.md` and `server/PG_MIGRATION_NOTES.md`.
> The old SQLite implementation is archived under
> `server/src/db/sqlite-legacy/`.

## Quick start

```bash
# 1. Server
cd server
cp .env.example .env        # fill in JWT secrets (see below)
npm install
npm run migrate             # prisma migrate deploy (server/prisma/migrations/)
npm run seed                # demo accounts (dev only; refused in production
                            # unless ALLOW_SEED=1)
npm run dev                 # or: npm start  (http://localhost:4000)

# 2. Client (second terminal)
cd client
cp .env.example .env        # VITE_API_URL=http://localhost:4000
npm install
npm run dev                 # http://localhost:5173
npm run build               # production build (tsc + vite) -> client/dist
```

Health check: `curl http://localhost:4000/api/health` → `{"ok":true,...}`.

## Environment variables

### Server (`server/.env` — see `server/.env.example`)

| Variable | Default | Notes |
| --- | --- | --- |
| `PORT` | `4000` | API + Socket.IO port |
| `CLIENT_ORIGIN` | `http://localhost:5173` | CORS origin (single origin) |
| `NODE_ENV` | `development` | `test` disables rate limits (see Testing) |
| `JWT_ACCESS_SECRET` | (dev fallback — change it) | Sign access tokens (15 min) |
| `JWT_REFRESH_SECRET` | (dev fallback — change it) | Not currently used to sign; refresh tokens are random + SHA-256-hashed in `sessions` |
| `DATABASE_URL` | `postgresql://social:PASSWORD@localhost:5432/social_platform` | Postgres connection string (see `server/POSTGRES_SETUP.md` for install + role setup). Tests use `social_platform_test` |
| `UPLOAD_DIR` | `../uploads` | Relative to `server/`; files served at `/uploads/<type>/<file>` |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` | — (unset) | When unset, verification/reset URLs are **logged to the server console** instead of emailed (documented stub) |
| `ALLOW_SEED` | `0` | `1` allows `npm run seed` with `NODE_ENV=production` |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | — (unset) | Web Push. Generate with `npm run push:keys`. Without them push is disabled (`503 PUSH_NOT_CONFIGURED`); the app still works |
| `FFMPEG_PATH` / `FFPROBE_PATH` | `ffmpeg` / `ffprobe` | System binaries for video transcoding |
| `REDIS_URL` | — (unset) | Optional Redis for search/trending caching + BullMQ jobs. Without it, caching is skipped and the story janitor runs on a timer |

### Client (`client/.env` — see `client/.env.example`)

| Variable | Default | Notes |
| --- | --- | --- |
| `VITE_API_URL` | `''` (same origin) | Set to `http://localhost:4000` for local dev |
| `VITE_TURN_URL` / `VITE_TURN_USERNAME` / `VITE_TURN_CREDENTIAL` | — (unset) | TURN server for calls. Without TURN, calls use STUN only and fail between symmetric NATs |

Generate secrets with:
`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
Secret storage and rotation: [`docs/SECRETS.md`](docs/SECRETS.md).

## Seed accounts (demo only — never in production)

| Email | Password | Role |
| --- | --- | --- |
| `admin@demo.local` | `Admin123!` | `super_admin`, verified |
| `alice@demo.local` | `Alice123!` | user |
| `bob@demo.local` | `Bob123!` | user |
| `carol@demo.local` | `Carol123!` | user |

`npm run seed` also creates 4 sample posts and follows between the demo
users. It is idempotent (re-running skips existing users/posts).

## How to run

- **Dev:** `npm run dev` in `server/` (`node --watch src/index.js`) and
  `npm run dev` in `client/` (Vite on `:5173`, proxies nothing — the
  client calls `VITE_API_URL` directly).
- **Prod (single box):** `npm start` in `server/`, `npm run build` +
  `npm run preview` (or any static host) in `client/`. See
  `docs/DEPLOYMENT.md` for systemd/pm2 + reverse proxy.
- **Migrations:** `npm run migrate` in `server/` (Prisma: `prisma migrate
  deploy`, migrations in `server/prisma/migrations/`).
  `server/prisma/schema.prisma` is the full current schema.

## How to test

```bash
cd server
npm test            # vitest + supertest, isolated Postgres test DB
                    # (social_platform_test), 60 tests
```

The suite (`tests/api.test.js`) covers auth (validation, duplicates,
lockout after 5 failures, refresh rotation, logout, email verify,
forgot/reset, 2FA, sessions), authorization (non-owner edit/delete,
non-admin 403 on `/api/admin/*`, private-account hiding, blocks,
hidden-group 404, non-member conversations), posts, videos (For You
scoring order, trending 7-day window), stories (view/react, expiry,
owner-only viewers, highlights), groups (join/request/approve/roles/
ban), messages (direct dedup, edit/delete/react, read, non-member 404),
notifications (unread count after read-all, preferences), search,
uploads (fake image rejected, oversize rejected), Socket.IO (typing +
`message:new`, call invite/accept/end), calls history, and push
(`503` when VAPID is unconfigured). No test is skipped; no test
asserts nothing. `NODE_ENV=test` skips the rate limiters so the suite
can run many requests from one IP.

## Backup / restore (PostgreSQL)

```bash
# Backup (server running is OK)
pg_dump -h localhost -U social -d social_platform -F c -f backup-$(date +%F).dump

# Restore (stop the server first; drop + recreate to start clean)
sudo -u postgres psql -c "DROP DATABASE social_platform;" -c "CREATE DATABASE social_platform OWNER social;"
pg_restore -h localhost -U social -d social_platform backup-YYYY-MM-DD.dump
npm start
```

Uploads are separate files under `uploads/` — back them up with the DB
(`tar czf uploads-backup.tgz uploads/`). A DB backup without `uploads/`
leaves posts/stories pointing at missing files.

## PostgreSQL + Prisma (migrated 1 Dec 2026)

The v1 database is **PostgreSQL 16 + Prisma 6** (migrated from SQLite).
Setup — install, role/databases, engine-binary workaround, migrations —
is documented step by step in [`server/POSTGRES_SETUP.md`](server/POSTGRES_SETUP.md);
the migration handoff note is
[`server/PG_MIGRATION_NOTES.md`](server/PG_MIGRATION_NOTES.md). Schema:
`server/prisma/schema.prisma`; migrations: `server/prisma/migrations/`.
The old SQLite implementation is archived read-only under
`server/src/db/sqlite-legacy/`.

## API

Full endpoint reference: [`docs/API.md`](docs/API.md).
Contract (binding doc for the build): [`API_CONTRACT.md`](API_CONTRACT.md).
Deployment: [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).
Honest status: [`PROJECT_STATUS.md`](PROJECT_STATUS.md).
