# API Reference

Base URL: `http://localhost:4000`. All routes under `/api`. JSON everywhere
unless noted (multipart for uploads). Generated from the route files in
`server/src/routes/` — every endpoint below exists in the code.

## Conventions

- **Auth:** `Authorization: Bearer <access JWT>` (15 min). Refresh token
  lives in the httpOnly cookie `refresh_token` (7 days, rotating, stored
  SHA-256-hashed in `sessions`). Passwords are bcrypt cost 12.
- **Errors:** `{ "error": { "code": "SCREAMING_SNAKE_CASE", "message": "..." } }`
  with the matching HTTP status. Validation failures are `400 VALIDATION_ERROR`.
- **Pagination:** `?page&limit` (limit default 20, max 50) →
  `{ items, page, limit, total, hasMore }`.
- **IDs:** integer autoincrement. **Timestamps:** ISO strings
  (`created_at`, `updated_at`).
- **Rate limits:** auth endpoints 10 req/15 min per IP (login 5/15 min),
  general API 300 req/15 min per user/IP. `429 RATE_LIMITED`. Skipped when
  `NODE_ENV=test`.
- **Visibility:** posts are `public` | `followers` | `private`. A **private
  account** hides all of its posts from non-followers everywhere (feed,
  direct read, search, explore, videos) — not only in `/users/:id/posts`.

