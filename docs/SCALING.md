# Scaling — honest capacity and upgrade path

Last reviewed: 8 December 2026.

## Short answer

**No — the current free-tier setup cannot serve millions of users.**
It is built with the right architecture (stateless API, PostgreSQL,
object media storage, Redis hooks), so it can grow by upgrading
infrastructure rather than rewriting the app. But today's limits are
real and will break in the order below.

## What runs today (all free tier)

| Layer | Service | Hard limits that matter |
|---|---|---|
| App server | Render free web service (1 instance, Frankfurt) | Sleeps after ~15 min idle (~30–60 s cold start), 750 instance-hours/month shared across the workspace, single instance, limited CPU/RAM |
| Database | Neon free PostgreSQL | ~1 GB storage, limited compute hours/month, ~6 h restore history, connection limits |
| Media | Cloudinary free | 25 credits/month shared (storage + bandwidth + transformations); viral video exhausts this fast |
| Email | Mailjet free (activation review pending, ticket 4371952) / Brevo suspended | 200 emails/day, 6,000/month — caps daily signups + password resets |
| GIFs | GIPHY beta key | ~100 upstream calls/hour (server caching mitigates) |
| Calls | WebRTC STUN only, no TURN | Calls fail behind symmetric NAT/CGNAT for some users |
| Realtime | Socket.IO single instance, in-memory rate limits/queues | Cannot run a second app instance without the Redis adapter; restart drops in-memory state |
| Backups | Neon point-in-time only | No off-site `pg_dump` schedule yet |

Realistic comfortable scale today: **hundreds to a few thousand
registered users**, tens of concurrent users, as long as media
bandwidth stays inside Cloudinary's free credits. The first walls
hit will be, in order: Render cold starts/hours, Cloudinary
bandwidth, Neon compute/storage, email daily cap.

## Already in place for growth

- Stateless JWT + refresh sessions; horizontal scaling needs only
  the Socket.IO Redis adapter + shared rate-limit store (code hooks
  exist: set `REDIS_URL` to enable BullMQ queues and Redis rate
  limiting).
- PostgreSQL + Prisma with indexed hot paths and cursor/offset
  pagination on feeds, comments, messages, notifications.
- Media on Cloudinary with derived renditions/posters (CDN-backed),
  not on the app server's disk.
- Brotli/gzip + ETag on API, immutable caching for hashed assets,
  route-level code splitting, lazy images.
- Algorithmic feed/reels ranking runs in-app with bounded candidate
  sets; audience scan capped (300 users) to protect the free tier.

## Upgrade path to millions (in order)

1. **Paid app tier** — Render paid (no sleep, more CPU/RAM), then
   multiple instances behind the load balancer + **Redis**
   (Socket.IO adapter, rate limits, queues, cache). This is the
   single biggest unlock.
2. **Database** — Neon paid scale (more compute/storage, branching,
   longer restore) or managed Postgres with read replicas; add
   PgBouncer-style pooling; schedule off-site `pg_dump` backups.
3. **Media/CDN** — Cloudinary paid plan sized by bandwidth, or
   S3-compatible storage + CDN (Cloudflare) with signed URLs;
   pre-transcode reels into multiple renditions.
4. **Email** — paid transactional tier or own domain with SPF/DKIM/
   DMARC on a dedicated sender; removes the 200/day signup cap and
   improves deliverability.
5. **Calls** — TURN server (coturn on a VPS or a paid TURN provider)
   so calls work on restrictive networks; SFU (e.g. LiveKit/mediasoup)
   if group calls grow.
6. **Search** — Postgres full-text indexes first, then a dedicated
   search service (Meilisearch/Typesense/Elasticsearch).
7. **Ranking** — move feed/reels scoring to a background worker with
   precomputed candidate pools; cache per-user interest vectors in
   Redis; remove the 300-user audience cap behind pagination/jobs.
8. **Operations** — error tracking, uptime/alerting, log aggregation,
   staging environment, automated backups + restore drills, WAF/
   rate-limit at the edge.

## Cost reality

Millions of users means real monthly infrastructure cost (app
instances, database compute, media bandwidth dominate). No free tier
anywhere sustains that; anyone claiming otherwise is hiding the
bandwidth bill. The codebase does not need a rewrite to get there —
each step above is configuration + a paid plan, in the order listed.

---

## Update 9 December 2026 — code readiness for millions

The code now scales horizontally by configuration; what remains is
paid infrastructure. Implemented (local commit, not yet published):

1. **Socket.IO Redis adapter** (`@socket.io/redis-adapter`): set
   `REDIS_URL` and rooms/emits/presence/session-disconnect span every
   instance. Presence is written through to Redis sets
   (`presence:user:<id>`, 2 min TTL); list endpoints read the
   cross-instance online set. Presence broadcast fan-out is capped
   (`PRESENCE_BROADCAST_CAP`, default 5000, conversation partners
   first) so a celebrity connect is not a million emits.
