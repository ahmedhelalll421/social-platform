ALTER TABLE "messages" ADD COLUMN "shared_post_id" INTEGER;
CREATE INDEX "messages_shared_post_id_idx" ON "messages"("shared_post_id");
ALTER TABLE "messages" ADD CONSTRAINT "messages_shared_post_id_fkey" FOREIGN KEY ("shared_post_id") REFERENCES "posts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
