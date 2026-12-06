// Messages / conversations — list/create (direct dedup: one direct
// conversation per user pair), get, paginated messages, send (text +
// optional multipart media), edit/delete own message (soft delete), react,
// mark read, pin/archive/mute. Membership enforced on every operation.
// Socket emission: when an io instance is attached via setSocketIo()
// (the socket chat handler attaches it on first connection — see
// socketHandlers/chat.js — or the core socket bootstrap can call it),
// sends also emit `message:new` to the room.
//
// MOUNTING (core app.js auto-loads by filename, one router per file):
//   - this file's DEFAULT export is the message-level router, mounted at
//     /api/messages  ->  PATCH /messages/:id, DELETE /messages/:id,
//     POST /messages/:id/react.
//   - the conversation router is exported as .conversationsRouter and
//     re-exported by routes/conversations.js, mounted at /api/conversations
//     ->  GET/POST /conversations, GET /conversations/:id,
//     GET|POST /conversations/:id/messages, POST /conversations/:id/read|pin|archive|mute.
'use strict';

const express = require('express');
const {
  getDb, fail, asyncHandler, pagination, paginated, parseId, nowIso,
  requireAuth, authorSummary, isBlocked, uploadSingle, uploadedUrl,
} = require('../services/_shims');
const { createNotification, getSocketIo } = require('../services/notifications');

const router = express.Router();
router.use(requireAuth);

const REACTION_TYPES = ['like', 'love', 'haha', 'wow', 'sad', 'angry'];

let _io = null;
function setSocketIo(io) { _io = io || null; }
function io() { return _io || getSocketIo(); }

async function memberRow(db, conversationId, userId) {
  return db.conversationMember.findUnique({
    where: { conversation_id_user_id: { conversation_id: conversationId, user_id: userId } },
  });
}

async function requireMember(db, conversationId, userId, res) {
  const m = await memberRow(db, conversationId, userId);
  if (!m) { fail(res, 404, 'not_found', 'Conversation not found'); return null; }
  return m;
}

async function conversationJson(db, conv, viewerId) {
  const members = await db.conversationMember.findMany({
    where: { conversation_id: conv.id },
    include: {
      user: { select: { username: true, display_name: true, avatar_url: true, is_verified: true } },
    },
    orderBy: { id: 'asc' },
  });
  const last = await db.message.findFirst({
    where: { conversation_id: conv.id, deleted_at: null },
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
  });
  const unread = await db.message.count({
    where: {
      conversation_id: conv.id,
      sender_id: { not: viewerId },
      deleted_at: null,
      reads: { none: { user_id: viewerId } },
    },
  });
  const me = members.find((m) => m.user_id === viewerId) || {};
  return {
    ...conv,
    members: members.map((m) => ({
      userId: m.user_id, username: m.user.username, displayName: m.user.display_name,
      avatarUrl: m.user.avatar_url, isVerified: !!m.user.is_verified, role: m.role,
      // Snake-case aliases: the client User shape (displayName(), Avatar,
      // verified badge, other-member detection) reads these.
      id: m.user_id, display_name: m.user.display_name,
      avatar_url: m.user.avatar_url, is_verified: !!m.user.is_verified,
    })),
    lastMessage: last ? await messageJson(db, last, viewerId) : null,
    unreadCount: unread,
    muted: !!me.muted, archived: !!me.archived, pinned: !!me.pinned,
    lastReadAt: me.last_read_at || null,
  };
}

async function messageJson(db, msg, viewerId) {
  const grouped = await db.messageReaction.groupBy({
    by: ['type'],
    where: { message_id: msg.id },
    _count: { _all: true },
  });
  const myRows = await db.messageReaction.findMany({
    where: { message_id: msg.id, user_id: viewerId },
    select: { type: true },
  });
  const readBy = await db.messageRead.findMany({
    where: { message_id: msg.id },
    select: { user_id: true, read_at: true },
  });
  return {
    ...msg,
    sender: await authorSummary(db, msg.sender_id),
    reactions: grouped.map((r) => ({ type: r.type, c: r._count._all })),
    myReactions: myRows.map((r) => r.type),
    readBy,
    deleted: !!msg.deleted_at,
    body: msg.deleted_at ? null : msg.body,
    mediaUrl: msg.deleted_at ? null : msg.media_url,
  };
}

// GET /conversations — ?archived=true|false, ?muted=...
router.get('/', asyncHandler(async (req, res) => {
  const db = getDb();
  const { page, limit, offset } = pagination(req);
  const archived = req.query.archived === 'true' ? true : req.query.archived === 'false' ? false : null;
  const where = { user_id: req.user.id, ...(archived === null ? {} : { archived }) };
  const total = await db.conversationMember.count({ where });
  const memberRows = await db.conversationMember.findMany({
    where,
    include: { conversation: true },
    orderBy: [{ pinned: 'desc' }, { conversation: { updated_at: 'desc' } }],
    take: limit,
    skip: offset,
  });
  const items = [];
  for (const mr of memberRows) {
    items.push(await conversationJson(db, mr.conversation, req.user.id));
  }
  return paginated(res, items, total, page, limit);
}));