2. **Prisma pooling**: runtime client auto-adds `connection_limit`
   (`DB_CONNECTION_LIMIT`, default 10/instance), `pool_timeout`, and
   `pgbouncer=true` for Neon `-pooler` hosts. Production should point
   `DATABASE_URL` at the Neon **pooled** endpoint and keep the direct
   endpoint for migrations (`DIRECT_URL` / migrate step only).
   Rule: instances × connection_limit must stay under the Neon plan's
   connection ceiling.
3. **N+1 serializers killed** on hot paths (measured locally, 20-post
   page): feed/group post serialization **159 → 8 queries**
   (114 ms → 8 ms in-process); explore/search post tiles, notification
   actors, conversations list and message pages are batched the same
   way; explore visibility checks went from up-to-4 queries × 500
   candidates to ~5 queries total.
4. **Cursor pagination**: `GET /api/notifications?cursor=<lastId>`
   keyset pagination (page mode kept for existing clients,
   `next_cursor` always returned). Feed/reels ranking pools are
   bounded (500) by design; moving ranking to a worker is the next
   step at 100k+ (below).
5. **Queues**: BullMQ already carried transcode + notification fan-out
   + story expiry; **email** now also goes through the queue when
   Redis is present (inline fallback otherwise; SMTP-unconfigured
   production still reports honestly instead of queueing).
6. **Compression** is async (libuv threadpool) instead of blocking the
   event loop; static assets immutable-cached, `/uploads` 30 d
   immutable, API ETag revalidation — CDN-ready as-is.
7. **Rate limiting** was already Redis-backed when `REDIS_URL` is set
   (fail-open), shared across instances.
8. **Indexes**: migration `20261209010000_scale_indexes` — notification
   cursor, explore partial, post_views/likes user windows,
   conversation ordering/last-message, and pg_trgm GIN indexes for
   substring search (guarded, skips if extension unavailable).

### Measured baseline (local, honest limits)

`scripts/loadtest.mjs` against this VM (1.5 shared CPU, Postgres +
server + load generator on the same box, 20 users / 200 posts seeded,
`NODE_ENV=test` so the rate limiter does not distort results):

| Scenario | concurrency 1 p50 | concurrency 20 (reads only) |
|---|---|---|
| Feed | 32 ms | 15.2 req/s, p50 401 ms, p95 711 ms |
| Explore | 19 ms | 15.2 req/s, p50 376 ms, p95 587 ms |
| Notifications | 8 ms | 15.1 req/s, p50 294 ms, p95 418 ms |
| Conversations | 5 ms | 15.1 req/s, p50 191 ms, p95 284 ms |
| Login | 186 ms (bcrypt by design) | — |

Total read throughput ≈ **60 req/s on 1.5 shared vCPU** with zero
errors; single-request latency is 5–32 ms. The ceiling here is the
tiny shared CPU (bcryptjs is pure JS; feed ranking scores a 500-post
pool per request), not the database or query counts. A dedicated
2–4 vCPU instance should be several× this; measure again on the paid
tier with the same script before quoting capacity. Login throughput
is intentionally bcrypt-bound — scale it with instances, never by
weakening the hash.

### Tier path (approximate monthly cost, verify current pricing)

| Tier | Registered / concurrent | Infra | Rough cost |
|---|---|---|---|
| Today (free) | hundreds–few thousand / tens | Render free ×1, Neon free, Cloudinary free, no Redis | $0 |
| Launch | ~10k / hundreds | Render paid ×1–2 (no sleep), Neon paid small + pooled endpoint, Upstash/Render Redis, Cloudinary paid entry, Mailjet paid or own domain | ~$50–150/mo |
| Growth | ~100k / thousands | Render ×3–5 instances + Redis (adapter/queues/rate limits), Neon scale + read replica for feed/explore, CDN in front of media, TURN server, off-site backups, error tracking | ~$300–1,000/mo |
| Millions | 1M+ / tens of thousands | Autoscaled app fleet, Postgres primary + replicas + PgBouncer, Redis cluster, ranking worker with precomputed pools, S3+CDN media with multi-rendition transcode, dedicated search (Meilisearch/Typesense), SFU for group calls, WAF/edge rate limiting | $2,000+/mo, media bandwidth dominates |

Registration itself is never the bottleneck — a million rows is
trivial for Postgres. The bills and bottlenecks at that scale are
concurrent realtime connections, feed ranking CPU, and video
bandwidth. Each tier above is configuration + paid plans; no rewrite.