## Health

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/api/health` | — | `{ ok: true, status: "healthy", time }` |

## Auth — `/api/auth`

| Method | Path | Auth | Body / notes | Success |
| --- | --- | --- | --- | --- |
| POST | `/auth/register` | — | `{ username (3–30, [A-Za-z0-9_]), email, password (≥8), display_name? }` | `201 { user, accessToken, message }` + `refresh_token` cookie. Sends a verification email (console-logged when SMTP is unset). `409 USERNAME_TAKEN` / `EMAIL_TAKEN` |
| POST | `/auth/login` | — | `{ email, password, totpCode? }` | `200 { user, accessToken }`. `401 UNAUTHORIZED`; `401 TOTP_REQUIRED` (+`totpRequired: true`) when 2FA is on and no code is sent; `423 ACCOUNT_LOCKED` after 5 failed attempts in 15 min |
| POST | `/auth/refresh` | cookie | — | `200 { accessToken, user }`. **Rotates**: the old refresh token is revoked; replaying it returns `401` |
| POST | `/auth/logout` | cookie | — | `200 { ok: true }`; revokes the cookie's session |
| POST | `/auth/logout-all` | Bearer | — | `200 { ok: true }`; revokes all sessions |
| POST | `/auth/verify-email` | — | `{ token }` | `200 { ok: true }`. Single-use, 24 h expiry. `400` on bad/expired/used token |
| POST | `/auth/resend-verification` | Bearer | — | `200 { ok: true }` |
| POST | `/auth/forgot-password` | — | `{ email }` | Always `200` (does not leak account existence). Creates a 1 h reset token |
| POST | `/auth/reset-password` | — | `{ token, password (≥8) }` | `200`. Single-use; revokes all sessions |
| POST | `/auth/2fa/setup` | Bearer | — | `200 { secret, otpauth_url }`. `409` if already enabled |
| POST | `/auth/2fa/verify` | Bearer | `{ token }` (TOTP) | `200 { ok: true }`; enables 2FA. `401 INVALID_TOTP` |
| POST | `/auth/2fa/disable` | Bearer | `{ password, token? }` | `200 { ok: true }` |
| GET | `/auth/sessions` | Bearer | — | `{ items: [{ id, device_info, ip, created_at, expires_at, revoked, current }] }` |
| DELETE | `/auth/sessions/:id` | Bearer | — | `200 { ok: true }`; own sessions only |
| GET | `/auth/login-history` | Bearer | — | Paginated `login_attempts` for your email + recent `auth.*` audit rows |
| POST | `/auth/deactivate` | Bearer | `{ password }` | `200`; sets `is_active = 0`, revokes sessions |
| POST | `/auth/delete-account` | Bearer | `{ password }` | `200`; anonymizes the account (`deleted_user_<id>`), revokes sessions |

Example — register:

```bash
curl -X POST http://localhost:4000/api/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"username":"alice","email":"alice@example.com","password":"Alice123!"}'
# 201 {"user":{"id":1,"username":"alice",...,"email_verified":false},
#      "accessToken":"eyJ...","message":"Account created. Check your email..."}
```

## Users — `/api/users`

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/users/me` | Bearer | Own profile + `email` + `counts` + `settings` |
| PATCH | `/users/me` | Bearer | `{ display_name?, bio?, website?, location?, is_private? }` |
| GET | `/users/me/settings` | Bearer | `user_settings` row (no `user_id`/timestamps) |
| PATCH | `/users/me/settings` | Bearer | `allow_messages_from`, `comment_privacy`, `mention_privacy`, `tag_privacy`, `story_privacy` (`everyone`/`followers`/`close_friends`/`none`), `notify_*` booleans |
| POST | `/users/me/avatar` | Bearer | Multipart `avatar` (image ≤ 10 MB, magic bytes checked) → `{ avatar_url }` |
| POST | `/users/me/cover` | Bearer | Multipart `cover` → `{ cover_url }` |
| GET | `/users/me/saved` | Bearer | Paginated saved posts |
| GET | `/users/me/liked` | Bearer | Paginated liked posts |
| GET | `/users/me/export` | Bearer | JSON dump: user (no password/totp), settings, posts, comments, likes, follows, saved, notifications, sessions |
| GET | `/users/me/follow-requests` | Bearer | Pending incoming follow requests |
| POST | `/users/me/follow-requests/:id/accept` | Bearer | Creates the follow, notifies the requester |
| POST | `/users/me/follow-requests/:id/reject` | Bearer | |
| GET | `/users/search?q=` | optional | Paginated users by username/display name; blocked users filtered out |
| GET | `/users/:username/highlights` | Bearer | Highlighted stories of a user (private account: followers only) |
| GET | `/users/:username` | optional | Public profile + `counts`, `is_following`, `follow_request_pending`, `is_private`, `posts_visible`. Blocked/deleted → `404` |
| GET | `/users/:id/posts` | optional | **Privacy-aware.** Private account + non-follower → `{ items: [], private: true, total: 0 }`. Otherwise own posts, or public (+ `followers` if following) |
| POST | `/users/:id/follow` | Bearer | Public account → `{ status: "following" }`; private → `{ status: "requested" }`. Self-follow → `400` |
| DELETE | `/users/:id/follow` | Bearer | `{ status: "not_following" }` |
| GET | `/users/:id/followers` | optional | Paginated, each with `is_following` relative to the viewer |
| GET | `/users/:id/following` | optional | Same shape |
| POST | `/users/:id/block` | Bearer | Also removes follows both ways. `200 { ok: true }` |
| DELETE | `/users/:id/block` | Bearer | |
| POST / DELETE | `/users/:id/mute` | Bearer | |
| POST / DELETE | `/users/:id/restrict` | Bearer | |
| POST | `/users/:id/report` | Bearer | `{ reason }` → `201 { id, status: "open" }` |

