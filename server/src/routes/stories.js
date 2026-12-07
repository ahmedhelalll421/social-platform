// Stories — create (multipart), feed, get, delete, view, react, reply,
// viewers (owner only), highlight toggle, user highlights.
// Stories expire 24h after creation (background job: services/storyJanitor.js).
// NOTE on mounting: the contract lists GET /users/:username/highlights under
// Stories, but the core app.js auto-loads this router at /api/stories, so
// this file serves it at /api/stories/users/:username/highlights. The
// contract path /api/users/:username/highlights needs ONE line in the core
// users router (which this worker may not edit):
//   const { getUserHighlights } = require('./stories');
//   router.get('/:username/highlights', requireAuth, getUserHighlights);
// getUserHighlights is exported below for exactly that. Until then, use the
// /api/stories/users/:username/highlights path.
'use strict';

const express = require('express');
const {
  getDb, fail, asyncHandler, pagination, paginated, parseId, nowIso,
  requireAuth, authorSummary, isBlocked, follows, uploadSingle, uploadedUrl,
} = require('../services/_shims');
const { createNotification, getSocketIo } = require('../services/notifications');

const router = express.Router();
router.use(requireAuth);

const REACTION_TYPES = ['like', 'love', 'haha', 'wow', 'sad', 'angry'];
const REACTION_EMOJI = { like: '👍', love: '❤️', haha: '😂', wow: '😮', sad: '😢', angry: '😡' };
const STORY_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * A valid story reaction: one of the 6 named quick reactions, or any single
 * emoji (one grapheme cluster containing a pictographic character) — same
 * rule as post reactions. The story reaction bar sends emoji (❤️ 🔥 👏 …),
 * so validating only the named types rejected every tap.
 */
function isReactionType(value) {
  if (typeof value !== 'string' || !value) return false;
  if (REACTION_TYPES.includes(value)) return true;
  let graphemes = [value];
  try {
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
      graphemes = [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(value)].map((s) => s.segment);
    } else {
      graphemes = [...value];
    }
  } catch (_) {
    graphemes = [...value];
  }
  return graphemes.length === 1 && /\p{Extended_Pictographic}/u.test(graphemes[0]);
}

async function storyJson(db, story, viewerId, extra = {}) {
  const viewedRow = viewerId
    ? await db.storyView.findUnique({
        where: { story_id_viewer_id: { story_id: story.id, viewer_id: viewerId } },
        select: { id: true },
      })
    : null;
  const viewCount = await db.storyView.count({ where: { story_id: story.id } });
  const grouped = await db.storyReaction.groupBy({
    by: ['type'],
    where: { story_id: story.id },
    _count: { _all: true },
  });
  return {
    ...story,
    // Legacy wire format: is_highlight is 0/1 — keep it that way.
    is_highlight: story.is_highlight ? 1 : 0,
    author: await authorSummary(db, story.user_id),
    viewed: !!viewedRow,
    viewCount,
    // Snake-case alias: the client Story type reads view_count.
    view_count: viewCount,
    reactions: grouped.map((r) => ({ type: r.type, c: r._count._all })),
    ...extra,
  };
}

async function loadStory(db, id) {
  return db.story.findUnique({ where: { id } });
}

// A viewer may see a story if: not expired, not blocked either way, and
// close_friends_only stories only for followers (no close-friends table in
// the contract schema, so followers-only is the documented approximation).
async function canViewStory(db, story, viewerId) {
  if (!story) return false;
  if (new Date(story.expires_at).getTime() < Date.now() && !story.is_highlight) return false;
  if (await isBlocked(db, viewerId, story.user_id)) return false;
  if (story.moderation_hidden && story.user_id !== viewerId) return false;
  if (story.user_id === viewerId) return true;
  if (story.close_friends_only && !(await follows(db, viewerId, story.user_id))) return false;
  const author = await db.user.findUnique({
    where: { id: story.user_id },
    select: { is_private: true },
  });
  if (author && author.is_private && !(await follows(db, viewerId, story.user_id))) return false;
  return true;
}

