// POST /api/reports — Facebook-style report submission for any target.
// GET  /api/reports/mine — my reports + outcomes (reporter-only view).
'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { getDb, fail, asyncHandler, pagination, paginated, requireAuth } = require('../services/_shims');
const { CATEGORIES, createReport, ReportError } = require('../services/reports');

const router = express.Router();
router.use(requireAuth);

const reportLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
  keyGenerator: (req) => `report:${req.user ? req.user.id : req.ip}`,
  handler: (req, res) => fail(res, 429, 'rate_limited', 'Too many reports. Please try again later. · بلاغات كتير، جرّب بعدين'),
});

router.get('/categories', asyncHandler(async (_req, res) => {
  return res.json({
    categories: Object.entries(CATEGORIES).map(([key, label]) => ({ key, label })),
  });
}));

router.post('/', reportLimiter, asyncHandler(async (req, res) => {
  const targetType = typeof req.body?.target_type === 'string' ? req.body.target_type : '';
  const targetId = parseInt(req.body?.target_id, 10);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    return fail(res, 400, 'validation_error', 'Invalid target id');
  }
  try {
    const { report, duplicate } = await createReport({
      reporterId: req.user.id,
      targetType,
      targetId,
      category: req.body?.category,
      details: req.body?.details,
      reason: req.body?.reason,
    });
    if (!duplicate) {
      require('../services/developerApi').emitWebhookEvent('report.created', [req.user.id], { report_id: report.id, reporter_id: req.user.id, target_type: targetType, target_id: targetId, category: report.category }, { admins: true });
    }
    return res.status(duplicate ? 200 : 201).json({
      id: report.id,
      status: report.status,
      duplicate: !!duplicate,
      message: duplicate
        ? 'You already reported this — we are reviewing it. · انت بلّغت عن ده قبل كده وبنراجعه'
        : 'Thanks for reporting. We will review it and let you know. · شكرًا لبلاغك، هنراجعه ونعرفك بالنتيجة',
    });
  } catch (e) {
    if (e instanceof ReportError) return fail(res, e.status, e.code, e.message);
    throw e;
  }
}));

router.get('/mine', asyncHandler(async (req, res) => {
  const db = getDb();
  const { page, limit, offset } = pagination(req);
  const where = { reporter_id: req.user.id };
  const total = await db.report.count({ where });
  const rows = await db.report.findMany({
    where, orderBy: { created_at: 'desc' }, take: limit, skip: offset,
    select: {
      id: true, target_type: true, target_id: true, category: true,
      status: true, resolution: true, created_at: true, reviewed_at: true,
    },
  });
  return paginated(res, rows, total, page, limit);
}));

module.exports = router;
module.exports.router = router;
