-- Comment editing: stamp when the author edits a comment/reply so the
-- UI can show "Edited · تم التعديل". NULL = never edited.
ALTER TABLE "comments" ADD COLUMN "edited_at" TIMESTAMP(3);
