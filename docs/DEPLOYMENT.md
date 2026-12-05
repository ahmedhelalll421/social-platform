# Deployment

> **Status note (1 Dec 2026, deployment worker):** the tree is
> mid-migration (SQLite → PostgreSQL/Prisma + Redis). A Prisma
> migration (`server/prisma/migrations/20261201172548_init`) and the
> Docker/Redis/SMTP deployment work described in the
> "Docker Compose (deployment worker, 1 Dec 2026)" section below now
> exist, but the migration is still in flight — do not deploy from this
> tree until the migration worker confirms the server boots and
> `npm test` passes. This document still describes deploying the
> verified SQLite build in the sections above; the Postgres path is
> marked where it differs.

## What you need

- Node.js 20+ (the repo was built/tested on Node 24), npm.
- `ffmpeg` + `ffprobe` on PATH for video transcoding (video uploads
  return `processing` and never produce renditions without them).
- A reverse proxy (nginx/Caddy) for TLS + static client hosting.
- Optional: PostgreSQL (after the Prisma migration), Redis (caching +
  BullMQ jobs), a TURN server (coturn) for calls behind symmetric NATs,
  SMTP for real email.

## Environment

Copy `server/.env.example` → `server/.env` and set real values. The
non-negotiable ones:

```env
NODE_ENV=production
PORT=4000
CLIENT_ORIGIN=https://app.example.com
JWT_ACCESS_SECRET=<64 hex chars, random>
JWT_REFRESH_SECRET=<64 hex chars, random>
DATABASE_PATH=./data/app.db
UPLOAD_DIR=/var/lib/social-platform/uploads
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_USER=...
SMTP_PASS=...
SMTP_FROM=noreply@example.com
VAPID_PUBLIC_KEY=...
VAPID_PRIVATE_KEY=...
VAPID_SUBJECT=mailto:ops@example.com
```

Generate secrets:
`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
Generate VAPID keys: `cd server && npm run push:keys`.
**Never commit a real `.env`.** Never run `npm run seed` in production
(it refuses unless `ALLOW_SEED=1` — leave it `0`).

## Option A — systemd (single box)

```ini
# /etc/systemd/system/social-platform.service
[Unit]
Description=Social Platform API
After=network.target

