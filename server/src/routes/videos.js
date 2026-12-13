// Videos — For You recommendation, Following, Trending, watch events.
'use strict';

const express = require('express');
const {
  getDb, fail, asyncHandler, pagination, paginated,
  requireAuth, canViewPost, authorSummary,
} = require('../services/_shims');
const { getSiteSettings } = require('../services/siteSettings');
const { aggregateVideoStats, followedAuthorIds, scoreCandidate, diversify } = require('../services/recommender');
const { getViewerAffinity, clearAffinityCache } = require('../services/interests');
const soundsSvc = require('../services/sounds');

const router = express.Router();
router.use(requireAuth);

async function videoPostRow(db, post, viewerId, stats, followsAuthor, viewerState, recommendation) {
  const counts = stats || { views: 0, likes: 0, comments: 0, shares: 0, saves: 0 };
  const media = await db.media.findMany({ where: { post_id: post.id }, orderBy: { id: 'asc' } });
  const state = viewerState || {};
  const { author, hashtags, sound, ...postFields } = post;
  return {
    ...postFields,
    edit_meta: soundsSvc.parseEditMeta(post),
    sound: await soundsSvc.soundForPost(post),
    author: await authorSummary(db, post.user_id),
    media,
    hashtags: (hashtags || []).map((h) => h.hashtag || h),
    counts: { views: counts.views, likes: counts.likes, comments: counts.comments, shares: counts.shares },
    like_count: state.likeCount ?? counts.likes,
    comment_count: state.commentCount ?? counts.comments,
    share_count: state.shareCount ?? counts.shares,
    view_count: Math.max(post.view_count || 0, counts.views || 0),
    save_count: state.saveCount ?? counts.saves ?? 0,
    liked: !!state.liked,
    is_liked: !!state.liked,
    // Reaction state must ride along: a reel reacted to (love/haha/…)
    // from the feed showed a white heart here because my_reaction was
    // missing and the client could only see the plain-like flag.
    my_reaction: state.myReaction || null,
    reactions: state.reactions || {},
    reaction_count: state.reactionCount || 0,
    saved: !!state.saved,
    is_saved: !!state.saved,
    is_following: !!followsAuthor,
    score: recommendation?.score ?? 0,
    recommendation_reasons: recommendation?.reasons || [],
    recommendation_signals: recommendation?.signals || null,
  };
}

async function viewerStates(db, viewerId, ids) {
  if (!ids.length) return new Map();
  const group = (delegate) => delegate.groupBy({
    by: ['post_id'], where: { post_id: { in: ids } }, _count: { post_id: true },
  });
  const [myLikes, mySaves, myReactions, reactionRows, saveCounts, likeCounts, commentCounts, shareCounts] = await Promise.all([
    db.like.findMany({ where: { user_id: viewerId, post_id: { in: ids } }, select: { post_id: true } }),
    db.savedPost.findMany({ where: { user_id: viewerId, post_id: { in: ids } }, select: { post_id: true } }),
    db.reaction.findMany({ where: { user_id: viewerId, post_id: { in: ids } }, select: { post_id: true, type: true } }),
    db.reaction.groupBy({ by: ['post_id', 'type'], where: { post_id: { in: ids } }, _count: { _all: true } }),
    group(db.savedPost), group(db.like), group(db.comment), group(db.share),
  ]);
  const liked = new Set(myLikes.map((r) => r.post_id));
  const saved = new Set(mySaves.map((r) => r.post_id));
  const myReactionBy = new Map(myReactions.map((r) => [r.post_id, r.type]));
  const reactionsBy = new Map();
  for (const r of reactionRows) {
    if (!reactionsBy.has(r.post_id)) reactionsBy.set(r.post_id, {});
    reactionsBy.get(r.post_id)[r.type] = r._count._all;
  }
  const toMap = (rows) => new Map(rows.map((r) => [r.post_id, r._count.post_id]));
  const saves = toMap(saveCounts); const likes = toMap(likeCounts);
  const comments = toMap(commentCounts); const shares = toMap(shareCounts);
  return new Map(ids.map((id) => {
    const reactions = reactionsBy.get(id) || {};
    return [id, {
      liked: liked.has(id), saved: saved.has(id), saveCount: saves.get(id) || 0,
      likeCount: likes.get(id) || 0, commentCount: comments.get(id) || 0,
      shareCount: shares.get(id) || 0,
      myReaction: myReactionBy.get(id) || null,
      reactions,
      reactionCount: Object.values(reactions).reduce((n, c) => n + c, 0),
    }];
  }));
}

