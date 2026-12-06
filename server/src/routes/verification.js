// Paid verification badge — users apply after paying the owner manually
// (Vodafone Cash / InstaPay / etc., instructions are admin-editable text);
// an admin approves or rejects. No payment gateway: the request note
// carries the payment reference the user typed.
//
//   GET  /verification                 price/instructions + my status
//   POST /verification/request         submit (one pending per user)
//   GET  /verification/admin/requests  admin queue (?status=pending|…|all)
//   POST /verification/admin/requests/:id/approve | /reject
//   GET  /verification/admin/settings  current price/instructions
//   PUT  /verification/admin/settings  update price/instructions
//   POST /verification/admin/users/:id/grant | /revoke
'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const {
  getDb, fail, asyncHandler, pagination, paginated, parseId,
  requireAuth, requireRole, publicUser,
} = require('../services/_shims');
const { createNotification } = require('../services/notifications');

const router = express.Router();
router.use(requireAuth);

const adminOnly = requireRole('admin', 'super_admin');

const DEFAULT_PRICE = '';
const DEFAULT_INSTRUCTIONS =
  'للحصول على علامة التوثيق، تواصل مع إدارة الموقع لإتمام الدفع ثم أرسل طلبك هنا مع رقم العملية.\n' +
  'To get verified, contact the site admin to complete payment, then submit your request here with the transaction number.';

const requestLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
  keyGenerator: (req) => `verification:${req.user ? req.user.id : req.ip}`,
  handler: (req, res) => fail(res, 429, 'rate_limited', 'Too many verification requests. Please try again later.'),
});

async function getSettings(db) {
  const rows = await db.appSetting.findMany({
    where: { key: { in: ['verification_price', 'verification_instructions', 'verification_promo_enabled', 'verification_promo_headline'] } },
  });
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return {
    price: map.verification_price ?? DEFAULT_PRICE,
    instructions: map.verification_instructions ?? DEFAULT_INSTRUCTIONS,
    promo_enabled: map.verification_promo_enabled !== '0',
    promo_headline: map.verification_promo_headline ?? '',
  };
}

async function audit(db, userId, action, details, ip) {
  try {
    await db.auditLog.create({
      data: { user_id: userId, action, details: JSON.stringify(details || {}), ip: ip || null },
    });
  } catch (e) {
    console.error('[verification] audit log failed:', e.message);
  }
}

function adminUserJson(u) {
  return {
    id: u.id, username: u.username, display_name: u.display_name,
    avatar_url: u.avatar_url, is_verified: !!u.is_verified,
    email: u.email, role: u.role, created_at: u.created_at,
  };
}

function requestJson(row, user) {
  return {
    id: row.id,
    user_id: row.user_id,
    status: row.status,
    note: row.note,
    reviewed_by: row.reviewed_by,
    reviewed_at: row.reviewed_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
    ...(user ? { user } : {}),
  };
}

// GET /verification — everything the Get Verified page needs.
router.get('/', asyncHandler(async (req, res) => {
  const db = getDb();
  const [settings, me, latest] = await Promise.all([
    getSettings(db),
    db.user.findUnique({ where: { id: req.user.id }, select: { is_verified: true } }),
    db.verificationRequest.findFirst({
      where: { user_id: req.user.id },
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    }),
  ]);
  return res.json({
    price: settings.price,
    instructions: settings.instructions,
    promo: { enabled: settings.promo_enabled, headline: settings.promo_headline },
    is_verified: !!(me && me.is_verified),
    request: latest ? requestJson(latest) : null,
  });
}));

// POST /verification/request — {note?} payment reference / message.
router.post('/request', requestLimiter, asyncHandler(async (req, res) => {
  const db = getDb();
  const me = await db.user.findUnique({ where: { id: req.user.id }, select: { is_verified: true } });
  if (me && me.is_verified) {
    return fail(res, 400, 'already_verified', 'Your account is already verified.');
  }
  const pending = await db.verificationRequest.findFirst({
    where: { user_id: req.user.id, status: 'pending' },
  });
  if (pending) {
    return fail(res, 409, 'request_pending', 'You already have a pending verification request.');
  }
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 1000) || null : null;
  let row;
  try {
    row = await db.verificationRequest.create({ data: { user_id: req.user.id, note } });
  } catch (e) {
    // Partial unique index raced us — same answer as the pre-check.
    if (e && e.code === 'P2002') {
      return fail(res, 409, 'request_pending', 'You already have a pending verification request.');
    }
    throw e;
  }
  // Notify admins (best-effort; never blocks the request).
  try {
    const admins = await db.user.findMany({
      where: { role: { in: ['admin', 'super_admin'] }, deleted_at: null },
      select: { id: true },
    });
    for (const a of admins) {
      await createNotification({
        recipientId: a.id,
        actorId: req.user.id,
        type: 'verification_request',
        entityType: 'user',
        entityId: req.user.id,
        body: 'requested account verification',
      });
    }
  } catch (e) {
    console.error('[verification] admin notify failed:', e.message);
  }
  return res.status(201).json(requestJson(row));
}));

// ------------------------------------------------------------ admin side

