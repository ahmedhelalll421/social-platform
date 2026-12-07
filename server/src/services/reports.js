// Facebook-style reports: one pipeline for accounts, posts, videos/reels,
// comments, stories, groups and messages. Reporter identity is never
// exposed to the target; admins see grouped targets with reporter counts.
'use strict';

const { getDb, authorSummary } = require('./_shims');
const { createNotification } = require('./notifications');

const CATEGORIES = {
  spam: 'Spam · محتوى مزعج',
  harassment: 'Harassment or bullying · مضايقة أو تنمر',
  hate_speech: 'Hate speech · خطاب كراهية',
  nudity: 'Nudity or sexual content · عُري أو محتوى جنسي',
  violence: 'Violence · عنف',
  false_information: 'False information · معلومات مضللة',
  scam: 'Scam or fraud · نصب أو احتيال',
  impersonation: 'Impersonation · انتحال شخصية',
  self_harm: 'Self-harm · إيذاء النفس',
  other: 'Other · أخرى',
};
const TARGET_TYPES = ['user', 'post', 'video', 'comment', 'story', 'group', 'message'];
const DEFAULT_AUTO_HIDE_THRESHOLD = 5;

class ReportError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ReportError';
    this.status = status;
    this.code = code;
  }
}

/** Resolve a report target: existence + owner id + preview snapshot. */
async function resolveTarget(db, targetType, targetId) {
  switch (targetType) {
    case 'user': {
      const u = await db.user.findUnique({ where: { id: targetId } });
      if (!u || u.deleted_at) return null;
      return {
        ownerId: u.id,
        preview: {
          kind: 'user', id: u.id, username: u.username,
          title: u.display_name || u.username, text: u.bio || null,
          image_url: u.avatar_url || u.cover_url || null,
          link: `/profile/${u.username}`, created_at: u.created_at,
        },
      };
    }
    case 'post':
    case 'video': {
      const p = await db.post.findUnique({ where: { id: targetId }, include: { media: true } });
      if (!p) return null;
      const media = p.media || [];
      const vid = media.find((m) => m.kind === 'video');
      const img = media.find((m) => m.kind === 'image');
      return {
        ownerId: p.user_id,
        preview: {
          kind: vid ? 'video' : 'post', id: p.id,
          title: p.caption ? p.caption.slice(0, 140) : (vid ? 'Video / Reel · فيديو' : 'Post · منشور'),
          text: p.caption || null,
          image_url: (vid && vid.thumbnail_url) || (img && img.url) || null,
          link: `/post/${p.id}`, created_at: p.created_at,
          moderation_hidden: !!p.moderation_hidden,
        },
      };
    }
    case 'comment': {
      const c = await db.comment.findUnique({ where: { id: targetId } });
      if (!c) return null;
      return {
        ownerId: c.user_id,
        preview: {
          kind: 'comment', id: c.id, title: c.body.slice(0, 140), text: c.body,
          image_url: null, link: `/post/${c.post_id}`, created_at: c.created_at,
          moderation_hidden: !!c.moderation_hidden,
        },
      };
    }
    case 'story': {
      const s = await db.story.findUnique({ where: { id: targetId } });
      if (!s) return null;
      return {
        ownerId: s.user_id,
        preview: {
          kind: 'story', id: s.id, title: s.caption || 'Story · قصة', text: s.caption || null,
          image_url: s.thumbnail_url || (s.media_kind === 'image' ? s.media_url : null),
          link: `/story/${s.id}`, created_at: s.created_at,
          moderation_hidden: !!s.moderation_hidden,
        },
      };
    }
    case 'group': {
      const g = await db.group.findUnique({ where: { id: targetId } });
      if (!g) return null;
      return {
        ownerId: g.owner_id,
        preview: {
          kind: 'group', id: g.id, title: g.name, text: g.description || null,
          image_url: g.cover_url || null, link: `/groups/${g.id}`, created_at: g.created_at,
          moderation_hidden: !!g.moderation_hidden,
        },
      };
    }
    case 'message': {
      const m = await db.message.findUnique({ where: { id: targetId } });
      if (!m || m.deleted_at) return null;
      return {
        ownerId: m.sender_id,
        preview: {
          kind: 'message', id: m.id,
          title: m.body ? m.body.slice(0, 140) : 'Message · رسالة',
          text: m.body || null, image_url: m.thumbnail_url || null,
          link: `/messages?c=${m.conversation_id}`, created_at: m.created_at,
          moderation_hidden: !!m.moderation_hidden,
        },
      };
    }
    default:
      return null;
  }
}

async function autoHideThreshold(db) {
  try {
    const row = await db.appSetting.findUnique({ where: { key: 'report_auto_hide_threshold' } });
    const n = row ? parseInt(row.value, 10) : NaN;
    return Number.isInteger(n) && n >= 2 ? n : DEFAULT_AUTO_HIDE_THRESHOLD;
  } catch {
    return DEFAULT_AUTO_HIDE_THRESHOLD;
  }
}

const HIDE_DELEGATE = {
  post: 'post', video: 'post', comment: 'comment',
  story: 'story', group: 'group', message: 'message',
};

async function setTargetHidden(db, targetType, targetId, hidden) {
  const delegate = HIDE_DELEGATE[targetType];
  if (!delegate) return false; // accounts are suspended, not hidden
  await db[delegate].updateMany({ where: { id: targetId }, data: { moderation_hidden: hidden } });
  return true;
}

