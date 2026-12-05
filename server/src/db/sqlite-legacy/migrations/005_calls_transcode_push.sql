-- 005: v1 essentials — voice/video calls, media transcoding, web push.
-- Calls: in-memory active-call state lives in server/src/services/calls.js;
-- this migration only persists call history + participants.
-- Media: status/renditions columns for the ffmpeg pipeline.
-- Push: Web Push (VAPID) subscriptions.
-- Stories/messages gain transcoded-output columns so story/message videos
-- can be transcoded the same way as post media.

CREATE TABLE IF NOT EXISTS calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
  initiator_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('voice', 'video')),
  status TEXT NOT NULL DEFAULT 'ringing' CHECK(status IN ('ringing', 'active', 'ended', 'rejected', 'missed')),
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_calls_conversation ON calls(conversation_id);
CREATE INDEX IF NOT EXISTS idx_calls_initiator ON calls(initiator_id);

CREATE TABLE IF NOT EXISTS call_participants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  call_id INTEGER NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at TEXT,
  left_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(call_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_call_participants_call ON call_participants(call_id);
CREATE INDEX IF NOT EXISTS idx_call_participants_user ON call_participants(user_id);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id);

-- Media transcoding (ffmpeg pipeline, server/src/services/transcode.js).
ALTER TABLE media ADD COLUMN status TEXT NOT NULL DEFAULT 'ready';
ALTER TABLE media ADD COLUMN renditions TEXT;
ALTER TABLE media ADD COLUMN error TEXT;

-- Story videos: transcoded rendition + poster live in uploads/videos/story-<id>/.
ALTER TABLE stories ADD COLUMN transcoded_url TEXT;
ALTER TABLE stories ADD COLUMN thumbnail_url TEXT;
ALTER TABLE stories ADD COLUMN duration REAL;
ALTER TABLE stories ADD COLUMN transcode_status TEXT NOT NULL DEFAULT 'ready';

-- Message videos: same pipeline; columns hold the 720p rendition + poster.
ALTER TABLE messages ADD COLUMN transcoded_url TEXT;
ALTER TABLE messages ADD COLUMN thumbnail_url TEXT;
ALTER TABLE messages ADD COLUMN transcode_status TEXT NOT NULL DEFAULT 'ready';
