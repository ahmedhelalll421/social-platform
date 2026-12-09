// Search & explore — GET /search (type filter users/posts/videos/groups/
// hashtags/sounds), GET /search/trending (top hashtags, 7-day), GET /explore
// (mixed recent popular posts), GET /hashtags/:tag.
// Sounds are NOT a fake library: they are distinct audio titles derived from
// real stored media (kind='audio' rows attached to video posts); the title
// is the stored file name. When no audio media exists, sounds is empty.
//
// MOUNTING (core app.js auto-loads by filename): this router mounts at
// /api/search, so /search and /search/trending are the contract paths.
// /explore and /hashtags/:tag are re-exported by routes/explore.js and
// routes/hashtags.js so they also serve at the contract paths /api/explore
// and /api/hashtags/:tag (they additionally exist at /api/search/explore
// and /api/search/hashtags/:tag).
'use strict';

const express = require('express');
const {
  getDb, fail, asyncHandler, pagination, paginated,
  requireAuth, canViewPost, canViewPosts, authorSummary, postCounts,
} = require('../services/_shims');

const { cacheGet, cacheSet, trendingSearchKey } = require('../services/cache');

const router = express.Router();
router.use(requireAuth);

const TYPES = ['users', 'posts', 'videos', 'groups', 'hashtags', 'sounds'];

async function postJson(db, post, viewerId) {
  const [media, tagRows, author, counts, reactionRows, myLike, myReaction, mySave, myFollow] = await Promise.all([
    db.media.findMany({ where: { post_id: post.id }, orderBy: { id: 'asc' } }),
    db.postHashtag.findMany({ where: { post_id: post.id }, select: { hashtag: true } }),
    authorSummary(db, post.user_id),
    postCounts(db, post.id),
    db.reaction.groupBy({ by: ['type'], where: { post_id: post.id }, _count: { _all: true } }),
    viewerId
      ? db.like.findUnique({ where: { user_id_post_id: { user_id: viewerId, post_id: post.id } }, select: { id: true } })
      : Promise.resolve(null),
    viewerId
      ? db.reaction.findFirst({ where: { user_id: viewerId, post_id: post.id }, select: { type: true } })
      : Promise.resolve(null),
    viewerId
      ? db.savedPost.findUnique({ where: { user_id_post_id: { user_id: viewerId, post_id: post.id } }, select: { id: true } })
      : Promise.resolve(null),
    viewerId && viewerId !== post.user_id
      ? db.follow.findUnique({ where: { follower_id_following_id: { follower_id: viewerId, following_id: post.user_id } }, select: { id: true } }).catch(() => null)
      : Promise.resolve(null),
  ]);
  return {
    ...post,
    // Legacy wire format: is_draft is 0/1 — keep it that way.
    is_draft: post.is_draft ? 1 : 0,
    author,
    media,
    hashtags: tagRows.map((r) => r.hashtag),
    counts,
    // Flat count fields the client Post type reads (Explore hover overlay,
    // search tiles, photo viewer). Without these the UI fell back to 0
    // even though `counts` carried the real numbers.
    like_count: counts.likes,
    comment_count: counts.comments,
    share_count: counts.shares,
    view_count: post.view_count ?? counts.views,
    reactions: reactionRows.reduce((acc, r) => ({ ...acc, [r.type]: r._count._all }), {}),
    reaction_count: reactionRows.reduce((n, r) => n + r._count._all, 0),
    is_liked: !!myLike,
    liked: !!myLike,
    is_saved: !!mySave,
    saved: !!mySave,
    is_following: !!myFollow,
    my_reaction: myReaction ? myReaction.type : null,
  };
}