async function visibleVideoPosts(db, viewerId, opts = {}) {
  const [blocks, follows, hidden, reported, subscriptions] = await Promise.all([
    db.block.findMany({
      where: { OR: [{ blocker_id: viewerId }, { blocked_id: viewerId }] },
      select: { blocker_id: true, blocked_id: true },
    }),
    db.follow.findMany({ where: { follower_id: viewerId }, select: { following_id: true } }),
    db.hiddenPost.findMany({ where: { user_id: viewerId }, select: { post_id: true } }),
    db.report.findMany({
      where: { reporter_id: viewerId, target_type: 'video' }, select: { target_id: true },
    }).catch(() => []),
    db.creatorSubscription.findMany({
      where: {
        subscriber_id: viewerId,
        status: { in: ['active', 'cancelled'] },
        expires_at: { gt: new Date() },
      },
      select: { creator_id: true },
    }).catch(() => []),
  ]);
  const subscribedIds = new Set((subscriptions || []).map((r) => r.creator_id));
  const blockedIds = new Set(blocks.map((b) => (b.blocker_id === viewerId ? b.blocked_id : b.blocker_id)));
  const followingIds = new Set(follows.map((f) => f.following_id));
  const excluded = new Set([...hidden.map((h) => h.post_id), ...reported.map((r) => r.target_id)]);
  const rows = await db.post.findMany({
    where: {
      media_type: 'video',
      is_draft: false,
      moderation_hidden: false,
      group_id: null,
      author: { is_active: true, is_banned: false, deleted_at: null },
      ...(opts.followingOnly ? { user_id: { in: opts.followingOnly } } : {}),
      ...(opts.since ? { created_at: { gte: new Date(opts.since) } } : {}),
    },
    include: {
      author: { select: { id: true, is_private: true } },
      hashtags: { select: { hashtag: true } },
      sound: { select: { id: true, title: true, category: true, mood: true, tags: true, creator_id: true } },
    },
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    take: 500,
  });
  return rows.filter((p) => {
    if (excluded.has(p.id) || blockedIds.has(p.user_id)) return false;
    if (p.user_id === viewerId) return true;
    if (p.visibility === 'private') return false;
    if (p.visibility === 'subscribers') return subscribedIds.has(p.user_id);
    if (p.visibility === 'followers' && !followingIds.has(p.user_id)) return false;
    if (p.author?.is_private && !followingIds.has(p.user_id)) return false;
    return true;
  });
}

