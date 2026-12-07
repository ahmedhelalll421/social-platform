// Videos — GET /videos/foryou, /videos/following, /videos/trending.
// Only video posts (posts.media_type = 'video', not drafts). Scores come
// from the contract formula via services/recommender.js, computed from
// stored post_views / likes / comments / shares / follows only.
'use strict';

const express = require('express');
const {
  getDb, fail, asyncHandler, pagination, paginated,
  requireAuth, canViewPost, authorSummary, isBlocked,
} = require('../services/_shims');
const { scoreVideo, aggregateVideoStats, followedAuthorIds } = require('../services/recommender');
const { cacheGet, cacheSet, trendingVideosKey } = require('../services/cache');

const router = express.Router();
router.use(requireAuth);

async function videoPostRow(db, post, viewerId, stats, followsAuthor) {
  const counts = stats || { views: 0, completed: 0, likes: 0, comments: 0, shares: 0 };
  const score = scoreVideo({ ...counts, followsAuthor: !!followsAuthor });
  const media = await db.media.findMany({ where: { post_id: post.id }, orderBy: { id: 'asc' } });
  return {
    ...post,
    author: await authorSummary(db, post.user_id),
    media,
    counts: { views: counts.views, likes: counts.likes, comments: counts.comments, shares: counts.shares },
    score,
  };
}

// Candidates: video posts visible to the viewer (blocked authors excluded).
async function visibleVideoPosts(db, viewerId, opts = {}) {
  const where = {
    media_type: 'video',
    is_draft: false,
    moderation_hidden: false,
    author: { is_active: true, is_banned: false, deleted_at: null },
    ...(opts.followingOnly ? { user_id: { in: opts.followingOnly } } : {}),
    ...(opts.since ? { created_at: { gte: new Date(opts.since) } } : {}),
  };
  const rows = await db.post.findMany({
    where,
    orderBy: { created_at: 'desc' },
    take: 500,
  });
  const visible = [];
  for (const p of rows) {
    if (await canViewPost(db, p, viewerId) && !(await isBlocked(db, viewerId, p.user_id))) {
      visible.push(p);
    }
  }
  return visible;
}

async function withScores(db, viewerId, posts) {
  const ids = posts.map((p) => p.id);
  const stats = await aggregateVideoStats(db, ids);
  const followsSet = await followedAuthorIds(db, viewerId, [...new Set(posts.map((p) => p.user_id))]);
  const rows = [];
  for (const p of posts) {
    rows.push(await videoPostRow(db, p, viewerId, stats.get(p.id), followsSet.has(p.user_id)));
  }
  return rows;
}

// GET /videos/foryou — recommendation score desc (contract formula).
router.get('/foryou', asyncHandler(async (req, res) => {
  const db = getDb();
  const { page, limit, offset } = pagination(req);
  const candidates = await visibleVideoPosts(db, req.user.id);
  const scored = (await withScores(db, req.user.id, candidates)).sort(
    (a, b) => b.score - a.score || new Date(b.created_at) - new Date(a.created_at)
  );
  const total = scored.length;
  return paginated(res, scored.slice(offset, offset + limit), total, page, limit);
}));

// GET /videos/following — video posts from followed users, newest first.
router.get('/following', asyncHandler(async (req, res) => {
  const db = getDb();
  const { page, limit, offset } = pagination(req);
  const followed = await db.follow.findMany({
    where: { follower_id: req.user.id },
    select: { following_id: true },
  });
  const candidates = await visibleVideoPosts(db, req.user.id, {
    followingOnly: followed.map((f) => f.following_id),
  });
  const total = candidates.length;
  const pageItems = await withScores(db, req.user.id, candidates.slice(offset, offset + limit));
  return paginated(res, pageItems, total, page, limit);
}));

// GET /videos/trending — score over the last 7 days, desc.
// Cached in Redis for 60s per viewer+page (see services/cache.js);
// invalidated by invalidateTrending() on new/deleted posts.
router.get('/trending', asyncHandler(async (req, res) => {
  const { page, limit, offset } = pagination(req);
  const key = trendingVideosKey(req.user.id, page, limit);
  const cached = await cacheGet(key);
  if (cached) {
    res.set('X-Cache', 'HIT');
    return res.json(cached);
  }
  const db = getDb();
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const candidates = await visibleVideoPosts(db, req.user.id, { since });
  const ids = candidates.map((p) => p.id);
  const stats = await aggregateVideoStats(db, ids, { since });
  const followsSet = await followedAuthorIds(db, req.user.id, [...new Set(candidates.map((p) => p.user_id))]);
  const scored = [];
  for (const p of candidates) {
    scored.push(await videoPostRow(db, p, req.user.id, stats.get(p.id), followsSet.has(p.user_id)));
  }
  scored.sort((a, b) => b.score - a.score || new Date(b.created_at) - new Date(a.created_at));
  const total = scored.length;
  const payload = { items: scored.slice(offset, offset + limit), page, limit, total, hasMore: page * limit < total };
  await cacheSet(key, payload, 60);
  res.set('X-Cache', 'MISS');
  return res.json(payload);
}));

module.exports = router;
module.exports.router = router;