/** Batched postJson for list endpoints: ~9 queries per page, not ~7/post. */
async function postJsons(db, posts, viewerId) {
  if (!posts.length) return [];
  const ids = posts.map((x) => x.id);
  const authorIds = [...new Set(posts.map((x) => x.user_id))];
  const groupCount = (model) => model.groupBy({
    by: ['post_id'], where: { post_id: { in: ids } }, _count: { _all: true },
  });
  const [media, tagRows, authors, likeCounts, commentCounts, shareCounts, viewCounts, reactionRows, myLikes, myReactions, mySaves, myFollows] =
    await Promise.all([
      db.media.findMany({ where: { post_id: { in: ids } }, orderBy: { id: 'asc' } }),
      db.postHashtag.findMany({ where: { post_id: { in: ids } }, select: { post_id: true, hashtag: true } }),
      db.user.findMany({
        where: { id: { in: authorIds } },
        select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
      }),
      groupCount(db.like), groupCount(db.comment), groupCount(db.share), groupCount(db.postView),
      db.reaction.groupBy({
        by: ['post_id', 'type'], where: { post_id: { in: ids } }, _count: { _all: true },
      }),
      viewerId
        ? db.like.findMany({ where: { user_id: viewerId, post_id: { in: ids } }, select: { post_id: true } })
        : Promise.resolve([]),
      viewerId
        ? db.reaction.findMany({ where: { user_id: viewerId, post_id: { in: ids } }, select: { post_id: true, type: true } })
        : Promise.resolve([]),
      viewerId
        ? db.savedPost.findMany({ where: { user_id: viewerId, post_id: { in: ids } }, select: { post_id: true } })
        : Promise.resolve([]),
      viewerId
        ? db.follow.findMany({ where: { follower_id: viewerId, following_id: { in: authorIds } }, select: { following_id: true } })
        : Promise.resolve([]),
    ]);
  const byPost = (rows) => {
    const m = new Map();
    for (const r of rows) {
      if (!m.has(r.post_id)) m.set(r.post_id, []);
      m.get(r.post_id).push(r);
    }
    return m;
  };
  const countMap = (rows) => new Map(rows.map((r) => [r.post_id, r._count._all]));
  const mediaBy = byPost(media); const tagsBy = byPost(tagRows); const reactionsBy = byPost(reactionRows);
  const authorById = new Map(authors.map((a) => [a.id, a]));
  const likes = countMap(likeCounts); const comments = countMap(commentCounts);
  const shares = countMap(shareCounts); const views = countMap(viewCounts);
  const myLikeSet = new Set(myLikes.map((x) => x.post_id));
  const mySaveSet = new Set(mySaves.map((x) => x.post_id));
  const myFollowSet = new Set(myFollows.map((x) => x.following_id));
  const myReactionBy = new Map(myReactions.map((x) => [x.post_id, x.type]));
  return posts.map((post) => {
    const { _count, ...rest } = post;
    const counts = {
      likes: likes.get(post.id) || 0,
      comments: comments.get(post.id) || 0,
      shares: shares.get(post.id) || 0,
      views: views.get(post.id) || 0,
    };
    return {
      ...rest,
      is_draft: post.is_draft ? 1 : 0,
      author: authorById.get(post.user_id) || null,
      media: mediaBy.get(post.id) || [],
      hashtags: (tagsBy.get(post.id) || []).map((r) => r.hashtag),
      counts,
      like_count: counts.likes,
      comment_count: counts.comments,
      share_count: counts.shares,
      view_count: post.view_count ?? counts.views,
      reactions: (reactionsBy.get(post.id) || []).reduce((acc, r) => ({ ...acc, [r.type]: r._count._all }), {}),
      reaction_count: (reactionsBy.get(post.id) || []).reduce((n, r) => n + r._count._all, 0),
      is_liked: myLikeSet.has(post.id),
      liked: myLikeSet.has(post.id),
      is_saved: mySaveSet.has(post.id),
      saved: mySaveSet.has(post.id),
      is_following: viewerId && viewerId !== post.user_id ? myFollowSet.has(post.user_id) : false,
      my_reaction: myReactionBy.get(post.id) || null,
    };
  });
}

async function searchUsers(db, q, limit, offset) {
  const where = {
    OR: [
      { username: { contains: q, mode: 'insensitive' } },
      { display_name: { contains: q, mode: 'insensitive' } },
    ],
    is_active: true,
    is_banned: false,
    deleted_at: null,
  };
  const total = await db.user.count({ where });
  const rows = await db.user.findMany({
    where,
    select: {
      id: true,
      username: true,
      display_name: true,
      bio: true,
      avatar_url: true,
      is_verified: true,
      _count: { select: { followers: true } },
    },
    orderBy: [{ followers: { _count: 'desc' } }, { username: 'asc' }],
    take: limit,
    skip: offset,
  });
  return {
    items: rows.map(({ _count, ...u }) => ({ ...u, followerCount: _count.followers })),
    total,
  };
}

async function searchPosts(db, viewerId, q, limit, offset, videoOnly) {
  const where = {
    is_draft: false,
    moderation_hidden: false,
    caption: { contains: q, mode: 'insensitive' },
    author: { is_active: true, is_banned: false, deleted_at: null },
    ...(videoOnly ? { media_type: 'video' } : {}),
  };
  const total = await db.post.count({ where });
  const rows = await db.post.findMany({
    where,
    orderBy: { created_at: 'desc' },
    take: limit,
    skip: offset,
  });
  const checks = await canViewPosts(db, rows, viewerId);
  const visible = rows.filter((_, i) => checks[i]);
  const items = await postJsons(db, visible, viewerId);
  return { items, total: visible.length, approximateTotal: total };
}