// POST /conversations — direct {userId} (dedup) | group {userIds, title}.
router.post('/', asyncHandler(async (req, res) => {
  const db = getDb();
  const userId = req.body && req.body.userId ? parseInt(req.body.userId, 10) : null;
  const userIds = Array.isArray(req.body && req.body.userIds)
    ? [...new Set(req.body.userIds.map((x) => parseInt(x, 10)).filter((n) => Number.isInteger(n) && n > 0))]
    : [];
  const title = typeof req.body.title === 'string' ? req.body.title.trim() : null;

  if (userId && !userIds.length) {
    // ---- direct ----
    if (userId === req.user.id) return fail(res, 400, 'validation_error', 'Cannot start a conversation with yourself');
    const target = await db.user.findUnique({ where: { id: userId } });
    if (!target || target.deleted_at || !target.is_active || target.is_banned) {
      return fail(res, 404, 'not_found', 'User not found');
    }
    if (await isBlocked(db, req.user.id, userId)) return fail(res, 403, 'forbidden', 'Cannot message this user');
    // Respect the recipient's allow_messages_from setting.
    const settings = await db.userSetting.findUnique({ where: { user_id: userId } });
    const policy = settings ? settings.allow_messages_from : 'everyone';
    if (policy === 'none') return fail(res, 403, 'forbidden', 'This user does not accept messages');
    if (policy === 'followers') {
      const followsBack = await db.follow.findUnique({
        where: { follower_id_following_id: { follower_id: userId, following_id: req.user.id } },
        select: { id: true },
      });
      if (!followsBack) return fail(res, 403, 'forbidden', 'This user only accepts messages from people they follow');
    }
    // Dedup: an existing direct conversation with exactly these two members.
    const mine = await db.conversation.findMany({
      where: { type: 'direct', members: { some: { user_id: req.user.id } } },
      include: { members: { select: { user_id: true } } },
    });
    const existing = mine.find(
      (c) => c.members.length === 2 && c.members.some((m) => m.user_id === userId)
    );
    if (existing) {
      return res.json(await conversationJson(db, existing, req.user.id));
    }
    const conv = await db.conversation.create({
      data: {
        type: 'direct',
        title: null,
        created_by: req.user.id,
        members: {
          create: [
            { user_id: req.user.id, role: 'member' },
            { user_id: userId, role: 'member' },
          ],
        },
      },
    });
    return res.status(201).json(await conversationJson(db, conv, req.user.id));
  }

  // ---- group ----
  const allIds = [...new Set([req.user.id, ...userIds])];
  if (allIds.length < 3) return fail(res, 400, 'validation_error', 'Group conversations need at least 2 other users (userIds)');
  if (!title) return fail(res, 400, 'validation_error', 'Group conversations require a title');
  for (const uid of userIds) {
    const u = await db.user.findUnique({
      where: { id: uid },
      select: { id: true, deleted_at: true, is_active: true, is_banned: true },
    });
    if (!u || u.deleted_at || !u.is_active || u.is_banned) return fail(res, 404, 'not_found', `User ${uid} not found`);
    if (await isBlocked(db, req.user.id, uid)) return fail(res, 403, 'forbidden', `Cannot add user ${uid}`);
  }
  const conv = await db.conversation.create({
    data: {
      type: 'group',
      title,
      created_by: req.user.id,
      members: {
        create: allIds.map((uid) => ({
          user_id: uid,
          role: uid === req.user.id ? 'admin' : 'member',
        })),
      },
    },
  });
  return res.status(201).json(await conversationJson(db, conv, req.user.id));
}));

// GET /conversations/:id
router.get('/:id', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid conversation id');
  const conv = await db.conversation.findUnique({ where: { id } });
  if (!conv || !(await requireMember(db, id, req.user.id, res))) return;
  return res.json(await conversationJson(db, conv, req.user.id));
}));

// GET /conversations/:id/calls — call history for a conversation (member only).
// Live signaling is Socket.IO (socketHandlers/calls.js); REST history for
// a single call lives in routes/calls.js (GET /api/calls/history, /:id).
router.get('/:id/calls', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid conversation id');
  const conv = await db.conversation.findUnique({ where: { id } });
  if (!conv || !(await requireMember(db, id, req.user.id, res))) return;
  const { page, limit, offset } = pagination(req);
  const { serializeCall } = require('../services/calls');
  const total = await db.call.count({ where: { conversation_id: id } });
  const rows = await db.call.findMany({
    where: { conversation_id: id },
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    take: limit,
    skip: offset,
  });
  const items = [];
  for (const r of rows) items.push(await serializeCall(db, r));
  return paginated(res, items, total, page, limit);
}));