async function rankPosts(db, viewerId, posts, opts = {}) {
  const ids = posts.map((p) => p.id);
  const [stats, followsSet, affinity, sessionSeen, recentSeen] = await Promise.all([
    aggregateVideoStats(db, ids, opts.since ? { since: opts.since } : {}),
    followedAuthorIds(db, viewerId, [...new Set(posts.map((p) => p.user_id))]),
    opts.personal === false
      ? Promise.resolve({ optedOut: true, categories: new Map(), authors: new Map(), hashtags: new Map(), sounds: new Map() })
      : getViewerAffinity(viewerId),
    opts.sessionId
      ? db.reelWatchEvent.findMany({
        where: { user_id: viewerId, session_id: opts.sessionId },
        select: { post_id: true },
      }).catch(() => [])
      : Promise.resolve([]),
    db.reelWatchEvent.findMany({
      where: { user_id: viewerId, created_at: { gte: new Date(Date.now() - 3 * 86400000) } },
      select: { post_id: true }, take: 500,
    }).catch(() => []),
  ]);
  const sessionSeenIds = new Set(sessionSeen.map((r) => r.post_id));
  const recentSeenIds = new Set(recentSeen.map((r) => r.post_id));
  const pool = opts.excludeSessionSeen
    ? posts.filter((p) => !sessionSeenIds.has(p.id))
    : posts;
  const ranked = pool.map((post) => {
    const recommendation = scoreCandidate({
      post,
      stats: stats.get(post.id),
      affinity,
      followsAuthor: followsSet.has(post.user_id),
      seen: sessionSeenIds.has(post.id) || recentSeenIds.has(post.id),
      sessionSeed: opts.sessionSeed || `${viewerId}:${new Date().toISOString().slice(0, 10)}`,
    });
    return { post, stats: stats.get(post.id), followsAuthor: followsSet.has(post.user_id), ...recommendation };
  }).sort((a, b) => b.score - a.score || new Date(b.post.created_at) - new Date(a.post.created_at));
  return diversify(ranked);
}

async function serializeRanked(db, viewerId, rankedPage) {
  const states = await viewerStates(db, viewerId, rankedPage.map((r) => r.post.id));
  const rows = [];
  for (const r of rankedPage) {
    rows.push(await videoPostRow(
      db, r.post, viewerId, r.stats, r.followsAuthor, states.get(r.post.id), r,
    ));
  }
  return rows;
}

async function withScores(db, viewerId, posts) {
  const ranked = await rankPosts(db, viewerId, posts, { personal: false });
  const byId = new Map(ranked.map((r) => [r.post.id, r]));
  return serializeRanked(db, viewerId, posts.map((p) => byId.get(p.id)).filter(Boolean));
}

// Batched watch reporting from the reel player. Caps and visibility checks
// keep the signal trustworthy; view_count only increments once per user.
router.post('/watch-events', asyncHandler(async (req, res) => {
  const db = getDb();
  const sessionId = String(req.body?.session_id || '').slice(0, 80);
  const events = Array.isArray(req.body?.events) ? req.body.events.slice(0, 50) : [];
  if (!sessionId || !events.length) {
    return fail(res, 400, 'validation_error', 'session_id and events are required');
  }
  const ids = [...new Set(events.map((e) => Number(e.post_id)).filter((id) => Number.isInteger(id) && id > 0))];
  const posts = await db.post.findMany({ where: { id: { in: ids }, media_type: 'video' } });
  const byId = new Map(posts.map((p) => [p.id, p]));
  let recorded = 0;
  for (const event of events) {
    const post = byId.get(Number(event.post_id));
    if (!post || !(await canViewPost(db, post, req.user.id))) continue;
    const duration = Math.max(0, Math.min(3600, Number(event.duration_seconds) || 0));
    const watch = Math.max(0, Math.min(7200, Number(event.watch_seconds) || 0));
    const completion = duration > 0
      ? Math.max(0, Math.min(3, watch / duration))
      : Math.max(0, Math.min(3, Number(event.completion_rate) || 0));
    const skipped = !!event.skipped || (watch > 0 && watch < 2 && completion < 0.15);
    const completed = !!event.completed || completion >= 0.92;
    const replayCount = Math.max(0, Math.min(20, Math.round(Number(event.replay_count) || 0)));
    await db.reelWatchEvent.create({
      data: {
        user_id: req.user.id,
        post_id: post.id,
        session_id: sessionId,
        watch_seconds: watch,
        duration_seconds: duration,
        completion_rate: completion,
        replay_count: replayCount,
        skipped,
        completed,
      },
    });
    const priorView = await db.postView.findFirst({
      where: { user_id: req.user.id, post_id: post.id }, select: { id: true },
    });
    await db.postView.create({
      data: {
        user_id: req.user.id, post_id: post.id,
        watch_seconds: Math.round(watch), completed, replay: replayCount > 0,
      },
    });
    if (!priorView) {
      await db.post.update({ where: { id: post.id }, data: { view_count: { increment: 1 } } }).catch(() => {});
    }
    recorded += 1;
    // Creator view rewards: qualified-view accrual (unique viewer/post/day,
    // min watch, pool caps enforced in the service). Best-effort — a reward
    // failure must never break watch reporting.
    try {
      const { recordQualifiedView } = require('../services/monetization');
      await recordQualifiedView(db, { viewerId: req.user.id, postId: post.id, watchSeconds: watch });
    } catch (e) {
      console.error('[videos] qualified view failed:', e.message);
    }
  }
  return res.json({ recorded, session_id: sessionId });
}));

