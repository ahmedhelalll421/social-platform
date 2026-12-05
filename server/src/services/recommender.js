// Recommendation scoring — contract formula (API_CONTRACT.md).
// Pure and unit-testable: scoreVideo() takes only numbers, no DB access.
// The DB aggregation helper below is a thin wrapper used by videos.js.
'use strict';

const WEIGHTS = {
  completion: 0.4,
  like: 0.25,
  comment: 0.15,
  share: 0.1,
  followBoost: 0.1,
};

/**
 * Score per video post (contract):
 *   0.4*completionRate + 0.25*likeRate + 0.15*commentRate
 *   + 0.1*shareRate + 0.1*authorFollowBoost
 * where completionRate = completed/views, likeRate = likes/views (cap 1),
 * etc. authorFollowBoost = 1 if the viewer follows the author else 0.
 * All rates are 0 when there are no views (no fake numbers: only stored
 * interactions count). Result is in [0, 1].
 */
function scoreVideo(stats) {
  const s = stats || {};
  const views = Math.max(0, s.views || 0);
  const completed = Math.max(0, s.completed || 0);
  const likes = Math.max(0, s.likes || 0);
  const comments = Math.max(0, s.comments || 0);
  const shares = Math.max(0, s.shares || 0);
  if (views === 0) {
    // No views yet: only the follow boost can apply.
    return WEIGHTS.followBoost * (s.followsAuthor ? 1 : 0);
  }
  const completionRate = Math.min(1, completed / views);
  const likeRate = Math.min(1, likes / views);
  const commentRate = Math.min(1, comments / views);
  const shareRate = Math.min(1, shares / views);
  return (
    WEIGHTS.completion * completionRate +
    WEIGHTS.like * likeRate +
    WEIGHTS.comment * commentRate +
    WEIGHTS.share * shareRate +
    WEIGHTS.followBoost * (s.followsAuthor ? 1 : 0)
  );
}

function scoreBreakdown(stats) {
  const s = stats || {};
  const views = Math.max(0, s.views || 0);
  const rate = (n) => (views === 0 ? 0 : Math.min(1, Math.max(0, n || 0) / views));
  return {
    views,
    completionRate: rate(s.completed),
    likeRate: rate(s.likes),
    commentRate: rate(s.comments),
    shareRate: rate(s.shares),
    authorFollowBoost: s.followsAuthor ? 1 : 0,
    score: scoreVideo(s),
  };
}

/** Sort an array of {stats} items by score desc, newest first on ties. */
function rankVideos(items) {
  return [...items]
    .map((it) => ({ ...it, score: scoreVideo(it.stats || it) }))
    .sort((a, b) => b.score - a.score || new Date(b.created_at || 0) - new Date(a.created_at || 0));
}

/**
 * Aggregate stored interactions for a set of post ids.
 * @param {object} prisma PrismaClient (or a compatible client)
 * @param {number[]} postIds
 * @param {object} opts { since?: ISO string — restrict interactions to >= since }
 * @returns Promise<Map<postId, {views, completed, likes, comments, shares}>>
 */
async function aggregateVideoStats(prisma, postIds, opts = {}) {
  const out = new Map();
  for (const id of postIds) out.set(id, { views: 0, completed: 0, likes: 0, comments: 0, shares: 0 });
  if (!postIds.length) return out;
  const since = opts.since ? new Date(opts.since) : null;
  const sinceFilter = since ? { created_at: { gte: since } } : {};

  const groupCount = async (delegate, extraWhere = {}) => {
    const rows = await delegate.groupBy({
      by: ['post_id'],
      where: { post_id: { in: postIds }, ...extraWhere, ...sinceFilter },
      _count: { _all: true },
    });
    return rows;
  };

  for (const r of await groupCount(prisma.postView)) out.get(r.post_id).views = r._count._all;
  for (const r of await groupCount(prisma.postView, { completed: true })) {
    out.get(r.post_id).completed = r._count._all;
  }
  for (const r of await groupCount(prisma.like)) out.get(r.post_id).likes = r._count._all;
  for (const r of await groupCount(prisma.comment)) out.get(r.post_id).comments = r._count._all;
  for (const r of await groupCount(prisma.share)) out.get(r.post_id).shares = r._count._all;
  return out;
}

/** Set of author ids the viewer follows (for the follow boost). */
async function followedAuthorIds(prisma, viewerId, authorIds) {
  if (!viewerId || !authorIds.length) return new Set();
  const rows = await prisma.follow.findMany({
    where: { follower_id: viewerId, following_id: { in: authorIds } },
    select: { following_id: true },
  });
  return new Set(rows.map((r) => r.following_id));
}

module.exports = { WEIGHTS, scoreVideo, scoreBreakdown, rankVideos, aggregateVideoStats, followedAuthorIds };
