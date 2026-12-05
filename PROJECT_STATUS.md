# Project Status

Last updated: **1 Dec 2026, ~17:50 UTC** (coordinator final verification).
Read this before deploying, demoing, or starting new work.

## Headline — migration complete, tree boots, 60/60 tests pass

The PostgreSQL + Prisma migration finished 1 Dec 2026 ~17:44 UTC and
was verified twice by the migration worker and once more by the
coordinator: `npm test` **60/60 passed**, server boots with
`/api/health` 200, client build passes, `docker compose config`
passes. Stack: Express + PostgreSQL 16 + Prisma 6.19.3, React + Vite +
Tailwind client, Socket.IO, Redis (optional, falls back to in-memory),
ffmpeg transcoding, WebRTC calls, Web Push.

What the migration changed (1 Dec 2026):

- `server/src/db/db.js` — Prisma re-export (SQLite original preserved
  at `server/src/db/sqlite-legacy/`).
- `server/src/db/migrate.js`, `server/src/db/seed.js` — Prisma
  (`prisma migrate deploy`, `DATABASE_URL`).
- `server/prisma/schema.prisma` + initial migration
  `20261201172548_init` (43 tables, 17 CHECK constraints).
- All route/service files converted from `db.prepare(...)` to Prisma
  (zero `db.prepare` references outside the legacy archive).
- `server/src/services/{cache,redis,jobs}.js` — Redis caching +
  BullMQ jobs; `index.js` starts the job worker when Redis is
  configured (falls back to the timer janitor).
