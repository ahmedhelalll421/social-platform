-- Free 7-day verification trial ("أسبوع مجاني"), once per account.
-- is_verified stays the displayed badge; verified_permanent records the
-- paid/admin-granted badge so trial expiry only removes trial badges.
ALTER TABLE "users" ADD COLUMN "verified_permanent" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "users" ADD COLUMN "verification_trial_started_at" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN "verification_trial_ends_at" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN "verification_trial_reminder_sent_at" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN "verification_trial_expired_notified_at" TIMESTAMP(3);
UPDATE "users" SET "verified_permanent" = true WHERE "is_verified" = true;
CREATE INDEX "users_verification_trial_ends_at_idx" ON "users" ("verification_trial_ends_at");
