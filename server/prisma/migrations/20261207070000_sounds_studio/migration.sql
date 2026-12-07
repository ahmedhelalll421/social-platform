-- TikTok-style reusable sounds + reels studio edit metadata.
CREATE TABLE "sounds" (
    "id" SERIAL NOT NULL,
    "creator_id" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "audio_url" TEXT NOT NULL,
    "cover_url" TEXT,
    "duration" DOUBLE PRECISION,
    "source_post_id" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sounds_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "sounds_source_post_id_key" ON "sounds"("source_post_id");
CREATE INDEX "sounds_creator_id_created_at_idx" ON "sounds"("creator_id", "created_at");
ALTER TABLE "sounds" ADD CONSTRAINT "sounds_creator_id_fkey"
  FOREIGN KEY ("creator_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "posts" ADD COLUMN "sound_id" INTEGER;
ALTER TABLE "posts" ADD COLUMN "allow_comments" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "posts" ADD COLUMN "allow_duet" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "posts" ADD COLUMN "edit_meta" TEXT;
CREATE INDEX "posts_sound_id_created_at_idx" ON "posts"("sound_id", "created_at");
ALTER TABLE "posts" ADD CONSTRAINT "posts_sound_id_fkey"
  FOREIGN KEY ("sound_id") REFERENCES "sounds"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "sounds" ADD CONSTRAINT "sounds_source_post_id_fkey"
  FOREIGN KEY ("source_post_id") REFERENCES "posts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill: every existing published video post gets its original sound
-- (first video media row), so old reels have a sound identity too.
INSERT INTO "sounds" ("creator_id", "title", "audio_url", "cover_url", "duration", "source_post_id")
SELECT p."user_id",
       'Original sound · الصوت الأصلي — @' || u."username",
       m."url", m."thumbnail_url", m."duration", p."id"
FROM "posts" p
JOIN "users" u ON u."id" = p."user_id"
JOIN LATERAL (
  SELECT * FROM "media" WHERE "post_id" = p."id" AND "kind" = 'video' ORDER BY "id" ASC LIMIT 1
) m ON true
WHERE p."media_type" = 'video' AND p."is_draft" = false
ON CONFLICT ("source_post_id") DO NOTHING;

UPDATE "posts" p SET "sound_id" = s."id"
FROM "sounds" s
WHERE s."source_post_id" = p."id" AND p."sound_id" IS NULL;
