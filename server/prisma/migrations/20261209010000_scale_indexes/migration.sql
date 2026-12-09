-- Scale indexes (9 Dec 2026): cursor pagination, explore, batched
-- serializers, substring search. IF NOT EXISTS keeps re-runs safe.
-- Notifications keyset pagination: WHERE user_id=? AND id<? ORDER BY id DESC
CREATE INDEX IF NOT EXISTS "notifications_user_id_id_idx" ON "notifications"("user_id", "id" DESC);
-- Explore: public, non-draft, non-hidden, newest first
CREATE INDEX IF NOT EXISTS "posts_explore_idx" ON "posts"("created_at" DESC, "id" DESC)
  WHERE "is_draft" = false AND "moderation_hidden" = false AND "visibility" = 'public';
-- Feed seen-posts + liked-media affinity windows
CREATE INDEX IF NOT EXISTS "post_views_user_id_created_at_idx" ON "post_views"("user_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "likes_user_id_created_at_idx" ON "likes"("user_id", "created_at" DESC);
-- Conversations list ordering + last-message DISTINCT ON lookup
CREATE INDEX IF NOT EXISTS "conversation_members_user_pinned_idx" ON "conversation_members"("user_id", "pinned" DESC);
CREATE INDEX IF NOT EXISTS "messages_conversation_id_id_idx" ON "messages"("conversation_id", "id" DESC) WHERE "deleted_at" IS NULL;
CREATE INDEX IF NOT EXISTS "message_reads_user_id_idx" ON "message_reads"("user_id");
-- Substring search (ILIKE '%q%') cannot use btree; trigram GIN can.
-- Guarded: if the extension is unavailable on the host, skip silently
-- instead of failing the boot migration.
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
  CREATE INDEX IF NOT EXISTS "users_username_trgm_idx" ON "users" USING gin ("username" gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS "users_display_name_trgm_idx" ON "users" USING gin ("display_name" gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS "posts_caption_trgm_idx" ON "posts" USING gin ("caption" gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS "groups_name_trgm_idx" ON "groups" USING gin ("name" gin_trgm_ops);
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_trgm unavailable, skipping trigram indexes: %', SQLERRM;
END $$;
