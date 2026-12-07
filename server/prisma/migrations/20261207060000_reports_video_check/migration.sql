-- Allow reporting videos/reels: the original CHECK constraint predates the
-- 'video' target type and rejected every reel report with a 500.
ALTER TABLE "reports" DROP CONSTRAINT IF EXISTS "reports_target_type_check";
ALTER TABLE "reports" ADD CONSTRAINT "reports_target_type_check"
  CHECK (target_type IN ('user','post','video','comment','story','group','message'));