- Prisma engines were curl-downloaded (Node cannot fetch from
  `binaries.prisma.sh` through this sandbox's egress proxy); see
  `server/scripts/prisma.sh` and `server/POSTGRES_SETUP.md` §6.

**Everything below was verified against the PostgreSQL build unless
a line says otherwise.** Do not deploy to production without the
pre-launch checklist in `docs/DEPLOYMENT.md` (production secrets,
SMTP, VAPID keys, demo-account removal, TLS, backups).

## Implemented (PostgreSQL build, verified)

- **Auth:** register/login/logout/logout-all, refresh rotation, email
  verify + resend, forgot/reset password, TOTP 2FA setup/verify/disable,
  sessions list/revoke, login history, deactivate, delete-anonymize.
  Login lockout (423) after 5 failures in 15 min.
- **Users:** profiles, follow/unfollow, follow requests (private
  accounts), followers/following, block/mute/restrict, report, saved/
  liked lists, data export, avatar/cover upload, settings.
- **Posts:** create (multipart, hashtags + mentions), feed, get/edit/
  delete, like (idempotent), reactions, comments + replies, comment
  like, share, save, hide, report, view tracking.
- **Videos:** For You (contract scoring formula), Following, Trending
  (7-day window). Scores come only from stored interactions.
- **Stories:** create (multipart or `media_url`), feed, view, react,
  reply, owner-only viewers, highlight toggle, user highlights,
  24 h expiry via background janitor (highlights exempt).
- **Groups:** create, join (public instant / private request /
  hidden 404), leave, members, roles, approve, remove, ban, group
  posts, announcements, events, rules.
- **Messages:** direct (deduped per pair) + group conversations, send
  (text/media/reply), edit, soft delete, react, mark read, pin/archive/
  mute. Socket.IO delivery + typing + presence.
- **Notifications:** list, unread count, mark one/all read,
  preferences; live `notification:new` / `notification:count` over
  Socket.IO (service path only — see Known limitations).
- **Search/explore:** users/posts/videos/groups/hashtags/sounds,
  trending hashtags, explore, hashtag pages.
- **Admin:** stats, user list/suspend/ban/restore/verify, post list/
  delete, group list, report review, audit logs. Role tiers enforced.
- **Calls (voice/video):** WebRTC signaling over Socket.IO
  (invite/accept/reject/end/signal/join-group/leave), call history
  REST, persisted `calls`/`call_participants`. Media is peer-to-peer;
  server never sees media. STUN by default, optional TURN.
  *(Correction to the original brief, which said calls were "NOT
  implemented": a parallel worker implemented them, and the socket
  invite/accept/end flow + history is covered by tests below.)*
- **Media transcoding:** ffmpeg pipeline (720p + poster) hooked into
  post/story/message video uploads; original kept on failure;
  `GET /api/media/:id/status`.
- **Web Push:** VAPID subscriptions + sending from the notifications
  service; `503 PUSH_NOT_CONFIGURED` without keys (verified).
- **Client:** Vite + React + TS + Tailwind. Pages: Home/feed, Reels,
  Explore, Stories viewer, Groups, Messages, Notifications, Profile,
  Settings, Create, Admin, Search, Login/Register, Forgot/Reset
  password. `npm run build` (tsc + vite) passes — 104 modules.

## Tested

- `cd server && npm test` — **60/60 pass** (vitest + supertest,
  PostgreSQL test DB, ~30 s). Re-run by the migration worker twice
  and by the coordinator once more at ~17:46 UTC 1 Dec 2026, after
  the migration completed. Coverage per area:
  - Auth (11 tests): validation errors, duplicate username/email,
    lockout after 5 failures, refresh rotation revokes old token,
    logout, email verify flow, forgot/reset flow, 2FA setup/verify/
    login-gate/disable, sessions revoke.
  - Authorization (6): non-owner post/comment edit/delete 403,
    non-admin 403 on all `/api/admin/*`, private-account posts hidden
    (list, feed, direct read, search), blocks hidden both ways, admin
    suspend/restore.
  - Posts (5): duplicate like idempotent, share/save/hide/report,
    comment-like toggle, view recording, owner edit/delete, legacy
    `/api/posts/comments/:id` alias.
  - Videos (3): For You scored order, Following filter, trending
    excludes >7-day videos.
  - Stories (4): create/view/react, owner-only viewers, expired hidden,
    highlights endpoint.
  - Groups (4): public join, private request→approve, hidden 404,
    role change + ban.
  - Messages (3): direct dedup, send/edit/react/read/delete, non-member
    404.
  - Notifications (2): unread count drops after read-all, preferences
    endpoint.
  - Search (2): users/posts/hashtags/trending, `q`/type validation.
  - Uploads (4): fake image rejected (`INVALID_IMAGE`), oversize
    rejected (`FILE_TOO_LARGE`), real PNG accepted + served,
    unsupported type rejected.
  - Socket.IO (2): typing + `message:new` delivery, non-member cannot send.
  - Calls/push/media (3): call invite→incoming→accept→end + history,
    push 503 when unconfigured, media transcode status.
- **One further test is verified outside the suite:** the
  `GET /api/notifications/preferences` route (added during this pass)
  full `user_settings` shape. The full-suite run now includes it as
  test #60 and passes (60/60).
- **Live E2E (22/22 PASS, 17:15 UTC):** real server (`PORT 4000`,
  seeded DB) + real Vite dev server (`:5173`), exercised over curl:
  register → verify → login → complete profile → follow → publish post
  → upload video → like/comment → create group → join group → send
  message → receive notification → block → report → change privacy →
  logout (+ refresh-after-logout rejected, SPA served). E2E test data
  was cleaned up afterwards; the dev DB is back to its 4 seed users /
  4 posts. Browser-clicking (actual UI interaction) was **not** done —
  that needs a live-browser check; the API-level journeys are the
  evidence here.
- **Client build:** `npm run build` passes (tsc + vite, 104 modules).

## Bugs found and fixed during this pass

1. **Comment routes 404'd on the contract path (real bug, fixed).**
   `PATCH/DELETE /comments/:id` and `POST /comments/:id/like` were
   only mounted at `/api/posts/comments/:id`, but the contract and the
   client (`client/src/lib/api.ts`) use `/api/comments/:id` — comment
   edit/delete/like were broken in the live client. Fix: extracted a
   `commentsRouter` in `server/src/routes/posts.js`, mounted it at
   both paths; new `server/src/routes/comments.js` re-exports it for
   the auto-loader. Covered by tests (both paths).
2. **Private-account posts leaked via feed/direct read/search (real
   bug, fixed).** Only `GET /users/:id/posts` enforced account privacy;
   a public post by a private account still appeared in the feed,
   `GET /posts/:id`, search and explore. Fix: account-privacy check
   added to `canView` + `visibilityWhere` (`routes/posts.js`) and to
   `canViewPost` (`services/_shims.js`, shared by search/explore/
   videos). Covered by tests.
3. **`GET /notifications/preferences` missing (contract gap, fixed).**
   The contract lists it and the client defines the call, but no route
   existed. Added to `routes/notifications.js` (same `user_settings`
   shape as `GET /users/me/settings`). Verified in isolation (see
   Tested).
4. **Rate limiters blocked the test suite (testability fix).**
   Login is limited to 5 req/15 min per IP, which makes the lockout
   test (6 attempts) impossible. `server/src/middleware/rateLimit.js`
   now skips all limiters when `NODE_ENV=test`. Production behaviour
   is unchanged.
5. **Test dependency:** `socket.io-client` added as a server
   devDependency so the Socket.IO tests can run under vitest.

## Known bugs / limitations (not fixed — report, don't guess)

- **No TURN server bundled** — symmetric-NAT callers will fail until
  TURN is configured via env (see `server/PUSH_SETUP.md` / call docs).
  Signaling is verified; real browser-to-browser media is not yet
  verified live.
- **Non-member conversation access returns `404`, not `403`.** The
  code deliberately returns `404 NOT_FOUND` so conversation existence
  isn't leaked. The task brief said "non-member 403"; the
  implementation's 404 is the safer behaviour and is what the tests
  assert. Call handlers use `403` where the resource is known to
  exist (e.g. `GET /calls/:id` for a non-participant).
- **Duplicate like is idempotent, not rejected.** A second
  `POST /posts/:id/like` returns `200` with the count unchanged
  (`INSERT OR IGNORE`). The brief said "duplicate like rejected" —
  the count is not inflated, but there is no `409`. Left as-is (the
  idempotent behaviour is the safer API choice).
- **Two notification paths.** `server/src/utils/notify.js` (used by
  users/posts routes) only inserts a DB row; `server/src/services/
  notifications.js` (used by stories/groups/messages) also honours
  preferences/blocks and emits `notification:new` /
  `notification:count` live. Consequence: a like/comment/follow
  notification is persisted but **not pushed live** over the socket
  until the client refreshes; a message/group/story notification is
  pushed live. Unify on the service if live delivery matters for all
  types.
- **No FTS search.** Search is `LIKE` over username/display_name/
  caption/hashtag with indexed columns. It will slow down past tens
  of thousands of rows; `docs/API.md` notes it.
- **Search post totals are approximate under visibility filtering.**
  `total` counts caption matches before the visibility filter runs,
  so a private/blocked post can inflate `total` while `items` omits
  it. Same pattern in explore/hashtag listings.
- **Close-friends treated as followers-only.** There is no
  close-friends table; `close_friends_only` stories are visible to
  followers, and `story_privacy: close_friends` in settings has no
  separate list behind it.
- **Email is console-logged unless SMTP is configured.**
  `services/mail.js` prints verification/reset URLs to stdout when
  `SMTP_HOST/USER/PASS` are unset. Fine for dev; a leak in production.
- **Client dead code:** `client/src/lib/api.ts` defines
  `notificationPreferences()` (now backed by the new server route)
  but no page calls it — Settings reads `/users/me/settings` instead.
- **Video view counts are per-request, not deduped.** Every
  `POST /posts/:id/view` inserts a row and increments `view_count`,
  including repeats from the same user.
- **In-memory state:** active calls and Socket.IO rooms are
  per-process. The app is single-instance until a Redis adapter /
  sticky sessions are added (rate limiting and caching already use
  Redis when `REDIS_URL` is set).
- **Uploads served by Express static** — fine for dev, use nginx/a CDN
  in production (see `docs/DEPLOYMENT.md`).

## Security considerations

- Passwords: bcrypt cost 12; no plaintext anywhere. Refresh tokens
  are random 64-hex, stored SHA-256-hashed; access JWTs 15 min.
- Secrets: JWT + VAPID + SMTP come from env only. The code falls back
  to `dev-access-secret-change-me` when `JWT_ACCESS_SECRET` is unset —
  **must be set in production** (rotating it invalidates sessions).
- Authz is enforced server-side on every route (ownership, roles,
  group membership, conversation membership, blocks). Tests cover the
  main bypass attempts.
- Uploads: mime allow-list + per-kind size limits + image magic-byte
  check. Video/audio magic bytes are **not** checked (documented).
- Rate limits: auth 10/15 min, login 5/15 min, API 300/15 min per
  user/IP. In-memory store unless Redis is configured.
- Deactivated/banned/deleted accounts cannot log in, hold sessions,
  or connect sockets. Password reset revokes all sessions.
- Audit: auth events + admin actions are written to `audit_logs`;
  there is no alerting on them.
- Known weak spots: no CSRF token (relies on `sameSite: lax` +
  httpOnly refresh cookie + Bearer access token); CORS allows a single
  configured origin; no FTS (DoS via expensive `LIKE` is rate-limited
  but possible); `trust proxy: 1` must match the real proxy count.

## Required external services (for full functionality)

| Service | Required? | Without it |
| --- | --- | --- |
| PostgreSQL | Yes | App does not boot without `DATABASE_URL` |
| Redis (`REDIS_URL`) | No | Search/trending caching skipped; story janitor runs on a timer; rate limits in-memory |
| SMTP | No (dev) / Yes (prod) | Verification/reset links are console-logged |
| ffmpeg + ffprobe | For video | Video uploads stay `processing`/`failed`; no renditions or posters |
| TURN server | For calls behind symmetric NATs | Calls work on most home networks via STUN only |
| VAPID keys | For browser push | Push disabled (`503`); in-app notifications still work |
| Object storage / CDN | No (v1) | Uploads served from local disk by Express |

## Deployment readiness

**Deployment shape is ready; the tree boots and tests pass (verified by the coordinator 1 Dec 2026 ~17:46 UTC: `npm test` 60/60, server `/api/health` 200, client build passes, `docker compose config` passes).** Docker, Redis, secrets, SMTP, and deployment docs landed 1 Dec 2026 (deployment worker):

- Docker: Engine 29.1.3 + Compose v5.8.1; `docker-compose.yml` (server, client, postgres:16, redis:7, MailHog on profile `tools`), `server/Dockerfile` (Node 24, non-root, ffmpeg, `/api/health` healthcheck), `client/Dockerfile` + `client/nginx.conf` (SPA + `/api` + `/uploads` + `/socket.io` proxy). `docker compose config` passes. Full `docker compose up` boot could **not** be executed in this dev VM (its seccomp filter denies `setns(2)`, so no container can start there) — run it on a normal host.
- Redis (when `REDIS_URL` is set): shared rate limiting (`rate-limit-redis`, fails open if Redis dies), 60 s trending cache (`GET /api/videos/trending`, `GET /api/search/trending`, `X-Cache` header, invalidated on post create/delete), BullMQ queue `social-jobs` (`story-expiry` every 15 min, `notification-fanout`, `transcode-media/story/message`). Without `REDIS_URL` the server still works single-instance via in-memory fallbacks (dev only).
- Secrets: `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `SESSION_SECRET` are 64 hex chars in local `server/.env` (never committed; gitignored at repo root and in `server/`). Rotation procedure: `docs/SECRETS.md`.
- SMTP: real nodemailer transport when configured; dev-only console stub otherwise; production with no SMTP logs an ERROR and reports the mail as not sent (never pretends). Test path: MailHog via `docker compose --profile tools up -d mailhog`, then register and check `http://localhost:8025`.
- Docs: `docs/DEPLOYMENT.md` (Docker Compose, Redis, SMTP, Postgres backups + restore, TLS/certbot, demo-removal + blocking pre-launch checklists), `docs/SECRETS.md` (rotation).

Remaining before any production launch: set production secrets + SMTP + VAPID keys, remove demo accounts (`%@demo.local`), schedule DB+uploads backups and test a restore, put TLS in front, decide on TURN, and do a live-browser pass over the client (the E2E here was API-level).

## Pending / not yet done

- Live-browser verification of the client UI journeys (login → feed →
  post → Reels → Groups → Messages → call) — API-level E2E passed,
  but no browser session was driven in this pass.
- Decide the duplicate-like contract (idempotent `200` vs `409`) and
  the non-member conversation status (`404` vs `403`) — both are
  deliberate in code but differ from the brief's wording.
- Unify the two notification paths if live delivery is wanted for
  likes/comments/follows.
- Close-friends list, FTS search, object storage, multi-instance
  support — all future work, none started.
