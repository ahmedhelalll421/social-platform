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
const { createNotification } = require('../services/notifications');
const { groupedReports, setTargetHidden, autoHideThreshold } = require('../services/reports');
const { TRIAL_DAYS, DAY_MS } = require('../services/verificationTrial');
const { getAudience, getUserInsights, publicInsights } = require('../services/interests');
const { getSiteSettings, updateSiteSettings } = require('../services/siteSettings');
const gmailCfg = require('../services/gmailConfig');
const { sendMailDirect } = require('../services/mail');

const router = express.Router();

function publicBaseUrl(req) {
  return (process.env.CLIENT_ORIGIN || process.env.RENDER_EXTERNAL_URL
    || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
}

// GET /admin/gmail-oauth/callback — Google OAuth redirect (no bearer token;
// signed state identifies the super_admin who started the connect flow).
router.get('/gmail-oauth/callback', asyncHandler(async (req, res) => {
  const base = publicBaseUrl(req);
  const failRedirect = (msg) => res.redirect(`${base}/admin?tab=site&gmail=error&message=${encodeURIComponent(msg)}`);
  const state = gmailCfg.verifyState(req.query.state);
  if (!state) return failRedirect('Invalid or expired connect link. Start again from Site Settings.');
  if (req.query.error) return failRedirect(`Google consent was not completed (${req.query.error}).`);
  if (!req.query.code) return failRedirect('Google did not return an authorization code.');
  const db = getDb();
  const user = await db.user.findUnique({ where: { id: state.uid } }).catch(() => null);
  if (!user || user.role !== 'super_admin' || user.deleted_at) return failRedirect('Only a super admin can connect Gmail.');
  try {
    const cfg = await gmailCfg.getGmailConfig();
    if (!cfg.configured) return failRedirect('Save the Client ID, Client Secret and sender email first.');
    const refreshToken = await gmailCfg.exchangeCode(cfg, String(req.query.code), base);
    await gmailCfg.saveRefreshToken(refreshToken, user.id);
    await audit(db, user.id, 'admin.gmail_email.connect', { sender: cfg.sender }, req.ip);
    return res.redirect(`${base}/admin?tab=site&gmail=connected`);
  } catch (e) {
    return failRedirect(e.message || 'Gmail connect failed.');
  }
}));

router.use(requireAuth);

const readOnly = requireRole('support', 'moderator', 'admin', 'super_admin');
const moderator = requireRole('moderator', 'admin', 'super_admin');
const adminOnly = requireRole('admin', 'super_admin');
const superAdminOnly = requireRole('super_admin');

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

// GET /admin/overview — dashboard KPIs, 30-day series, queues, activity, health.
router.get('/overview', readOnly, asyncHandler(async (req, res) => {
  const db = getDb();
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const weekAgo = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
  const twoWeeksAgo = new Date(now.getTime() - 14 * 24 * 3600 * 1000);
  const thirtyAgo = new Date(startToday.getTime() - 29 * 24 * 3600 * 1000);
  const alive = { deleted_at: null };
  const [
    usersTotal, usersActive, newToday, newWeek, posts, videos, comments, likes,
    groups, reportsOpen, verificationPending, trialsActive, sessionsActive,
    signupRows, postRows, recentLogs,
    commentRows, likeRows, reportCategoryRows, verifStatusRows,
    trialsTotal, verifiedTotal, priceSetting, topPostRows,
    prevUsers, prevPosts, prevComments, prevLikes,
  ] = await Promise.all([
    db.user.count({ where: alive }),
    db.user.count({ where: { ...alive, is_active: true, is_banned: false } }),
    db.user.count({ where: { ...alive, created_at: { gte: startToday } } }),
    db.user.count({ where: { ...alive, created_at: { gte: weekAgo } } }),
    db.post.count({ where: { is_draft: false } }),
    db.post.count({ where: { media_type: 'video', is_draft: false } }),
    db.comment.count(),
    db.like.count(),
    db.group.count(),
    db.report.count({ where: { status: 'open' } }),
    db.verificationRequest.count({ where: { status: 'pending' } }),
    db.user.count({ where: { ...alive, verification_trial_ends_at: { gt: now }, verified_permanent: false } }),
    db.session.count({ where: { revoked: false } }),
    db.user.findMany({ where: { created_at: { gte: thirtyAgo } }, select: { created_at: true } }),
    db.post.findMany({ where: { created_at: { gte: thirtyAgo }, is_draft: false }, select: { created_at: true } }),
    db.auditLog.findMany({ orderBy: [{ created_at: 'desc' }, { id: 'desc' }], take: 10 }),
    db.comment.findMany({ where: { created_at: { gte: thirtyAgo } }, select: { created_at: true } }),
    db.like.findMany({ where: { created_at: { gte: thirtyAgo } }, select: { created_at: true } }),
    db.report.groupBy({ by: ['category'], where: { status: 'open' }, _count: { _all: true } }),
    db.verificationRequest.groupBy({ by: ['status'], _count: { _all: true } }),
    db.user.count({ where: { ...alive, verification_trial_started_at: { not: null } } }),
    db.user.count({ where: { ...alive, verified_permanent: true } }),
    db.appSetting.findUnique({ where: { key: 'verification_price' } }),
    db.post.findMany({
      where: { is_draft: false, moderation_hidden: false },
      orderBy: [{ likes: { _count: 'desc' } }, { view_count: 'desc' }],
      take: 5,
      select: {
        id: true, caption: true, media_type: true, view_count: true, created_at: true,
        author: { select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true } },
        media: { take: 1, select: { url: true, kind: true, thumbnail_url: true } },
        _count: { select: { likes: true, comments: true } },
      },
    }),
    // Previous 7-day window (for ▲▼ deltas vs the last 7 days).
    db.user.count({ where: { ...alive, created_at: { gte: twoWeeksAgo, lt: weekAgo } } }),
    db.post.count({ where: { is_draft: false, created_at: { gte: twoWeeksAgo, lt: weekAgo } } }),
    db.comment.count({ where: { created_at: { gte: twoWeeksAgo, lt: weekAgo } } }),
    db.like.count({ where: { created_at: { gte: twoWeeksAgo, lt: weekAgo } } }),
  ]);
  const days = [];
  for (let i = 29; i >= 0; i -= 1) {
    const d = new Date(startToday.getTime() - i * 24 * 3600 * 1000);
    days.push({ date: d.toISOString().slice(0, 10), signups: 0, posts: 0, comments: 0, likes: 0 });
  }
  const bucket = (rows, key) => {
    for (const r of rows) {
      const day = days.find((x) => x.date === new Date(r.created_at).toISOString().slice(0, 10));
      if (day) day[key] += 1;
    }
  };
  bucket(signupRows, 'signups');
  bucket(postRows, 'posts');
  bucket(commentRows, 'comments');
  bucket(likeRows, 'likes');
  // Last-7-days vs previous-7-days deltas for KPI cards.
  const last7 = (key) => days.slice(-7).reduce((a, d) => a + d[key], 0);
  const delta = (current, previous) => ({
    current,
    previous,
    pct: previous === 0 ? (current === 0 ? 0 : 100) : Math.round(((current - previous) / previous) * 100),
  });
  const deltas = {
    users: delta(last7('signups'), prevUsers),
    posts: delta(last7('posts'), prevPosts),
    comments: delta(last7('comments'), prevComments),
    likes: delta(last7('likes'), prevLikes),
  };
  const reportsByCategory = reportCategoryRows
    .map((r) => ({ category: r.category || 'other', count: r._count._all }))
    .sort((a, b) => b.count - a.count);
  const verifByStatus = Object.fromEntries(verifStatusRows.map((r) => [r.status, r._count._all]));
  const priceNumber = parseFloat(String(priceSetting?.value || '').replace(/[^\d.]/g, ''));
  const verification = {
    pending: verifByStatus.pending || 0,
    approved: verifByStatus.approved || 0,
    rejected: verifByStatus.rejected || 0,
    trials_active: trialsActive,
    trials_total: trialsTotal,
    verified_total: verifiedTotal,
    price: priceSetting?.value || '',
    // Indicative only: approved requests × numeric price (manual payments).
    revenue_estimate: Number.isFinite(priceNumber) && priceNumber > 0
      ? Math.round(priceNumber * (verifByStatus.approved || 0)) : null,
  };
  const topContent = topPostRows.map((p) => ({
    id: p.id,
    caption: (p.caption || '').slice(0, 120),
    media_type: p.media_type,
    view_count: p.view_count,
    likes: p._count.likes,
    comments: p._count.comments,
    created_at: p.created_at,
    author: p.author,
    image_url: p.media?.[0]?.thumbnail_url || (p.media?.[0]?.kind === 'image' ? p.media[0].url : null),
  }));
  const activity = [];
  for (const r of recentLogs) activity.push(await enrichLog(db, r));
  let dbOk = true;
  try { await db.$queryRaw`SELECT 1`; } catch { dbOk = false; }
  return res.json({
    kpis: {
      users_total: usersTotal, users_active: usersActive,
      new_users_today: newToday, new_users_week: newWeek,
      posts, videos, comments, likes, groups,
      reports_open: reportsOpen, verification_pending: verificationPending,
      trials_active: trialsActive, sessions_active: sessionsActive,
    },
    series: days,
    deltas,
    reports_by_category: reportsByCategory,
    verification,
    top_content: topContent,
    recent_activity: activity,
    algorithm: await (async () => {
      const rows = await db.reelWatchEvent.findMany({
        where: { created_at: { gte: weekAgo } },
        select: { completion_rate: true, skipped: true, replay_count: true, watch_seconds: true, post: { select: { view_count: true } } },
        take: 5000,
      }).catch(() => []);
      const avg = rows.length ? rows.reduce((a, r) => a + Math.min(1, r.completion_rate || 0), 0) / rows.length : 0;
      return {
        watch_events_7d: rows.length,
        avg_completion_rate: Number(avg.toFixed(3)),
        skip_rate: rows.length ? Number((rows.filter((r) => r.skipped).length / rows.length).toFixed(3)) : 0,
        replays_7d: rows.reduce((a, r) => a + (r.replay_count || 0), 0),
        watch_minutes_7d: Number((rows.reduce((a, r) => a + (r.watch_seconds || 0), 0) / 60).toFixed(1)),
        exploration_share: rows.length
          ? Number((rows.filter((r) => (r.post?.view_count || 0) < 25).length / rows.length).toFixed(3)) : 0,
        top_signals: [
          { key: 'completion', label: 'Completion', weight: 27 },
          { key: 'interest', label: 'Interest affinity', weight: 16 },
          { key: 'watch_ratio', label: 'Watch ratio', weight: 12 },
          { key: 'author', label: 'Author affinity', weight: 10 },
          { key: 'likes', label: 'Likes', weight: 10 },
          { key: 'freshness', label: 'Freshness', weight: 9 },
          { key: 'shares_saves', label: 'Shares + saves', weight: 16 },
        ],
      };
    })(),
    health: { api: 'ok', db: dbOk ? 'ok' : 'error', uptime_seconds: Math.round(process.uptime()), time: nowIso() },
  });
}));