async function searchGroups(db, viewerId, q, limit, offset) {
  const where = {
    AND: [
      {
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { description: { contains: q, mode: 'insensitive' } },
        ],
      },
      {
        OR: [
          { privacy: { not: 'hidden' } },
          { members: { some: { user_id: viewerId, status: 'active' } } },
        ],
      },
    ],
  };
  const total = await db.group.count({ where });
  const rows = await db.group.findMany({
    where,
    orderBy: { created_at: 'desc' },
    take: limit,
    skip: offset,
  });
  const memberRows = rows.length
    ? await db.groupMember.groupBy({
      by: ['group_id'],
      where: { group_id: { in: rows.map((g) => g.id) }, status: 'active' },
      _count: { _all: true },
    })
    : [];
  const memberByGroup = new Map(memberRows.map((r) => [r.group_id, r._count._all]));
  const items = rows.map((g) => {
    const memberCount = memberByGroup.get(g.id) || 0;
    return { ...g, memberCount, member_count: memberCount };
  });
  return { items, total };
}

async function searchHashtags(db, q, limit, offset) {
  const tag = q.replace(/^#/, '');
  const where = { hashtag: { contains: tag, mode: 'insensitive' } };
  const groups = await db.postHashtag.groupBy({
    by: ['hashtag'],
    where,
    _count: { _all: true },
    // groupBy orderBy accepts per-field counts, not _all (Prisma 6).
    orderBy: { _count: { hashtag: 'desc' } },
  });
  const page = groups.slice(offset, offset + limit);
  return {
    items: page.map((r) => ({ hashtag: r.hashtag, postCount: r._count._all })),
    total: groups.length,
  };
}

// Sounds: distinct audio media attached to video posts, title = file name.
async function searchSounds(db, q, limit, offset) {
  const rows = await db.media.findMany({
    where: {
      kind: 'audio',
      post: { media_type: 'video' },
      url: { contains: q, mode: 'insensitive' },
    },
    select: { url: true, post_id: true },
    take: 500,
  });
  const byUrl = new Map();
  for (const r of rows) {
    if (!byUrl.has(r.url)) byUrl.set(r.url, new Set());
    if (r.post_id != null) byUrl.get(r.url).add(r.post_id);
  }
  const sorted = [...byUrl.entries()].sort((a, b) => b[1].size - a[1].size);
  const page = sorted.slice(offset, offset + limit);
  return {
    items: page.map(([url, posts]) => ({
      title: decodeURIComponent(url.split('/').pop().split('.')[0] || 'audio'),
      url,
      usageCount: posts.size,
    })),
    total: sorted.length,
  };
}

// GET /search?q=&type= — no type returns all sections (each capped at limit).
router.get('/', asyncHandler(async (req, res) => {
  const db = getDb();
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const type = typeof req.query.type === 'string' ? req.query.type : '';
  if (!q) return fail(res, 400, 'validation_error', 'Query parameter q is required');
  if (q.length > 200) return fail(res, 400, 'validation_error', 'Query too long');
  if (type && !TYPES.includes(type)) {
    return fail(res, 400, 'validation_error', `type must be one of ${TYPES.join(', ')}`);
  }
  const { page, limit, offset } = pagination(req);
  // First-party interest signal for recommendations/audience insights.
  // Deduped for autocomplete bursts and skipped entirely on opt-out.
  void (async () => {
    const settings = await db.userSetting.findUnique({ where: { user_id: req.user.id } });
    if (settings?.personalized_ads !== false) {
      const recent = await db.searchEvent.findFirst({
        where: {
          user_id: req.user.id,
          query: { equals: q, mode: 'insensitive' },
          created_at: { gte: new Date(Date.now() - 10 * 60 * 1000) },
        },
        select: { id: true },
      });
      if (!recent) await db.searchEvent.create({ data: { user_id: req.user.id, query: q.slice(0, 200) } });
    }
  })().catch(() => { /* search must never fail because of interest logging */ });

  if (!type) {
    const small = 5;
    const [users, posts, videos, groups, hashtags, sounds] = await Promise.all([
      searchUsers(db, q, small, 0),
      searchPosts(db, req.user.id, q, small, 0, false),
      searchPosts(db, req.user.id, q, small, 0, true),
      searchGroups(db, req.user.id, q, small, 0),
      searchHashtags(db, q, small, 0),
      searchSounds(db, q, small, 0),
    ]);
    return res.json({ users, posts, videos, groups, hashtags, sounds });
  }
  switch (type) {
    case 'users': {
      const r = await searchUsers(db, q, limit, offset);
      return paginated(res, r.items, r.total, page, limit);
    }
    case 'posts': {
      const r = await searchPosts(db, req.user.id, q, limit, offset, false);
      return paginated(res, r.items, r.total, page, limit);
    }
    case 'videos': {
      const r = await searchPosts(db, req.user.id, q, limit, offset, true);
      return paginated(res, r.items, r.total, page, limit);
    }
    case 'groups': {
      const r = await searchGroups(db, req.user.id, q, limit, offset);
      return paginated(res, r.items, r.total, page, limit);
    }
    case 'hashtags': {
      const r = await searchHashtags(db, q, limit, offset);
      return paginated(res, r.items, r.total, page, limit);
    }
    case 'sounds': {
      const r = await searchSounds(db, q, limit, offset);
      return paginated(res, r.items, r.total, page, limit);
    }
    default:
      return fail(res, 400, 'validation_error', 'Unknown search type');
  }
}));

// GET /search/trending — top hashtags by 7-day usage.
// Cached in Redis for 60s (see services/cache.js); invalidated by
// invalidateTrending() on new/deleted posts.
router.get('/trending', asyncHandler(async (req, res) => {
  const { page, limit, offset } = pagination(req);
  const key = trendingSearchKey(page, limit);
  const cached = await cacheGet(key);
  if (cached) {
    res.set('X-Cache', 'HIT');
    return res.json(cached);
  }
  const db = getDb();
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const where = { post: { created_at: { gte: since }, is_draft: false } };
  const groups = await db.postHashtag.groupBy({
    by: ['hashtag'],
    where,
    _count: { _all: true },
    // groupBy orderBy accepts per-field counts, not _all (Prisma 6).
    orderBy: [{ _count: { hashtag: 'desc' } }, { hashtag: 'asc' }],
  });
  const pageRows = groups.slice(offset, offset + limit);
  const payload = {
    items: pageRows.map((r) => ({ hashtag: r.hashtag, postCount: r._count._all, windowDays: 7 })),
    page,
    limit,
    total: groups.length,
    hasMore: page * limit < groups.length,
  };
  await cacheSet(key, payload, 60);
  res.set('X-Cache', 'MISS');
  return res.json(payload);
}));

// GET /explore — mixed recent popular posts (public, engagement-ordered).
async function exploreHandler(req, res) {
  const db = getDb();
  const { page, limit, offset } = pagination(req);
  const where = {
    is_draft: false,
    moderation_hidden: false,
    visibility: 'public',
    author: { is_active: true, is_banned: false, deleted_at: null },
  };
  const total = await db.post.count({ where });
  // Engagement (likes + comments + shares + views) cannot be ordered by in Prisma,
  // so score the 500 most recent public posts in memory (same cap as
  // the videos feed) and order there.
  const rows = await db.post.findMany({
    where,
    include: { _count: { select: { likes: true, comments: true, shares: true } } },
    orderBy: { created_at: 'desc' },
    take: 500,
  });
  const scored = rows
    .map((p) => ({ p, engagement: p._count.likes + p._count.comments + p._count.shares + (p.view_count || 0) }))
    .sort((a, b) => b.engagement - a.engagement || new Date(b.p.created_at) - new Date(a.p.created_at));
  const checks = await canViewPosts(db, scored.map(({ p }) => p), req.user.id);
  const visible = scored.filter((_, i) => checks[i]).map(({ p }) => p);
  const items = await postJsons(db, visible.slice(offset, offset + limit), req.user.id);
  return paginated(res, items, total, page, limit);
}
router.get('/explore', asyncHandler(exploreHandler));

// GET /hashtags/:tag — posts carrying the hashtag, newest first.
async function hashtagHandler(req, res) {
  const db = getDb();
  const tag = decodeURIComponent(req.params.tag).replace(/^#/, '');
  if (!tag) return fail(res, 400, 'validation_error', 'Hashtag is required');
  const { page, limit, offset } = pagination(req);
  const where = { hashtag: tag, post: { is_draft: false, moderation_hidden: false } };
  const total = await db.postHashtag.count({ where });
  const rows = await db.postHashtag.findMany({
    where,
    include: { post: true },
    orderBy: { post: { created_at: 'desc' } },
    take: limit,
    skip: offset,
  });
  const candidates = rows.map((r) => r.post).filter(Boolean);
  const checks = await canViewPosts(db, candidates, req.user.id);
  const visible = candidates.filter((_, i) => checks[i]);
  const items = await postJsons(db, visible, req.user.id);
  return paginated(res, items, total, page, limit);
}
router.get('/hashtags/:tag', asyncHandler(hashtagHandler));

module.exports = router;
module.exports.router = router;
module.exports.exploreHandler = exploreHandler;
module.exports.hashtagHandler = hashtagHandler;
