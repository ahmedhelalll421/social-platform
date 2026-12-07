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
const soundsSvc = require('../services/sounds');

const router = express.Router();
router.use(requireAuth);

async function videoPostRow(db, post, viewerId, stats, followsAuthor, viewerState) {
  const counts = stats || { views: 0, completed: 0, likes: 0, comments: 0, shares: 0 };
  const score = scoreVideo({ ...counts, followsAuthor: !!followsAuthor });
  const media = await db.media.findMany({ where: { post_id: post.id }, orderBy: { id: 'asc' } });
  const state = viewerState || {};
  return {
    ...post,
    edit_meta: soundsSvc.parseEditMeta(post),
    sound: await soundsSvc.soundForPost(post),
    author: await authorSummary(db, post.user_id),
    media,
    counts: { views: counts.views, likes: counts.likes, comments: counts.comments, shares: counts.shares },
    // Flat fields the reel UI renders (were missing — counts showed 0 and
    // liked/saved/following state was always false on reels).
    // Display totals (trending stats are 7-day windowed for scoring).
    like_count: state.likeCount ?? counts.likes,
    comment_count: state.commentCount ?? counts.comments,
    share_count: state.shareCount ?? counts.shares,
    view_count: counts.views,
    save_count: state.saveCount || 0,
    liked: !!state.liked,
    is_liked: !!state.liked,
    saved: !!state.saved,
    is_saved: !!state.saved,
    is_following: !!followsAuthor,
    score,
  };
}

/** Batched viewer state (my like/save + save counts) for a page of reels. */
async function viewerStates(db, viewerId, ids) {
  const group = (delegate) => delegate.groupBy({ by: ['post_id'], where: { post_id: { in: ids } }, _count: { post_id: true } });
  const [myLikes, mySaves, saveCounts, likeCounts, commentCounts, shareCounts] = await Promise.all([
    db.like.findMany({ where: { user_id: viewerId, post_id: { in: ids } }, select: { post_id: true } }),
    db.savedPost.findMany({ where: { user_id: viewerId, post_id: { in: ids } }, select: { post_id: true } }),
    group(db.savedPost), group(db.like), group(db.comment), group(db.share),
  ]);
  const liked = new Set(myLikes.map((r) => r.post_id));
  const saved = new Set(mySaves.map((r) => r.post_id));
  const toMap = (rows) => new Map(rows.map((r) => [r.post_id, r._count.post_id]));
  const saves = toMap(saveCounts); const likes = toMap(likeCounts);
  const comments = toMap(commentCounts); const shares = toMap(shareCounts);
  return new Map(ids.map((id) => [id, {
    liked: liked.has(id), saved: saved.has(id), saveCount: saves.get(id) || 0,
    likeCount: likes.get(id) || 0, commentCount: comments.get(id) || 0, shareCount: shares.get(id) || 0,
  }]));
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
  const states = await viewerStates(db, viewerId, ids);
  const rows = [];
  for (const p of posts) {
    rows.push(await videoPostRow(db, p, viewerId, stats.get(p.id), followsSet.has(p.user_id), states.get(p.id)));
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
  const states = await viewerStates(db, req.user.id, ids);
  const scored = [];
  for (const p of candidates) {
    scored.push(await videoPostRow(db, p, req.user.id, stats.get(p.id), followsSet.has(p.user_id), states.get(p.id)));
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
