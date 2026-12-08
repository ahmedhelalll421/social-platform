-- Performance indexes (8 Dec 2026 overnight audit).
-- Postgres does not auto-index foreign keys; these cover the hot
-- serializer/feed/search paths. IF NOT EXISTS keeps re-runs safe.
CREATE INDEX IF NOT EXISTS "media_post_id_id_idx" ON "media"("post_id", "id");
CREATE INDEX IF NOT EXISTS "media_user_id_created_at_idx" ON "media"("user_id", "created_at");
CREATE INDEX IF NOT EXISTS "media_status_idx" ON "media"("status");
CREATE INDEX IF NOT EXISTS "reactions_post_id_type_idx" ON "reactions"("post_id", "type");
CREATE INDEX IF NOT EXISTS "reactions_comment_id_idx" ON "reactions"("comment_id");
CREATE INDEX IF NOT EXISTS "reactions_message_id_idx" ON "reactions"("message_id");
CREATE INDEX IF NOT EXISTS "conversation_members_user_id_idx" ON "conversation_members"("user_id");
CREATE INDEX IF NOT EXISTS "posts_feed_idx" ON "posts"("created_at" DESC, "id" DESC) WHERE "is_draft" = false AND "group_id" IS NULL AND "moderation_hidden" = false;
CREATE INDEX IF NOT EXISTS "posts_video_feed_idx" ON "posts"("created_at" DESC, "id" DESC) WHERE "is_draft" = false AND "media_type" = 'video' AND "moderation_hidden" = false;
CREATE INDEX IF NOT EXISTS "shares_post_id_idx" ON "shares"("post_id");
CREATE INDEX IF NOT EXISTS "shares_user_id_idx" ON "shares"("user_id");
CREATE INDEX IF NOT EXISTS "saved_posts_post_id_idx" ON "saved_posts"("post_id");
CREATE INDEX IF NOT EXISTS "hidden_posts_post_id_idx" ON "hidden_posts"("post_id");
CREATE INDEX IF NOT EXISTS "likes_comment_id_idx" ON "likes"("comment_id");
CREATE INDEX IF NOT EXISTS "likes_story_id_idx" ON "likes"("story_id");
CREATE INDEX IF NOT EXISTS "comments_post_id_created_at_id_idx" ON "comments"("post_id", "created_at", "id");
CREATE INDEX IF NOT EXISTS "comments_parent_id_idx" ON "comments"("parent_id");
CREATE INDEX IF NOT EXISTS "comments_user_id_idx" ON "comments"("user_id");
CREATE INDEX IF NOT EXISTS "post_hashtags_post_id_idx" ON "post_hashtags"("post_id");
CREATE INDEX IF NOT EXISTS "mentions_mentioned_user_id_idx" ON "mentions"("mentioned_user_id");
CREATE INDEX IF NOT EXISTS "mentions_post_id_idx" ON "mentions"("post_id");
CREATE INDEX IF NOT EXISTS "blocks_blocked_id_idx" ON "blocks"("blocked_id");
CREATE INDEX IF NOT EXISTS "mutes_muted_id_idx" ON "mutes"("muted_id");
CREATE INDEX IF NOT EXISTS "restrictions_restricted_id_idx" ON "restrictions"("restricted_id");
CREATE INDEX IF NOT EXISTS "group_members_user_id_status_idx" ON "group_members"("user_id", "status");
CREATE INDEX IF NOT EXISTS "story_views_viewer_id_idx" ON "story_views"("viewer_id");
CREATE INDEX IF NOT EXISTS "stories_expires_at_idx" ON "stories"("expires_at") WHERE "is_highlight" = false;
CREATE INDEX IF NOT EXISTS "calls_status_started_at_idx" ON "calls"("status", "started_at");
CREATE INDEX IF NOT EXISTS "notifications_user_id_is_read_created_at_idx" ON "notifications"("user_id", "is_read", "created_at" DESC, "id" DESC);
CREATE INDEX IF NOT EXISTS "audit_logs_created_at_id_idx" ON "audit_logs"("created_at" DESC, "id" DESC);
CREATE INDEX IF NOT EXISTS "login_attempts_email_attempted_at_idx" ON "login_attempts"("email", "attempted_at");
CREATE INDEX IF NOT EXISTS "users_created_at_idx" ON "users"("created_at");
CREATE INDEX IF NOT EXISTS "messages_sender_id_idx" ON "messages"("sender_id");
