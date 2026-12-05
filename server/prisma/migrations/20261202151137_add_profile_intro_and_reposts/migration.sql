-- Facebook-style profile Intro fields + real reposts (quote-able).
ALTER TABLE "users" ADD COLUMN "work" TEXT;
ALTER TABLE "users" ADD COLUMN "education" TEXT;
ALTER TABLE "users" ADD COLUMN "hometown" TEXT;
ALTER TABLE "users" ADD COLUMN "relationship" TEXT;

ALTER TABLE "posts" ADD COLUMN "repost_of_id" INTEGER;
ALTER TABLE "posts" ADD CONSTRAINT "posts_repost_of_id_fkey" FOREIGN KEY ("repost_of_id") REFERENCES "posts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "posts_repost_of_id_idx" ON "posts"("repost_of_id");