// POST /stories — multipart, field `media` (image|video). Also accepts a
// plain media_url in the body when no file is uploaded.
router.post('/', uploadSingle('media', 'media'), asyncHandler(async (req, res) => {
  const db = getDb();
  const caption = typeof req.body.caption === 'string' ? req.body.caption.slice(0, 500) : null;
  const closeFriends = req.body.close_friends_only === 'true' || req.body.close_friends_only === true || req.body.close_friends_only === '1';
  let mediaUrl = typeof req.body.media_url === 'string' ? req.body.media_url : null;
  let mediaKind = typeof req.body.media_kind === 'string' ? req.body.media_kind : null;
  if (req.file) {
    const kind = (req.file.mimetype || '').startsWith('video/') ? 'video' : 'image';
    mediaKind = kind;
    mediaUrl = uploadedUrl(req, kind);
  }
  if (!mediaUrl) return fail(res, 400, 'validation_error', 'Story media is required (multipart field `media` or media_url)');
  if (mediaKind !== 'image' && mediaKind !== 'video') {
    return fail(res, 400, 'validation_error', 'media_kind must be image or video');
  }
  const now = new Date();
  const expiresAt = new Date(now.getTime() + STORY_TTL_MS);
  const story = await db.story.create({
    data: {
      user_id: req.user.id,
      media_url: mediaUrl,
      media_kind: mediaKind,
      caption,
      expires_at: expiresAt,
      close_friends_only: closeFriends,
      is_highlight: false,
    },
  });
  // Video stories transcode in the background (720p + poster), same
  // pipeline as post media — upload response is not blocked.
  if (mediaKind === 'video') {
    try {
      const { transcodeStoryAsync } = require('../services/transcode');
      transcodeStoryAsync(story.id);
    } catch (e) { console.error('[stories] transcode hook failed:', e.message); }
  }
  // Live tray refresh: tell followers (and the author) a new story landed
  // so home trays flip the author's ring back to unseen without a reload.
  try {
    const io = getSocketIo();
    if (io) {
      const followers = await db.follow.findMany({
        where: { following_id: req.user.id },
        select: { follower_id: true },
      });
      const payload = { storyId: story.id, authorId: req.user.id };
      io.to(`user:${req.user.id}`).emit('story:new', payload);
      for (const f of followers) io.to(`user:${f.follower_id}`).emit('story:new', payload);
    }
  } catch (e) { console.error('[stories] story:new emit failed:', e.message); }
  require('../services/developerApi').emitWebhookEvent('story.created', [req.user.id], { story_id: story.id, author_id: req.user.id });
  return res.status(201).json(await storyJson(db, story, req.user.id));
}));

// GET /stories/feed — followed + own, unexpired only, newest first.
router.get('/feed', asyncHandler(async (req, res) => {
  const db = getDb();
  const { page, limit, offset } = pagination(req);
  const now = new Date();
  const followed = await db.follow.findMany({
    where: { follower_id: req.user.id },
    select: { following_id: true },
  });
  const rows = await db.story.findMany({
    where: {
      expires_at: { gte: now },
      user_id: { in: [req.user.id, ...followed.map((f) => f.following_id)] },
    },
    orderBy: { created_at: 'desc' },
    take: 200,
  });
  const visible = [];
  for (const s of rows) {
    if (await canViewStory(db, s, req.user.id)) visible.push(s);
  }
  // Per-author seen state for the Instagram-style tray ring: an author is
  // "unseen" while ANY of their active visible stories is unviewed by me.
  // Computed over the full visible set (not just this page) so the ring is
  // right even when pagination cuts an author's stories.
  const viewedRows = visible.length
    ? await db.storyView.findMany({
        where: { viewer_id: req.user.id, story_id: { in: visible.map((s) => s.id) } },
        select: { story_id: true },
      })
    : [];
  const viewedIds = new Set(viewedRows.map((v) => v.story_id));
  const authorHasUnseen = new Map();
  for (const s of visible) {
    if (s.user_id === req.user.id) continue; // own ring is never "unseen"
    if (!viewedIds.has(s.id)) authorHasUnseen.set(s.user_id, true);
    else if (!authorHasUnseen.has(s.user_id)) authorHasUnseen.set(s.user_id, false);
  }
  const total = visible.length;
  const items = [];
  for (const s of visible.slice(offset, offset + limit)) {
    const hasUnseen = authorHasUnseen.get(s.user_id) === true;
    items.push(await storyJson(db, s, req.user.id, {
      author_has_unseen: hasUnseen,
      author_all_viewed: !hasUnseen,
    }));
  }
  return paginated(res, items, total, page, limit);
}));

