// Sounds — reusable original audio + generated royalty-free loops.
// Trending rank uses recent usage velocity + recent views + favorites,
// not lifetime usage alone.
'use strict';

const express = require('express');
const prisma = require('../db/prisma');
const { requireAuth } = require('../middleware/auth');
const { asyncHandler, pagination, paginated, parseId, fail, canViewPost, isBlocked } = require('../services/_shims');
const { serializeSound } = require('../services/sounds');
const { authorSummary } = require('../utils/users');

const router = express.Router();
router.use(requireAuth);
const MILESTONES = [10, 50, 100, 500, 1000, 5000, 10000, 50000, 100000];

async function soundMetrics(sounds, viewerId) {
  if (!sounds.length) return new Map();
  const ids = sounds.map((s) => s.id);
  const now = Date.now();
  const dayAgo = new Date(now - 86400000);
  const weekAgo = new Date(now - 7 * 86400000);
  const twoWeeksAgo = new Date(now - 14 * 86400000);
  const postWhere = { sound_id: { in: ids }, is_draft: false, moderation_hidden: false };
  const groupPosts = (extra) => prisma.post.groupBy({
    by: ['sound_id'], where: { ...postWhere, ...extra }, _count: { sound_id: true },
  });
  const [total, recent24, recent7, prior7, favorites, myFavorites, soundPosts] = await Promise.all([
    groupPosts({}),
    groupPosts({ created_at: { gte: dayAgo } }),
    groupPosts({ created_at: { gte: weekAgo } }),
    groupPosts({ created_at: { gte: twoWeeksAgo, lt: weekAgo } }),
    prisma.soundFavorite.groupBy({ by: ['sound_id'], where: { sound_id: { in: ids } }, _count: { sound_id: true } }).catch(() => []),
    prisma.soundFavorite.findMany({ where: { user_id: viewerId, sound_id: { in: ids } }, select: { sound_id: true } }).catch(() => []),
    prisma.post.findMany({ where: postWhere, select: { id: true, sound_id: true, view_count: true } }),
  ]);
  const toMap = (rows) => new Map(rows.map((r) => [r.sound_id, r._count.sound_id]));
  const totalMap = toMap(total); const r24 = toMap(recent24); const r7 = toMap(recent7);
  const prior = toMap(prior7); const fav = toMap(favorites);
  const mine = new Set(myFavorites.map((r) => r.sound_id));
  const postToSound = new Map(soundPosts.map((p) => [p.id, p.sound_id]));
  const recentViews = new Map();
  if (soundPosts.length) {
    const watch = await prisma.reelWatchEvent.groupBy({
      by: ['post_id'],
      where: { post_id: { in: soundPosts.map((p) => p.id) }, created_at: { gte: weekAgo } },
      _count: { _all: true },
    }).catch(() => []);
    for (const row of watch) {
      const soundId = postToSound.get(row.post_id);
      recentViews.set(soundId, (recentViews.get(soundId) || 0) + row._count._all);
    }
  }
  return new Map(sounds.map((sound) => {
    const usage = totalMap.get(sound.id) || 0;
    const uses24 = r24.get(sound.id) || 0;
    const uses7 = r7.get(sound.id) || 0;
    const priorUses = prior.get(sound.id) || 0;
    const views7 = recentViews.get(sound.id) || 0;
    const favoriteCount = fav.get(sound.id) || 0;
    const velocity = uses24 * 5 + uses7 * 2 + Math.log1p(views7) * 2
      + favoriteCount * 1.5 - priorUses * 0.45
      + (sound.source_type === 'generated' ? 0.35 : 0);
    return [sound.id, {
      usage,
      recent_uses_24h: uses24,
      recent_uses_7d: uses7,
      recent_views_7d: views7,
      favorite_count: favoriteCount,
      is_favorited: mine.has(sound.id),
      velocity_score: Number(velocity.toFixed(3)),
      rising: uses24 >= 2 || (uses7 >= 3 && uses7 > priorUses * 1.5),
      next_milestone: MILESTONES.find((m) => usage < m) || null,
    }];
  }));
}

async function serializeWithMetrics(sounds, viewerId, ranked = false) {
  const metrics = await soundMetrics(sounds, viewerId);
  const rows = await Promise.all(sounds.map((sound, index) => {
    const m = metrics.get(sound.id) || {};
    return serializeSound(sound, m.usage || 0, { ...m, rank: ranked ? index + 1 : null });
  }));
  return { rows, metrics };
}