router.post('/interests/reset', asyncHandler(async (req, res) => {
  const db = getDb();
  const now = new Date();
  await db.userSetting.upsert({
    where: { user_id: req.user.id },
    update: { interests_reset_at: now },
    create: { user_id: req.user.id, interests_reset_at: now },
  });
  clearAffinityCache(req.user.id);
  return res.json({ reset: true, reset_at: now });
}));

router.get('/foryou', asyncHandler(async (req, res) => {
  const db = getDb();
  const { page, limit, offset } = pagination(req);
  const sessionId = typeof req.query.session_id === 'string' ? req.query.session_id.slice(0, 80) : '';
  const candidates = await visibleVideoPosts(db, req.user.id);
  const algoOn = (await getSiteSettings().catch(() => ({}))).reels_algorithm_enabled !== false;
  const ranked = algoOn
    ? await rankPosts(db, req.user.id, candidates, {
      sessionId,
      sessionSeed: sessionId || `${req.user.id}:${new Date().toISOString().slice(0, 10)}`,
      excludeSessionSeen: page > 1 && !!sessionId,
    })
    : [...candidates]
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .map((post) => ({ post, score: 0, reasons: [] }));
  // Page 2+ excludes this session's watched reels from the pool, so the
  // raw offset would skip unseen items. Shift it by the seen count.
  let effectiveOffset = offset;
  if (page > 1 && sessionId) {
    const seenCount = await db.reelWatchEvent.count({
      where: { user_id: req.user.id, session_id: sessionId },
    }).catch(() => 0);
    effectiveOffset = Math.max(0, offset - seenCount);
  }
  const items = await serializeRanked(
    db, req.user.id, ranked.slice(effectiveOffset, effectiveOffset + limit),
  );
  return paginated(res, items, ranked.length, page, limit);
}));

router.get('/following', asyncHandler(async (req, res) => {
  const db = getDb();
  const { page, limit, offset } = pagination(req);
  const followed = await db.follow.findMany({
    where: { follower_id: req.user.id }, select: { following_id: true },
  });
  const candidates = await visibleVideoPosts(db, req.user.id, {
    followingOnly: followed.map((f) => f.following_id),
  });
  const items = await withScores(db, req.user.id, candidates.slice(offset, offset + limit));
  return paginated(res, items, candidates.length, page, limit);
}));

router.get('/trending', asyncHandler(async (req, res) => {
  const db = getDb();
  const { page, limit, offset } = pagination(req);
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const candidates = await visibleVideoPosts(db, req.user.id, { since });
  const ranked = await rankPosts(db, req.user.id, candidates, {
    since, personal: false, sessionSeed: `trending:${new Date().toISOString().slice(0, 10)}`,
  });
  const items = await serializeRanked(db, req.user.id, ranked.slice(offset, offset + limit));
  return paginated(res, items, ranked.length, page, limit);
}));

module.exports = router;
module.exports.router = router;
