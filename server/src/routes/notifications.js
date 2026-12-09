// Notifications — list, unread count, mark one/all read.
// Preferences live in user_settings (GET /notifications/preferences and
// PATCH /users/me/settings belong to the core users routes per contract).
'use strict';

const express = require('express');
const {
  getDb, fail, asyncHandler, pagination, paginated, parseId,
  requireAuth,
} = require('../services/_shims');
const { getSocketIo, emitUnreadCount, fetchNotificationActor, fetchNotificationActors } = require('../services/notifications');

// Push the fresh unread count to every tab/device of this user so badges
// stay correct after a mark-read anywhere.
function pushCount(userId) {
  const io = getSocketIo();
  if (io) emitUnreadCount(io, userId);
}

const router = express.Router();
router.use(requireAuth);

async function notificationJson(db, n) {
  return {
    ...n,
    // Legacy wire format: is_read is 0/1 (SQLite) — keep it that way.
    is_read: n.is_read ? 1 : 0,
    // System events (actor_id null) ship the platform identity, deleted
    // actors ship "Deleted user" — never null/"Unknown".
    actor: await fetchNotificationActor(db, n.actor_id),
    isRead: !!n.is_read,
  };
}

// GET /notifications — newest first. Supports ?cursor=<lastId> keyset
// pagination (stable + O(limit) at any depth, unlike OFFSET which scans
// and discards); ?page keeps working for existing clients. Response
// always carries next_cursor (null when the list is exhausted).
router.get('/', asyncHandler(async (req, res) => {
  const prisma = getDb();
  const { page, limit, offset } = pagination(req);
  const unreadOnly = req.query.unread === 'true';
  const cursor = parseInt(req.query.cursor, 10);
  const useCursor = Number.isInteger(cursor) && cursor > 0;
  const where = {
    user_id: req.user.id,
    ...(unreadOnly ? { is_read: false } : {}),
    ...(useCursor ? { id: { lt: cursor } } : {}),
  };
  const total = await prisma.notification.count({
    where: { user_id: req.user.id, ...(unreadOnly ? { is_read: false } : {}) },
  });
  const rows = await prisma.notification.findMany({
    where,
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    ...(useCursor ? {} : { skip: offset }),
  });
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const actors = await fetchNotificationActors(prisma, pageRows.map((n) => n.actor_id));
  const items = pageRows.map((n) => ({
    ...n,
    is_read: n.is_read ? 1 : 0,
    actor: actors.get(n.actor_id || null),
    isRead: !!n.is_read,
  }));
  return res.json({
    items, total, page, limit,
    hasMore,
    next_cursor: hasMore && pageRows.length ? pageRows[pageRows.length - 1].id : null,
  });
}));

// GET /notifications/preferences — notification prefs from user_settings.
// (Contract path; the same data is also served at GET /users/me/settings.
// The client defines this call in api.ts but currently reads settings via
// /users/me/settings instead.)
// Legacy wire format: the notify_* flags are 0/1 (SQLite integers) —
// must match GET /users/me/settings exactly (see routes/users.js).
const NOTIFY_FLAGS = ['notify_follow', 'notify_like', 'notify_comment', 'notify_mention', 'notify_message', 'notify_group'];
function settingsJson(row) {
  const { user_id, created_at, updated_at, ...settings } = row;
  for (const f of NOTIFY_FLAGS) {
    if (typeof settings[f] === 'boolean') settings[f] = settings[f] ? 1 : 0;
  }
  return settings;
}

router.get('/preferences', asyncHandler(async (req, res) => {
  const prisma = getDb();
  const row = await prisma.userSetting.findUnique({ where: { user_id: req.user.id } });
  if (!row) return res.json({});
  return res.json(settingsJson(row));
}));

// GET /notifications/unread-count
router.get('/unread-count', asyncHandler(async (req, res) => {
  const prisma = getDb();
  const count = await prisma.notification.count({
    where: { user_id: req.user.id, is_read: false },
  });
  return res.json({ userId: req.user.id, unreadCount: count });
}));

// POST /notifications/:id/read
router.post('/:id/read', asyncHandler(async (req, res) => {
  const prisma = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid notification id');
  const n = await prisma.notification.findUnique({ where: { id } });
  if (!n) return fail(res, 404, 'not_found', 'Notification not found');
  if (n.user_id !== req.user.id) return fail(res, 403, 'forbidden', 'Not your notification');
  const updated = await prisma.notification.update({
    where: { id },
    data: { is_read: true },
  });
  pushCount(req.user.id);
  return res.json(await notificationJson(prisma, updated));
}));

// POST /notifications/read-all
router.post('/read-all', asyncHandler(async (req, res) => {
  const prisma = getDb();
  const info = await prisma.notification.updateMany({
    where: { user_id: req.user.id, is_read: false },
    data: { is_read: true },
  });
  pushCount(req.user.id);
  return res.json({ readAll: true, updated: info.count });
}));

module.exports = router;
module.exports.router = router;