/** Parse audit details + attach actor/target summaries for display. */
async function enrichLog(db, r) {
  let details = {};
  try { details = r.details ? JSON.parse(r.details) : {}; } catch { details = {}; }
  const targetId = details.targetUserId || null;
  return {
    id: r.id,
    action: r.action,
    details,
    created_at: r.created_at,
    actor: r.user_id ? await authorSummary(db, r.user_id) : null,
    target: targetId ? await authorSummary(db, targetId) : null,
  };
}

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
  // Deleted accounts are hidden by default; ?include_deleted=1 or status=deleted shows them.
  if (status === 'deleted') where.deleted_at = { not: null };
  else if (req.query.include_deleted !== '1') where.deleted_at = null;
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
    const NOTIFY = {
      suspend: 'Your account was suspended by an admin',
      ban: 'Your account was banned by an admin',
      restore: 'Your account was reactivated ✓',
      verify: 'Your account is now verified ✓',
      verify_email: 'Your account was activated by an admin — you can log in now ✓',
    };
    if (NOTIFY[action]) {
      await createNotification({
        recipientId: id, actorId: null, type: `admin_${action}`,
        entityType: 'user', entityId: id, body: NOTIFY[action],
      }).catch(() => {});
    }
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

// POST /admin/users/:id/verify-email — admin+ manually activates an
// account whose verification code could not be delivered (e.g. mail
// provider outage), so the user is not locked out of registration.
router.post('/users/:id/verify-email', ...adminUserAction('verify_email', adminOnly, async (db, id) => {
  await db.user.update({ where: { id }, data: { email_verified: true } });
  await db.emailVerification.updateMany({ where: { user_id: id, used: false }, data: { used: true } });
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
  const updated = await db.report.update({
    where: { id },
    data: { status, reviewed_by: req.user.id, reviewed_at: new Date() },
  });
  audit(db, req.user.id, 'admin.report.review', { reportId: id, status }, req.ip);
  if (status !== 'reviewed') {
    await createNotification({
      recipientId: report.reporter_id, actorId: null, type: 'report_outcome',
      entityType: 'report', entityId: id,
      body: status === 'dismissed'
        ? 'We reviewed your report and found no violation'
        : 'We reviewed your report and took action ✓ Thanks for reporting',
    }).catch(() => {});
  }
  return res.json(updated);
}));


