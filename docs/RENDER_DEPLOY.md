# Deploying to Render (free tier, no credit card)

Prepared 5 Dec 2026. Everything in the repo is ready; deployment is a
one-step Blueprint launch once the accounts below exist. **No account
has been created and nothing has been deployed yet.**

### Neon project linked and verified

The owner created a Neon project and `neon init` linked this checkout
to organization `org-bold-term-94344423`, project
`small-credit-24370018` (name `social-platform`, region
`aws-eu-central-1` Frankfurt, PostgreSQL 18), branch `production`,
database `neondb`, role `neondb_owner`. Verified via the Neon API on
5 Dec 2026 with the owner's API key held in secure storage.

The **direct (unpooled)** connection string is stored locally as
`DATABASE_URL` in `.env.local` (mode 600, gitignored, never commit or
paste it into chat), with `sslmode=require&connection_limit=5`
appended for Prisma. Connectivity was proven read-only
(`SELECT 1` against `neondb` as `neondb_owner`). Migrations have not
been run against Neon yet; Render boot runs `prisma migrate deploy`,
which is why Render's `DATABASE_URL` must be this direct value, not a
pooled one. Note that `neon env pull` writes the **pooled** string as
`DATABASE_URL` and the direct one as `DATABASE_URL_UNPOOLED`; do not
overwrite `.env.local` with the pooled value for the Render deploy.

## Why this shape (verified free-tier limits, Dec 2026)

Render free alone cannot hold this app's state:

| Piece | Render free reality | What we use instead |
| --- | --- | --- |
| Web service | 0.1 CPU / **512 MB RAM**, sleeps after 15 min idle (~1 min wake), **750 instance-hours/mo** shared, 5 GB bandwidth/mo, 500 build-min/mo, no card | ✅ Render free web service (Docker, `Dockerfile.render`) — one service serves API + Socket.IO + the built SPA |
| Postgres | 1 GB but **expires 30 days after creation**, deleted after a 14-day grace period, no backups | ❌ Not used. **Neon free Postgres**: 1 GB, permanent, no card, no inactivity deletion, auto-wakes in ~hundreds of ms, 100 CU-hours/mo |
| File uploads | **Ephemeral filesystem**, no persistent disk on free | ❌ Not used. **Cloudinary free**: 25 credits/mo shared pool (1 credit = 1 GB storage OR 1 GB bandwidth OR 1,000 transforms), no card, CDN delivery + video renditions |
| Redis (Key Value) | 25 MB, **no persistence** — unsafe for BullMQ queues | ⚠️ Skipped. Built-in fallbacks run instead (in-memory rate limits, inline jobs, interval story janitor). Set `REDIS_URL` later to re-enable queue/cache with no code change |

Sources: render.com/docs/free, render.com/docs/compute-plans,
neon.com/pricing, cloudinary.com/documentation/billing_and_plans
(checked 5 Dec 2026).

Consequences to know up front:

- **Sleep**: after 15 min with no visitors the service spins down;
  the next visit takes up to ~1 minute to wake. This is expected on
  free. Do **not** add a keep-alive pinger: it would burn the 750
  instance-hours *and* keep Neon awake, exhausting its 100 CU-hours
  (~400 active hours at minimum compute) and suspending the database
  until month-end. Intermittent traffic fits both budgets; true
  24/7 traffic does not — that is the point to upgrade, not before.