async function notifyAdminsOfReport(db, report, autoFlagged) {
  const admins = await db.user.findMany({
    where: { role: { in: ['admin', 'super_admin', 'moderator'] }, deleted_at: null },
    select: { id: true },
  });
  for (const a of admins) {
    await createNotification({
      recipientId: a.id,
      actorId: null,
      type: 'report_new',
      entityType: 'report',
      entityId: report.id,
      body: autoFlagged
        ? `⚠️ محتوى اتخفى تلقائيًا بعد بلاغات كتير (${report.target_type}) — راجعه من لوحة الأدمن · Content auto-hidden after many reports — review it in Admin → Reports`
        : `بلاغ جديد (${report.target_type} · ${CATEGORIES[report.category] || report.category}) — راجعه من لوحة الأدمن · New report — review it in Admin → Reports`,
      allowSelf: true,
    }).catch(() => {});
  }
}

/**
 * Create a report with dedupe + auto-flag. Returns {report, duplicate}.
 * Throws ReportError for invalid target / self-report.
 */
async function createReport({ reporterId, targetType, targetId, category, details, reason }) {
  const db = getDb();
  if (!TARGET_TYPES.includes(targetType)) {
    throw new ReportError(400, 'validation_error', 'Invalid report target type');
  }
  const cat = CATEGORIES[category] ? category : 'other';
  const target = await resolveTarget(db, targetType, targetId);
  if (!target) throw new ReportError(404, 'not_found', 'Reported content not found');
  if (target.ownerId === reporterId) {
    throw new ReportError(400, 'cannot_report_self', 'You cannot report your own content · مينفعش تبلّغ عن محتواك');
  }
  const existing = await db.report.findFirst({
    where: { reporter_id: reporterId, target_type: targetType, target_id: targetId, status: 'open' },
  });
  if (existing) return { report: existing, duplicate: true };

  let report;
  try {
    report = await db.report.create({
      data: {
        reporter_id: reporterId,
        target_type: targetType,
        target_id: targetId,
        target_owner_id: target.ownerId,
        category: cat,
        reason: (reason && String(reason).trim().slice(0, 1000)) || CATEGORIES[cat],
        details: details ? String(details).trim().slice(0, 2000) || null : null,
        status: 'open',
      },
    });
  } catch (e) {
    if (e && e.code === 'P2002') {
      const dup = await db.report.findFirst({
        where: { reporter_id: reporterId, target_type: targetType, target_id: targetId, status: 'open' },
      });
      if (dup) return { report: dup, duplicate: true };
    }
    throw e;
  }

  // Auto-flag: many distinct reporters -> hide pending review (never on 1).
  let autoFlagged = false;
  try {
    const open = await db.report.findMany({
      where: { target_type: targetType, target_id: targetId, status: 'open' },
      select: { reporter_id: true },
    });
    const distinct = new Set(open.map((r) => r.reporter_id)).size;
    const threshold = await autoHideThreshold(db);
    if (distinct >= threshold && HIDE_DELEGATE[targetType]) {
      autoFlagged = await setTargetHidden(db, targetType, targetId, true);
      if (autoFlagged) {
        await db.report.updateMany({
          where: { target_type: targetType, target_id: targetId, status: 'open' },
          data: { auto_flagged: true },
        });
        report = { ...report, auto_flagged: true };
      }
    }
  } catch (e) {
    console.error('[reports] auto-flag failed:', e.message);
  }

  notifyAdminsOfReport(db, report, autoFlagged).catch(() => {});
  return { report, duplicate: false, auto_flagged: autoFlagged };
}

/** Grouped admin queue rows: one row per target with reporter count. */
async function groupedReports(db, { status, targetType, page, limit }) {
  const where = {};
  if (['open', 'reviewed', 'actioned', 'dismissed'].includes(status)) where.status = status;
  if (TARGET_TYPES.includes(targetType)) where.target_type = targetType;
  const groups = await db.report.groupBy({
    by: ['target_type', 'target_id'],
    where,
    _count: { _all: true },
    _max: { created_at: true },
    orderBy: { _max: { created_at: 'desc' } },
  });
  const total = groups.length;
  const slice = groups.slice((page - 1) * limit, page * limit);
  const items = [];
  for (const g of slice) {
    const rows = await db.report.findMany({
      where: { ...where, target_type: g.target_type, target_id: g.target_id },
      orderBy: { created_at: 'desc' },
      take: 20,
    });
    const target = await resolveTarget(db, g.target_type, g.target_id).catch(() => null);
    const ownerId = target ? target.ownerId : (rows[0] && rows[0].target_owner_id);
    const categories = {};
    for (const r of rows) categories[r.category || 'other'] = (categories[r.category || 'other'] || 0) + 1;
    items.push({
      key: `${g.target_type}:${g.target_id}`,
      target_type: g.target_type,
      target_id: g.target_id,
      report_count: g._count._all,
      reporter_count: new Set(rows.map((r) => r.reporter_id)).size,
      categories,
      auto_flagged: rows.some((r) => r.auto_flagged),
      status: rows[0] ? rows[0].status : status || 'open',
      resolution: rows[0] ? rows[0].resolution : null,
      latest_at: g._max.created_at,
      preview: target ? target.preview : null,
      owner: ownerId ? await authorSummary(db, ownerId) : null,
      reports: await Promise.all(rows.map(async (r) => ({
        ...r,
        reporter: await authorSummary(db, r.reporter_id),
      }))),
    });
  }
  return { items, total };
}

module.exports = {
  CATEGORIES, TARGET_TYPES, ReportError,
  resolveTarget, createReport, groupedReports,
  setTargetHidden, autoHideThreshold, DEFAULT_AUTO_HIDE_THRESHOLD,
};
