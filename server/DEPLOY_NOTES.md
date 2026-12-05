# Deployment worker — notes for the coordinator / other workers

Date: 2026-12-01. Scope: Docker, Redis, secrets, SMTP, deployment docs.
I did NOT touch `server/src/db/`, the Prisma schema, migrations,
`seed.js`, or any route file's DB queries. No video was published or
deployed to any public host.

## What was delivered

- **Docker**: Engine 29.1.3 + Compose v5.8.1 installed in the VM
  (apt `docker.io` + Compose plugin binary from GitHub releases).
  `server/Dockerfile` (Node 24, non-root, ffmpeg, healthcheck on
  `/api/health`), `client/Dockerfile` (multi-stage Vite build → nginx)
  + `client/nginx.conf` (SPA fallback, `/api` + `/uploads` +
  `/socket.io` proxy), `docker-compose.yml` (server, client,
  postgres:16, redis:7, mailhog on profile `tools`; healthchecks on
  all; named volumes `pgdata`, `redisdata`, `uploads`, `appdata`;
  `depends_on: service_healthy`; `restart: unless-stopped`).
  `docker compose config` passes.
- **Redis**: deps added (`ioredis` 6.1.0, `bullmq` 6.7.10,
  `rate-limit-redis` 4.3.1 — v4, because v6 needs
  `express-rate-limit` >= 8 and the project pins v7).
  New: `server/src/services/redis.js` (singleton, null + warning when
  `REDIS_URL` unset, never crashes), `server/src/services/cache.js`
  (60 s trending cache + invalidation), `server/src/services/jobs.js`
  (BullMQ queue `social-jobs`: `story-expiry` repeatable every 15 min,
  `notification-fanout`, `transcode-media/story/message`; inline
  fallback when Redis is unset).
  Wired: `middleware/rateLimit.js` uses the Redis store when
  configured (fails open if Redis dies); `routes/videos.js` +
  `routes/search.js` trending endpoints cached with `X-Cache`
  HIT/MISS; `routes/posts.js` create enqueues `transcode-media` via
  the queue and invalidates trending on create/delete.
  `src/index.js` starts the job worker, falling back to the
  `setInterval` storyJanitor when Redis is unset.
- **Secrets**: `server/.env` now has `JWT_ACCESS_SECRET`,
  `JWT_REFRESH_SECRET` (already present, 64 hex) and a newly generated
  `SESSION_SECRET` (64 hex). Values are NOT in this file or in any
  report. `.gitignore` created at repo root and `server/.gitignore`
  (both ignore `.env`). `server/.env.example` rewritten with every
  variable documented. Rotation: `docs/SECRETS.md`.
- **SMTP**: `server/src/services/mail.js` rewritten — real nodemailer
  transport when configured (`SMTP_HOST/PORT/SECURE/USER/PASS/FROM`),
  dev-only console stub otherwise, production with no SMTP logs an
  ERROR and returns `{sent:false}` (never pretends mail was sent).
  Transport failures are logged and returned, not thrown (callers have
  already created the DB row).
- **Docs**: `docs/DEPLOYMENT.md` extended (Docker Compose section,
  Redis, SMTP/MailHog, Postgres backups, TLS, demo-removal +
  pre-launch checklists, sandbox limits); `docs/SECRETS.md` new;
  README links to `docs/SECRETS.md`. `PROJECT_STATUS.md` was NOT
  edited directly (tests worker owns it) — see
  `PROJECT_STATUS_DEPLOY_ADDENDUM.md` for the exact text to merge.

## Concurrent-worker conflicts (already handled, re-check after merging)

- The Postgres migration worker rewrote `server/src/routes/posts.js`
  (17:22) AFTER my first edit, wiping my transcode-enqueue +
  cache-invalidation lines. I re-applied them to the Prisma version
  (verified present: `enqueueTranscodeMedia`, `invalidateTrending`).
  If `posts.js` is rewritten again, re-apply those two call sites.
- The migration worker also rewrote `videos.js` / `search.js` (17:28)
  but KEPT my cache wrapper (verified: trending handlers return the
  cached payload with `X-Cache`). If those files are rewritten again,
  re-apply the `cacheGet`/`cacheSet` wrapper in the trending handlers.
- `jobs.js` was updated for the Prisma ports: `expireStories(prisma)`
  and `createNotification(...)` are now async — the job processor
  awaits them. If those services change signature again, update
  `processJob` in `jobs.js` accordingly.
- `server/src/services/_shims.js` `getDb()` now returns the Prisma
  client; the old better-sqlite3 fallback is gone. `jobs.js` and
  `storyJanitor.js` rely on the Prisma-ported services (already
  ported as of 17:27: `transcode.js`, `notifications.js`,
  `storyJanitor.js`).

## No DB change needed from this worker

No schema/migration/seed change is required for the deployment work.
If a future deployment needs one (e.g. a jobs table), that belongs to
the migration worker, not this file.