[Service]
Type=simple
User=social
WorkingDirectory=/opt/social-platform/server
Environment=NODE_ENV=production
EnvironmentFile=/opt/social-platform/server/.env
ExecStart=/usr/bin/node src/index.js
Restart=on-failure
RestartSec=5
# Uploads + DB live outside the repo so deploys don't wipe them:
#   set UPLOAD_DIR and DATABASE_PATH to absolute paths in .env

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now social-platform
sudo systemctl status social-platform
```

## Option B — pm2

```bash
npm install -g pm2
cd /opt/social-platform/server
pm2 start src/index.js --name social-api --env production
pm2 save
pm2 startup   # follow its printed instructions
```

## Reverse proxy (nginx)

```nginx
# Client (static build in /opt/social-platform/client/dist)
server {
  listen 443 ssl;
  server_name app.example.com;
  ssl_certificate /etc/letsencrypt/live/app.example.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/app.example.com/privkey.pem;

  location / {
    root /opt/social-platform/client/dist;
    try_files $uri $uri/ /index.html;
  }

  # API + Socket.IO (same host or a dedicated api.example.com)
  location /api/ {
    proxy_pass http://127.0.0.1:4000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
  location /socket.io/ {
    proxy_pass http://127.0.0.1:4000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
  }
  location /uploads/ {
    proxy_pass http://127.0.0.1:4000;
    # or: alias /var/lib/social-platform/uploads/;  (same files, no proxy hop)
  }
}
```

Notes:

- The server sets `trust proxy: 1` — with one proxy in front, `req.ip`
  is the real client IP (rate limits + audit logs depend on it). With
  more than one proxy layer, raise the value.
- Socket.IO needs the `Upgrade` headers (above) or it falls back to
  polling; `transports: ['websocket', 'polling']` is configured client-side.
- `CLIENT_ORIGIN` must exactly match the public origin (scheme + host +
  port), otherwise CORS + the refresh cookie (`sameSite: lax`) break.
  The refresh cookie is `secure` only when `NODE_ENV=production`.
- Uploads are served by Express static (`/uploads/...`) in v1. For
  real traffic, serve them from nginx (`alias`) or an object store.

## Backups

The database is a single SQLite file. Back it up **with** the uploads
directory — one without the other leaves dangling file references.

```bash
# Hot backup (no downtime):
sqlite3 /opt/social-platform/server/data/app.db ".backup '/backups/app-$(date +%F).db'"
tar czf "/backups/uploads-$(date +%F).tgz" /var/lib/social-platform/uploads

# Restore (stop the service first):
systemctl stop social-platform
cp /backups/app-YYYY-MM-DD.db /opt/social-platform/server/data/app.db
rm -f /opt/social-platform/server/data/app.db-wal \
      /opt/social-platform/server/data/app.db-shm
tar xzf /backups/uploads-YYYY-MM-DD.tgz -C /
systemctl start social-platform
```

Keep at least daily backups; test a restore on a staging copy
quarterly. Retention is your call — 7 daily + 4 weekly is a sane
default.

## Scaling notes

- **v1 is single-instance by design.** The SQLite file, in-memory
  active-call state (`services/calls.js`), and the `setInterval` story
  janitor all assume one process. Do not run two instances against the
  same DB file.
- **What scales first:** move uploads to object storage (S3-compatible)
  and put a CDN in front of `/uploads`; add Redis (already supported
  via `REDIS_URL`) for search/trending caching and the BullMQ job
  worker; then move the DB to PostgreSQL (see `docs/POSTGRES.md` and
  the in-progress Prisma migration).
- **Calls:** media is P2P WebRTC, so call media does not touch the
  server — but group calls are a full mesh (one connection per peer),
  which caps practical group size at ~2–6. Beyond that you need an SFU
  (LiveKit / mediasoup). A TURN server (coturn) is required for
  symmetric-NAT users; without it those calls fail at ICE.
- **Transcoding:** ffmpeg runs in-process (child processes). On a busy
  box, move it to a worker queue/machine; the code already isolates it
  in `services/transcode.js`.
- **Push:** VAPID keys are per-deployment; the service worker
  (`client/public/sw.js`) must be served from the same origin as the app.

## What is NOT production-ready

- **The tree currently does not boot** (in-progress Prisma migration —
  see `PROJECT_STATUS.md`). Deploy only a known-good revision.
- **Email is console-logged unless SMTP is configured.** Verification
  and password-reset tokens are printed to the server log in stub mode
  — that is fine for dev, a credential leak in production. Set SMTP
  before going live.
- **Default/dev JWT secrets.** The code falls back to
  `dev-access-secret-change-me` when the env vars are unset. Production
  must set long random secrets, and rotating them invalidates all
  sessions (by design — there is no token versioning).
- **No FTS search.** Search is `LIKE`-based; it will get slow past
  tens of thousands of posts.
- **No object storage, no CDN, no multi-instance support** (see Scaling).
- **No automated DB backups** — you must schedule the commands above
  (cron/systemd timer).
- **Rate limits are in-memory** (`express-rate-limit` default store)
  unless Redis is configured; a restart resets them.
- **Admin audit:** admin actions are written to `audit_logs`, but
  there is no alerting on them.

---

## Docker Compose (deployment worker, 1 Dec 2026)

The repo now ships a production-shaped compose stack:
`docker-compose.yml` (root), `server/Dockerfile`,
`client/Dockerfile` + `client/nginx.conf`. This is the recommended
deployment path once the Prisma migration lands.

### What it runs

| Service | Image | Notes |
| --- | --- | --- |
| `server` | built from `server/Dockerfile` (Node 24, non-root `node` user, ffmpeg installed) | Port `4000`, healthcheck `GET /api/health`, waits for Postgres + Redis healthy |
| `client` | multi-stage build → `nginx:alpine` | Port `8080` (host) → `80`; serves the SPA, proxies `/api/`, `/uploads/`, `/socket.io/` to `server:4000` |
| `postgres` | `postgres:16-alpine` | Data in named volume `pgdata`, `pg_isready` healthcheck. Host port `5433` by default (the dev VM already runs Postgres on `5432`) |
| `redis` | `redis:7-alpine`, `--appendonly yes` | Data in `redisdata`, `redis-cli ping` healthcheck |
| `mailhog` | profile `tools` only | Local SMTP catcher for testing (SMTP `:1025`, web UI `:8025`) |

Named volumes: `pgdata`, `redisdata`, `uploads`, `appdata`
(SQLite data path, only used until the Prisma cutover is complete).

```bash
docker compose config        # validate
docker compose up -d --build # boot everything
docker compose ps            # all services should show (healthy)
curl http://localhost:4000/api/health
docker compose down          # stop (add -v to wipe volumes)
```

Host ports are overridable (`SERVER_PORT`, `CLIENT_PORT`,
`POSTGRES_PORT`, `REDIS_PORT`) so the stack can run beside other
services, and `-p <project>` isolates it from other compose projects.

### Configuration

- Secrets come from `server/.env` (`env_file`); generate them per
  `docs/SECRETS.md` — `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`,
  `SESSION_SECRET`, each 64 hex chars. They are **never** defaulted in
  the compose file.
- `DATABASE_URL` is set by compose to the `postgres` service
  (`postgresql://social:<POSTGRES_PASSWORD>@postgres:5432/social_platform`).
  `POSTGRES_PASSWORD` has a **local-dev-only** default
  (`social-dev-only`); override it in production.
- `REDIS_URL=redis://redis:6379` is set by compose. See "Redis" below
  for what depends on it.
- `CLIENT_ORIGIN` is derived from `CLIENT_PORT`
  (`http://localhost:8080` by default); set it to the public
  `https://` origin in production.

### Redis — what it is used for

Implemented in `server/src/services/redis.js` (client singleton),
`cache.js`, `jobs.js`, and `middleware/rateLimit.js`:

- **Rate limiting** — `express-rate-limit` with a `rate-limit-redis`
  store when `REDIS_URL` is set (shared across instances). If Redis
  goes down, the store fails **open** (requests allowed, error logged
  once a minute) rather than 500ing the API.
- **Caching** — `GET /api/videos/trending` and `GET /api/search/trending`
  are cached 60 s per viewer/page (`X-Cache: HIT/MISS` response header)
  and invalidated on post create/delete (`invalidateTrending()`).
- **Background jobs** — BullMQ queue `social-jobs`:
  `story-expiry` (every 15 min, replaces the old `setInterval`
  storyJanitor when Redis is up), `notification-fanout`,
  `transcode-media` / `transcode-story` / `transcode-message`
  (ffmpeg 720p + poster via `services/transcode.js`).

When `REDIS_URL` is unset the server still boots and works on one
instance: in-memory rate limiting, no trending cache, jobs run inline
(direct calls). That is a **development fallback, not production** —
multi-instance deployments without Redis enforce limits per instance
and duplicate background work.

### SMTP — what it does

`server/src/services/mail.js` sends via nodemailer when `SMTP_HOST` /
`SMTP_USER` / `SMTP_PASS` are set (`SMTP_SECURE=true` forces TLS;
port 465 implies TLS). With no SMTP configured:

- **Development** (`NODE_ENV != production`): verification/reset links
  are printed to the console labelled `[mail:stub]` — dev-only.
- **Production**: an ERROR is logged and the send reports
  `{sent:false, error:'smtp-not-configured'}`. The API never pretends
  mail was sent. Registration still succeeds (the user row already
  exists); the user can re-request the email.

Test with MailHog (no real SMTP needed):

```bash
docker compose --profile tools up -d mailhog
# SMTP_HOST=localhost SMTP_PORT=1025 SMTP_USER=test SMTP_PASS=test SMTP_FROM=test@example.com
curl -s -X POST http://localhost:4000/api/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"username":"alice","email":"alice@example.com","password":"Alice123!","displayName":"Alice"}'
# open http://localhost:8025 — the verification email must be there
```

### Backups (Postgres path)

```bash
# Nightly pg_dump (host cron, 03:00, keep 14 days)
0 3 * * * postgres pg_dump -d social_platform -Fc -f /var/backups/social/social_platform-$(date +\%F).dump
# or against the compose stack:
docker compose exec -T postgres pg_dump -U social -d social_platform -Fc > /var/backups/social/social_platform-$(date +%F).dump
# Uploads:
rsync -a --delete /var/lib/docker/volumes/social-platform_uploads/_data/ /var/backups/social/uploads/
```

Restore: stop the server, `pg_restore -U social -d social_platform -c
<dump>`, rsync uploads back, start the server, verify login + a media
post. Test the restore on a scratch database quarterly.

### TLS

Terminate TLS in front of the client container (host nginx + certbot;
see the "Reverse proxy (nginx)" section above for the location blocks).
Set `CLIENT_ORIGIN` to the public `https://` origin. The client
container's own `nginx.conf` is the reference config (SPA fallback +
`/api` / `/uploads` / `/socket.io` proxying, `client_max_body_size 60m`
for 50 MB video uploads).

