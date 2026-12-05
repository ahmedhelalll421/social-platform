# V1 Essentials — handoff for the tests+docs worker

Implemented 2026-12-01 by the ESSENTIALS worker (calls + ffmpeg transcode +
Web Push). All verification was done against a COPY of the DB
(`/tmp/essentials-test/app.db`, test server on port 4001) — never the shared
`server/data/app.db`. No test server is left running.

> **Environment change while this work was in progress (please read):** a
> concurrent worker migrated the server to **PostgreSQL + Prisma + Redis**
> (see `server/src/db/prisma.js`, `server/prisma/schema.prisma`,
> `server/src/services/jobs.js`). That migration is **half-done at the time
> of writing**: `@prisma/client` is uninitialized (`prisma generate` fails
> here — `binaries.prisma.sh` socket hang up), `server/src/db/db.js` is now
> a Prisma re-export, `src/services/_shims.js` was rewritten to async
> Prisma, and `src/services/notifications.js` + `src/utils/notify.js` were
> rewritten to Prisma. The new files below are still written against the
> **sync better-sqlite3 API** (`db.prepare(...)` via `_shims.getDb()`),
> exactly as the task specified — they will need a Prisma port as part of
> finishing that migration (or a decision to keep SQLite). Do NOT test them
> against the current broken tree and conclude they are broken: see
> "What was verified live" below for what actually ran green, and when.
> The `npm test` suite currently cannot run at all (see bottom).

## New endpoints (REST, all under /api, Bearer auth unless noted)

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/api/calls/history` | Bearer | Calls I participated in, newest first, paginated (`?page&limit`) |
| GET | `/api/calls/:id` | Bearer | One call; participant only (403 otherwise) |
| GET | `/api/calls/by-conversation/:conversationId` | Bearer | Alias; member only |
| GET | `/api/conversations/:id/calls` | Bearer | Call history of a conversation; member only (404 if not a member) |
| GET | `/api/media/:id/status` | Bearer | `{id, postId, kind, url, status, renditions, thumbnailUrl, duration, width, height, error}`; owner, or anyone who can view the owning post |
| GET | `/api/push/vapid-public-key` | — (public) | `{publicKey, configured}`; 503 `PUSH_NOT_CONFIGURED` when VAPID keys are unset |
| POST | `/api/push/subscribe` | Bearer | Body `{subscription: {endpoint (https), keys: {p256dh, auth}}}`; 201; one endpoint = one user (re-subscribing moves it); 400 on bad shape |
| DELETE | `/api/push/unsubscribe` | Bearer | Body `{endpoint}` (or empty = remove all of mine); `{unsubscribed, removed}` |
| GET | `/api/push/subscriptions` | Bearer | Own subscriptions (endpoint truncated) |

## New Socket.IO events (namespace `/`, JWT in `handshake.auth.token`)

Client → server (all re-check membership/blocks in the DB on every event;
errors come back as `call:error {code, message}` AND as the ack `{error}`):

| Event | Payload | Behaviour |
|---|---|---|
| `call:invite` | `{conversationId? , userId?, kind: 'voice'|'video'}` | Exactly one of `conversationId`/`userId`. `userId` finds-or-creates the direct conversation. Validates: member (or no block either way for 1:1), no other active call in the conversation, callee not blocked. Creates `calls` row (`ringing`) + initiator participant row, joins `call:<id>` room, emits `call:incoming` to each other member's `user:<id>` room. Ack `{callId, conversationId, kind, status:'ringing'}`. |
| `call:accept` | `{callId}` | Member/invitee only. Marks participant joined, status → `active`, joins room, emits `call:accepted` + `call:participant-joined` to the room. Ack `{callId, conversationId, kind, status:'active', peers:[userIds already in call]}` — the accepter offers to those peers. |
| `call:reject` | `{callId}` | Emits `call:rejected` to room + initiator. **1:1 ringing call → ends as `rejected`** (with `call:ended`); group ringing call stays ringing for other invitees; active call continues. Initiator rejecting ends the call. Ack `{callId, rejected:true}`. |
| `call:end` | `{callId}` | Participant only. Emits `call:ended` to room + initiator, status → `ended`, `ended_at` set. Ack `{callId, ended:true}`. |
| `call:signal` | `{callId, to, data}` | SDP/ICE **passthrough**: server validates both users are in the call, then relays `data` verbatim to `user:<to>` as `call:signal {callId, from, data}`. Server never inspects `data`. Ack `{relayed:true}`. Rejected (403) for non-participants. |
| `call:join-group` | `{callId}` | Conversation members only. Adds participant row, joins room, emits `call:participant-joined`. Ack `{callId, conversationId, kind, status:'active', peers}` — the joiner offers to `peers`. |
| `call:leave` | `{callId}` | Marks `left_at`, leaves room, emits `call:participant-left`; last one out ends the call. Ack `{callId, left:true}`. |

Server → client (new): `call:incoming {callId, conversationId, initiatorId,
kind, initiator}`, `call:accepted {callId, userId}`, `call:rejected
{callId, userId}`, `call:ended {callId, reason?, endedBy?}`, `call:signal
{callId, from, data}`, `call:participant-joined / call:participant-left
{callId, userId}`, `call:error {code, message}`. Disconnect while in a call
marks the participant left; last one out ends it (ringing → `missed`).

## DB — migration `server/src/db/migrations/005_calls_transcode_push.sql`

- `calls` (id, conversation_id FK NULL, initiator_id FK, kind
  voice|video, status ringing|active|ended|rejected|missed, started_at,
  ended_at, created_at, updated_at) + indexes.
- `call_participants` (call_id FK, user_id FK, joined_at, left_at,
  UNIQUE(call_id, user_id)).
- `push_subscriptions` (user_id FK, endpoint TEXT UNIQUE, p256dh, auth).
- `media.status TEXT DEFAULT 'ready'`, `media.renditions TEXT` (JSON),
  `media.error TEXT`.
- `stories.transcoded_url / thumbnail_url / duration / transcode_status`
  (default 'ready'); `messages.transcoded_url / thumbnail_url /
  transcode_status` (default 'ready').

## Transcoding (`server/src/services/transcode.js`)

- System ffmpeg/ffprobe via `child_process` (no npm ffmpeg binary).
  720p H.264 (`libx264, crf 23, preset fast, yuv420p`) + AAC 128k,
  `+faststart`, `scale=-2:720`; poster `thumb.jpg` (frame ~1s, 720w);
  ffprobe fills `duration/width/height`. Outputs:
  `uploads/videos/<mediaId>/{original.<ext>, 720p.mp4, thumb.jpg}`,
  stories `uploads/videos/story-<id>/…`, messages
  `uploads/videos/message-<id>/…`. Uploads return immediately with
  `status: 'processing'`; background job updates the row. Any ffmpeg
  failure keeps the original and marks `status: 'failed'` + error logged.
- Hooks: posts (`routes/posts.js` → `enqueueTranscodeMedia` from the new
  `services/jobs.js`; without `REDIS_URL` that runs the same
  `transcodeMediaAsync` inline), stories (`routes/stories.js` →
  `transcodeStoryAsync`), messages (`routes/messages.js` →
  `transcodeMessageAsync`). `GET /api/posts/:id` media items now include
  `status` + parsed `renditions`.
- Standalone: `node server/src/services/transcode.js --file <video>
  [--media-id N] [--out-dir <dir>]` (also `npm run transcode -- --file …`).
  `--out-dir` outside the uploads tree writes the files but returns
  `null` URLs (by design — no fake public URL is invented).

## Push (`server/src/services/push.js`, `server/src/services/pushKeys.js`)

- `web-push` (installed, `^4.0.0`). VAPID from env only:
  `VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT` (see
  `server/.env.example` + `server/PUSH_SETUP.md`). `npm run push:keys`
  prints a fresh pair. No keys → sending is a no-op, public-key endpoint
  503s; the app otherwise works.
- `services/notifications.js#createNotification` and `utils/notify.js`
  both fire-and-forget `sendPushToUser` after persisting (recipient must
  have a subscription AND the `notify_*` preference for the type must
  allow it — checked before insert). Send failures never break the
  notification. 404/410 responses prune the subscription row; other
  failures (DNS, invalid keys) only log.