## Posts — `/api/posts` (+ comments at `/api/comments`)

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| POST | `/posts` | Bearer | Multipart `media[]` (≤10 files) + `caption`, `visibility`, `location`, `is_draft`. `media_type` is derived: `text`/`image`/`video`/`mixed`. Hashtags + `@mentions` are extracted (mentions notify). Video uploads return immediately with transcode `status: "processing"` |
| GET | `/posts/feed` | optional | Newest first; visibility + block + hidden-post filtering. Private-account posts excluded for non-followers |
| GET | `/posts/:id` | optional | `404` when blocked or not visible; `403` when a private-account post is requested by a non-follower |
| PATCH | `/posts/:id` | Bearer | Author only (`403` otherwise): `caption`, `visibility`, `location`, `is_draft` |
| DELETE | `/posts/:id` | Bearer | Author or moderator+ |
| POST | `/posts/:id/like` | Bearer | Idempotent: a second like returns `200` with the count unchanged |
| DELETE | `/posts/:id/like` | Bearer | |
| POST | `/posts/:id/react` | Bearer | `{ type: like\|love\|haha\|wow\|sad\|angry }` (replaces your previous reaction) |
| GET | `/posts/:id/comments` | optional | Oldest first, paginated |
| POST | `/posts/:id/comments` | Bearer | `{ body (1–2000), parent_id? }` → `201` |
| PATCH | `/comments/:id` | Bearer | Comment author only. **Also served at the legacy path `/api/posts/comments/:id`** |
| DELETE | `/comments/:id` | Bearer | Comment author, post author, or moderator+. Legacy alias `/api/posts/comments/:id` also works |
| POST | `/comments/:id/like` | Bearer | Toggles; `{ liked: true/false }`. Legacy alias `/api/posts/comments/:id/like` also works |
| POST | `/posts/:id/share` | Bearer | `{ shared: true, share_count }` |
| POST | `/posts/:id/save` | Bearer | |
| DELETE | `/posts/:id/save` | Bearer | |
| POST | `/posts/:id/hide` | Bearer | Hides the post from your feed |
| POST | `/posts/:id/report` | Bearer | `{ reason }` → `201 { id, status: "open" }` |
| POST | `/posts/:id/view` | optional | `{ watch_seconds, completed, replay }` → `{ ok: true, view_count }`. Feeds the For You score |

Post shape: `{ id, user_id, caption, media_type, visibility, is_draft, location, view_count, created_at, updated_at, like_count, comment_count, share_count, author, media[], reactions{}, liked, saved, my_reaction }`.

## Videos — `/api/videos`

All require Bearer. Only `media_type = 'video'`, non-draft posts from
active, non-banned, non-deleted authors; blocked authors excluded.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/videos/foryou` | Score desc. Score = `0.4*completionRate + 0.25*likeRate + 0.15*commentRate + 0.1*shareRate + 0.1*authorFollowBoost` (rates from stored `post_views`/likes/comments/shares; completion = completed/views; like/comment/share rates capped at 1; 0 views → only the follow boost). Items carry `score` + `counts{views,likes,comments,shares}` |
| GET | `/videos/following` | Video posts from followed users, newest first |
| GET | `/videos/trending` | Same score, but only posts + interactions from the last 7 days |

## Stories — `/api/stories`

All require Bearer. Stories live 24 h (`expires_at`); a background job
deletes expired non-highlight stories every 15 min (or via the BullMQ
worker when Redis is configured). Highlights survive expiry.

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/stories` | Multipart `media` (image\|video) **or** `{ media_url, media_kind, caption?, close_friends_only? }`. `201` |
| GET | `/stories/feed` | Own + followed users' unexpired stories, newest first |
| GET | `/stories/:id` | Expired / blocked / private-account (non-follower) → `404` |
| DELETE | `/stories/:id` | Owner only |
| POST | `/stories/:id/view` | Unique view → `{ viewed: true, viewCount }` |
| POST | `/stories/:id/react` | `{ type: like\|love\|haha\|wow\|sad\|angry }` |
| POST | `/stories/:id/reply` | `{ body (≤1000) }` → `201` story reply (also notifies the author) |
| GET | `/stories/:id/viewers` | **Owner only** (`403` otherwise) |
| POST | `/stories/:id/highlight` | `{ is_highlight? }` toggles; owner only |
| GET | `/users/:username/highlights` | Contract path (mounted in the users router). Alias: `GET /api/stories/users/:username/highlights` |

Close-friends stories: there is no close-friends table in v1 — a
`close_friends_only` story is visible to followers only (documented
approximation; see `PROJECT_STATUS.md`).

## Groups — `/api/groups`

