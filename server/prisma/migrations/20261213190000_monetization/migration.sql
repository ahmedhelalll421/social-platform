-- Creator monetization: coins/gifts, view rewards, paid subscriptions,
-- manual payouts. Additive only, plus widening the post visibility check
-- to allow 'subscribers' (subscriber-only posts).
-- Money: coins Int; EGP amounts are piasters Int (100 = 1 EGP).

CREATE TABLE "wallets" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "coins" INTEGER NOT NULL DEFAULT 0,
    "earnings_piastres" INTEGER NOT NULL DEFAULT 0,
    "held_piastres" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "wallets_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "wallets_non_negative_check" CHECK ("coins" >= 0 AND "earnings_piastres" >= 0 AND "held_piastres" >= 0)
);
CREATE UNIQUE INDEX "wallets_user_id_key" ON "wallets"("user_id");

CREATE TABLE "ledger_entries" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "coins_delta" INTEGER NOT NULL DEFAULT 0,
    "earnings_delta_piastres" INTEGER NOT NULL DEFAULT 0,
    "held_delta_piastres" INTEGER NOT NULL DEFAULT 0,
    "coins_after" INTEGER NOT NULL,
    "earnings_after" INTEGER NOT NULL,
    "held_after" INTEGER NOT NULL DEFAULT 0,
    "ref_type" TEXT,
    "ref_id" INTEGER,
    "idempotency_key" TEXT,
    "meta" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ledger_entries_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ledger_entries_idempotency_key_key" ON "ledger_entries"("idempotency_key");
CREATE INDEX "ledger_entries_user_id_created_at_idx" ON "ledger_entries"("user_id", "created_at");
CREATE INDEX "ledger_entries_kind_created_at_idx" ON "ledger_entries"("kind", "created_at");
CREATE INDEX "ledger_entries_ref_type_ref_id_idx" ON "ledger_entries"("ref_type", "ref_id");

CREATE TABLE "coin_packages" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "coins" INTEGER NOT NULL,
    "price_piastres" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "coin_packages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "coin_packages_positive_check" CHECK ("coins" > 0 AND "price_piastres" > 0)
);
CREATE INDEX "coin_packages_active_sort_idx" ON "coin_packages"("active", "sort");

CREATE TABLE "coin_topups" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "package_id" INTEGER,
    "coins" INTEGER NOT NULL,
    "price_piastres" INTEGER NOT NULL,
    "txn_ref" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "idempotency_key" TEXT,
    "reviewed_by" INTEGER,
    "reviewed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "coin_topups_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "coin_topups_status_check" CHECK ("status" IN ('pending', 'approved', 'rejected')),
    CONSTRAINT "coin_topups_positive_check" CHECK ("coins" > 0 AND "price_piastres" > 0)
);
CREATE UNIQUE INDEX "coin_topups_idempotency_key_key" ON "coin_topups"("idempotency_key");
CREATE INDEX "coin_topups_status_created_at_idx" ON "coin_topups"("status", "created_at");
CREATE INDEX "coin_topups_user_id_created_at_idx" ON "coin_topups"("user_id", "created_at");

CREATE TABLE "gift_catalog" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "emoji" TEXT NOT NULL,
    "coins" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "gift_catalog_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "gift_catalog_positive_check" CHECK ("coins" > 0)
);
CREATE INDEX "gift_catalog_active_sort_idx" ON "gift_catalog"("active", "sort");

CREATE TABLE "gift_sends" (
    "id" SERIAL NOT NULL,
    "sender_id" INTEGER NOT NULL,
    "creator_id" INTEGER NOT NULL,
    "gift_id" INTEGER,
    "gift_name" TEXT,
    "gift_emoji" TEXT,
    "post_id" INTEGER,
    "coins" INTEGER NOT NULL,
    "creator_earnings_piastres" INTEGER NOT NULL,
    "platform_cut_piastres" INTEGER NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "gift_sends_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "gift_sends_no_self_check" CHECK ("sender_id" <> "creator_id"),
    CONSTRAINT "gift_sends_positive_check" CHECK ("coins" > 0 AND "creator_earnings_piastres" >= 0 AND "platform_cut_piastres" >= 0)
);
CREATE UNIQUE INDEX "gift_sends_idempotency_key_key" ON "gift_sends"("idempotency_key");
CREATE INDEX "gift_sends_creator_id_created_at_idx" ON "gift_sends"("creator_id", "created_at");
CREATE INDEX "gift_sends_sender_id_created_at_idx" ON "gift_sends"("sender_id", "created_at");
CREATE INDEX "gift_sends_post_id_idx" ON "gift_sends"("post_id");

CREATE TABLE "creator_programs" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "qualified_views" INTEGER NOT NULL DEFAULT 0,
    "total_earned_piastres" INTEGER NOT NULL DEFAULT 0,
    "pending_micro_piastres" INTEGER NOT NULL DEFAULT 0,
    "enrolled_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "creator_programs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "creator_programs_status_check" CHECK ("status" IN ('active', 'suspended')),
    CONSTRAINT "creator_programs_non_negative_check" CHECK ("qualified_views" >= 0 AND "total_earned_piastres" >= 0 AND "pending_micro_piastres" >= 0)
);
CREATE UNIQUE INDEX "creator_programs_user_id_key" ON "creator_programs"("user_id");
CREATE INDEX "creator_programs_status_idx" ON "creator_programs"("status");

