-- Persisted dismissals for feed suggestions (People you may know,
-- suggested group posts). kind: person | group_post | group |
-- people_section (target_id 0).
CREATE TABLE "suggestion_dismissals" (
  "id" SERIAL NOT NULL,
  "user_id" INTEGER NOT NULL,
  "kind" TEXT NOT NULL,
  "target_id" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "suggestion_dismissals_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "suggestion_dismissals_user_id_kind_target_id_key"
  ON "suggestion_dismissals"("user_id", "kind", "target_id");
CREATE INDEX "suggestion_dismissals_user_id_kind_idx"
  ON "suggestion_dismissals"("user_id", "kind");
ALTER TABLE "suggestion_dismissals" ADD CONSTRAINT "suggestion_dismissals_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