All require Bearer. Hidden groups `404` for non-members (read and join).
Private/hidden content (posts, members, events, rules) requires
membership; public groups are open.

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/groups` | `{ name (≤120), description?, privacy: public\|private\|hidden, cover_url? }` → `201`. Creator becomes `admin` member |
| GET | `/groups` | List; hidden groups excluded unless member. `?q=&privacy=` |
| GET | `/groups/:id` | |
| PATCH | `/groups/:id` | Owner or group admin |
| DELETE | `/groups/:id` | Owner only |
| POST | `/groups/:id/join` | Public → `201 { status: "active" }`; private → `201 { status: "pending" }`; hidden non-member → `404`; banned → `403`; already member → `409` |
| POST | `/groups/:id/leave` | Owner cannot leave (`400`) |
| GET | `/groups/:id/members` | `?status=active\|pending\|banned\|all` |
| POST | `/groups/:id/members/:uid/role` | Group admin only. `{ role: member\|moderator\|admin }`. Cannot change the owner |
| POST | `/groups/:id/members/:uid/approve` | Group admin only; pending → active |
| POST | `/groups/:id/members/:uid/remove` | Group admin only |
| POST | `/groups/:id/members/:uid/ban` | Group admin only; banned users cannot rejoin (`403`) |
| GET | `/groups/:id/posts` | Member-gated for private/hidden |
| POST | `/groups/:id/posts` | Members only. `{ caption?, media_url? }` |
| POST | `/groups/:id/announcements` | Group admin only; creates an `is_announcement` post and notifies members |
| GET | `/groups/:id/announcements` | |
| GET | `/groups/:id/events` | |
| POST | `/groups/:id/events` | Members only. `{ title, starts_at (ISO), description?, location? }` |
| PATCH / DELETE | `/groups/:id/events/:eventId` | Creator or group admin |
| GET | `/groups/:id/rules` | |
| POST | `/groups/:id/rules` | Group admin only. `{ title, body? }` |
| PATCH / DELETE | `/groups/:id/rules/:ruleId` | Group admin only |

## Messages & conversations — `/api/conversations`, `/api/messages`

All require Bearer. Membership is enforced on every operation;
non-members get `404` (existence is not leaked).

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/conversations` | Own conversations, pinned first. `?archived=&muted=` |
| POST | `/conversations` | Direct: `{ userId }` — **deduped**: creating the same pair twice returns the existing conversation (`200`, same id). Group: `{ userIds (≥2 others), title }` → `201`. Respects blocks + the recipient's `allow_messages_from` setting |
| GET | `/conversations/:id` | Includes `members[]`, `lastMessage`, `unreadCount`, `muted/archived/pinned`, `lastReadAt` |
| GET | `/conversations/:id/messages` | Paginated, chronological (oldest first). Deleted messages have `body: null, deleted: true` |
| POST | `/conversations/:id/messages` | `{ body?, reply_to_id? }` and/or multipart `media`. `201` |
| PATCH | `/messages/:id` | Sender only. Sets `edited_at` |
| DELETE | `/messages/:id` | Sender only; soft delete |
| POST | `/messages/:id/react` | `{ type: like\|love\|haha\|wow\|sad\|angry }` |
| POST | `/conversations/:id/read` | Marks all messages read (`message_reads` + `last_read_at`) |
| POST | `/conversations/:id/pin` | `{ value? }` toggles |
| POST | `/conversations/:id/archive` | `{ value? }` toggles |
| POST | `/conversations/:id/mute` | `{ value? }` toggles |
| GET | `/conversations/:id/calls` | Call history for the conversation (member only) |

## Notifications — `/api/notifications`

