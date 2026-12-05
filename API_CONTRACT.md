# Social Platform — API & DB Contract (binding for all workers)

Base: `http://localhost:4000`. All API under `/api`. JSON everywhere.
Auth: `Authorization: Bearer <access JWT>` (15 min) + refresh token in httpOnly cookie `refresh_token` (7d, rotation, stored hashed in `sessions`). Passwords: bcrypt cost 12. No plaintext anywhere.
Uploads: multipart via multer, max 50 MB video / 10 MB image / 25 MB audio / 20 MB file. Allowed: jpg/jpeg/png/webp/gif, mp4/webm/mov, mp3/wav/ogg/webm, pdf/txt/zip. Files under `server/../uploads/<type>/` served at `/uploads/<type>/<file>`. Validate magic bytes where cheap; reject on mismatch.
Errors: `{ "error": { "code": "string", "message": "string" } }` with proper HTTP status. Validate all input with zod (server dep) or equivalent manual validation; never trust client.
Rate limits: auth endpoints 10 req/15 min per IP (login 5/15 min), general API 300 req/15 min per user/IP. Helmet + CORS (origin from env `CLIENT_ORIGIN`, default http://localhost:5173).
Pagination: `?page&limit` (limit default 20, max 50) → `{ items, page, limit, total, hasMore }`.
IDs: integer autoincrement. Timestamps: ISO strings, `created_at`, `updated_at`.

## DB — PostgreSQL 16 + Prisma 6 (migrated 1 Dec 2026; the SQLite/better-sqlite3 implementation is archived read-only under `server/src/db/sqlite-legacy/`). Schema: `server/prisma/schema.prisma`; migrations in `server/prisma/migrations/` applied at boot with `prisma migrate deploy` (`server/src/db/migrate.js`). Connection: `DATABASE_URL="postgresql://social:PASSWORD@localhost:5432/social_platform"` (test DB `social_platform_test`). Scalar fields are snake_case (exact DB column names) so a Prisma row spreads to the same JSON as before. Booleans are real Postgres `BOOLEAN`s. CHECK constraints the Prisma DSL cannot express (role/visibility/status enums, no-self-follow, likes one-target rule) are appended to the initial migration SQL (`20261201172548_init`). Prisma errors map to HTTP: `P2002` → 409 CONFLICT, `P2025` → 404 NOT_FOUND, `P2003` → 400 BAD_REQUEST.

### Tables (all with id SERIAL PRIMARY KEY, created_at/updated_at TIMESTAMP(3) unless noted; boolean columns are BOOLEAN, 0/1 on the wire only where a serializer maps them — see PG_MIGRATION_NOTES.md)
- `users`: username TEXT UNIQUE NOT NULL, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, display_name TEXT, bio TEXT, avatar_url TEXT, cover_url TEXT, website TEXT, location TEXT, is_private INTEGER DEFAULT 0, is_verified INTEGER DEFAULT 0, is_active INTEGER DEFAULT 1, is_banned INTEGER DEFAULT 0, role TEXT DEFAULT 'user' CHECK(role IN ('user','support','moderator','admin','super_admin')), email_verified INTEGER DEFAULT 0, totp_secret TEXT, totp_enabled INTEGER DEFAULT 0, last_seen_at TEXT, deleted_at TEXT
- `email_verifications`: id, user_id FK, token_hash TEXT, expires_at TEXT, used INTEGER DEFAULT 0
- `password_resets`: id, user_id FK, token_hash TEXT, expires_at TEXT, used INTEGER DEFAULT 0
- `sessions`: id, user_id FK, refresh_token_hash TEXT UNIQUE, device_info TEXT, ip TEXT, expires_at TEXT, revoked INTEGER DEFAULT 0
- `login_attempts`: id, email TEXT, ip TEXT, success INTEGER, attempted_at TEXT (index email, ip)
- `audit_logs`: id, user_id FK NULL, action TEXT, details TEXT, ip TEXT
- `user_settings`: user_id PK FK, allow_messages_from TEXT DEFAULT 'everyone', comment_privacy TEXT DEFAULT 'everyone', mention_privacy TEXT DEFAULT 'everyone', tag_privacy TEXT DEFAULT 'everyone', story_privacy TEXT DEFAULT 'everyone', notify_follow INTEGER DEFAULT 1, notify_like INTEGER DEFAULT 1, notify_comment INTEGER DEFAULT 1, notify_mention INTEGER DEFAULT 1, notify_message INTEGER DEFAULT 1, notify_group INTEGER DEFAULT 1
- `blocks`: id, blocker_id FK, blocked_id FK, UNIQUE(blocker_id, blocked_id)
- `mutes`: id, muter_id FK, muted_id FK, UNIQUE(muter_id, muted_id)
- `restrictions`: id, restrictor_id FK, restricted_id FK, UNIQUE(restrictor_id, restricted_id)
- `follows`: id, follower_id FK, following_id FK, UNIQUE(follower_id, following_id), CHECK(follower_id != following_id)
- `follow_requests`: id, requester_id FK, target_id FK, status TEXT DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected')), UNIQUE(requester_id, target_id)
- `posts`: id, user_id FK, caption TEXT, media_type TEXT CHECK(media_type IN ('text','image','video','mixed')), visibility TEXT DEFAULT 'public' CHECK(visibility IN ('public','followers','private')), is_draft INTEGER DEFAULT 0, location TEXT, view_count INTEGER DEFAULT 0, created_at, updated_at
- `media`: id, post_id FK NULL, user_id FK, kind TEXT CHECK(kind IN ('image','video','audio','file')), url TEXT, mime TEXT, size INTEGER, width INTEGER, height INTEGER, duration REAL, thumbnail_url TEXT
- `post_hashtags`: id, post_id FK, hashtag TEXT (index hashtag)
- `mentions`: id, post_id FK NULL, comment_id FK NULL, mentioned_user_id FK, mentioner_id FK
- `likes`: id, user_id FK, post_id FK NULL, comment_id FK NULL, story_id FK NULL, UNIQUE(user_id, post_id), UNIQUE(user_id, comment_id), UNIQUE(user_id, story_id) — one of the three must be non-null
- `reactions`: id, user_id FK, post_id FK NULL, comment_id FK NULL, message_id FK NULL, type TEXT CHECK(type IN ('like','love','haha','wow','sad','angry')), UNIQUE per (user, target, type-target)
- `comments`: id, post_id FK, user_id FK, parent_id FK NULL (self), body TEXT, like_count INTEGER DEFAULT 0
- `saved_posts`: id, user_id FK, post_id FK, UNIQUE(user_id, post_id)
- `shares`: id, user_id FK, post_id FK, created_at
- `hidden_posts`: id, user_id FK, post_id FK, UNIQUE(user_id, post_id)
- `post_views`: id, user_id FK NULL, post_id FK, watch_seconds REAL DEFAULT 0, completed INTEGER DEFAULT 0, replay INTEGER DEFAULT 0 (index post_id)
- `stories`: id, user_id FK, media_url TEXT, media_kind TEXT CHECK(media_kind IN ('image','video')), caption TEXT, expires_at TEXT, close_friends_only INTEGER DEFAULT 0, is_highlight INTEGER DEFAULT 0
- `story_views`: id, story_id FK, viewer_id FK, UNIQUE(story_id, viewer_id)
- `story_reactions`: id, story_id FK, user_id FK, type TEXT, UNIQUE(story_id, user_id, type)
- `story_replies`: id, story_id FK, user_id FK, body TEXT
- `groups`: id, owner_id FK, name TEXT, description TEXT, privacy TEXT CHECK(privacy IN ('public','private','hidden')), cover_url TEXT
- `group_members`: id, group_id FK, user_id FK, role TEXT DEFAULT 'member' CHECK(role IN ('member','moderator','admin')), status TEXT DEFAULT 'active' CHECK(status IN ('active','pending','banned')), UNIQUE(group_id, user_id)
- `group_posts`: id, group_id FK, user_id FK, caption TEXT, media_url TEXT, is_announcement INTEGER DEFAULT 0
- `group_events`: id, group_id FK, creator_id FK, title TEXT, description TEXT, starts_at TEXT, location TEXT
- `group_rules`: id, group_id FK, title TEXT, body TEXT
- `conversations`: id, type TEXT CHECK(type IN ('direct','group')), title TEXT, created_by FK
- `conversation_members`: id, conversation_id FK, user_id FK, role TEXT DEFAULT 'member', muted INTEGER DEFAULT 0, archived INTEGER DEFAULT 0, pinned INTEGER DEFAULT 0, last_read_at TEXT, UNIQUE(conversation_id, user_id)
- `messages`: id, conversation_id FK, sender_id FK, body TEXT, media_url TEXT, media_kind TEXT, reply_to_id FK NULL (self), edited_at TEXT, deleted_at TEXT
- `message_reactions`: id, message_id FK, user_id FK, type TEXT, UNIQUE(message_id, user_id, type)
- `message_reads`: id, message_id FK, user_id FK, read_at TEXT, UNIQUE(message_id, user_id)
- `notifications`: id, user_id FK (recipient), actor_id FK, type TEXT, entity_type TEXT, entity_id INTEGER, body TEXT, is_read INTEGER DEFAULT 0
- `reports`: id, reporter_id FK, target_type TEXT CHECK(target_type IN ('user','post','comment','story','group','message')), target_id INTEGER, reason TEXT, status TEXT DEFAULT 'open' CHECK(status IN ('open','reviewed','actioned','dismissed'))
- `admin_roles`: (use users.role; table kept for audit) — skip separate table, document.
- `search_index` — none; use LIKE + indexed columns for v1, document FTS as future.

Indexes: follows(follower_id), follows(following_id), posts(user_id, created_at), comments(post_id), likes(post_id), notifications(user_id, is_read), messages(conversation_id, created_at), stories(user_id, expires_at), groups(privacy), post_hashtags(hashtag).

## REST endpoints (all under /api)
Auth: POST /auth/register, POST /auth/login, POST /auth/refresh, POST /auth/logout, POST /auth/logout-all, POST /auth/verify-email, POST /auth/resend-verification, POST /auth/forgot-password, POST /auth/reset-password, POST /auth/2fa/setup, POST /auth/2fa/verify, POST /auth/2fa/disable, GET /auth/sessions, DELETE /auth/sessions/:id, GET /auth/login-history (from audit_logs+login_attempts), POST /auth/deactivate, POST /auth/delete-account
Users: GET /users/me, PATCH /users/me, GET /users/:username (public profile + counts), GET /users/search?q=, POST /users/:id/follow, DELETE /users/:id/follow, GET /users/:id/followers, GET /users/:id/following, POST /users/:id/block, DELETE /users/:id/block, POST /users/:id/mute, DELETE /users/:id/mute, POST /users/:id/restrict, DELETE /users/:id/restrict, GET /users/me/follow-requests, POST /users/me/follow-requests/:id/accept, POST /users/me/follow-requests/:id/reject, POST /users/:id/report, GET /users/me/saved, GET /users/me/liked, POST /users/me/avatar (multipart), POST /users/me/cover
Posts: POST /posts (multipart media[]), GET /posts/feed, GET /posts/:id, PATCH /posts/:id, DELETE /posts/:id, POST /posts/:id/like, DELETE /posts/:id/like, POST /posts/:id/react, GET /posts/:id/comments, POST /posts/:id/comments, PATCH /comments/:id, DELETE /comments/:id, POST /comments/:id/like, POST /posts/:id/share, POST /posts/:id/save, DELETE /posts/:id/save, POST /posts/:id/hide, POST /posts/:id/report, POST /posts/:id/view (body: watch_seconds, completed, replay)
Videos: GET /videos/foryou, GET /videos/following, GET /videos/trending (recommendation score: see below)
Stories: POST /stories (multipart), GET /stories/feed, GET /stories/:id, DELETE /stories/:id, POST /stories/:id/view, POST /stories/:id/react, POST /stories/:id/reply, GET /stories/:id/viewers, POST /stories/:id/highlight, GET /users/:username/highlights
Groups: POST /groups, GET /groups, GET /groups/:id, PATCH /groups/:id, DELETE /groups/:id, POST /groups/:id/join, POST /groups/:id/leave, GET /groups/:id/members, POST /groups/:id/members/:uid/role, POST /groups/:id/members/:uid/approve, POST /groups/:id/members/:uid/remove, POST /groups/:id/members/:uid/ban, GET /groups/:id/posts, POST /groups/:id/posts, POST /groups/:id/announcements, GET /groups/:id/events, POST /groups/:id/events, GET /groups/:id/rules, POST /groups/:id/rules
Messages: GET /conversations, POST /conversations (direct: {userId} | group: {userIds, title}), GET /conversations/:id, GET /conversations/:id/messages, POST /conversations/:id/messages (multipart optional), PATCH /messages/:id, DELETE /messages/:id, POST /messages/:id/react, POST /conversations/:id/read, POST /conversations/:id/pin, POST /conversations/:id/archive, POST /conversations/:id/mute
Notifications: GET /notifications, GET /notifications/unread-count, POST /notifications/:id/read, POST /notifications/read-all, GET /notifications/preferences (in user_settings), PATCH /users/me/settings
Search: GET /search?q=&type=users|posts|videos|groups|hashtags|sounds, GET /search/trending, GET /explore, GET /hashtags/:tag
Admin: GET /admin/stats, GET /admin/users, POST /admin/users/:id/suspend, POST /admin/users/:id/ban, POST /admin/users/:id/restore, POST /admin/users/:id/verify, GET /admin/posts, DELETE /admin/posts/:id, GET /admin/groups, GET /admin/reports, POST /admin/reports/:id/review, GET /admin/audit-logs
Me/data: GET /users/me/export (JSON dump of user data), GET /users/me/settings, PATCH /users/me/settings

## Recommendation scoring (GET /videos/foryou)
Score per video post (media_kind video) = 0.4*completionRate + 0.25*likeRate + 0.15*commentRate + 0.1*shareRate + 0.1*authorFollowBoost, where rates are computed from post_views/likes/comments/shares counts in DB, completionRate = completed/views, likeRate = likes/views (cap 1), etc. authorFollowBoost = 1 if viewer follows author else 0. Trending = score over last 7 days sorted desc. No fake numbers: only stored interactions count. /videos/following = video posts from followed users, newest first.

## Socket.IO (namespace `/`, auth via JWT in handshake.auth.token)
Client → server: `message:send {conversationId, body, mediaUrl?, replyToId?}`, `message:read {conversationId}`, `typing:start {conversationId}`, `typing:stop {conversationId}`, `presence:online`.
Server → client: `message:new`, `message:updated`, `message:deleted`, `typing`, `presence {userId, online}`, `notification:new`, `notification:count`.
Rooms: `user:<id>`, `conversation:<id>`. Authorization: only members join conversation rooms; server enforces on every event.

## File layout
- server/package.json (name social-platform-server, scripts: dev, start, migrate, seed, test)
- server/src/index.js (express + socket.io bootstrap), server/src/db/ (db.js better-sqlite3 singleton, migrations/, schema.sql, seed.js), server/src/middleware/ (auth.js, rateLimit.js, upload.js, errorHandler.js, validate.js), server/src/routes/ (auth.js, users.js, posts.js, videos.js, stories.js, groups.js, messages.js, notifications.js, search.js, admin.js), server/src/services/ (recommender.js, notifications.js, storage.js, mail.js stub), server/src/utils/
- client/ — Vite + React + TS + Tailwind. Pages: Home (feed), Reels, Explore, Stories viewer (in feed), Groups, Messages, Notifications, Profile, Settings, Create, Admin, Search. Components in client/src/components. API client in client/src/lib/api.ts (fetch + token refresh). Socket client in client/src/lib/socket.ts.
- tests/ — vitest (server) + supertest for API; client smoke test optional.
- docs/ — README.md (root), API.md, POSTGRES.md, DEPLOYMENT.md, PROJECT_STATUS.md (root).

## Seed script
`npm run seed` creates demo accounts: admin@demo.local / Admin123! (super_admin, verified), alice@demo.local / Alice123!, bob@demo.local / Bob123!, carol@demo.local / Carol123! — clearly demo-only, plus a few sample users/posts/groups/conversations. Never seed in production (guard with NODE_ENV != production or SEED flag).

## Amendments (1 Dec 2026 — coordinator fixes, applied)

- `GET /api/users/:id/posts` **exists** (privacy-aware): private account
  + non-follower → `{ items: [], private: true, total: 0 }`; otherwise
  own posts, or public (+ `followers` posts if the viewer follows the
  author). Implemented in `server/src/routes/users.js`. Account privacy
  is also enforced in the feed, direct post reads, search, explore and
  videos (`canView` in `routes/posts.js`, `canViewPost` in
  `services/_shims.js`) — a public post by a private account no longer
  leaks through those paths.
- `GET /api/users/:username/highlights` **exists** (mounted in
  `server/src/routes/users.js`, handler exported from
  `server/src/routes/stories.js`; alias
  `GET /api/stories/users/:username/highlights`).
- **Error codes are normalized to SCREAMING_SNAKE_CASE** everywhere:
  the core `ApiError` helpers use uppercase codes, and the features
  workers' `fail()` helper (`services/_shims.js`) uppercases its code
  argument before sending.
- **Story janitor starts at boot**: `server/src/index.js` calls
  `startStoryJanitor()` (15-min interval, immediate first tick).
  When Redis is configured, the BullMQ job worker owns story expiry
  instead and the timer janitor is skipped.
- **Comment routes serve both paths**: the contract paths
  `PATCH/DELETE /comments/:id` and `POST /comments/:id/like` are
  served at `/api/comments` (new `server/src/routes/comments.js`,
  re-exporting the router from `routes/posts.js`); the legacy
  `/api/posts/comments/:id` paths still work.
- **`GET /api/notifications/preferences` exists** (was listed in the
  contract but missing from the code): returns the caller's
  `user_settings`, same shape as `GET /users/me/settings`.

## Addendum — migration 005 (calls / transcode / push, 1 Dec 2026)

These were added after the original contract by the essentials worker;
they are implemented, tested, and documented in `docs/API.md`:

- Calls: `GET /api/calls/history`, `GET /api/calls/:id`,
  `GET /api/calls/by-conversation/:conversationId`,
  `GET /api/conversations/:id/calls`, plus Socket.IO signaling
  (`call:invite/accept/reject/end/signal/join-group/leave`,
  `call:incoming/accepted/rejected/ended/signal/participant-joined/
  participant-left/error`). Media is P2P WebRTC (STUN default,
  optional TURN); the server only signals. New tables `calls`,
  `call_participants` (migration `005_calls_transcode_push.sql`).
- Media transcode: `GET /api/media/:id/status`; video uploads
  transcode via ffmpeg in the background (`status`:
  `ready|processing|failed`); new `media.status/renditions/error`
  columns, `stories.transcoded_url/thumbnail_url/duration/
  transcode_status`, same for `messages`.
- Web Push (VAPID): `GET /api/push/vapid-public-key` (public),
  `POST /api/push/subscribe`, `DELETE /api/push/unsubscribe`,
  `GET /api/push/subscriptions`; new table `push_subscriptions`.
  Without VAPID keys the public-key endpoint returns
  `503 PUSH_NOT_CONFIGURED` and sending is a no-op.

## Migration — PostgreSQL/Prisma (completed 1 Dec 2026)

The data layer was migrated from SQLite/better-sqlite3 to PostgreSQL 16 +
Prisma 6.19.3. `server/src/db/db.js` re-exports the Prisma client,
`migrate.js`/`seed.js` require `DATABASE_URL` and `prisma migrate deploy`,
`server/prisma/schema.prisma` models all tables, and every route/service/
middleware/socket handler was converted — the server boots and the test
suite runs against the Postgres test DB (see `server/POSTGRES_SETUP.md`
and `server/PG_MIGRATION_NOTES.md`). The SQLite implementation is preserved
under `server/src/db/sqlite-legacy/`. No endpoint behavior changed except
the DB layer; the SQLite section above now describes Postgres types.

## Env (server/.env.example)
PORT=4000, CLIENT_ORIGIN=http://localhost:5173, JWT_ACCESS_SECRET, JWT_REFRESH_SECRET, DATABASE_URL=postgresql://social:PASSWORD@localhost:5432/social_platform, UPLOAD_DIR=../uploads, SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASS (optional; mail.js logs token to console when unset — documented), NODE_ENV=development.