// GET /conversations/:id/messages — paginated, chronological (oldest first).
router.get('/:id/messages', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid conversation id');
  const conv = await db.conversation.findUnique({ where: { id } });
  if (!conv || !(await requireMember(db, id, req.user.id, res))) return;
  const { page, limit, offset } = pagination(req);
  const total = await db.message.count({ where: { conversation_id: id } });
  // Page from the end so the newest page is complete, then return ascending.
  const descOffset = Math.max(0, total - page * limit);
  const take = Math.min(limit, total - (page - 1) * limit);
  const rows = take > 0
    ? await db.message.findMany({
        where: { conversation_id: id },
        orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
        take,
        skip: descOffset,
      })
    : [];
  const items = [];
  for (const m of rows) items.push(await messageJson(db, m, req.user.id));
  return paginated(res, items, total, page, limit);
}));

// POST /conversations/:id/messages — text and/or multipart media (field `media`).
router.post('/:id/messages', uploadSingle('media', 'media'), asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid conversation id');
  const conv = await db.conversation.findUnique({ where: { id } });
  if (!conv || !(await requireMember(db, id, req.user.id, res))) return;
  const body = typeof req.body.body === 'string' ? req.body.body.trim() : '';
  const replyToId = req.body.reply_to_id ? parseId(req.body.reply_to_id) : null;
  let mediaUrl = typeof req.body.media_url === 'string' ? req.body.media_url : null;
  let mediaKind = typeof req.body.media_kind === 'string' ? req.body.media_kind : null;
  if (req.file) {
    const mime = req.file.mimetype || '';
    mediaKind = mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : mime.startsWith('image/') ? 'image' : 'file';
    mediaUrl = uploadedUrl(req, mediaKind);
  }
  if (!body && !mediaUrl) return fail(res, 400, 'validation_error', 'Message body or media is required');
  if (body && body.length > 5000) return fail(res, 400, 'validation_error', 'Message body too long (max 5000 chars)');
  if (replyToId) {
    const target = await db.message.findFirst({
      where: { id: replyToId, conversation_id: id },
      select: { id: true },
    });
    if (!target) return fail(res, 400, 'validation_error', 'reply_to_id must reference a message in this conversation');
  }
  const msg = await db.message.create({
    data: {
      conversation_id: id,
      sender_id: req.user.id,
      body: body || null,
      media_url: mediaUrl,
      media_kind: mediaKind,
      reply_to_id: replyToId,
    },
  });
  await db.conversation.update({ where: { id }, data: { updated_at: new Date() } });
  // Video message media transcodes in the background (720p + poster),
  // same pipeline as post media — the response is not blocked.
  if (mediaKind === 'video') {
    try {
      const { transcodeMessageAsync } = require('../services/transcode');
      transcodeMessageAsync(msg.id);
    } catch (e) { console.error('[messages] transcode hook failed:', e.message); }
  }
  const payload = await messageJson(db, msg, req.user.id);
  // Socket push + notifications to the other members.
  const socketIo = io();
  if (socketIo) socketIo.to(`conversation:${id}`).emit('message:new', payload);
  const others = await db.conversationMember.findMany({
    where: { conversation_id: id, user_id: { not: req.user.id } },
    select: { user_id: true },
  });
  for (const o of others) {
    await createNotification({ recipientId: o.user_id, actorId: req.user.id, type: 'message', entityType: 'conversation', entityId: id, body: body ? body.slice(0, 120) : 'sent you media', io: socketIo || undefined });
  }
  return res.status(201).json(payload);
}));

// ---- message-level routes (/api/messages/:id) ----
// These live on a separate router so the core worker can mount it at
// /api/messages while the conversation router mounts at /api/conversations.
// (A single router cannot serve both prefixes correctly.)
const messagesRouter = express.Router();
messagesRouter.use(requireAuth);

// PATCH /messages/:id — own message only.
messagesRouter.patch('/:id', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  const body = typeof req.body.body === 'string' ? req.body.body.trim() : '';
  if (!id) return fail(res, 400, 'validation_error', 'Invalid message id');
  if (!body || body.length > 5000) return fail(res, 400, 'validation_error', 'Message body is required (max 5000 chars)');
  const msg = await db.message.findUnique({ where: { id } });
  if (!msg) return fail(res, 404, 'not_found', 'Message not found');
  if (msg.sender_id !== req.user.id) return fail(res, 403, 'forbidden', 'Only the sender can edit a message');
  if (msg.deleted_at) return fail(res, 400, 'validation_error', 'Cannot edit a deleted message');
  const updated = await db.message.update({
    where: { id },
    data: { body, edited_at: new Date() },
  });
  const payload = await messageJson(db, updated, req.user.id);
  const socketIo = io();
  if (socketIo) socketIo.to(`conversation:${msg.conversation_id}`).emit('message:updated', payload);
  return res.json(payload);
}));