// POST /admin/users/:id/unsuspend — moderator+ (alias of restore without unban semantics kept simple).
router.post('/users/:id/unsuspend', ...adminUserAction('restore', moderator, async (db, id) => {
  await db.user.update({ where: { id }, data: { is_active: true } });
}));

// POST /admin/users/:id/activate-trial — admin+ grants the free week from
// the profile (even if the user already used theirs: admin override).
router.post('/users/:id/activate-trial', adminOnly, asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid user id');
  const user = await db.user.findUnique({ where: { id } });
  if (!user || user.deleted_at) return fail(res, 404, 'not_found', 'User not found');
  if (user.role === 'super_admin' && req.user.role !== 'super_admin') {
    return fail(res, 403, 'forbidden', 'Only a super_admin can act on a super_admin');
  }
  if (user.verified_permanent) return fail(res, 400, 'already_verified', 'Account already has a permanent badge');
  const now = new Date();
  const ends = new Date(now.getTime() + TRIAL_DAYS * DAY_MS);
  const updated = await db.user.update({
    where: { id },
    data: {
      is_verified: true,
      verification_trial_started_at: now,
      verification_trial_ends_at: ends,
      verification_trial_reminder_sent_at: null,
      verification_trial_expired_notified_at: null,
    },
  });
  audit(db, req.user.id, 'admin.user.activate_trial', { targetUserId: id, ends_at: ends.toISOString() }, req.ip);
  await createNotification({
    recipientId: id, actorId: null, type: 'verification_trial_started',
    entityType: 'user', entityId: id,
    body: `An admin activated your free verification week — badge active for ${TRIAL_DAYS} days ✓`,
  }).catch(() => {});
  return res.json(publicUser(updated));
}));

