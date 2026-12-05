# PROJECT_STATUS — deployment addendum (deployment worker, 1 Dec 2026)

Exact text to merge into `PROJECT_STATUS.md` (the deployment worker did
not edit that file directly because the tests worker owns it). Replace
the "## Deployment readiness" section with the text below once the
Prisma migration is finished and `npm test` passes.

---

## Deployment readiness

**Deployment shape is ready; the tree is not yet deployable until the
Prisma migration finishes.** Docker, Redis, secrets, SMTP, and
deployment docs landed 1 Dec 2026 (deployment worker):

- Docker: Engine 29.1.3 + Compose v5.8.1; `docker-compose.yml`
  (server, client, postgres:16, redis:7, MailHog on profile `tools`),
  `server/Dockerfile` (Node 24, non-root, ffmpeg, `/api/health`
  healthcheck), `client/Dockerfile` + `client/nginx.conf` (SPA +
  `/api` + `/uploads` + `/socket.io` proxy). `docker compose config`
  passes. Full `docker compose up` boot could **not** be executed in
  this dev VM (its seccomp filter denies `setns(2)`, so no container
  can start there) — run it on a normal host.
- Redis (when `REDIS_URL` is set): shared rate limiting
  (`rate-limit-redis`, fails open if Redis dies), 60 s trending cache
  (`GET /api/videos/trending`, `GET /api/search/trending`, `X-Cache`
  header, invalidated on post create/delete), BullMQ queue
  `social-jobs` (`story-expiry` every 15 min, `notification-fanout`,
  `transcode-media/story/message`). Without `REDIS_URL` the server
  still works single-instance via in-memory fallbacks (dev only).
- Secrets: `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`,
  `SESSION_SECRET` are 64 hex chars in local `server/.env` (never
  committed; gitignored at repo root and in `server/`). Rotation
  procedure: `docs/SECRETS.md`.
- SMTP: real nodemailer transport when configured; dev-only console
  stub otherwise; production with no SMTP logs an ERROR and reports
  the mail as not sent (never pretends). Test path: MailHog via
  `docker compose --profile tools up -d mailhog`, then register and
  check `http://localhost:8025`.
- Docs: `docs/DEPLOYMENT.md` (Docker Compose, Redis, SMTP, Postgres
  backups + restore, TLS/certbot, demo-removal + blocking pre-launch
  checklists), `docs/SECRETS.md` (rotation).

Remaining before any production launch, even after the migration
lands: set production secrets + SMTP + VAPID keys, remove demo
accounts (`%@demo.local`), schedule DB+uploads backups and test a
restore, put TLS in front, decide on TURN, and do a live-browser pass
over the client (the E2E here was API-level).

---