// DELETE /messages/:id — own message only, soft delete.
messagesRouter.delete('/:id', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid message id');
  const msg = await db.message.findUnique({ where: { id } });
  if (!msg) return fail(res, 404, 'not_found', 'Message not found');
  if (msg.sender_id !== req.user.id) return fail(res, 403, 'forbidden', 'Only the sender can delete a message');
  if (msg.deleted_at) return res.json({ deleted: true, id });
  await db.message.update({ where: { id }, data: { deleted_at: new Date() } });
  const socketIo = io();
  if (socketIo) socketIo.to(`conversation:${msg.conversation_id}`).emit('message:deleted', { id, conversationId: msg.conversation_id, deletedAt: nowIso() });
  return res.json({ deleted: true, id });
}));

// POST /messages/:id/react — {type}
messagesRouter.post('/:id/react', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  const type = req.body && req.body.type;
  if (!id) return fail(res, 400, 'validation_error', 'Invalid message id');
  if (!REACTION_TYPES.includes(type)) {
    return fail(res, 400, 'validation_error', `type must be one of ${REACTION_TYPES.join(', ')}`);
  }
  const msg = await db.message.findUnique({ where: { id } });
  if (!msg) return fail(res, 404, 'not_found', 'Message not found');
  if (!(await requireMember(db, msg.conversation_id, req.user.id, res))) return;
  if (msg.deleted_at) return fail(res, 400, 'validation_error', 'Cannot react to a deleted message');
  await db.messageReaction.upsert({
    where: { message_id_user_id_type: { message_id: id, user_id: req.user.id, type } },
    create: { message_id: id, user_id: req.user.id, type },
    update: {},
  });
  return res.json({ reacted: true, messageId: id, type });
}));

// POST /conversations/:id/read — mark all messages read (message_reads) + last_read_at.
router.post('/:id/read', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid conversation id');
  const conv = await db.conversation.findUnique({ where: { id } });
  if (!conv || !(await requireMember(db, id, req.user.id, res))) return;
  const now = new Date();
  await db.$transaction(async (tx) => {
    const unread = await tx.message.findMany({
      where: {
        conversation_id: id,
        sender_id: { not: req.user.id },
        deleted_at: null,
        reads: { none: { user_id: req.user.id } },
      },
      select: { id: true },
    });
    if (unread.length) {
      await tx.messageRead.createMany({
        data: unread.map((m) => ({ message_id: m.id, user_id: req.user.id, read_at: now })),
        skipDuplicates: true,
      });
    }
    await tx.conversationMember.update({
      where: { conversation_id_user_id: { conversation_id: id, user_id: req.user.id } },
      data: { last_read_at: now },
    });
  });
  const socketIo = io();
  if (socketIo) socketIo.to(`conversation:${id}`).emit('message:read', { conversationId: id, userId: req.user.id, readAt: now.toISOString() });
  return res.json({ read: true, conversationId: id, readAt: now.toISOString() });
}));

// POST /conversations/:id/pin | /archive | /mute — {value?: boolean} toggles.
function toggleMemberFlag(flag) {
  return asyncHandler(async (req, res) => {
    const db = getDb();
    const id = parseId(req.params.id);
    if (!id) return fail(res, 400, 'validation_error', 'Invalid conversation id');
    const conv = await db.conversation.findUnique({ where: { id } });
    if (!conv) return fail(res, 404, 'not_found', 'Conversation not found');
    const m = await requireMember(db, id, req.user.id, res);
    if (!m) return;
    const value = req.body && typeof req.body.value !== 'undefined'
      ? (req.body.value === true || req.body.value === 1 || req.body.value === '1')
      : !m[flag];
    await db.conversationMember.update({
      where: { conversation_id_user_id: { conversation_id: id, user_id: req.user.id } },
      data: { [flag]: value },
    });
    return res.json({ conversationId: id, [flag]: !!value });
  });
}
router.post('/:id/pin', toggleMemberFlag('pinned'));
router.post('/:id/archive', toggleMemberFlag('archived'));
router.post('/:id/mute', toggleMemberFlag('muted'));

module.exports = messagesRouter;
module.exports.messagesRouter = messagesRouter;
module.exports.conversationsRouter = router;
module.exports.router = router;
module.exports.setSocketIo = setSocketIo;
