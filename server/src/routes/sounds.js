// Sounds — TikTok-style reusable audio.
// GET /sounds/trending        most-used sounds (studio picker)
// GET /sounds/search?q=       search by title / creator username
// GET /sounds/:id             sound page: identity + reels using it
'use strict';

const express = require('express');
const prisma = require('../db/prisma');
const { requireAuth } = require('../middleware/auth');
const { asyncHandler, pagination, paginated, parseId, fail, canViewPost, isBlocked } = require('../services/_shims');
const { serializeSound } = require('../services/sounds');
const { authorSummary } = require('../utils/users');

const router = express.Router();
router.use(requireAuth);

async function withUsage(sounds) {
  if (!sounds.length) return [];
  const counts = await prisma.post.groupBy({
    by: ['sound_id'],
    where: { sound_id: { in: sounds.map((s) => s.id) }, is_draft: false, moderation_hidden: false },
    _count: { sound_id: true },
  });
  const map = new Map(counts.map((c) => [c.sound_id, c._count.sound_id]));
  return Promise.all(sounds.map((s) => serializeSound(s, map.get(s.id) || 0)));
}

// GET /sounds/trending — by usage count desc, then newest.
router.get('/trending', asyncHandler(async (req, res) => {
  const { page, limit, offset } = pagination(req);
  const grouped = await prisma.post.groupBy({
    by: ['sound_id'],
    where: { sound_id: { not: null }, is_draft: false, moderation_hidden: false },
    _count: { sound_id: true },
    orderBy: { _count: { sound_id: 'desc' } },
    take: 200,
  });
  const ids = grouped.map((g) => g.sound_id);
  const rows = ids.length
    ? await prisma.sound.findMany({ where: { id: { in: ids } } })
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ordered = ids.map((id) => byId.get(id)).filter(Boolean);
  const total = ordered.length;
  const items = await withUsage(ordered.slice(offset, offset + limit));
  return paginated(res, items, total, page, limit);
}));

// GET /sounds/search?q=
router.get('/search', asyncHandler(async (req, res) => {
  const q = String(req.query.q || '').trim();
  const { page, limit, offset } = pagination(req);
  if (!q) return paginated(res, [], 0, page, limit);
  const where = {
    OR: [
      { title: { contains: q, mode: 'insensitive' } },
      { creator: { username: { contains: q.replace(/^@/, ''), mode: 'insensitive' } } },
      { creator: { display_name: { contains: q, mode: 'insensitive' } } },
    ],
  };
  const [total, rows] = await Promise.all([
    prisma.sound.count({ where }),
    prisma.sound.findMany({ where, orderBy: { created_at: 'desc' }, take: limit, skip: offset }),
  ]);
  return paginated(res, await withUsage(rows), total, page, limit);
}));

// GET /sounds/:id — sound page payload + grid of reels using it
// (only reels the viewer may see; blocked authors excluded).
router.get('/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'bad_request', 'Invalid sound id');
  const sound = await prisma.sound.findUnique({ where: { id } });
  if (!sound) return fail(res, 404, 'not_found', 'Sound not found');
  const { page, limit, offset } = pagination(req);
  const posts = await prisma.post.findMany({
    where: {
      sound_id: id,
      media_type: 'video',
      is_draft: false,
      moderation_hidden: false,
      author: { is_active: true, is_banned: false, deleted_at: null },
    },
    orderBy: { created_at: 'desc' },
    take: 200,
  });
  const visible = [];
  for (const p of posts) {
    if (await canViewPost(null, p, req.user.id) && !(await isBlocked(null, req.user.id, p.user_id))) {
      visible.push(p);
    }
  }
  const pagePosts = visible.slice(offset, offset + limit);
  const reels = [];
  for (const p of pagePosts) {
    const [author, media, likes, comments] = await Promise.all([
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
    ]);
    reels.push({
      id: p.id,
      user_id: p.user_id,
      caption: p.caption,
      media_type: p.media_type,
      visibility: p.visibility,
      view_count: p.view_count,
      like_count: likes,
      comment_count: comments,
      author: authorSummary(author),
      media,
      created_at: p.created_at,
    });
  }
  return res.json({
    sound: await serializeSound(sound, visible.length),
    reels: {
      items: reels,
      page,
      limit,
      total: visible.length,
      hasMore: page * limit < visible.length,
    },
  });
}));

module.exports = router;
module.exports.router = router;