// POST /admin/users/:id/role {role} — super_admin only, never self,
// never demote the last super_admin.
router.post('/users/:id/role', requireRole('super_admin'), asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  const role = req.body && req.body.role;
  if (!id) return fail(res, 400, 'validation_error', 'Invalid user id');
  if (!['user', 'support', 'moderator', 'admin', 'super_admin'].includes(role)) {
    return fail(res, 400, 'validation_error', 'Invalid role');
  }
  if (id === req.user.id) return fail(res, 400, 'validation_error', 'Cannot change your own role');
  const user = await db.user.findUnique({ where: { id } });
  if (!user || user.deleted_at) return fail(res, 404, 'not_found', 'User not found');
  if (user.role === 'super_admin' && role !== 'super_admin') {
    const supers = await db.user.count({ where: { role: 'super_admin', deleted_at: null } });
    if (supers <= 1) return fail(res, 400, 'last_super_admin', 'Cannot demote the last super_admin');
  }
  const updated = await db.user.update({ where: { id }, data: { role } });
  audit(db, req.user.id, 'admin.user.role', { targetUserId: id, from: user.role, to: role }, req.ip);
  await createNotification({
    recipientId: id, actorId: null, type: 'admin_role',
    entityType: 'user', entityId: id,
    body: `Your account role is now ${role}`,
  }).catch(() => {});
  return res.json(publicUser(updated));
}));