- **Bandwidth**: 5 GB/mo from Render. Media does not count (served
  from Cloudinary's CDN); the SPA bundle is ~90 KB brotli and
  immutable-cached, API JSON is compressed. Fine for a small user base.
- **Media budget**: Cloudinary's 25 credits are one shared pool —
  e.g. 5 GB stored + 15 GB delivered + 5k transforms. Video views
  burn bandwidth credits fastest. Stories auto-delete from Cloudinary
  on expiry to reclaim storage. Image cap 10 MB, video cap 100 MB on
  free (our upload limits are already 10/50 MB).
- **Media privacy**: Cloudinary URLs are public-but-unguessable
  (UUID public IDs), same as today's `/uploads/<uuid>` URLs. Anyone
  who obtains a message-attachment URL can fetch it. Signed/authenticated
  delivery is a later hardening step, not in this deploy.
- **Fresh start**: this deploys a **new empty database**. Local demo
  accounts/posts/uploads do not migrate. The owner account is created
  on first boot via `BOOTSTRAP_ADMIN_*` (below).
- **Backups**: Neon free restore history is ~6 hours. Take a periodic
  `pg_dump` against the direct connection string and keep it somewhere
  safe; there is no other backup.

## What is already prepared in this repo

- `Dockerfile.render` — multi-stage: builds the client, installs server
  deps **including the Prisma CLI** (boot runs `prisma migrate deploy`),
  runtime image with ffmpeg, heap capped for 512 MB, non-root.
- `render.yaml` — Blueprint: one free Docker web service,
  `healthCheckPath: /api/health`, generated JWT/session secrets,
  `sync: false` slots for the values only the owner can provide.
- `server/src/middleware/serveClient.js` — Express serves `client/dist`
  (brotli/gzip cached, SPA fallback) so one service is enough.
- `server/src/services/storage.js` + `persistUploads` middleware —
  uploads go to Cloudinary when its env vars are set (streamed, signed,
  no SDK), local disk otherwise. Video renditions/posters are derived
  Cloudinary URLs, so the 512 MB instance never runs x264 in cloud mode.
  Local ffmpeg is serialized + size/preset/thread-capped as a fallback.
- `server/src/db/bootstrap.js` — first-boot super_admin from
  `BOOTSTRAP_ADMIN_*` on an empty DB (demo seed only if explicitly
  enabled; demo passwords are public in this repo — leave it off).
- Production guard: the server refuses to boot in production without a
  real `JWT_ACCESS_SECRET`; tunnel CORS origins are dev-only now.
- The repo is a local Git repo with an initial commit, `.gitignore`
  excluding `.env` files, uploads, logs and tunnel tooling (verified:
  no secrets staged). It has **no remote yet**.

Local verification done: single-service mode run on a spare port
(SPA 200, bundle 92 KB brotli, `/api/health` 200, login + feed 200,
SPA-route fallback 200, API 404 stays 404), server tests 61/61.
**Not** verified: the Docker image build itself (no Docker daemon in
the dev VM) — first Render build is the real test; build logs will
show any issue and nothing is live until it passes.

## Owner steps (accounts — all free, no card anywhere)

Create these four accounts yourself (identity/accounts can't be created
for you). Use the same email everywhere for sanity, and pick the
**Frankfurt** region wherever asked (closest to Egypt; Render and Neon
must match regions to keep DB latency low).

1. **GitHub** — github.com. Needed because Render deploys from a Git
   repo. Create a **private** repository (e.g. `social-platform`),
   empty (no README). Then either:
   - give the repo URL so the code can be pushed to it, or
   - push it yourself from a clone.
2. **Render** — render.com, sign up with GitHub (easiest: it connects
   the repo in the same step). No card. Then **either**:
   - Dashboard → **New → Blueprint** → pick the repo → Render reads
     `render.yaml` and prompts for the `sync: false` values below; or
   - create an **API key** (Account Settings → API Keys) and hand it
     over through the secure entry flow so services can be created
     programmatically. (Blueprint creation itself is a Dashboard flow;
     the API can create the service directly instead.)
3. **Neon** — neon.com, sign up (GitHub/Google/email, no card).
   Create a project in **AWS EU Central (Frankfurt)**. Copy the
   **direct** (non-pooled, no `-pooler` in the hostname) connection
   string. Append `?sslmode=require&connection_limit=5`.
   That is `DATABASE_URL`. (Direct, not pooled: Prisma Migrate's
   advisory lock breaks under PgBouncer transaction mode, and a single
   small instance does not need pooling.)
4. **Cloudinary** — cloudinary.com, free plan (no card). From the
   dashboard copy **Cloud name**, **API Key**, **API Secret**.

Values to provide at Blueprint creation (or via secure entry — never
paste secrets into plain chat):

| Env var | Value |
| --- | --- |
| `DATABASE_URL` | Neon direct connection string (above) |
| `CLOUDINARY_CLOUD_NAME` / `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET` | From Cloudinary dashboard |
| `BOOTSTRAP_ADMIN_EMAIL` | Owner's email (becomes the admin login) |
| `BOOTSTRAP_ADMIN_PASSWORD` | A strong password only the owner knows |
| `BOOTSTRAP_ADMIN_USERNAME` | e.g. `admin` |
| `CLIENT_ORIGIN` | Leave empty for first deploy; set to `https://<service>.onrender.com` after |
| `VAPID_*`, `SMTP_*` | Optional; leave empty (push/email off until configured) |

JWT/session secrets are generated by Render (`generateValue: true`).

## First deploy — what happens

1. Render builds `Dockerfile.render` (client build + server deps).
   First build takes a few minutes; 500 free build-minutes/mo is ample.
2. Service starts, `prisma migrate deploy` creates all tables in Neon,
   bootstrap creates the super_admin, `/api/health` goes green.
3. URL shape: **`https://social-platform.onrender.com`** (name may get
   a suffix if taken — the dashboard shows the real one). HTTPS is
   automatic. A custom domain can be attached free later.
4. After it is live: set `CLIENT_ORIGIN` to the real URL, and
   **delete `BOOTSTRAP_ADMIN_*`** from the dashboard env (the account
   already exists; the password should not sit in env forever).
5. Verify: open the URL (first hit may take ~1 min if asleep), log in
   as the bootstrap admin, register a normal user, post a photo and a
   short video, confirm media URLs are `res.cloudinary.com` and the
   video gets a thumbnail/rendition.

## Updates after launch

- Push to the GitHub repo's main branch → Render auto-deploys
  (`autoDeploy: true`). Migrations run at boot. Media and DB are
  external, so redeploys lose nothing.
- Rollback: Render dashboard → Deploys → roll back to a previous build.
- Watch the budgets monthly: Render bandwidth/instance-hours
  (dashboard), Neon CU-hours + storage, Cloudinary credits. Hitting a
  cap suspends service until month-end — data is not deleted (except
  Cloudinary soft-limit warnings to upgrade).
- When traffic outgrows free: the first paid step is whichever budget
  breaks first (Render instance for no-sleep/more RAM, Neon compute,
  Cloudinary credits) — each upgrades independently, no re-architecture.
