-- Group posts become real posts: a group post is now a Post with group_id,
-- so it gets the full treatment for free — reactions (incl. emoji),
-- comments, shares/reposts, saves, view counts, hashtags and mentions.
-- The old group_posts rows are moved into posts (with their media_url as a
-- Media row), then the table is dropped. is_pinned powers "pin to top";
-- is_announcement keeps the announcements feature.
ALTER TABLE "posts" ADD COLUMN "group_id" INTEGER;
ALTER TABLE "posts" ADD COLUMN "is_pinned" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "posts" ADD COLUMN "is_announcement" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "posts" ADD CONSTRAINT "posts_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "posts_group_id_created_at_idx" ON "posts"("group_id", "created_at");

-- Move existing group posts (matched back on group+author+timestamp, which
-- is unique in practice) into posts, preserving created_at.
WITH inserted AS (
  INSERT INTO "posts" ("user_id", "caption", "media_type", "visibility", "view_count", "group_id", "is_announcement", "created_at", "updated_at")
  SELECT "user_id", "caption", CASE WHEN "media_url" IS NULL THEN 'text' ELSE 'image' END, 'public', 0, "group_id", "is_announcement", "created_at", "updated_at"
  FROM "group_posts"
  RETURNING "id", "group_id", "user_id", "created_at"
)
INSERT INTO "media" ("post_id", "user_id", "kind", "url", "status", "created_at", "updated_at")
SELECT i."id", gp."user_id", 'image', gp."media_url", 'ready', gp."created_at", gp."updated_at"
FROM "group_posts" gp
JOIN inserted i ON i."group_id" = gp."group_id" AND i."user_id" = gp."user_id" AND i."created_at" = gp."created_at"
WHERE gp."media_url" IS NOT NULL;

DROP TABLE "group_posts";