function soundWhere(req) {
  const where = {};
  if (req.query.category) where.category = String(req.query.category).slice(0, 40);
  if (req.query.mood) where.mood = String(req.query.mood).slice(0, 40);
  if (req.query.source_type) where.source_type = String(req.query.source_type).slice(0, 40);
  return where;
}

router.get('/categories', asyncHandler(async (req, res) => {
  const [categories, moods] = await Promise.all([
    prisma.sound.groupBy({ by: ['category'], _count: { _all: true } }),
    prisma.sound.groupBy({ by: ['mood'], where: { mood: { not: null } }, _count: { _all: true } }),
  ]);
  return res.json({
    categories: categories.map((r) => ({ key: r.category, count: r._count._all })),
    moods: moods.map((r) => ({ key: r.mood, count: r._count._all })),
  });
}));

router.get('/favorites', asyncHandler(async (req, res) => {
  const { page, limit, offset } = pagination(req);
  const where = { favorites: { some: { user_id: req.user.id } }, ...soundWhere(req) };
  const [total, rows] = await Promise.all([
    prisma.sound.count({ where }),
    prisma.sound.findMany({ where, orderBy: { created_at: 'desc' }, take: limit, skip: offset }),
  ]);
  const { rows: items } = await serializeWithMetrics(rows, req.user.id);
  return paginated(res, items, total, page, limit);
}));

router.get('/trending', asyncHandler(async (req, res) => {
  const { page, limit, offset } = pagination(req);
  const rows = await prisma.sound.findMany({
    where: soundWhere(req),
    orderBy: { created_at: 'desc' },
    take: 300,
  });
  const metrics = await soundMetrics(rows, req.user.id);
  const ordered = [...rows].sort((a, b) => {
    const ma = metrics.get(a.id); const mb = metrics.get(b.id);
    return (mb.velocity_score - ma.velocity_score)
      || (mb.usage - ma.usage)
      || (new Date(b.created_at) - new Date(a.created_at));
  });
  const pageRows = ordered.slice(offset, offset + limit);
  const items = await Promise.all(pageRows.map((sound, index) => {
    const m = metrics.get(sound.id);
    return serializeSound(sound, m.usage, { ...m, rank: offset + index + 1 });
  }));
  return paginated(res, items, ordered.length, page, limit);
}));

router.get('/search', asyncHandler(async (req, res) => {
  const q = String(req.query.q || '').trim();
  const { page, limit, offset } = pagination(req);
  const where = {
    ...soundWhere(req),
    ...(q ? {
      OR: [
        { title: { contains: q, mode: 'insensitive' } },
        { category: { contains: q, mode: 'insensitive' } },
        { mood: { contains: q, mode: 'insensitive' } },
        { tags: { contains: q, mode: 'insensitive' } },
        { creator: { username: { contains: q.replace(/^@/, ''), mode: 'insensitive' } } },
        { creator: { display_name: { contains: q, mode: 'insensitive' } } },
      ],
    } : {}),
  };
  const rows = await prisma.sound.findMany({ where, orderBy: { created_at: 'desc' }, take: 300 });
  const metrics = await soundMetrics(rows, req.user.id);
  const ordered = [...rows].sort((a, b) => metrics.get(b.id).velocity_score - metrics.get(a.id).velocity_score);
  const pageRows = ordered.slice(offset, offset + limit);
  const items = await Promise.all(pageRows.map((sound) => {
    const m = metrics.get(sound.id);
    return serializeSound(sound, m.usage, m);
  }));
  return paginated(res, items, ordered.length, page, limit);
}));

router.post('/:id/favorite', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'bad_request', 'Invalid sound id');
  const sound = await prisma.sound.findUnique({ where: { id }, select: { id: true } });
  if (!sound) return fail(res, 404, 'not_found', 'Sound not found');
  await prisma.soundFavorite.upsert({
    where: { user_id_sound_id: { user_id: req.user.id, sound_id: id } },
    update: {},
    create: { user_id: req.user.id, sound_id: id },
  });
  const count = await prisma.soundFavorite.count({ where: { sound_id: id } });
  return res.json({ favorited: true, favorite_count: count });
}));

