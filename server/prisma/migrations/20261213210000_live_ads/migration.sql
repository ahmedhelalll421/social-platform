-- TikTok-style LIVE + Ads (13 Dec 2026). Additive only: new tables,
-- users.live_banned_until/live_ban_reason, gift_sends.live_id.
-- Money: piasters Int (100 = 1 EGP), coins Int. Enum-like status/type
-- columns are TEXT + CHECK (Prisma DSL cannot express them), matching
-- the monetization migration. Partial unique indexes enforce: one
-- live stream per host, one active participant row per (live, user),
-- one pending guest request per (live, user).

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "live_ban_reason" TEXT,
ADD COLUMN     "live_banned_until" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "gift_sends" ADD COLUMN     "live_id" INTEGER;

-- CreateTable
CREATE TABLE "live_streams" (
    "id" SERIAL NOT NULL,
    "host_id" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "cover_url" TEXT,
    "category" TEXT,
    "tags" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'live',
    "scheduled_at" TIMESTAMP(3),
    "started_at" TIMESTAMP(3),
    "ended_at" TIMESTAMP(3),
    "peak_viewers" INTEGER NOT NULL DEFAULT 0,
    "total_joins" INTEGER NOT NULL DEFAULT 0,
    "likes_count" INTEGER NOT NULL DEFAULT 0,
    "gifts_coins" INTEGER NOT NULL DEFAULT 0,
    "earnings_piastres" INTEGER NOT NULL DEFAULT 0,
    "followers_gained" INTEGER NOT NULL DEFAULT 0,
    "pinned_message" TEXT,
    "slow_mode_sec" INTEGER NOT NULL DEFAULT 0,
    "save_replay" BOOLEAN NOT NULL DEFAULT false,
    "replay_post_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "live_streams_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "live_participants" (
    "id" SERIAL NOT NULL,
    "live_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'viewer',
    "joined_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "left_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "live_participants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "live_chat_messages" (
    "id" SERIAL NOT NULL,
    "live_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "live_chat_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "live_moderations" (
    "id" SERIAL NOT NULL,
    "live_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3),
    "by_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "live_moderations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "live_guest_requests" (
    "id" SERIAL NOT NULL,
    "live_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "live_guest_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ad_campaigns" (
    "id" SERIAL NOT NULL,
    "advertiser_id" INTEGER NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'paid',
    "title" TEXT NOT NULL,
    "body" TEXT,
    "media_url" TEXT,
    "media_type" TEXT,
    "cta_label" TEXT,
    "cta_url" TEXT,
    "placement" TEXT NOT NULL DEFAULT 'both',
    "target_interests" JSONB NOT NULL DEFAULT '[]',
    "budget_piastres" INTEGER NOT NULL DEFAULT 0,
    "spent_piastres" INTEGER NOT NULL DEFAULT 0,
    "cpm_piastres" INTEGER NOT NULL DEFAULT 5000,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "starts_at" TIMESTAMP(3),
    "ends_at" TIMESTAMP(3),
    "live_id" INTEGER,
    "host_id" INTEGER,
    "payment_txn" TEXT,
    "reviewed_by" INTEGER,
    "reviewed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ad_campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ad_events" (
    "id" SERIAL NOT NULL,
    "campaign_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "placement" TEXT,
    "context_creator_id" INTEGER,
    "charged_piastres" INTEGER NOT NULL DEFAULT 0,
    "creator_earning_piastres" INTEGER NOT NULL DEFAULT 0,
    "day" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ad_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "live_streams_status_started_at_idx" ON "live_streams"("status", "started_at");

-- CreateIndex
CREATE INDEX "live_streams_host_id_created_at_idx" ON "live_streams"("host_id", "created_at");

-- CreateIndex
CREATE INDEX "live_streams_status_scheduled_at_idx" ON "live_streams"("status", "scheduled_at");

-- CreateIndex
CREATE INDEX "live_participants_live_id_left_at_idx" ON "live_participants"("live_id", "left_at");

-- CreateIndex
CREATE INDEX "live_participants_user_id_joined_at_idx" ON "live_participants"("user_id", "joined_at");

-- CreateIndex
CREATE INDEX "live_chat_messages_live_id_created_at_idx" ON "live_chat_messages"("live_id", "created_at");

-- CreateIndex
CREATE INDEX "live_chat_messages_live_id_user_id_created_at_idx" ON "live_chat_messages"("live_id", "user_id", "created_at");

-- CreateIndex
CREATE INDEX "live_moderations_live_id_user_id_type_idx" ON "live_moderations"("live_id", "user_id", "type");

-- CreateIndex
CREATE INDEX "live_moderations_user_id_expires_at_idx" ON "live_moderations"("user_id", "expires_at");

-- CreateIndex
CREATE INDEX "live_guest_requests_live_id_status_created_at_idx" ON "live_guest_requests"("live_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "live_guest_requests_user_id_created_at_idx" ON "live_guest_requests"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "ad_campaigns_status_placement_starts_at_idx" ON "ad_campaigns"("status", "placement", "starts_at");

-- CreateIndex
CREATE INDEX "ad_campaigns_advertiser_id_created_at_idx" ON "ad_campaigns"("advertiser_id", "created_at");

-- CreateIndex
CREATE INDEX "ad_campaigns_live_id_status_idx" ON "ad_campaigns"("live_id", "status");

-- CreateIndex
CREATE INDEX "ad_events_campaign_id_type_day_idx" ON "ad_events"("campaign_id", "type", "day");

-- CreateIndex
CREATE INDEX "ad_events_user_id_day_idx" ON "ad_events"("user_id", "day");

-- CreateIndex
CREATE UNIQUE INDEX "ad_events_campaign_id_user_id_type_day_key" ON "ad_events"("campaign_id", "user_id", "type", "day");

-- CreateIndex
CREATE INDEX "gift_sends_live_id_created_at_idx" ON "gift_sends"("live_id", "created_at");

-- AddForeignKey
ALTER TABLE "gift_sends" ADD CONSTRAINT "gift_sends_live_id_fkey" FOREIGN KEY ("live_id") REFERENCES "live_streams"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_streams" ADD CONSTRAINT "live_streams_host_id_fkey" FOREIGN KEY ("host_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_streams" ADD CONSTRAINT "live_streams_replay_post_id_fkey" FOREIGN KEY ("replay_post_id") REFERENCES "posts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_participants" ADD CONSTRAINT "live_participants_live_id_fkey" FOREIGN KEY ("live_id") REFERENCES "live_streams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_participants" ADD CONSTRAINT "live_participants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_chat_messages" ADD CONSTRAINT "live_chat_messages_live_id_fkey" FOREIGN KEY ("live_id") REFERENCES "live_streams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_chat_messages" ADD CONSTRAINT "live_chat_messages_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_moderations" ADD CONSTRAINT "live_moderations_live_id_fkey" FOREIGN KEY ("live_id") REFERENCES "live_streams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_moderations" ADD CONSTRAINT "live_moderations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_moderations" ADD CONSTRAINT "live_moderations_by_id_fkey" FOREIGN KEY ("by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_guest_requests" ADD CONSTRAINT "live_guest_requests_live_id_fkey" FOREIGN KEY ("live_id") REFERENCES "live_streams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_guest_requests" ADD CONSTRAINT "live_guest_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_campaigns" ADD CONSTRAINT "ad_campaigns_advertiser_id_fkey" FOREIGN KEY ("advertiser_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_campaigns" ADD CONSTRAINT "ad_campaigns_live_id_fkey" FOREIGN KEY ("live_id") REFERENCES "live_streams"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_campaigns" ADD CONSTRAINT "ad_campaigns_host_id_fkey" FOREIGN KEY ("host_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_events" ADD CONSTRAINT "ad_events_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "ad_campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_events" ADD CONSTRAINT "ad_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_events" ADD CONSTRAINT "ad_events_context_creator_id_fkey" FOREIGN KEY ("context_creator_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- CHECK constraints (enum-like columns + non-negative counters/money).
ALTER TABLE "live_streams" ADD CONSTRAINT "live_streams_status_check"
  CHECK ("status" IN ('scheduled', 'live', 'ended', 'forced'));
ALTER TABLE "live_streams" ADD CONSTRAINT "live_streams_non_negative_check"
  CHECK ("peak_viewers" >= 0 AND "total_joins" >= 0 AND "likes_count" >= 0
     AND "gifts_coins" >= 0 AND "earnings_piastres" >= 0 AND "slow_mode_sec" >= 0);
ALTER TABLE "live_participants" ADD CONSTRAINT "live_participants_role_check"
  CHECK ("role" IN ('viewer', 'guest'));
ALTER TABLE "live_moderations" ADD CONSTRAINT "live_moderations_type_check"
  CHECK ("type" IN ('mute', 'block', 'kick'));
ALTER TABLE "live_guest_requests" ADD CONSTRAINT "live_guest_requests_status_check"
  CHECK ("status" IN ('pending', 'accepted', 'rejected', 'ended'));
ALTER TABLE "ad_campaigns" ADD CONSTRAINT "ad_campaigns_type_check"
  CHECK ("type" IN ('house', 'paid', 'boost_live'));
ALTER TABLE "ad_campaigns" ADD CONSTRAINT "ad_campaigns_status_check"
  CHECK ("status" IN ('pending', 'active', 'paused', 'rejected', 'completed'));
ALTER TABLE "ad_campaigns" ADD CONSTRAINT "ad_campaigns_placement_check"
  CHECK ("placement" IN ('reels', 'home', 'both'));
ALTER TABLE "ad_campaigns" ADD CONSTRAINT "ad_campaigns_money_check"
  CHECK ("budget_piastres" >= 0 AND "spent_piastres" >= 0
     AND "spent_piastres" <= "budget_piastres" AND "cpm_piastres" >= 0);
ALTER TABLE "ad_events" ADD CONSTRAINT "ad_events_type_check"
  CHECK ("type" IN ('impression', 'click'));
ALTER TABLE "ad_events" ADD CONSTRAINT "ad_events_money_check"
  CHECK ("charged_piastres" >= 0 AND "creator_earning_piastres" >= 0
     AND "creator_earning_piastres" <= "charged_piastres");

-- Partial unique indexes (not expressible in the Prisma DSL).
CREATE UNIQUE INDEX "live_streams_one_live_per_host"
  ON "live_streams"("host_id") WHERE "status" = 'live';
CREATE UNIQUE INDEX "live_participants_one_active"
  ON "live_participants"("live_id", "user_id") WHERE "left_at" IS NULL;
CREATE UNIQUE INDEX "live_guest_requests_one_pending"
  ON "live_guest_requests"("live_id", "user_id") WHERE "status" = 'pending';
