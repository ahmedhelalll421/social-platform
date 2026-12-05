-- One reaction per user per target (bug: the old unique key included `type`,
-- so one user could hold love AND haha on the same post and the count grew
-- as if a second person reacted). Dedupe first, keeping the newest row.
DELETE FROM "reactions" a USING "reactions" b
WHERE a."id" < b."id"
  AND a."user_id" = b."user_id"
  AND a."post_id" IS NOT DISTINCT FROM b."post_id"
  AND a."comment_id" IS NOT DISTINCT FROM b."comment_id"
  AND a."message_id" IS NOT DISTINCT FROM b."message_id";

-- DropIndex
DROP INDEX "reactions_user_id_comment_id_type_key";

-- DropIndex
DROP INDEX "reactions_user_id_message_id_type_key";

-- DropIndex
DROP INDEX "reactions_user_id_post_id_type_key";

-- CreateIndex
CREATE UNIQUE INDEX "reactions_user_id_post_id_key" ON "reactions"("user_id", "post_id");

-- CreateIndex
CREATE UNIQUE INDEX "reactions_user_id_comment_id_key" ON "reactions"("user_id", "comment_id");

-- CreateIndex
CREATE UNIQUE INDEX "reactions_user_id_message_id_key" ON "reactions"("user_id", "message_id");