- Client: `client/public/sw.js` (push → `showNotification`, click →
  focus/open URL), `client/src/lib/push.ts` (`isPushSupported`,
  `getPushStatus`, `enablePush`, `disablePush` with graceful fallback),
  Settings → "Push notifications" toggle wired to it. VAPID public key
  is fetched from the API (no client env var needed). Client env for
  calls: `VITE_TURN_URL / VITE_TURN_USERNAME / VITE_TURN_CREDENTIAL`
  (see `client/.env.example`).

## Calls — client (`client/src/lib/calls.ts`, `context/CallContext.tsx`,
`components/CallModal.tsx`, `components/IncomingCallBanner.tsx`)

- `CallProvider` (in `App.tsx`) holds incoming/active call state, listens
  for `call:incoming/ended/rejected/error`; `CallModal` owns
  `getUserMedia` + one `RTCPeerConnection` per remote peer (mesh, ~2–6
  people), mute/camera/speaker/end, permission-denial UI with audio-only
  fallback. STUN `stun:stun.l.google.com:19302`; **no TURN server is
  bundled** — set `VITE_TURN_URL*` for symmetric NATs (documented in
  `lib/calls.ts` and in the modal footer). Call buttons wired into
  `ChatWindow` (Voice/Video) and `Profile` (Call/Video). API helpers in
  `lib/api.ts`: `callHistory`, `conversationCalls`, `getCall`,
  `mediaStatus`, `vapidPublicKey`, `subscribePush`, `unsubscribePush`,
  `pushSubscriptions`. Types in `lib/types.ts` (`CallHistoryItem`,
  `MediaStatus`, `MediaItem.status/renditions`).

## What was verified live (test server port 4001, DB copy, before the
Prisma migration landed — full log in the parent report)

