// Admin — stats, users (suspend/ban/restore/verify), posts, groups,
// reports review, audit logs.
// Roles (contract): support = read-only stats/reports; moderator = stats,
// reports, posts delete, audit logs, user suspend/verify; admin/super_admin
// = everything including ban/restore. Ordinary users get 403 on every route.
'use strict';

const express = require('express');
const {
  getDb, fail, asyncHandler, pagination, paginated, parseId, nowIso,
  requireAuth, requireRole, publicUser, authorSummary,
} = require('../services/_shims');
const { disconnectSessionSockets } = require('../socket');

const router = express.Router();
router.use(requireAuth);

const readOnly = requireRole('support', 'moderator', 'admin', 'super_admin');
const moderator = requireRole('moderator', 'admin', 'super_admin');
const adminOnly = requireRole('admin', 'super_admin');

async function audit(db, userId, action, details, ip) {
  try {
    await db.auditLog.create({
      data: {
        user_id: userId,
        action,
        details: typeof details === 'string' ? details : JSON.stringify(details || {}),
        ip: ip || null,
      },
    });
  } catch (e) {
    // Audit must never break the admin action itself.
    console.error('[admin] audit log failed:', e.message);
  }
}

// GET /admin/stats — support read-only allowed.
router.get('/stats', readOnly, asyncHandler(async (req, res) => {
  const db = getDb();
  const [usersTotal, usersActive, usersBanned, usersSuspended, usersVerified] = await Promise.all([
    db.user.count(),
    db.user.count({ where: { is_active: true, is_banned: false, deleted_at: null } }),
    db.user.count({ where: { is_banned: true } }),
    db.user.count({ where: { is_active: false, is_banned: false } }),
    db.user.count({ where: { is_verified: true } }),
  ]);
  const [postsTotal, postsVideos, postsDrafts] = await Promise.all([
    db.post.count(),
    db.post.count({ where: { media_type: 'video' } }),
    db.post.count({ where: { is_draft: true } }),
  ]);
  const [comments, likes, groupsTotal, groupsPublic, groupsPrivate, groupsHidden] = await Promise.all([
    db.comment.count(),
    db.like.count(),
    db.group.count(),
    db.group.count({ where: { privacy: 'public' } }),
    db.group.count({ where: { privacy: 'private' } }),
    db.group.count({ where: { privacy: 'hidden' } }),
  ]);
  const [conversations, messages, stories, reportsTotal, reportsOpen, sessions] = await Promise.all([
    db.conversation.count(),
    db.message.count(),
    db.story.count(),
    db.report.count(),
    db.report.count({ where: { status: 'open' } }),
    db.session.count({ where: { revoked: false } }),
  ]);
  return res.json({
    users: { total: usersTotal, active: usersActive, banned: usersBanned, suspended: usersSuspended, verified: usersVerified },
    posts: { total: postsTotal, videos: postsVideos, drafts: postsDrafts },
    comments,
    likes,
    groups: { total: groupsTotal, public: groupsPublic, private: groupsPrivate, hidden: groupsHidden },
    conversations,
    messages,
    stories,
    reports: { total: reportsTotal, open: reportsOpen },
    sessions,
  });
}));

// GET /admin/users — moderator+.
router.get('/users', moderator, asyncHandler(async (req, res) => {
  const db = getDb();
  const { page, limit, offset } = pagination(req);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const role = typeof req.query.role === 'string' ? req.query.role : '';
  const status = typeof req.query.status === 'string' ? req.query.status : '';
  const where = {};
  if (q) {
    where.OR = [
      { username: { contains: q, mode: 'insensitive' } },
      { email: { contains: q, mode: 'insensitive' } },
      { display_name: { contains: q, mode: 'insensitive' } },
    ];
  }
  if (['user', 'support', 'moderator', 'admin', 'super_admin'].includes(role)) where.role = role;
  if (status === 'banned') where.is_banned = true;
  if (status === 'suspended') { where.is_active = false; where.is_banned = false; }
  if (status === 'active') { where.is_active = true; where.is_banned = false; }
  const total = await db.user.count({ where });
  const rows = await db.user.findMany({
    where,
    orderBy: { created_at: 'desc' },
    take: limit,
    skip: offset,
  });
  return paginated(res, rows.map(publicUser), total, page, limit);
}));

function adminUserAction(action, allowedRoles, mutate) {
  return [allowedRoles, asyncHandler(async (req, res) => {
    const db = getDb();
    const id = parseId(req.params.id);
    if (!id) return fail(res, 400, 'validation_error', 'Invalid user id');
    const user = await db.user.findUnique({ where: { id } });
    if (!user) return fail(res, 404, 'not_found', 'User not found');
    if (user.id === req.user.id) return fail(res, 400, 'validation_error', 'Cannot act on your own account');
    if (user.role === 'super_admin' && req.user.role !== 'super_admin') {
      return fail(res, 403, 'forbidden', 'Only a super_admin can act on a super_admin');
    }
    await mutate(db, id);
    audit(db, req.user.id, `admin.user.${action}`, { targetUserId: id }, req.ip);
    return res.json(publicUser(await db.user.findUnique({ where: { id } })));
  })];
}

// POST /admin/users/:id/suspend — moderator+ (is_active = 0).
router.post('/users/:id/suspend', ...adminUserAction('suspend', moderator, async (db, id) => {
  await db.user.update({ where: { id }, data: { is_active: false } });
  await db.session.updateMany({ where: { user_id: id, revoked: false }, data: { revoked: true, revoked_reason: 'admin_suspend' } });
  disconnectSessionSockets({ userId: id });
}));

