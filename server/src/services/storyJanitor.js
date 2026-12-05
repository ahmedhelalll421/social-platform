// Background expiry job for stories.
// Stories live 24h (expires_at set at creation). Every 15 minutes this
// deletes rows whose expires_at < now, including their dependent views /
// reactions / replies (Prisma cascades handle the dependents, but they are
// deleted explicitly first to match the old behaviour exactly).
// Highlights are exempt: a highlighted story is kept (is_highlight = 1)
// even after expiry — the contract's highlights endpoint reads is_highlight
// stories, so deleting them would erase highlights. Expired non-highlight
// stories are removed.
// The core worker's index.js should call startStoryJanitor() once at boot.
'use strict';

const { getDb, nowIso } = require('./_shims');

let timer = null;

async function expireStories(prisma) {
  const db = prisma || getDb();
  const now = new Date(nowIso());
  const expired = await db.story.findMany({
    where: { expires_at: { lt: now }, is_highlight: false },
    select: { id: true, media_url: true },
  });
  if (!expired.length) return { deleted: 0, ids: [] };
  const ids = expired.map((r) => r.id);
  const deleted = await db.$transaction(async (tx) => {
    await tx.storyView.deleteMany({ where: { story_id: { in: ids } } });
    await tx.storyReaction.deleteMany({ where: { story_id: { in: ids } } });
    await tx.storyReply.deleteMany({ where: { story_id: { in: ids } } });
    // Likes can also target stories (likes.story_id).
    await tx.like.deleteMany({ where: { story_id: { in: ids } } });
    const result = await tx.story.deleteMany({ where: { id: { in: ids } } });
    return result.count;
  });
  // Reclaim Cloudinary storage credits for expired stories (no-op for
  // local-disk URLs). Fire-and-forget: expiry must not block on it.
  try {
    const storageSvc = require('./storage');
    for (const row of expired) {
      if (row.media_url) storageSvc.deleteFromCloudinary(row.media_url).catch(() => {});
    }
  } catch (_) { /* storage cleanup is best-effort */ }
  return { deleted, ids };
}

function startStoryJanitor(intervalMs = 15 * 60 * 1000) {
  if (timer) return timer;
  const tick = async () => {
    try {
      const db = getDb();
      const result = await expireStories(db);
      if (result.deleted > 0) {
        console.log(`[storyJanitor] expired ${result.deleted} stories`);
      }
    } catch (e) {
      console.error('[storyJanitor] failed:', e.message);
    }
  };
  tick(); // run once immediately at boot
  timer = setInterval(tick, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}

function stopStoryJanitor() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = { startStoryJanitor, stopStoryJanitor, expireStories };
