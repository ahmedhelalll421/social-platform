-- Mandatory email verification by 6-digit code.
ALTER TABLE "email_verifications" ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0;
-- Grandfather every account that exists at migration time as verified,
-- so nobody (especially the owner) is locked out by the new rule.
-- Only registrations after this migration start unverified.
UPDATE "users" SET "email_verified" = true WHERE "email_verified" = false;