// GET /admin/reports/grouped?status=&type= — Facebook-style queue:
// one row per target, reporter count, preview snapshot.
router.get('/reports/grouped', readOnly, asyncHandler(async (req, res) => {
  const db = getDb();
  const { page, limit } = pagination(req);
  const status = typeof req.query.status === 'string' ? req.query.status : 'open';
  const type = typeof req.query.type === 'string' ? req.query.type : '';
  const { items, total } = await groupedReports(db, { status, targetType: type, page, limit });
  return paginated(res, items, total, page, limit);
}));

// GET/PUT /admin/reports/settings — auto-hide threshold.
router.get('/reports/settings', readOnly, asyncHandler(async (req, res) => {
  return res.json({ auto_hide_threshold: await autoHideThreshold(getDb()) });
}));
router.put('/reports/settings', adminOnly, asyncHandler(async (req, res) => {
  const db = getDb();
  const n = parseInt(req.body && req.body.auto_hide_threshold, 10);
  if (!Number.isInteger(n) || n < 2 || n > 1000) {
    return fail(res, 400, 'validation_error', 'auto_hide_threshold must be between 2 and 1000');
  }
  await db.appSetting.upsert({
    where: { key: 'report_auto_hide_threshold' },
    create: { key: 'report_auto_hide_threshold', value: String(n), updated_by: req.user.id },
    update: { value: String(n), updated_by: req.user.id },
  });
  audit(db, req.user.id, 'admin.reports.settings', { auto_hide_threshold: n }, req.ip);
  return res.json({ auto_hide_threshold: n });
}));

const REPORT_ACTIONS = ['dismiss', 'remove_content', 'warn_user', 'suspend_user', 'ban_user', 'restore_content'];
const OUTCOME_BODY = {
  dismiss: 'We reviewed your report and found the content does not violate our rules',
  remove_content: 'We reviewed your report and removed the violating content ✓ Thanks for reporting',
  warn_user: 'We reviewed your report and warned the account ✓',
  suspend_user: 'We reviewed your report and suspended the violating account ✓',
  ban_user: 'We reviewed your report and banned the violating account ✓',
  restore_content: 'We reviewed the reports and restored the content',
};

