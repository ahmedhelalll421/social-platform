-- Facebook-style login approvals: trusted devices + pending login requests.
-- Existing accounts keep working: login_approval_enabled defaults true, and
-- the app grandfathers a device whose user-agent matches an already-active
-- session (pre-feature devices) instead of blocking the owner.
ALTER TABLE "user_settings" ADD COLUMN "login_approval_enabled" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "login_attempts" ADD COLUMN "device_info" TEXT;
ALTER TABLE "login_attempts" ADD COLUMN "location" TEXT;
ALTER TABLE "login_attempts" ADD COLUMN "outcome" TEXT;

CREATE TABLE "trusted_devices" (
  "id" SERIAL NOT NULL,
  "user_id" INTEGER NOT NULL,
  "device_token_hash" TEXT NOT NULL,
  "label" TEXT,
  "user_agent" TEXT,
  "ip" TEXT,
  "location" TEXT,
  "revoked" BOOLEAN NOT NULL DEFAULT false,
  "last_used_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "trusted_devices_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "trusted_devices_device_token_hash_key" ON "trusted_devices"("device_token_hash");
CREATE INDEX "trusted_devices_user_id_revoked_idx" ON "trusted_devices"("user_id", "revoked");
ALTER TABLE "trusted_devices" ADD CONSTRAINT "trusted_devices_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "login_approvals" (
  "id" SERIAL NOT NULL,
  "user_id" INTEGER NOT NULL,
  "token_hash" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "device_label" TEXT,
  "user_agent" TEXT,
  "ip" TEXT,
  "location" TEXT,
  "email_code_hash" TEXT,
  "email_attempts" INTEGER NOT NULL DEFAULT 0,
  "decided_via" TEXT,
  "decided_at" TIMESTAMP(3),
  "expires_at" TIMESTAMP(3) NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "login_approvals_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "login_approvals_token_hash_key" ON "login_approvals"("token_hash");
CREATE INDEX "login_approvals_user_id_status_idx" ON "login_approvals"("user_id", "status");
ALTER TABLE "login_approvals" ADD CONSTRAINT "login_approvals_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "sessions" ADD COLUMN "trusted_device_id" INTEGER;
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_trusted_device_id_fkey" FOREIGN KEY ("trusted_device_id") REFERENCES "trusted_devices"("id") ON DELETE SET NULL ON UPDATE CASCADE;