All require Bearer. Notifications are created for follows, likes,
comments, mentions, shares, follow requests/accepts, group join
requests/approvals/announcements, messages, story reactions/replies.
They honour the recipient's `user_settings` `notify_*` flags and are
suppressed for self-actions and blocks. When a Socket.IO server is
attached, `notification:new` + `notification:count` are emitted live
to `user:<id>`.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/notifications` | Newest first. `?unread=true` filters |
| GET | `/notifications/unread-count` | `{ userId, unreadCount }` |
| POST | `/notifications/:id/read` | Own notification only (`403` otherwise) |
| POST | `/notifications/read-all` | `{ readAll: true, updated: <n> }` |
| GET | `/notifications/preferences` | Notification settings from `user_settings` (same data as `GET /users/me/settings`) |

Note: there are **two** notification paths in the code — the minimal
insert helper `server/src/utils/notify.js` (used by users/posts routes:
DB insert only) and the full service
`server/src/services/notifications.js` (used by stories/groups/messages:
DB insert + preference/block checks + live Socket.IO emit). Both write
to the same `notifications` table. Only the service path emits live.

## Search & explore — `/api/search`, `/api/explore`, `/api/hashtags`

All require Bearer. Search is `LIKE`-based (no FTS index in v1);
post results are visibility-filtered, so `total` for posts can be
approximate (it counts matches before the visibility filter).

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/search?q=&type=` | `type`: `users\|posts\|videos\|groups\|hashtags\|sounds`. No `type` → all sections, each capped at 5. `400` without `q` or with an unknown type |
| GET | `/search/trending` | Top hashtags by 7-day usage |
| GET | `/search/explore` | Alias of `GET /api/explore` (below) |
| GET | `/search/hashtags/:tag` | Alias of `GET /api/hashtags/:tag` (below) |
| GET | `/explore` | Recent public posts ordered by engagement (likes + comments + shares) |
| GET | `/hashtags/:tag` | Posts carrying the hashtag, newest first |

Sounds are not a fake library: they are distinct audio titles derived
from real stored `audio` media attached to video posts (file name as
title); empty when no audio media exists.

## Admin — `/api/admin`

All require Bearer + role. Roles: `support` (read-only stats/reports),
`moderator` (stats, reports, post delete, audit logs, user
suspend/verify), `admin`/`super_admin` (everything incl. ban/restore).
Ordinary users get `403` on every route. Admins cannot act on their
own account; only a `super_admin` can act on a `super_admin`.

| Method | Path | Role | Notes |
| --- | --- | --- | --- |
| GET | `/admin/stats` | support+ | Users/posts/comments/likes/groups/conversations/messages/stories/reports/sessions counts |
| GET | `/admin/users` | moderator+ | `?q=&role=&status=banned\|suspended\|active` |
| POST | `/admin/users/:id/suspend` | moderator+ | `is_active = 0`, revokes sessions |
| POST | `/admin/users/:id/ban` | admin+ | `is_banned = 1`, `is_active = 0`, revokes sessions |
| POST | `/admin/users/:id/restore` | admin+ | Clears ban + suspension |
| POST | `/admin/users/:id/verify` | moderator+ | Sets `is_verified = 1` |
| GET | `/admin/posts` | moderator+ | `?q=` (caption search) |
| DELETE | `/admin/posts/:id` | moderator+ | Deletes the post + likes/comments/shares/saves/hidden/views/hashtags/mentions/media |
| GET | `/admin/groups` | moderator+ | `?q=` |
| GET | `/admin/reports` | support+ | `?status=open\|reviewed\|actioned\|dismissed` |
| POST | `/admin/reports/:id/review` | moderator+ | `{ status: reviewed\|actioned\|dismissed }` |
| GET | `/admin/audit-logs` | moderator+ | Paginated `audit_logs` |

## Calls — `/api/calls`

Voice/video calls are **WebRTC**: media is peer-to-peer (STUN by
default, optional TURN); the server only does signaling over Socket.IO
and persists call history. Active-call state is in memory
(`server/src/services/calls.js`); history is in `calls` /
`call_participants` (migration 005).

REST (all Bearer; call rows are visible to participants only):

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/calls/history` | Calls you participated in, newest first |
| GET | `/calls/:id` | One call; non-participant → `403` |
| GET | `/calls/by-conversation/:conversationId` | Member only. Also at `GET /api/conversations/:id/calls` |

Socket.IO (namespace `/`, JWT in `handshake.auth.token`):

| Direction | Event | Payload |
| --- | --- | --- |
| Client → | `call:invite` | `{ conversationId? / userId?, kind: 'voice'\|'video' }` → ack `{ callId, conversationId, kind, status: 'ringing' }`. One active call per conversation; blocked users cannot be called |
| Client → | `call:accept` | `{ callId }` → ack `{ callId, status: 'active', peers[] }` |
| Client → | `call:reject` | `{ callId }` |
| Client → | `call:end` | `{ callId }` |
| Client → | `call:signal` | `{ callId, to, data }` — SDP/ICE passthrough; the server never inspects `data`; both users must be in the call |
| Client → | `call:join-group` / `call:leave` | `{ callId }` (group calls) |
| Server → | `call:incoming` | `{ callId, conversationId, initiatorId, kind, initiator }` |
| Server → | `call:accepted` / `call:rejected` / `call:ended` | `{ callId, userId?, ... }` |
| Server → | `call:signal` | `{ callId, from, data }` |
| Server → | `call:participant-joined` / `call:participant-left` | `{ callId, userId }` |
| Server → | `call:error` | `{ code, message }` |

Group calls are a full mesh (one `RTCPeerConnection` per peer) — fine
for ~2–6 participants; beyond that an SFU is needed.

## Media / transcode — `/api/media`

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/media/:id/status` | Bearer | `{ id, postId, kind, url, status: ready\|processing\|failed, renditions, thumbnailUrl, duration, width, height, error }`. Owner, or anyone who can view the owning post |