// GET /stories/user/:userId — one author's active stories (profile ring
// tap opens these), chronological, audience rules applied per story.
router.get('/user/:userId', asyncHandler(async (req, res) => {
  const db = getDb();
  const userId = parseId(req.params.userId);
  if (!userId) return fail(res, 400, 'validation_error', 'Invalid user id');
  const rows = await db.story.findMany({
    where: { user_id: userId, expires_at: { gte: new Date() } },
    orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
    take: 100,
  });
  const items = [];
  for (const story of rows) {
    if (await canViewStory(db, story, req.user.id)) {
      items.push(await storyJson(db, story, req.user.id));
    }
  }
  return res.json({ items, total: items.length });
}));

// GET /stories/:id
router.get('/:id', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid story id');
  const story = await loadStory(db, id);
  if (!story || !(await canViewStory(db, story, req.user.id))) {
    return fail(res, 404, 'not_found', 'Story not found');
  }
  return res.json(await storyJson(db, story, req.user.id));
}));

// DELETE /stories/:id — owner only.
// FKs are ON DELETE CASCADE, so views/reactions/replies/likes go with it.
router.delete('/:id', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid story id');
  const story = await loadStory(db, id);
  if (!story) return fail(res, 404, 'not_found', 'Story not found');
  if (story.user_id !== req.user.id) return fail(res, 403, 'forbidden', 'Only the owner can delete a story');
  await db.story.delete({ where: { id } });
  return res.json({ deleted: true, id });
}));

// POST /stories/:id/view — records a unique view.
router.post('/:id/view', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid story id');
  const story = await loadStory(db, id);
  if (!story || !(await canViewStory(db, story, req.user.id))) {
    return fail(res, 404, 'not_found', 'Story not found');
  }
  await db.storyView.upsert({
    where: { story_id_viewer_id: { story_id: id, viewer_id: req.user.id } },
    create: { story_id: id, viewer_id: req.user.id },
    update: {},
  });
  const viewCount = await db.storyView.count({ where: { story_id: id } });
  return res.json({ viewed: true, storyId: id, viewCount });
}));

// POST /stories/:id/react — {type}: a named reaction or any single emoji.
router.post('/:id/react', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  const type = req.body && req.body.type;
  if (!id) return fail(res, 400, 'validation_error', 'Invalid story id');
  if (!isReactionType(type)) {
    return fail(res, 400, 'validation_error', 'Invalid reaction');
  }
  const story = await loadStory(db, id);
  if (!story || !(await canViewStory(db, story, req.user.id))) {
    return fail(res, 404, 'not_found', 'Story not found');
  }
  const existing = await db.storyReaction.findUnique({
    where: { story_id_user_id_type: { story_id: id, user_id: req.user.id, type } },
    select: { id: true },
  });
  await db.storyReaction.upsert({
    where: { story_id_user_id_type: { story_id: id, user_id: req.user.id, type } },
    create: { story_id: id, user_id: req.user.id, type },
    update: {},
  });
  // Notify only on a NEW reaction (re-tapping the same emoji is a no-op),
  // and include the emoji in the body like post reactions do.
  if (!existing && story.user_id !== req.user.id) {
    await createNotification({
      recipientId: story.user_id, actorId: req.user.id, type: 'story_reaction',
      entityType: 'story', entityId: id,
      body: `reacted ${REACTION_EMOJI[type] || type} to your story`,
    });
  }
  return res.json({ reacted: true, storyId: id, type });
}));

// POST /stories/:id/reply — {body}
router.post('/:id/reply', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  const body = req.body && typeof req.body.body === 'string' ? req.body.body.trim() : '';
  if (!id) return fail(res, 400, 'validation_error', 'Invalid story id');
  if (!body || body.length > 1000) return fail(res, 400, 'validation_error', 'Reply body is required (max 1000 chars)');
  const story = await loadStory(db, id);
  if (!story || !(await canViewStory(db, story, req.user.id))) {
    return fail(res, 404, 'not_found', 'Story not found');
  }
  const reply = await db.storyReply.create({
    data: { story_id: id, user_id: req.user.id, body },
  });
  if (story.user_id !== req.user.id) {
    await createNotification({ recipientId: story.user_id, actorId: req.user.id, type: 'story_reply', entityType: 'story', entityId: id, body: 'replied to your story' });
  }
  return res.status(201).json(reply);
}));

