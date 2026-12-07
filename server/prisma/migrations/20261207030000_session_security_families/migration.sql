-- Session security hardening: refresh-token families + reuse detection.
-- family_id groups every rotation successor from one login/device.
-- replaced_by_id/revoked_reason distinguish normal rotation from logout,
-- password reset, admin action, etc. last_used_at powers the sessions UI.
ALTER TABLE "sessions" ADD COLUMN "family_id" TEXT;
ALTER TABLE "sessions" ADD COLUMN "replaced_by_id" INTEGER;
ALTER TABLE "sessions" ADD COLUMN "revoked_reason" TEXT;
ALTER TABLE "sessions" ADD COLUMN "last_used_at" TIMESTAMP(3);

CREATE UNIQUE INDEX "sessions_replaced_by_id_key" ON "sessions"("replaced_by_id");
CREATE INDEX "sessions_family_id_idx" ON "sessions"("family_id");
CREATE INDEX "sessions_user_id_revoked_expires_at_idx" ON "sessions"("user_id", "revoked", "expires_at");
