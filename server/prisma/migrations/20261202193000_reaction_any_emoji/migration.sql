-- Reactions may now be any single emoji, not just the 6 named quick
-- reactions. The rule is enforced in the application (isReactionType in
-- server/src/routes/posts.js: named type OR one emoji grapheme); the
-- database CHECK would reject every valid custom emoji.
ALTER TABLE "reactions" DROP CONSTRAINT IF EXISTS "reactions_type_check";