// GET /stories/:id/viewers — owner only.
router.get('/:id/viewers', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid story id');
  const story = await loadStory(db, id);
  if (!story) return fail(res, 404, 'not_found', 'Story not found');
  if (story.user_id !== req.user.id) return fail(res, 403, 'forbidden', 'Only the owner can see viewers');
  const { page, limit, offset } = pagination(req);
  const total = await db.storyView.count({ where: { story_id: id } });
  const rows = await db.storyView.findMany({
    where: { story_id: id },
    include: {
      viewer: {
        select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
      },
    },
    orderBy: { id: 'desc' },
    take: limit,
    skip: offset,
  });
  return paginated(res, rows.map((sv) => ({
    id: sv.viewer.id,
    username: sv.viewer.username,
    display_name: sv.viewer.display_name,
    avatar_url: sv.viewer.avatar_url,
    is_verified: sv.viewer.is_verified,
    view_id: sv.id,
    viewed_at: sv.created_at,
  })), total, page, limit);
}));

// GET /stories/:id/reactions — owner only: who reacted, with what, when.
router.get('/:id/reactions', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid story id');
  const story = await loadStory(db, id);
  if (!story) return fail(res, 404, 'not_found', 'Story not found');
  if (story.user_id !== req.user.id) return fail(res, 403, 'forbidden', 'Only the owner can see reactions');
  const rows = await db.storyReaction.findMany({
    where: { story_id: id },
    include: {
      user: {
        select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
      },
    },
    orderBy: { id: 'desc' },
    take: 200,
  });
  const items = rows.map((r) => ({
    id: r.id,
    type: r.type,
    emoji: REACTION_EMOJI[r.type] || r.type,
    created_at: r.created_at,
    user: r.user,
  }));
  return res.json({ items, total: items.length });
}));

// POST /stories/:id/highlight — {is_highlight?: boolean} toggles.
router.post('/:id/highlight', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid story id');
  const story = await loadStory(db, id);
  if (!story) return fail(res, 404, 'not_found', 'Story not found');
  if (story.user_id !== req.user.id) return fail(res, 403, 'forbidden', 'Only the owner can highlight a story');
  const value = req.body && typeof req.body.is_highlight !== 'undefined'
    ? (req.body.is_highlight === true || req.body.is_highlight === 1 || req.body.is_highlight === '1')
    : !story.is_highlight;
  const updated = await db.story.update({ where: { id }, data: { is_highlight: value } });
  return res.json(await storyJson(db, updated, req.user.id));
}));

// GET /users/:username/highlights — highlighted stories of a user.
// (See mounting note at the top of this file.)
async function getUserHighlights(req, res) {
  const db = getDb();
  const username = req.params.username;
  const user = await db.user.findUnique({ where: { username } });
  if (!user || user.deleted_at || !user.is_active) return fail(res, 404, 'not_found', 'User not found');
  if (await isBlocked(db, req.user.id, user.id)) return fail(res, 404, 'not_found', 'User not found');
  if (user.is_private && user.id !== req.user.id && !(await follows(db, req.user.id, user.id))) {
    return fail(res, 403, 'forbidden', 'This account is private');
  }
  const { page, limit, offset } = pagination(req);
  const rows = await db.story.findMany({
    where: { user_id: user.id, is_highlight: true },
    orderBy: { created_at: 'desc' },
  });
  const total = rows.length;
  const items = [];
  for (const s of rows.slice(offset, offset + limit)) {
    items.push(await storyJson(db, s, req.user.id));
  }
  return paginated(res, items, total, page, limit);
}
router.get('/users/:username/highlights', asyncHandler(getUserHighlights));

module.exports = router;
module.exports.router = router;
module.exports.getUserHighlights = getUserHighlights;
module.exports.canViewStory = canViewStory;