### Demo-account removal + pre-launch checklist (blocking)

- `ALLOW_SEED=0`, `NODE_ENV=production`.
- No demo users in the production DB:
  `SELECT id, username, email FROM users WHERE email LIKE '%@demo.local';`
  must return zero rows; delete any that exist. Admin passwords changed
  from any demo/default value; 2FA on for admins.
- Secrets unique per environment, 64 hex chars (`docs/SECRETS.md`).
- `POSTGRES_PASSWORD` is not the compose dev default.
- SMTP configured and a real verification email received end-to-end.
- TLS active; `CLIENT_ORIGIN` is the `https://` origin.
- Postgres + Redis healthy (`docker compose ps` all `(healthy)`),
  `/api/health` 200, login + media upload + transcode complete.
- Backups configured and a restore tested.
- No `.env` committed (gitignored at repo root and in `server/`).

### Known sandbox limits (this dev VM only, not production)

- The VM's seccomp filter denies `setns(2)` (verified:
  `nsenter -t <pid> -m true` → `Operation not permitted`, and
  `docker run` fails the same way). Docker containers cannot start
  here, even with `--network host` / `--privileged`. `docker compose
  up` must be run on a normal host.
- The VM has no bridge networking: `dockerd` only starts with
  `--iptables=false --bridge=none --ip-masq=false`. On a normal host,
  run the Docker systemd service.