// POST /admin/reports/action {target_type, target_id, action}
// Applies to every open report on the target; reporters get the outcome.
router.post('/reports/action', moderator, asyncHandler(async (req, res) => {
  const db = getDb();
  const targetType = req.body && req.body.target_type;
  const targetId = parseInt(req.body && req.body.target_id, 10);
  const action = req.body && req.body.action;
  if (!REPORT_ACTIONS.includes(action)) return fail(res, 400, 'validation_error', 'Invalid action');
  if (!Number.isInteger(targetId)) return fail(res, 400, 'validation_error', 'Invalid target id');
  const open = await db.report.findMany({
    where: { target_type: targetType, target_id: targetId, status: 'open' },
  });
  if (!open.length) return fail(res, 404, 'not_found', 'No open reports for this target');
  const ownerId = open[0].target_owner_id;
  if (['suspend_user', 'ban_user'].includes(action) && req.user.role === 'moderator' && action === 'ban_user') {
    return fail(res, 403, 'forbidden', 'Only admin/super_admin can ban');
  }
  if (ownerId === req.user.id) return fail(res, 400, 'validation_error', 'Cannot act on your own content');
  const owner = ownerId ? await db.user.findUnique({ where: { id: ownerId } }) : null;
  if (owner && owner.role === 'super_admin' && req.user.role !== 'super_admin') {
    return fail(res, 403, 'forbidden', 'Only a super_admin can act on a super_admin');
  }

  if (action === 'remove_content') {
    if (targetType === 'user') return fail(res, 400, 'validation_error', 'Use suspend/ban for accounts');
    await setTargetHidden(db, targetType, targetId, true);
  } else if (action === 'restore_content') {
    await setTargetHidden(db, targetType, targetId, false);
  } else if (action === 'warn_user' && ownerId) {
    await createNotification({
      recipientId: ownerId, actorId: null, type: 'admin_warning',
      entityType: 'user', entityId: ownerId,
      body: '⚠️ Admin warning: your content violates community rules; repeat violations may suspend your account',
    }).catch(() => {});
  } else if (action === 'suspend_user' && ownerId) {
    await db.user.update({ where: { id: ownerId }, data: { is_active: false } });
    await db.session.updateMany({ where: { user_id: ownerId, revoked: false }, data: { revoked: true, revoked_reason: 'admin_suspend' } });
    disconnectSessionSockets({ userId: ownerId });
  } else if (action === 'ban_user' && ownerId) {
    await db.user.update({ where: { id: ownerId }, data: { is_banned: true, is_active: false } });
    await db.session.updateMany({ where: { user_id: ownerId, revoked: false }, data: { revoked: true, revoked_reason: 'admin_ban' } });
    disconnectSessionSockets({ userId: ownerId });
  }
  if (action === 'dismiss') {
    // Dismissing an auto-hidden target restores it (it was not a violation).
    await setTargetHidden(db, targetType, targetId, false).catch(() => {});
  }

  const resolution = {
    dismiss: 'dismissed', remove_content: 'content_removed', warn_user: 'user_warned',
    suspend_user: 'user_suspended', ban_user: 'user_banned', restore_content: 'restored',
  }[action];
  const status = action === 'dismiss' || action === 'restore_content' ? 'dismissed' : 'actioned';
  await db.report.updateMany({
    where: { target_type: targetType, target_id: targetId, status: 'open' },
    data: { status, resolution, reviewed_by: req.user.id, reviewed_at: new Date(), auto_flagged: false },
  });
  audit(db, req.user.id, 'admin.report.action', { targetType, targetId, action, reports: open.length }, req.ip);

  // Facebook-style outcome to every reporter (never reveals other reporters).
  const reporterIds = [...new Set(open.map((r) => r.reporter_id))];
  for (const rid of reporterIds) {
    await createNotification({
      recipientId: rid, actorId: null, type: 'report_outcome',
      entityType: 'report', entityId: open[0].id, body: OUTCOME_BODY[action],
    }).catch(() => {});
  }
  if (['remove_content', 'suspend_user', 'ban_user'].includes(action) && ownerId) {
    await createNotification({
      recipientId: ownerId, actorId: null, type: 'admin_moderation',
      entityType: 'user', entityId: ownerId,
      body: action === 'remove_content'
        ? 'Your content was hidden for violating community rules'
        : 'Your account was suspended/banned for violating community rules',
    }).catch(() => {});
  }
  return res.json({ ok: true, action, resolution, reports_resolved: open.length });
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
  for (const r of rows) items.push(await enrichLog(db, r));
  return paginated(res, items, total, page, limit);
}));


// ---------------------------------------------------------------- audience insights
// Admin/super_admin only. Viewing and exporting are audit-logged; users who
// opted out of personalized ads/interests are excluded by the service.
router.get('/audience', adminOnly, asyncHandler(async (req, res) => {
  const db = getDb();
  const filters = {
    interest: req.query.interest || '',
    min_score: req.query.min_score || '',
    activity: req.query.activity || '',
    verified: req.query.verified || '',
    min_followers: req.query.min_followers || '',
    joined_after: req.query.joined_after || '',
    joined_before: req.query.joined_before || '',
  };
  const audience = await getAudience(filters);
  await audit(db, req.user.id, 'admin.audience.view', { filters, eligible: audience.eligible_users }, req.ip);
  return res.json(audience);
}));

router.get('/users/:id/insights', adminOnly, asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'bad_request', 'Invalid user id');
  const insights = await getUserInsights(id);
  if (!insights) return fail(res, 404, 'not_found', 'User not found');
  await audit(db, req.user.id, 'admin.user_insights.view', { target_user_id: id }, req.ip);
  return res.json(publicInsights(insights));
}));