// GET /verification/admin/requests?status=pending|approved|rejected|all
router.get('/admin/requests', adminOnly, asyncHandler(async (req, res) => {
  const db = getDb();
  const { page, limit, offset } = pagination(req);
  const status = typeof req.query.status === 'string' ? req.query.status : 'pending';
  const where = ['pending', 'approved', 'rejected'].includes(status) ? { status } : {};
  const total = await db.verificationRequest.count({ where });
  const rows = await db.verificationRequest.findMany({
    where,
    orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
    take: limit,
    skip: offset,
  });
  const items = [];
  for (const r of rows) {
    const u = await db.user.findUnique({ where: { id: r.user_id } });
    items.push(requestJson(r, u ? adminUserJson(u) : null));
  }
  return paginated(res, items, total, page, limit);
}));

async function review(req, res, decision) {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid request id');
  const row = await db.verificationRequest.findUnique({ where: { id } });
  if (!row) return fail(res, 404, 'not_found', 'Verification request not found');
  if (row.status !== 'pending') {
    return fail(res, 409, 'already_reviewed', `This request was already ${row.status}.`);
  }
  const updated = await db.verificationRequest.update({
    where: { id },
    data: { status: decision, reviewed_by: req.user.id, reviewed_at: new Date() },
  });
  if (decision === 'approved') {
    await db.user.update({ where: { id: row.user_id }, data: { is_verified: true } });
  }
  audit(db, req.user.id, `admin.verification.${decision}`, { requestId: id, targetUserId: row.user_id }, req.ip);
  await createNotification({
    recipientId: row.user_id,
    actorId: req.user.id,
    type: decision === 'approved' ? 'verification_approved' : 'verification_rejected',
    entityType: 'user',
    entityId: row.user_id,
    body: decision === 'approved'
      ? 'approved your verification — your account is now verified ✓'
      : 'reviewed your verification request — it was not approved this time',
  }).catch((e) => console.error('[verification] user notify failed:', e.message));
  const u = await db.user.findUnique({ where: { id: row.user_id } });
  return res.json(requestJson(updated, u ? adminUserJson(u) : null));
}

router.post('/admin/requests/:id/approve', adminOnly, asyncHandler((req, res) => review(req, res, 'approved')));
router.post('/admin/requests/:id/reject', adminOnly, asyncHandler((req, res) => review(req, res, 'rejected')));

// GET/PUT /verification/admin/settings — price + payment instructions.
router.get('/admin/settings', adminOnly, asyncHandler(async (req, res) => {
  return res.json(await getSettings(getDb()));
}));

router.put('/admin/settings', adminOnly, asyncHandler(async (req, res) => {
  const db = getDb();
  const price = typeof req.body?.price === 'string' ? req.body.price.trim().slice(0, 200) : null;
  const instructions = typeof req.body?.instructions === 'string'
    ? req.body.instructions.trim().slice(0, 4000) : null;
  const promoEnabled = typeof req.body?.promo_enabled === 'boolean'
    ? (req.body.promo_enabled ? '1' : '0') : null;
  const promoHeadline = typeof req.body?.promo_headline === 'string'
    ? req.body.promo_headline.trim().slice(0, 200) : null;
  if (price === null && instructions === null && promoEnabled === null && promoHeadline === null) {
    return fail(res, 400, 'validation_error', 'Provide price, instructions, promo_enabled and/or promo_headline');
  }
  for (const [key, value] of [['verification_price', price], ['verification_instructions', instructions], ['verification_promo_enabled', promoEnabled], ['verification_promo_headline', promoHeadline]]) {
    if (value === null) continue;
    await db.appSetting.upsert({
      where: { key },
      create: { key, value, updated_by: req.user.id },
      update: { value, updated_by: req.user.id },
    });
  }
  audit(db, req.user.id, 'admin.verification.settings', {}, req.ip);
  return res.json(await getSettings(db));
}));

// POST /verification/admin/users/:id/grant | /revoke — direct badge control.
function setVerified(value, action) {
  return [adminOnly, asyncHandler(async (req, res) => {
    const db = getDb();
    const id = parseId(req.params.id);
    if (!id) return fail(res, 400, 'validation_error', 'Invalid user id');
    const user = await db.user.findUnique({ where: { id } });
    if (!user) return fail(res, 404, 'not_found', 'User not found');
    if (user.role === 'super_admin' && req.user.role !== 'super_admin') {
      return fail(res, 403, 'forbidden', 'Only a super_admin can act on a super_admin');
    }
    const updated = await db.user.update({ where: { id }, data: { is_verified: value } });
    audit(db, req.user.id, `admin.verification.${action}`, { targetUserId: id }, req.ip);
    if (id !== req.user.id) {
      await createNotification({
        recipientId: id,
        actorId: req.user.id,
        type: value ? 'verification_approved' : 'verification_revoked',
        entityType: 'user',
        entityId: id,
        body: value
          ? 'verified your account ✓'
          : 'removed the verification badge from your account',
      }).catch((e) => console.error('[verification] user notify failed:', e.message));
    }
    return res.json(publicUser(updated));
  })];
}
router.post('/admin/users/:id/grant', ...setVerified(true, 'grant'));
router.post('/admin/users/:id/revoke', ...setVerified(false, 'revoke'));

module.exports = router;
module.exports.router = router;
