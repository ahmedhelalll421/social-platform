// Media status — ffmpeg transcode pipeline (server/src/services/transcode.js).
//   GET /api/media/:id/status — {id, status, renditions, thumbnail_url,
//     duration, width, height, url} for a media row.
// A media row is visible to its owner, and to anyone who can view the post
// it belongs to (public / followers / own). Standalone media (no post) is
// owner-only.
'use strict';

const express = require('express');
const {
  getDb, fail, asyncHandler, parseId, requireAuth,
} = require('../services/_shims');
const { upload, enforceKindLimits, checkImageMagic, persistUploads, publicUrlFor, kindOf } = require('../middleware/upload');

const router = express.Router();
router.use(requireAuth);

// POST /api/media — upload a standalone image (e.g. a group cover) and get
// back its public URL. Images only; stored as a Media row with no post
// attached (owner-only visibility, same rule as the status endpoint).
router.post(
  '/',
  upload.single('file'),
  enforceKindLimits,
  checkImageMagic,
  persistUploads,
  asyncHandler(async (req, res) => {
    const prisma = getDb();
    const file = req.file;
    if (!file) return fail(res, 400, 'validation_error', 'No file uploaded');
    if (kindOf(file.mimetype) !== 'image') {
      return fail(res, 400, 'validation_error', 'Only images are supported here');
    }
    const media = await prisma.media.create({
      data: {
        post_id: null,
        user_id: req.user.id,
        kind: 'image',
        url: publicUrlFor(file),
        mime: file.mimetype,
        size: file.size,
      },
    });
    return res.status(201).json({ id: media.id, url: media.url, kind: media.kind });
  })
);

function parseRenditions(row) {
  if (!row.renditions) return null;
  try {
    return JSON.parse(row.renditions);
  } catch (_) {
    return null;
  }
}

router.get('/:id/status', asyncHandler(async (req, res) => {
  const prisma = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid media id');
  const row = await prisma.media.findUnique({ where: { id } });
  if (!row) return fail(res, 404, 'not_found', 'Media not found');
  if (row.user_id !== req.user.id && row.post_id) {
    const post = await prisma.post.findUnique({ where: { id: row.post_id } });
    if (!post) return fail(res, 404, 'not_found', 'Media not found');
    const followRow = await prisma.follow.findUnique({
      where: {
        follower_id_following_id: { follower_id: req.user.id, following_id: post.user_id },
      },
      select: { id: true },
    });
    const isFollower = !!followRow;
    let isSubscriber = false;
    if (post.visibility === 'subscribers') {
      const sub = await prisma.creatorSubscription.findFirst({
        where: {
          subscriber_id: req.user.id,
          creator_id: post.user_id,
          status: { in: ['active', 'cancelled'] },
          expires_at: { gt: new Date() },
        },
        select: { id: true },
      }).catch(() => null);
      isSubscriber = !!sub;
    }
    const visible =
      !post.is_draft &&
      (post.visibility === 'public' ||
        (post.visibility === 'followers' && isFollower) ||
        (post.visibility === 'subscribers' && isSubscriber) ||
        post.user_id === req.user.id);
    if (!visible) return fail(res, 404, 'not_found', 'Media not found');
  } else if (row.user_id !== req.user.id) {
    return fail(res, 404, 'not_found', 'Media not found');
  }
  return res.json({
    id: row.id,
    postId: row.post_id,
    kind: row.kind,
    url: row.url,
    status: row.status || 'ready',
    renditions: parseRenditions(row),
    thumbnailUrl: row.thumbnail_url,
    duration: row.duration,
    width: row.width,
    height: row.height,
    error: row.error || null,
  });
}));

module.exports = router;
module.exports.router = router;
module.exports.parseRenditions = parseRenditions;