// POST /admin/users/:id/ban — admin+ (is_banned = 1, is_active = 0).
router.post('/users/:id/ban', ...adminUserAction('ban', adminOnly, async (db, id) => {
  await db.user.update({ where: { id }, data: { is_banned: true, is_active: false } });
  await db.session.updateMany({ where: { user_id: id, revoked: false }, data: { revoked: true, revoked_reason: 'admin_ban' } });
  disconnectSessionSockets({ userId: id });
}));

// POST /admin/users/:id/restore — admin+ (clears ban + suspension).
router.post('/users/:id/restore', ...adminUserAction('restore', adminOnly, async (db, id) => {
  await db.user.update({ where: { id }, data: { is_banned: false, is_active: true } });
}));

// POST /admin/users/:id/verify — moderator+.
router.post('/users/:id/verify', ...adminUserAction('verify', moderator, async (db, id) => {
  await db.user.update({ where: { id }, data: { is_verified: true, verified_permanent: true } });
}));

// GET /admin/posts — moderator+.
router.get('/posts', moderator, asyncHandler(async (req, res) => {
  const db = getDb();
  const { page, limit, offset } = pagination(req);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const where = q ? { caption: { contains: q, mode: 'insensitive' } } : {};
  const total = await db.post.count({ where });
  const rows = await db.post.findMany({
    where,
    orderBy: { created_at: 'desc' },
    take: limit,
    skip: offset,
  });
  const items = [];
  for (const p of rows) {
    items.push({
      ...p,
      // Legacy wire format: is_draft is 0/1 — keep it that way.
      is_draft: p.is_draft ? 1 : 0,
      author: await authorSummary(db, p.user_id),
    });
  }
  return paginated(res, items, total, page, limit);
}));

// DELETE /admin/posts/:id — moderator+.
// FKs are ON DELETE CASCADE, so deleting the post removes its likes,
// comments, shares, saves, hides, views, hashtags, mentions and media.
router.delete('/posts/:id', moderator, asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid post id');
  const post = await db.post.findUnique({ where: { id } });
  if (!post) return fail(res, 404, 'not_found', 'Post not found');
  await db.post.delete({ where: { id } });
  audit(db, req.user.id, 'admin.post.delete', { postId: id }, req.ip);
  return res.json({ deleted: true, id });
}));

// GET /admin/groups — moderator+.
router.get('/groups', moderator, asyncHandler(async (req, res) => {
  const db = getDb();
  const { page, limit, offset } = pagination(req);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const where = q
    ? {
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { description: { contains: q, mode: 'insensitive' } },
        ],
      }
    : {};
  const total = await db.group.count({ where });
  const rows = await db.group.findMany({
    where,
    orderBy: { created_at: 'desc' },
    take: limit,
    skip: offset,
  });
  const items = [];
  for (const g of rows) {
    items.push({
      ...g,
      owner: await authorSummary(db, g.owner_id),
      memberCount: await db.groupMember.count({ where: { group_id: g.id, status: 'active' } }),
    });
  }
  return paginated(res, items, total, page, limit);
}));

// GET /admin/reports — support read-only allowed.
router.get('/reports', readOnly, asyncHandler(async (req, res) => {
  const db = getDb();
  const { page, limit, offset } = pagination(req);
  const status = typeof req.query.status === 'string' ? req.query.status : '';
  const where = ['open', 'reviewed', 'actioned', 'dismissed'].includes(status) ? { status } : {};
  const total = await db.report.count({ where });
  const rows = await db.report.findMany({
    where,
    orderBy: { created_at: 'desc' },
    take: limit,
    skip: offset,
  });
  const items = [];
  for (const r of rows) {
    items.push({
      ...r,
      reporter: r.reporter_id ? await authorSummary(db, r.reporter_id) : null,
    });
  }
  return paginated(res, items, total, page, limit);
}));

// POST /admin/reports/:id/review — moderator+; {status: reviewed|actioned|dismissed}.
router.post('/reports/:id/review', moderator, asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  const status = req.body && req.body.status;
  if (!id) return fail(res, 400, 'validation_error', 'Invalid report id');
  if (!['reviewed', 'actioned', 'dismissed'].includes(status)) {
    return fail(res, 400, 'validation_error', 'status must be reviewed, actioned or dismissed');
  }
  const report = await db.report.findUnique({ where: { id } });
  if (!report) return fail(res, 404, 'not_found', 'Report not found');
  const updated = await db.report.update({ where: { id }, data: { status } });
  audit(db, req.user.id, 'admin.report.review', { reportId: id, status }, req.ip);
  return res.json(updated);
}));

// GET /admin/audit-logs — moderator+.
router.get('/audit-logs', moderator, asyncHandler(async (req, res) => {
  const db = getDb();
  const { page, limit, offset } = pagination(req);
  const total = await db.auditLog.count();
  const rows = await db.auditLog.findMany({
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    take: limit,
    skip: offset,
  });
  const items = [];
  for (const r of rows) {
    items.push({
      ...r,
      user: r.user_id ? await authorSummary(db, r.user_id) : null,
    });
  }
  return paginated(res, items, total, page, limit);
}));

module.exports = router;
module.exports.router = router;