- Overlayfs mounts fail in this VM; the daemon was started with
  `--storage-driver=vfs`. On a normal host, use the default
  (overlay2).
- The egress proxy stalls TLS handshakes for Go 1.24's default
  post-quantum key share: `dockerd` needed `GODEBUG=tlsmlkem=0` to
  pull from Docker Hub. Not needed on a normal network.
- System packages (`docker.io`, `postgresql`, `redis-server`) are
  wiped on VM reboot (only `~` persists); the runtime's OS-intent
  replay reinstalls recorded packages after a reboot, and `dockerd`
  must be restarted after a reboot.
- Prisma's engine cache (`~/.cache/prisma`) can get `.sha256` files in
  `sha256sum` format (`<hash>  ./path`); the CLI compares the file
  content to the bare hash and re-downloads forever. Fix: rewrite the
  `.sha256` files to contain only the bare hash (done 2026-12-01).
- `prisma generate` (the `postinstall` step in the server image
  build) downloads the query engine from `binaries.prisma.sh`; in
  this sandbox the egress proxy stalls that download, so a Docker
  build would fail at that step here. It works on a normal host.

### Verification performed (1 Dec 2026, this VM)

- `docker compose config` passes (before and after a VM reboot);
  Docker 29.1.3 + Compose v5.8.1; image pulls work.
  **Full-stack `docker compose up` boot could not be executed here**
  (seccomp denies `setns(2)` — no container can start). The
  Dockerfiles' build steps were validated on the host instead:
  client `npm ci && npm run build` passes; server
  `npm ci --omit=dev` passes (197 packages).
- Live API verification on the host against a scratch Postgres
  database + local Redis 7 (exact commands/outputs in
  `server/DEPLOY_NOTES.md`): `/api/health` 200, register/login,
  trending cache `X-Cache: MISS` then `HIT` with the keys in Redis,
  invalidation on new posts, rate limit exactly 300×200 then 1×429
  with per-limiter `rl:api:` / `rl:auth:` / `rl:login:` keys,
  BullMQ jobs enqueued + processed (`story-expiry` deleted the
  expired story, `notification-fanout` created the notification,
  `transcode-media` produced `720p.mp4` + thumbnail, media `ready`),
  SMTP verified against a local debug catcher (registration email
  received) and via the real server, production-no-SMTP path returns
  an error instead of pretending to send.
- `npm test` in `server/`: **60/60 passed** (30.63 s).
- Two live-verification bugs were found and fixed the same session:
  rate limiters shared one Redis prefix (login limiter fired early),
  and the API limiter keyed on a JWT prefix slice shared by all
  users (now keys on the decoded user id). Details in
  `server/DEPLOY_NOTES.md`.
