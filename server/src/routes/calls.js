// Call history (REST). Live signaling is Socket.IO — see
// server/src/socketHandlers/calls.js. Calls are only visible to their
// participants; conversation call history requires membership.
//   GET /api/calls/history            — calls I participated in, newest first
//   GET /api/calls/:id                — one call (participant only)
//   GET /api/conversations/:id/calls  — calls in a conversation (member only)
'use strict';

const express = require('express');
const {
  getDb, fail, asyncHandler, pagination, paginated, parseId, requireAuth,
} = require('../services/_shims');
const { serializeCall, isMember, pendingIncomingCalls } = require('../services/calls');

const router = express.Router();
router.use(requireAuth);

// GET /calls/history
router.get('/history', asyncHandler(async (req, res) => {
  const prisma = getDb();
  const { page, limit, offset } = pagination(req);
  const where = { participants: { some: { user_id: req.user.id } } };
  const total = await prisma.call.count({ where });
  const rows = await prisma.call.findMany({
    where,
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    take: limit,
    skip: offset,
  });
  const items = await Promise.all(rows.map((r) => serializeCall(prisma, r, req.user.id)));
  return paginated(res, items, total, page, limit);
}));

// GET /calls/pending — calls ringing for me right now. The client polls
// this on focus/visibility/route change so a missed socket emit (offline
// or backgrounded callee) still surfaces the incoming-call overlay.
router.get('/pending', asyncHandler(async (req, res) => {
  const items = await pendingIncomingCalls(getDb(), req.user.id);
  return res.json({ items });
}));

// GET /calls/:id
router.get('/:id', asyncHandler(async (req, res) => {
  const prisma = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid call id');
  const row = await prisma.call.findUnique({ where: { id } });
  if (!row) return fail(res, 404, 'not_found', 'Call not found');
  const participant = await prisma.callParticipant.findUnique({
    where: { call_id_user_id: { call_id: id, user_id: req.user.id } },
    select: { id: true },
  });
  if (!participant) return fail(res, 403, 'forbidden', 'You did not participate in this call');
  return res.json(await serializeCall(prisma, row, req.user.id));
}));

module.exports = router;
module.exports.router = router;

// GET /conversations/:id/calls lives on the conversations router's mount
// point, so it is exported for conversations.js-style mounting. Since
// app.js auto-mounts this file at /api/calls only, the handler is ALSO
// registered here under the /api/calls namespace as
// GET /api/calls/by-conversation/:conversationId (same auth rules).
router.get('/by-conversation/:conversationId', asyncHandler(async (req, res) => {
  const prisma = getDb();
  const conversationId = parseId(req.params.conversationId);
  if (!conversationId) return fail(res, 400, 'validation_error', 'Invalid conversation id');
  if (!(await isMember(prisma, conversationId, req.user.id))) {
    return fail(res, 404, 'not_found', 'Conversation not found');
  }
  const { page, limit, offset } = pagination(req);
  const where = { conversation_id: conversationId };
  const total = await prisma.call.count({ where });
  const rows = await prisma.call.findMany({
    where,
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    take: limit,
    skip: offset,
  });
  const items = await Promise.all(rows.map((r) => serializeCall(prisma, r, req.user.id)));
  return paginated(res, items, total, page, limit);
}));