Video uploads (posts, stories, message media) are transcoded in the
background by ffmpeg: `uploads/videos/<id>/original.<ext>`,
`720p.mp4` (H.264 + AAC, 720p, crf 23, faststart), `thumb.jpg`.
The original is never lost — a failed transcode keeps it and marks the
row `status: "failed"` with the error. Requires the `ffmpeg`/`ffprobe`
binaries (`FFMPEG_PATH`/`FFPROBE_PATH`).

## Push — `/api/push`

Web Push (VAPID). Keys come from env only (`VAPID_PUBLIC_KEY`,
`VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`); generate with
`npm run push:keys` (see `server/PUSH_SETUP.md`). Without keys, push is
disabled: sending is a no-op and the public-key endpoint returns `503`.

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/push/vapid-public-key` | — | `{ publicKey, configured: true }`, or `503 PUSH_NOT_CONFIGURED` |
| POST | `/push/subscribe` | Bearer | `{ subscription: { endpoint (https), keys: { p256dh, auth } } }` → `201`. One endpoint belongs to one user; re-subscribing moves it |
| DELETE | `/push/unsubscribe` | Bearer | `{ endpoint? }` (omit to remove all of yours) |
| GET | `/push/subscriptions` | Bearer | Your subscriptions (endpoints truncated) |

Pushes are sent from `server/src/services/push.js` whenever a
notification is created for a subscribed user.

## Socket.IO — chat & presence

Namespace `/`, auth via JWT in `handshake.auth.token`. Rooms:
`user:<id>`, `conversation:<id>`. Only conversation members join
conversation rooms; every event re-checks membership in the DB.

| Direction | Event | Payload |
| --- | --- | --- |
| Client → | `message:send` | `{ conversationId, body, mediaUrl?, replyToId? }` → ack `{ message }` or `{ error }` |
| Client → | `message:read` | `{ conversationId }` |
| Client → | `typing:start` / `typing:stop` | `{ conversationId }` |
| Client → | `presence:online` | — |
| Client → | `conversation:join` / `conversation:leave` | `{ conversationId }` |
| Server → | `message:new` / `message:updated` / `message:deleted` | message payload |
| Server → | `message:read` | `{ conversationId, userId, readAt }` |
| Server → | `typing` | `{ conversationId, userId, typing }` |
| Server → | `presence` | `{ userId, online }` (announced to followers) |
| Server → | `notification:new` / `notification:count` | notification payload / `{ userId, unreadCount }` (unread count is also pushed on connect) |
| Server → | `error` | `{ code, message }` (e.g. joining a conversation you are not a member of) |

## Uploads

Multipart via multer. Limits: video 50 MB, image 10 MB, audio 25 MB,
file 20 MB. Allowed: `jpg/jpeg/png/webp/gif`, `mp4/webm/mov`,
`mp3/wav/ogg/webm`, `pdf/txt/zip`. Files land in
`uploads/<images|videos|audios|files>/` and are served at
`/uploads/<type>/<file>`. Images are magic-byte checked
(`400 INVALID_IMAGE` on mismatch); per-kind size limits are enforced
after upload (`400 FILE_TOO_LARGE`); unsupported types are rejected
(`400 UNSUPPORTED_FILE_TYPE`).
