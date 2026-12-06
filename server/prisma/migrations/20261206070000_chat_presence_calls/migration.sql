-- Messenger-level chat: presence privacy, call-log system messages,
-- answered-at for call duration.
ALTER TABLE "user_settings" ADD COLUMN "show_online_status" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "messages" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'text';
ALTER TABLE "messages" ADD COLUMN "call_id" INTEGER;
ALTER TABLE "calls" ADD COLUMN "answered_at" TIMESTAMP(3);