CREATE TABLE "qualified_views" (
    "id" SERIAL NOT NULL,
    "viewer_id" INTEGER NOT NULL,
    "creator_id" INTEGER NOT NULL,
    "post_id" INTEGER NOT NULL,
    "day" TEXT NOT NULL,
    "watch_seconds" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "reward_micro_piastres" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "qualified_views_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "qualified_views_no_self_check" CHECK ("viewer_id" <> "creator_id")
);
CREATE UNIQUE INDEX "qualified_views_viewer_id_post_id_day_key" ON "qualified_views"("viewer_id", "post_id", "day");
CREATE INDEX "qualified_views_creator_id_day_idx" ON "qualified_views"("creator_id", "day");
CREATE INDEX "qualified_views_creator_id_created_at_idx" ON "qualified_views"("creator_id", "created_at");

CREATE TABLE "creator_tiers" (
    "id" SERIAL NOT NULL,
    "creator_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "price_piastres" INTEGER NOT NULL,
    "perks" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "creator_tiers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "creator_tiers_positive_check" CHECK ("price_piastres" > 0)
);
CREATE INDEX "creator_tiers_creator_id_active_idx" ON "creator_tiers"("creator_id", "active");

CREATE TABLE "creator_subscriptions" (
    "id" SERIAL NOT NULL,
    "subscriber_id" INTEGER NOT NULL,
    "creator_id" INTEGER NOT NULL,
    "tier_id" INTEGER,
    "tier_name" TEXT,
    "price_piastres" INTEGER NOT NULL,
    "creator_earnings_piastres" INTEGER NOT NULL,
    "platform_cut_piastres" INTEGER NOT NULL,
    "txn_ref" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "starts_at" TIMESTAMPTZ,
    "expires_at" TIMESTAMPTZ,
    "reviewed_by" INTEGER,
    "reviewed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "creator_subscriptions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "creator_subscriptions_status_check" CHECK ("status" IN ('pending', 'active', 'expired', 'cancelled', 'rejected')),
    CONSTRAINT "creator_subscriptions_no_self_check" CHECK ("subscriber_id" <> "creator_id"),
    CONSTRAINT "creator_subscriptions_positive_check" CHECK ("price_piastres" > 0 AND "creator_earnings_piastres" >= 0 AND "platform_cut_piastres" >= 0)
);
CREATE INDEX "creator_subscriptions_subscriber_id_status_idx" ON "creator_subscriptions"("subscriber_id", "status");
CREATE INDEX "creator_subscriptions_creator_id_status_idx" ON "creator_subscriptions"("creator_id", "status");
CREATE INDEX "creator_subscriptions_status_expires_at_idx" ON "creator_subscriptions"("status", "expires_at");
CREATE INDEX "creator_subscriptions_status_created_at_idx" ON "creator_subscriptions"("status", "created_at");

CREATE TABLE "payouts" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "amount_piastres" INTEGER NOT NULL,
    "method" TEXT NOT NULL,
    "account_number" TEXT NOT NULL,
    "account_name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reviewed_by" INTEGER,
    "reviewed_at" TIMESTAMPTZ,
    "note" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "payouts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payouts_status_check" CHECK ("status" IN ('pending', 'approved', 'paid', 'rejected')),
    CONSTRAINT "payouts_method_check" CHECK ("method" IN ('vodafone_cash', 'instapay')),
    CONSTRAINT "payouts_positive_check" CHECK ("amount_piastres" > 0)
);
CREATE INDEX "payouts_status_created_at_idx" ON "payouts"("status", "created_at");
CREATE INDEX "payouts_user_id_created_at_idx" ON "payouts"("user_id", "created_at");

ALTER TABLE "wallets" ADD CONSTRAINT "wallets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "coin_topups" ADD CONSTRAINT "coin_topups_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "coin_topups" ADD CONSTRAINT "coin_topups_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "coin_packages"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "coin_topups" ADD CONSTRAINT "coin_topups_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "gift_sends" ADD CONSTRAINT "gift_sends_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "gift_sends" ADD CONSTRAINT "gift_sends_creator_id_fkey" FOREIGN KEY ("creator_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "gift_sends" ADD CONSTRAINT "gift_sends_gift_id_fkey" FOREIGN KEY ("gift_id") REFERENCES "gift_catalog"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "gift_sends" ADD CONSTRAINT "gift_sends_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "posts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "creator_programs" ADD CONSTRAINT "creator_programs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "qualified_views" ADD CONSTRAINT "qualified_views_viewer_id_fkey" FOREIGN KEY ("viewer_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "qualified_views" ADD CONSTRAINT "qualified_views_creator_id_fkey" FOREIGN KEY ("creator_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "qualified_views" ADD CONSTRAINT "qualified_views_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "creator_tiers" ADD CONSTRAINT "creator_tiers_creator_id_fkey" FOREIGN KEY ("creator_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "creator_subscriptions" ADD CONSTRAINT "creator_subscriptions_subscriber_id_fkey" FOREIGN KEY ("subscriber_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "creator_subscriptions" ADD CONSTRAINT "creator_subscriptions_creator_id_fkey" FOREIGN KEY ("creator_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "creator_subscriptions" ADD CONSTRAINT "creator_subscriptions_tier_id_fkey" FOREIGN KEY ("tier_id") REFERENCES "creator_tiers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "creator_subscriptions" ADD CONSTRAINT "creator_subscriptions_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Subscriber-only posts.
ALTER TABLE "posts" DROP CONSTRAINT IF EXISTS "posts_visibility_check";
ALTER TABLE "posts" ADD CONSTRAINT "posts_visibility_check" CHECK ("visibility" IN ('public', 'followers', 'private', 'subscribers'));