- **43/43 checks passed** (`/tmp/essentials-test/verify.js`): login,
  VAPID key endpoint, subscribe (201 + 400 + 401), subscriptions list,
  conversation create, socket connect (JWT), `call:invite` →
  `call:incoming`, `call:accept` → `call:accepted`, `call:signal` SDP
  offer + ICE candidate relayed **verbatim** both ways, signal to
  non-participant rejected, `call:leave`/`call:join-group`,
  `call:end` + both sides `call:ended`, history endpoints
  (`/api/calls/history`, `/api/conversations/:id/calls`, `/api/calls/:id`)
  with `ended` status + 2 participants, auth-required checks, **block
  enforcement** (invite rejected after block, works after unblock),
  non-member invite rejected, notification still created when the push
  endpoint is unreachable, unreachable subscription retained (only
  404/410 prune), unsubscribe, post video upload → `processing` →
  `ready`, `720p.mp4` + `thumb.jpg` + `original.mp4` on disk, ffprobe
  of the rendition = **h264 1280×720, aac, 5.015s** (source was a
  5s ffmpeg `testsrc`), thumbnail a valid 720×406 JPEG, probe values on
  the row (`duration 5, 1280×720`), media-status 404/401, story video
  upload → `transcode_status ready` + files under `story-<id>/`.
- **Supplementary** (`verify2.js`, minted JWTs — the login endpoint is
  rate-limited 5/15 min and earlier runs exhausted it): `call:invite`
  by `userId` (creates/finds DM) → incoming voice call;
  `call:reject` → **see note below**; push with a **valid 65-byte
  p256dh** to `https://example.invalid/…` → send attempted, failed at
  network, notification still created, subscription retained.
- **410 prune** (`verify-prune.js`, stubbed web-push transport throwing
  `{statusCode: 410}`): `sendPushToUser` pruned the row — PASS.
- **Standalone CLI**: `node src/services/transcode.js --file test.mp4
  --out-dir …` produced `720p.mp4` + `thumb.jpg`, probe
  `{duration:5, width:1280, height:720, codec:'h264'}`.
- **Client**: `npm run build` (`tsc -b && vite build`) passes;
  `dist/sw.js` is emitted.
- **Reject fix, verified after the fix** (isolated harness
  `/tmp/essentials-test/verify-reject-harness.js`, mock sockets +
  real `socketHandlers/calls.js` against the copy DB — the full server
  could not boot by then, see below): **10/10 passed**, including the
  1:1 rejected call persisting as `status='rejected'` with `ended_at`
  and the initiator receiving `call:ended`, plus invite→accept→signal→end
  regression. Note: the first version of the fix used `db.prepare`
  where `db` is the `() => getDb()` function — the harness caught it
  (`db.prepare is not a function`); fixed to `d.prepare` and re-verified.

## What was NOT verified live (needs a real browser/device)

- Real WebRTC media (audio/video flowing between two browsers, mic/cam
  permission prompts, mute/camera/speaker UX, group-call mesh with 3+
  peers). Signaling is verified; the `RTCPeerConnection` code is real
  but only compile-verified (`npm run build`). Needs two browsers (or
  one browser + a peer) with mic/cam, ideally across NATs to confirm
  the TURN story.
- Real end-to-end Web Push delivery to a browser (permission prompt,
  background `showNotification`, click-to-open). Verified: subscribe
  storage, send attempt + error handling, 410 pruning, toggle wiring.
  Needs a real browser + HTTPS (or localhost) + valid VAPID keys in
  `server/.env`.
- The `npm test` suite: **currently cannot run** — see below. Not a
  regression from this work: the failure is in the Prisma migration
  bootstrap (`migrate.js` → `prisma migrate deploy`, engine download
  fails with ECONNRESET; without `DATABASE_URL` it fails even earlier
  with "DATABASE_URL is not set"). All 60 tests are skipped; no test
  body executes, so no test result can be attributed to this work.
  When the Prisma migration lands, these features need Prisma ports +
  tests: call signaling (invite/accept/reject/end/signal + block +
  history), media status endpoint, push subscribe/unsubscribe + 410
  pruning, transcode pipeline (ffmpeg still system binary).

## Known limitations (honest)

- No TURN server: calls work on most home NATs via STUN, fail between
  symmetric NATs / strict firewalls until `VITE_TURN_URL*` is set.
- Group calls are a full mesh: practical limit ~4–6 participants; an
  SFU is needed beyond that.
- Push needs HTTPS (or localhost) and real VAPID keys; rotating keys
  invalidates existing subscriptions (users must re-subscribe).
- `call:reject` on a **group** ringing call does not end the call for
  the other invitees (by design); the initiator ends it, or a
  disconnect with nobody left marks it `missed`.
- The post-upload transcode hook goes through `services/jobs.js`
  (`enqueueTranscodeMedia`); without `REDIS_URL` it runs inline
  fire-and-forget — same behaviour as the direct call.
- Video files: the post/story/message `media_url` is rewritten to
  `uploads/videos/<id>/original.<ext>` once transcoding starts; the
  upload response may still carry the pre-move URL (transcode runs
  after the response). Clients should prefer `renditions['720p']` /
  `transcoded_url` once `status === 'ready'`.
