ALTER TABLE "user_settings" ADD COLUMN "personalized_ads" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "user_settings" ADD COLUMN "interests_reset_at" TIMESTAMP(3);

ALTER TABLE "sounds" ALTER COLUMN "creator_id" DROP NOT NULL;
ALTER TABLE "sounds" ADD COLUMN "category" TEXT NOT NULL DEFAULT 'original';
ALTER TABLE "sounds" ADD COLUMN "mood" TEXT;
ALTER TABLE "sounds" ADD COLUMN "tags" TEXT;
ALTER TABLE "sounds" ADD COLUMN "source_type" TEXT NOT NULL DEFAULT 'original';
ALTER TABLE "sounds" ADD COLUMN "license" TEXT;
ALTER TABLE "sounds" ADD COLUMN "attribution" TEXT;
CREATE INDEX "sounds_category_mood_idx" ON "sounds"("category", "mood");

CREATE TABLE "sound_favorites" (
  "id" SERIAL NOT NULL,
  "user_id" INTEGER NOT NULL,
  "sound_id" INTEGER NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "sound_favorites_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "sound_favorites_user_id_sound_id_key" ON "sound_favorites"("user_id", "sound_id");
CREATE INDEX "sound_favorites_sound_id_created_at_idx" ON "sound_favorites"("sound_id", "created_at");
ALTER TABLE "sound_favorites" ADD CONSTRAINT "sound_favorites_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sound_favorites" ADD CONSTRAINT "sound_favorites_sound_id_fkey" FOREIGN KEY ("sound_id") REFERENCES "sounds"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "reel_watch_events" (
  "id" SERIAL NOT NULL,
  "user_id" INTEGER NOT NULL,
  "post_id" INTEGER NOT NULL,
  "session_id" TEXT NOT NULL,
  "watch_seconds" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "duration_seconds" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "completion_rate" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "replay_count" INTEGER NOT NULL DEFAULT 0,
  "skipped" BOOLEAN NOT NULL DEFAULT false,
  "completed" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "reel_watch_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "reel_watch_events_user_id_created_at_idx" ON "reel_watch_events"("user_id", "created_at");
CREATE INDEX "reel_watch_events_post_id_created_at_idx" ON "reel_watch_events"("post_id", "created_at");
CREATE INDEX "reel_watch_events_session_id_user_id_idx" ON "reel_watch_events"("session_id", "user_id");
ALTER TABLE "reel_watch_events" ADD CONSTRAINT "reel_watch_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "reel_watch_events" ADD CONSTRAINT "reel_watch_events_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "search_events" (
  "id" SERIAL NOT NULL,
  "user_id" INTEGER NOT NULL,
  "query" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "search_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "search_events_user_id_created_at_idx" ON "search_events"("user_id", "created_at");
ALTER TABLE "search_events" ADD CONSTRAINT "search_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Generated in-app royalty-free loops. No commercial catalog, no external
-- audio files: the client synthesizes these patterns with WebAudio.
INSERT INTO "sounds" ("creator_id","title","audio_url","duration","category","mood","tags","source_type","license","attribution","created_at","updated_at") VALUES
(NULL,'Neon Pop Beat · إيقاع بوب','generated://neon-pop',15,'music','energetic','pop,beat,dance,بوب,رقص','generated','Generated in-app royalty-free loop','Social generated loop',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
(NULL,'Workout Drive · طاقة التمرين','generated://workout-drive',15,'fitness','energetic','workout,gym,edm,تمرين,جيم','generated','Generated in-app royalty-free loop','Social generated loop',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
(NULL,'Chill Keys · مفاتيح هادية','generated://chill-keys',16,'music','calm','chill,piano,lofi,هادي','generated','Generated in-app royalty-free loop','Social generated loop',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
(NULL,'Comedy Bounce · نطّة كوميدية','generated://comedy-bounce',12,'comedy','funny','comedy,funny,كوميديا,ضحك','generated','Generated in-app royalty-free loop','Social generated loop',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
(NULL,'Cinematic Pulse · نبض سينمائي','generated://cinematic-pulse',18,'cinematic','dramatic','cinematic,drama,سينمائي,دراما','generated','Generated in-app royalty-free loop','Social generated loop',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
(NULL,'Oriental Groove · إيقاع شرقي','generated://oriental-groove',16,'music','groovy','oriental,arabic,شرقي,عربي','generated','Generated in-app royalty-free loop','Social generated loop',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
(NULL,'Focus Flow · تركيز ودراسة','generated://focus-flow',20,'education','focus','study,focus,education,دراسة,تركيز','generated','Generated in-app royalty-free loop','Social generated loop',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
(NULL,'Happy Ukulele Synth · بهجة خفيفة','generated://happy-synth',14,'music','happy','happy,cute,بهجة,لطيف','generated','Generated in-app royalty-free loop','Social generated loop',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;