## Verification (live run, 2026-12-01 17:40–17:45 UTC, scratch DB + Redis)

All run on the host (not in Docker — containers cannot start in this
VM, see "Sandbox limits"). Scratch Postgres DB `social_deploy_probe`
(role `deployprobe`), local Redis 7.0.15 on :6379, server on :4001
(`NODE_ENV=development`, `REDIS_URL=redis://localhost:6379`).

- `docker compose config`: PASS (before and after the reboot).
- Client build (`npm ci && npm run build` in a clean copy): PASS
  (104 modules, `dist/` produced). Server `npm ci --omit=dev` in a
  clean copy: PASS (197 packages); `prisma generate` (postinstall)
  FAILS in this sandbox only — it downloads the query engine from
  `binaries.prisma.sh` and the egress proxy stalls Node TLS there.
  Works on a normal host; the repo's pre-generated `.prisma/client`
  loads fine.
- `prisma migrate deploy` vs the probe DB: PASS ("All migrations have
  been successfully applied", 20261201172548_init).
- Server boot: PASS — `[migrate] done`, 17 routes mounted,
  `[jobs] worker started`, `/api/health` 200
  (`{"ok":true,"status":"healthy",...}`).
- Register + login: PASS (register 201, login returns 189-char
  access token; verification link logged via dev mail stub).
- Trending cache: PASS — `GET /api/videos/trending` returns
  `X-Cache: MISS` then `X-Cache: HIT` with identical bodies; same for
  `GET /api/search/trending`. Keys present in Redis:
  `cache:trending:videos:1:1:20`, `cache:trending:search:1:20`.
  After creating a video post the trending keys were gone
  (invalidation works).
- Rate limiting: PASS — with a fresh user, 301 authed requests to
  `/api/videos/trending` returned exactly **300×200 + 1×429**.
  Keys in Redis: `rl:api:user:<id>`, `rl:login:::1`,
  `rl:auth:::1` (separate prefixes per limiter).
  Two bugs found + fixed during this run (see below).
- Jobs: PASS — `story-expiry` (queued #8, repeatable #10) deleted the
  expired story (0 rows left); `notification-fanout` (queued #9)
  created the notification row; `transcode-media` (via video-post
  upload) produced `uploads/videos/1/720p.mp4` + `thumb.jpg`, media
  status `ready`.
- SMTP: PASS — (a) direct `mail.js` test vs a local debug SMTP
  catcher: real send `{sent:true}` and the catcher received the
  verification email; (b) via the real server with `SMTP_HOST=
  127.0.0.1 SMTP_PORT=1025`: register 201 → verification email in the
  catcher inbox; (c) `NODE_ENV=production` with no SMTP: ERROR logged
  + `{sent:false, error:'smtp-not-configured'}`; (d) dev with no SMTP:
  `{stub:true}` console stub.
- `npm test` in `server/`: **60/60 passed** (30.63 s). Note: noisy but
  non-fatal `[prisma] error: Response from the Engine was empty`
  warnings from `socketHandlers/chat.js` presence handling during the
  run — tests worker / migration worker area, not deployment.

### Bugs found by live verification (fixed same session)

1. **Shared Redis prefix across limiters** (`middleware/rateLimit.js`):
   all three limiters used prefix `rl:`, so one shared counter made
   the login limiter (max 5) fire after ~3 logins (counter shared with
   the api + auth limiters). Fixed: distinct prefixes `rl:api:`,
   `rl:auth:`, `rl:login:`.
2. **Rate-limit key used a JWT prefix slice** (`auth.slice(7, 27)`):
   all JWTs share the same base64 header, so every user shared one
   bucket. Fixed: key on the decoded JWT `userId` (`user:<id>`),
   falling back to the token slice / IP.

## Sandbox limits (this VM only)

- Seccomp denies `setns(2)` — no container can start (`docker run`
  fails even with `--network host` / `--privileged`). Verified twice
  (before and after the 17:34 UTC reboot) via `nsenter`.
- No bridge networking: `dockerd` only starts with
  `--iptables=false --bridge=none --ip-masq=false`.
- Overlayfs mounts fail: daemon needs `--storage-driver=vfs`.
- Egress proxy stalls Go 1.24 TLS (MLKEM): `dockerd` needs
  `GODEBUG=tlsmlkem=0` to pull from Docker Hub.
- VM reboot at ~17:34 UTC 2026-12-01 wiped all apt packages
  (`docker.io`, `postgresql`, `redis-server`) and all processes; only
  `~` persisted. The runtime's OS-intent replay reinstalls recorded
  packages after a reboot; `dockerd` must be restarted manually.
- Prisma engine cache fix (persists in `~`): `~/.cache/prisma/
  master/<commit>/debian-openssl-3.0.x/*.sha256` were written in
  `sha256sum` format (`<hash>  ./path`); the CLI compares file content
  to the bare hash and re-downloads forever. Rewrote both `.sha256`
  files to the bare hash on 2026-12-01; after that
  `prisma migrate deploy` skips the download.