router.delete('/:id/favorite', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'bad_request', 'Invalid sound id');
  await prisma.soundFavorite.deleteMany({ where: { user_id: req.user.id, sound_id: id } });
  const count = await prisma.soundFavorite.count({ where: { sound_id: id } });
  return res.json({ favorited: false, favorite_count: count });
}));

router.get('/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'bad_request', 'Invalid sound id');
  const sound = await prisma.sound.findUnique({ where: { id } });
  if (!sound) return fail(res, 404, 'not_found', 'Sound not found');
  const { page, limit, offset } = pagination(req);
  const posts = await prisma.post.findMany({
    where: {
      sound_id: id, media_type: 'video', is_draft: false, moderation_hidden: false,
      author: { is_active: true, is_banned: false, deleted_at: null },
    },
    orderBy: { created_at: 'desc' }, take: 200,
  });
  const visible = [];
  for (const p of posts) {
    if (await canViewPost(null, p, req.user.id) && !(await isBlocked(null, req.user.id, p.user_id))) {
      visible.push(p);
    }
  }
  const pagePosts = visible.slice(offset, offset + limit);
  const pageIds = pagePosts.map((p) => p.id);
  const [myLikes, mySaves, myFollows, myReactions, reactionRows] = await Promise.all([
    prisma.like.findMany({ where: { user_id: req.user.id, post_id: { in: pageIds } }, select: { post_id: true } }),
    prisma.savedPost.findMany({ where: { user_id: req.user.id, post_id: { in: pageIds } }, select: { post_id: true } }),
    prisma.follow.findMany({
      where: { follower_id: req.user.id, following_id: { in: [...new Set(pagePosts.map((p) => p.user_id))] } },
      select: { following_id: true },
    }),
    prisma.reaction.findMany({ where: { user_id: req.user.id, post_id: { in: pageIds } }, select: { post_id: true, type: true } }),
    prisma.reaction.groupBy({ by: ['post_id', 'type'], where: { post_id: { in: pageIds } }, _count: { _all: true } }),
  ]);
  const likedIds = new Set(myLikes.map((r) => r.post_id));
  const savedIds = new Set(mySaves.map((r) => r.post_id));
  const followingIds = new Set(myFollows.map((r) => r.following_id));
  const myReactionBy = new Map(myReactions.map((r) => [r.post_id, r.type]));
  const reactionsBy = new Map();
  for (const r of reactionRows) {
    if (!reactionsBy.has(r.post_id)) reactionsBy.set(r.post_id, {});
    reactionsBy.get(r.post_id)[r.type] = r._count._all;
  }
  const reels = [];
  for (const p of pagePosts) {
    const [author, media, likes, comments, shares, saves] = await Promise.all([
      prisma.user.findUnique({
        where: { id: p.user_id },
        select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
      }),
      prisma.media.findMany({
        where: { post_id: p.id },
        select: { id: true, kind: true, url: true, thumbnail_url: true, duration: true },
        orderBy: { id: 'asc' },
      }),
      prisma.like.count({ where: { post_id: p.id } }),
      prisma.comment.count({ where: { post_id: p.id } }),
      prisma.share.count({ where: { post_id: p.id } }),
      prisma.savedPost.count({ where: { post_id: p.id } }),
    ]);
    reels.push({
      id: p.id, user_id: p.user_id, caption: p.caption, media_type: p.media_type,
      visibility: p.visibility, view_count: p.view_count, like_count: likes,
      comment_count: comments, share_count: shares, save_count: saves,
      // Viewer state: without these the reel heart/bookmark/follow reset
      // to white when a reel is opened from its sound page.
      liked: likedIds.has(p.id), is_liked: likedIds.has(p.id),
      my_reaction: myReactionBy.get(p.id) || null,
      reactions: reactionsBy.get(p.id) || {},
      reaction_count: Object.values(reactionsBy.get(p.id) || {}).reduce((n, c) => n + c, 0),
      saved: savedIds.has(p.id), is_saved: savedIds.has(p.id),
      is_following: followingIds.has(p.user_id),
      author: authorSummary(author), media, created_at: p.created_at,
    });
  }
  const metrics = await soundMetrics([sound], req.user.id);
  const m = metrics.get(sound.id);
  return res.json({
    sound: await serializeSound(sound, visible.length, m),
    reels: { items: reels, page, limit, total: visible.length, hasMore: page * limit < visible.length },
  });
}));

module.exports = router;
module.exports.router = router;
