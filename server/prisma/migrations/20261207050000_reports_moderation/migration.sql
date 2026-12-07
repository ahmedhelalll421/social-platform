ALTER TABLE "posts" ADD COLUMN "moderation_hidden" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "comments" ADD COLUMN "moderation_hidden" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "stories" ADD COLUMN "moderation_hidden" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "groups" ADD COLUMN "moderation_hidden" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "messages" ADD COLUMN "moderation_hidden" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "reports" ADD COLUMN "target_owner_id" INTEGER;
ALTER TABLE "reports" ADD COLUMN "category" TEXT NOT NULL DEFAULT 'other';
ALTER TABLE "reports" ADD COLUMN "details" TEXT;
ALTER TABLE "reports" ADD COLUMN "resolution" TEXT;
ALTER TABLE "reports" ADD COLUMN "auto_flagged" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "reports" ADD COLUMN "reviewed_by" INTEGER;
ALTER TABLE "reports" ADD COLUMN "reviewed_at" TIMESTAMP(3);
CREATE INDEX "reports_status_target_type_target_id_idx" ON "reports"("status", "target_type", "target_id");
CREATE INDEX "reports_reporter_id_status_idx" ON "reports"("reporter_id", "status");
-- One open report per reporter/target: drop later duplicates first.
DELETE FROM "reports" r USING "reports" keep
WHERE r."status" = 'open' AND keep."status" = 'open'
  AND r."reporter_id" = keep."reporter_id"
  AND r."target_type" = keep."target_type"
  AND r."target_id" = keep."target_id"
  AND r."id" > keep."id";
CREATE UNIQUE INDEX "reports_one_open_per_reporter_target"
  ON "reports"("reporter_id", "target_type", "target_id") WHERE "status" = 'open';
