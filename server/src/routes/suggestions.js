'use strict';

// Feed suggestions (Facebook-style): People you may know + suggested
// public-group posts + persisted dismissals. Mounted at /api/suggestions
// by the app.js route auto-loader.
const express = require('express');
const { requireAuth } = require('../middleware/auth');
const suggestions = require('../services/suggestions');
const { serializePost } = require('./posts');

const router = express.Router();
router.use(requireAuth);

const clampLimit = (raw, fallback, max) => {
  const n = parseInt(raw, 10);
  return Number.isInteger(n) ? Math.min(max, Math.max(1, n)) : fallback;
};

router.get('/people', async (req, res, next) => {
  try {
    const limit = clampLimit(req.query.limit, 12, 50);
    res.json(await suggestions.peopleSuggestions(req.userId, limit));
  } catch (err) { next(err); }
});

router.get('/group-posts', async (req, res, next) => {
  try {
    const limit = clampLimit(req.query.limit, 6, 20);
    const rows = await suggestions.suggestedGroupPosts(req.userId, limit);
    const items = [];
    for (const row of rows) {
      const { _count, group, hashtags, ...rest } = row.post;
      const post = await serializePost({
        ...rest,
        like_count: _count.likes,
        comment_count: _count.comments,
        share_count: _count.shares,
      }, req.userId);
      items.push({
        post,
        group: row.group,
        friends_in_group: row.friends_in_group,
        friend_members: row.friend_members,
        reason: row.reason,
      });
    }
    res.json({ items });
  } catch (err) { next(err); }
});

router.post('/dismiss', async (req, res, next) => {
  try {
    const { kind, target_id: targetId } = req.body || {};
    const ok = await suggestions.dismiss(req.userId, kind, targetId);
    if (!ok) return res.status(400).json({ error: { code: 'bad_request', message: 'Invalid dismissal' } });
    return res.json({ ok: true });
  } catch (err) { return next(err); }
});

module.exports = router;