router.get('/audience/export', adminOnly, asyncHandler(async (req, res) => {
  const db = getDb();
  const filters = {
    interest: req.query.interest || '',
    min_score: req.query.min_score || '',
    activity: req.query.activity || '',
    verified: req.query.verified || '',
    min_followers: req.query.min_followers || '',
    joined_after: req.query.joined_after || '',
    joined_before: req.query.joined_before || '',
  };
  const audience = await getAudience(filters);
  await audit(db, req.user.id, 'admin.audience.export', { filters, rows: audience.users.length }, req.ip);
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['username', 'display_name', 'interests', 'activity_level', 'followers', 'verified', 'joined_at'].join(',')];
  for (const u of audience.users) {
    lines.push([
      esc(u.user.username), esc(u.user.display_name),
      esc(u.interests.map((i) => `${i.key}:${i.score}`).join('; ')),
      esc(u.activity_level), u.followers, u.user.is_verified ? 'yes' : 'no',
      esc(u.joined_at),
    ].join(','));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="audience-segment.csv"');
  return res.send(`\ufeff${lines.join('\n')}`);
}));

// GET/PUT /admin/site-settings — admin controls every site setting.
router.get('/site-settings', adminOnly, asyncHandler(async (_req, res) => {
  return res.json(await getSiteSettings());
}));
router.put('/site-settings', adminOnly, asyncHandler(async (req, res) => {
  const db = getDb();
  try {
    const { settings, changed } = await updateSiteSettings(req.body || {}, req.user.id);
    await audit(db, req.user.id, 'admin.site_settings.update', { changed }, req.ip);
    return res.json(settings);
  } catch (e) {
    if (e.status === 400) return fail(res, 400, e.code || 'validation_error', e.message);
    throw e;
  }
}));

// ---- Email sending (Gmail) — super_admin only, secrets write-only ----
router.get('/gmail-email', superAdminOnly, asyncHandler(async (req, res) => {
  return res.json(await gmailCfg.gmailStatus(publicBaseUrl(req)));
}));
router.put('/gmail-email', superAdminOnly, asyncHandler(async (req, res) => {
  const { client_id, client_secret, sender } = req.body || {};
  if (sender !== undefined && sender && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(sender).trim())) {
    return fail(res, 400, 'validation_error', 'Sender must be a valid email address');
  }
  await gmailCfg.saveGmailConfig(
    { clientId: client_id, clientSecret: client_secret, sender }, req.user.id);
  await audit(getDb(), req.user.id, 'admin.gmail_email.save',
    { client_id_set: !!client_id, secret_updated: !!client_secret, sender: sender || undefined }, req.ip);
  return res.json(await gmailCfg.gmailStatus(publicBaseUrl(req)));
}));
router.post('/gmail-email/connect', superAdminOnly, asyncHandler(async (req, res) => {
  const cfg = await gmailCfg.getGmailConfig();
  if (!cfg.configured) return fail(res, 400, 'not_configured', 'Save the Client ID, Client Secret and sender email first.');
  await audit(getDb(), req.user.id, 'admin.gmail_email.connect_start', { sender: cfg.sender }, req.ip);
  return res.json({ auth_url: gmailCfg.buildAuthUrl(cfg, publicBaseUrl(req), req.user.id) });
}));
router.post('/gmail-email/test', superAdminOnly, asyncHandler(async (req, res) => {
  const cfg = await gmailCfg.getGmailConfig();
  if (!cfg.connected) return fail(res, 400, 'not_connected', 'Connect Gmail first.');
  const to = req.user.email;
  const result = await sendMailDirect({
    to, subject: 'Social email test',
    text: 'This is a test email from your Social site. Gmail sending is working — verification codes will be delivered from this address.',
  });
  await gmailCfg.saveLastTest({ ok: !!result.sent, to, error: result.sent ? undefined : (result.error || 'send failed') }, req.user.id);
  await audit(getDb(), req.user.id, 'admin.gmail_email.test', { ok: !!result.sent, to }, req.ip);
  if (!result.sent) return fail(res, 502, 'send_failed', result.error || 'Test email failed');
  return res.json({ ok: true, to });
}));

module.exports = router;
module.exports.router = router;
