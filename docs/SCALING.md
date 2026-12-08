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
