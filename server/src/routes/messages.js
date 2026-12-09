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
const presence = require('../services/presence');
const { validateMessageKind } = require('../services/stickers');
const { canSharePost, sharedPostJson, shareLabel } = require('../services/sharedPost');

const router = express.Router();
router.use(requireAuth);

const REACTION_TYPES = ['like', 'love', 'haha', 'wow', 'sad', 'angry'];

// Same rule as post/story reactions: a named type OR any single emoji
// (one grapheme cluster containing a pictographic character).
function isSingleEmoji(value) {
  if (typeof value !== 'string' || !value) return false;
  let graphemes = [value];
  try {
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
      graphemes = [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(value)].map((x) => x.segment);
    } else {
      graphemes = [...value];
    }
  } catch (e) {
    graphemes = [...value];
  }
  return graphemes.length === 1 && /\p{Extended_Pictographic}/u.test(graphemes[0]);
}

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
      user: { select: { username: true, display_name: true, avatar_url: true, is_verified: true, last_seen_at: true } },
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
  const visible = await presence.visibilityFor(db, members.map((m) => m.user_id));
  const memberJson = members.map((m) => {
    const p = presence.presenceFor({ id: m.user_id, last_seen_at: m.user.last_seen_at }, viewerId, visible(m.user_id));
    return {
      userId: m.user_id, username: m.user.username, displayName: m.user.display_name,
      avatarUrl: m.user.avatar_url, isVerified: !!m.user.is_verified, role: m.role,
      online: p.online, lastSeenAt: p.last_seen_at,
      // Snake-case aliases: the client User shape (displayName(), Avatar,
      // verified badge, other-member detection) reads these.
      id: m.user_id, display_name: m.user.display_name,
      avatar_url: m.user.avatar_url, is_verified: !!m.user.is_verified,
      last_seen_at: p.last_seen_at,
    };
  });
  const lastMessage = last ? await messageJson(db, last, viewerId) : null;
  return {
    ...conv,
    members: memberJson,
    other_user: conv.type === 'direct' ? (memberJson.find((m) => m.id !== viewerId) || null) : null,
    lastMessage,
    last_message: lastMessage,
    unreadCount: unread,
    unread_count: unread,
    muted: !!me.muted, archived: !!me.archived, pinned: !!me.pinned,
    lastReadAt: me.last_read_at || null,
  };
}

async function reactionUsers(db, messageId) {
  const rows = await db.messageReaction.findMany({
    where: { message_id: messageId },
    select: { user_id: true, type: true },
    orderBy: { id: 'asc' },
  });
  const out = [];
  for (const r of rows) out.push({ user_id: r.user_id, type: r.type, user: await authorSummary(db, r.user_id) });
  return out;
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
  let call = null;
  if (msg.kind === 'call' && msg.call_id) {
    const row = await db.call.findUnique({ where: { id: msg.call_id } });
    if (row) call = await require('../services/calls').serializeCall(db, row, viewerId);
  }
  let replyTo = null;
  if (msg.reply_to_id) {
    const target = await db.message.findUnique({
      where: { id: msg.reply_to_id },
      select: { id: true, body: true, media_kind: true, sender_id: true, deleted_at: true },
    });
    if (target) {
      replyTo = {
        id: target.id,
        body: target.deleted_at ? null : target.body,
        media_kind: target.media_kind,
        sender: await authorSummary(db, target.sender_id),
      };
    }
  }
  const sharedPost = msg.kind === 'post_share' && msg.shared_post_id && !msg.deleted_at
    ? await sharedPostJson(db, msg.shared_post_id, viewerId)
    : null;
  return {
    kind: msg.kind || 'text',
    call,
    replyTo,
    shared_post: sharedPost,
    ...msg,
    sender: await authorSummary(db, msg.sender_id),
    reactions: grouped.map((r) => ({ type: r.type, c: r._count._all, count: r._count._all })),
    reactionUsers: grouped.length ? await reactionUsers(db, msg.id) : [],
    myReactions: myRows.map((r) => r.type),
    readBy,
    deleted: !!msg.deleted_at,
    body: msg.deleted_at ? null : msg.body,
    mediaUrl: msg.deleted_at ? null : msg.media_url,
  };
}

/**
 * Batched messageJson for a page of messages (~8 queries total vs
 * ~6/message). Call/shared-post payloads stay per-message (rare kinds,
 * own visibility rules); everything else is grouped.
 */
async function messageJsons(db, msgs, viewerId) {
  if (!msgs.length) return [];
  const ids = msgs.map((m) => m.id);
  const senderIds = [...new Set(msgs.map((m) => m.sender_id))];
  const replyIds = [...new Set(msgs.map((m) => m.reply_to_id).filter(Boolean))];
  const [grouped, myRows, readByRows, reactionRows, senders, replyTargets] = await Promise.all([
    db.messageReaction.groupBy({
      by: ['message_id', 'type'], where: { message_id: { in: ids } }, _count: { _all: true },
    }),
    db.messageReaction.findMany({
      where: { message_id: { in: ids }, user_id: viewerId }, select: { message_id: true, type: true },
    }),
    db.messageRead.findMany({
      where: { message_id: { in: ids } }, select: { message_id: true, user_id: true, read_at: true },
    }),
    db.messageReaction.findMany({
      where: { message_id: { in: ids } }, select: { message_id: true, user_id: true, type: true },
      orderBy: { id: 'asc' },
    }),
    db.user.findMany({
      where: { id: { in: senderIds } },
      select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
    }).catch(() => []),
    replyIds.length
      ? db.message.findMany({
        where: { id: { in: replyIds } },
        select: { id: true, body: true, media_kind: true, sender_id: true, deleted_at: true },
      })
      : Promise.resolve([]),
  ]);
  // Reaction-user summaries may need authors not in senderIds: one more
  // batched lookup only when required.
  const userById = new Map(senders.map((u) => [u.id, u]));
  const missingAuthors = [...new Set([
    ...reactionRows.map((r) => r.user_id),
    ...replyTargets.map((t) => t.sender_id),
  ])].filter((id) => !userById.has(id));
  if (missingAuthors.length) {
    const extra = await db.user.findMany({
      where: { id: { in: missingAuthors } },
      select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
    });
    for (const u of extra) userById.set(u.id, u);
  }
  const byMsg = (rows) => {
    const m = new Map();
    for (const r of rows) {
      if (!m.has(r.message_id)) m.set(r.message_id, []);
      m.get(r.message_id).push(r);
    }
    return m;
  };
  const groupedBy = byMsg(grouped); const myBy = byMsg(myRows);
  const readByMsg = byMsg(readByRows); const reactionsBy = byMsg(reactionRows);
  const replyById = new Map(replyTargets.map((t) => [t.id, t]));
  const out = [];
  for (const msg of msgs) {
    let call = null;
    if (msg.kind === 'call' && msg.call_id) {
      const row = await db.call.findUnique({ where: { id: msg.call_id } });
      if (row) call = await require('../services/calls').serializeCall(db, row, viewerId);
    }
    let replyTo = null;
    if (msg.reply_to_id && replyById.has(msg.reply_to_id)) {
      const target = replyById.get(msg.reply_to_id);
      replyTo = {
        id: target.id,
        body: target.deleted_at ? null : target.body,
        media_kind: target.media_kind,
        sender: userById.get(target.sender_id) || null,
      };
    }
    const sharedPost = msg.kind === 'post_share' && msg.shared_post_id && !msg.deleted_at
      ? await sharedPostJson(db, msg.shared_post_id, viewerId)
      : null;
    const g = groupedBy.get(msg.id) || [];
    out.push({
      kind: msg.kind || 'text',
      call,
      replyTo,
      shared_post: sharedPost,
      ...msg,
      sender: userById.get(msg.sender_id) || null,
      reactions: g.map((r) => ({ type: r.type, c: r._count._all, count: r._count._all })),
      reactionUsers: g.length
        ? (reactionsBy.get(msg.id) || []).map((r) => ({
          user_id: r.user_id, type: r.type, user: userById.get(r.user_id) || null,
        }))
        : [],
      myReactions: (myBy.get(msg.id) || []).map((r) => r.type),
      readBy: (readByMsg.get(msg.id) || []).map((r) => ({ user_id: r.user_id, read_at: r.read_at })),
      deleted: !!msg.deleted_at,
      body: msg.deleted_at ? null : msg.body,
      mediaUrl: msg.deleted_at ? null : msg.media_url,
    });
  }
  return out;
}

/**
 * Batched conversationJson for the conversations list: members, last
 * message, unread counts, presence visibility + cross-instance online
 * set in ~7 queries for the whole page (was ~6/conversation,
 * sequentially).
 */
async function conversationJsons(db, convs, viewerId) {
  if (!convs.length) return [];
  const convIds = convs.map((c) => c.id);
  const [memberRows, lastRows, unreadRows] = await Promise.all([
    db.conversationMember.findMany({
      where: { conversation_id: { in: convIds } },
      include: {
        user: { select: { username: true, display_name: true, avatar_url: true, is_verified: true, last_seen_at: true } },
      },
      orderBy: { id: 'asc' },
    }),
    // Latest non-deleted message per conversation via DISTINCT ON
    // semantics (Prisma distinct + orderBy).
    db.message.findMany({
      where: { conversation_id: { in: convIds }, deleted_at: null },
      orderBy: [{ conversation_id: 'asc' }, { created_at: 'desc' }, { id: 'desc' }],
      distinct: ['conversation_id'],
    }),
    db.message.groupBy({
      by: ['conversation_id'],
      where: {
        conversation_id: { in: convIds },
        sender_id: { not: viewerId },
        deleted_at: null,
        reads: { none: { user_id: viewerId } },
      },
      _count: { _all: true },
    }),
  ]);
  const membersByConv = new Map();
  for (const m of memberRows) {
    if (!membersByConv.has(m.conversation_id)) membersByConv.set(m.conversation_id, []);
    membersByConv.get(m.conversation_id).push(m);
  }
  const allMemberIds = [...new Set(memberRows.map((m) => m.user_id))];
  const [visible, online] = await Promise.all([
    presence.visibilityFor(db, allMemberIds),
    presence.onlineSet(allMemberIds),
  ]);
  const lastByConv = new Map(lastRows.map((m) => [m.conversation_id, m]));
  const unreadByConv = new Map(unreadRows.map((r) => [r.conversation_id, r._count._all]));
  const lastJsonByConv = new Map();
  const lastMsgs = convs.map((c) => lastByConv.get(c.id)).filter(Boolean);
  const lastJsons = await messageJsons(db, lastMsgs, viewerId);
  lastMsgs.forEach((m, i) => lastJsonByConv.set(m.conversation_id, lastJsons[i]));
  return convs.map((conv) => {
    const members = membersByConv.get(conv.id) || [];
    const me = members.find((m) => m.user_id === viewerId) || {};
    const memberJson = members.map((m) => {
      const p = presence.presenceFor(
        { id: m.user_id, last_seen_at: m.user.last_seen_at }, viewerId, visible(m.user_id), online.has(m.user_id)
      );
      return {
        userId: m.user_id, username: m.user.username, displayName: m.user.display_name,
        avatarUrl: m.user.avatar_url, isVerified: !!m.user.is_verified, role: m.role,
        online: p.online, lastSeenAt: p.last_seen_at,
        id: m.user_id, display_name: m.user.display_name,
        avatar_url: m.user.avatar_url, is_verified: !!m.user.is_verified,
        last_seen_at: p.last_seen_at,
      };
    });
    const lastMessage = lastJsonByConv.get(conv.id) || null;
    const unread = unreadByConv.get(conv.id) || 0;
    return {
      ...conv,
      members: memberJson,
      other_user: conv.type === 'direct' ? (memberJson.find((m) => m.id !== viewerId) || null) : null,
      lastMessage,
      last_message: lastMessage,
      unreadCount: unread,
      unread_count: unread,
      muted: !!me.muted, archived: !!me.archived, pinned: !!me.pinned,
      lastReadAt: me.last_read_at || null,
    };
  });
}

// GET /conversations/unread-count — total unread messages across all of
// the viewer's conversations (drives the Messages nav dot/badge).
// Must be registered before GET /:id.
router.get('/unread-count', asyncHandler(async (req, res) => {
  const db = getDb();
  const unread = await db.message.count({
    where: {
      sender_id: { not: req.user.id },
      deleted_at: null,
      reads: { none: { user_id: req.user.id } },
      conversation: { members: { some: { user_id: req.user.id } } },
    },
  });
  return res.json({ unreadCount: unread, unread_count: unread, count: unread });
}));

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
  const items = await conversationJsons(db, memberRows.map((mr) => mr.conversation), req.user.id);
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
  for (const r of rows) items.push(await serializeCall(db, r, req.user.id));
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
  const items = await messageJsons(db, rows, req.user.id);
  return paginated(res, items, total, page, limit);
}));

// POST /conversations/:id/messages — text and/or multipart media (field `media`).
router.post('/:id/messages', uploadSingle('media', 'media'), asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid conversation id');
  const conv = await db.conversation.findUnique({ where: { id } });
  if (!conv || !(await requireMember(db, id, req.user.id, res))) return;
  let body = typeof req.body.body === 'string' ? req.body.body.trim() : '';
  const replyToId = req.body.reply_to_id ? parseId(req.body.reply_to_id) : null;
  let mediaUrl = typeof req.body.media_url === 'string' ? req.body.media_url : null;
  let mediaKind = typeof req.body.media_kind === 'string' ? req.body.media_kind : null;
  let kind = typeof req.body.kind === 'string' ? req.body.kind : 'text';
  const sharedPostId = req.body.shared_post_id ? parseId(req.body.shared_post_id) : null;
  if (req.file) {
    const mime = req.file.mimetype || '';
    mediaKind = mime === 'image/gif' ? 'gif'
      : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : mime.startsWith('image/') ? 'image' : 'file';
    mediaUrl = uploadedUrl(req, mediaKind === 'gif' ? 'image' : mediaKind);
    if (mediaKind === 'gif') kind = 'gif';
  }
  const validated = validateMessageKind({ kind, body, mediaUrl, mediaKind });
  if (validated.error) return fail(res, 400, 'validation_error', validated.error);
  ({ kind, body, mediaUrl, mediaKind } = validated);
  let sharedPost = null;
  if (kind === 'post_share') {
    if (!sharedPostId) return fail(res, 400, 'validation_error', 'shared_post_id is required');
    const check = await canSharePost(db, sharedPostId, req.user.id);
    if (!check.post) return fail(res, 404, 'not_found', 'Post not found');
    if (!check.ok) return fail(res, 403, 'forbidden', 'You cannot share this post');
    sharedPost = await sharedPostJson(db, sharedPostId, req.user.id);
  }
  if (!body && !mediaUrl && kind !== 'post_share') return fail(res, 400, 'validation_error', 'Message body or media is required');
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
      kind,
      media_url: mediaUrl,
      media_kind: mediaKind,
      reply_to_id: replyToId,
      shared_post_id: kind === 'post_share' ? sharedPostId : null,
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
  const others = await db.conversationMember.findMany({
    where: { conversation_id: id, user_id: { not: req.user.id } },
    select: { user_id: true },
  });
  if (socketIo) {
    if (kind === 'post_share') {
      // Per-recipient card: privacy differs per viewer, never broadcast
      // the sender's copy to people who may not view the post.
      socketIo.to(`user:${req.user.id}`).emit('message:new', payload);
      for (const o of others) {
        socketIo.to(`user:${o.user_id}`).emit('message:new', {
          ...payload, shared_post: await sharedPostJson(db, sharedPostId, o.user_id),
        });
      }
    } else {
      socketIo.to(`conversation:${id}`).emit('message:new', payload);
      for (const o of others) socketIo.to(`user:${o.user_id}`).emit('message:new', payload);
    }
  }
  for (const o of others) {
    await createNotification({ recipientId: o.user_id, actorId: req.user.id, type: 'message', entityType: 'conversation', entityId: id, body: kind === 'post_share' ? shareLabel(sharedPost) : kind === 'sticker' ? 'sent a sticker' : kind === 'gif' ? 'sent a GIF' : body ? body.slice(0, 120) : 'sent you media', io: socketIo || undefined });
  }
  require('../services/developerApi').emitWebhookEvent('message.received', others.map((o) => o.user_id), { message_id: msg.id, conversation_id: id, sender_id: req.user.id, kind, body: body || null });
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
  if (!REACTION_TYPES.includes(type) && !isSingleEmoji(type)) {
    return fail(res, 400, 'validation_error', 'Invalid reaction');
  }
  const msg = await db.message.findUnique({ where: { id } });
  if (!msg) return fail(res, 404, 'not_found', 'Message not found');
  if (!(await requireMember(db, msg.conversation_id, req.user.id, res))) return;
  if (msg.deleted_at) return fail(res, 400, 'validation_error', 'Cannot react to a deleted message');
  // Messenger behavior: one reaction per user per message; tapping the
  // same reaction again removes it, a different one replaces it.
  const mine = await db.messageReaction.findMany({
    where: { message_id: id, user_id: req.user.id },
    select: { id: true, type: true },
  });
  const same = mine.find((r) => r.type === type);
  await db.messageReaction.deleteMany({ where: { message_id: id, user_id: req.user.id } });
  if (!same) {
    await db.messageReaction.create({ data: { message_id: id, user_id: req.user.id, type } });
  }
  const grouped = await db.messageReaction.groupBy({
    by: ['type'],
    where: { message_id: id },
    _count: { _all: true },
  });
  const myRows = await db.messageReaction.findMany({
    where: { message_id: id, user_id: req.user.id },
    select: { type: true },
  });
  const reactions = grouped.map((r) => ({ type: r.type, c: r._count._all, count: r._count._all }));
  const reactors = await reactionUsers(db, id);
  const socketIo = io();
  if (socketIo) {
    const payload = {
      messageId: id, conversationId: msg.conversation_id, userId: req.user.id,
      reactions, reactionUsers: reactors,
    };
    socketIo.to(`conversation:${msg.conversation_id}`).emit('message:reaction', payload);
    // Personal rooms too, so reactions land even if a client missed the
    // conversation-room join (same delivery belt as message:new).
    const members = await db.conversationMember.findMany({
      where: { conversation_id: msg.conversation_id }, select: { user_id: true },
    });
    members.forEach((m) => socketIo.to(`user:${m.user_id}`).emit('message:reaction', payload));
  }
  return res.json({
    reacted: !same, messageId: id, type: same ? null : type,
    reactions, reactionUsers: reactors, myReactions: myRows.map((r) => r.type),
  });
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
  if (socketIo) {
    const payload = { conversationId: id, userId: req.user.id, readAt: now.toISOString() };
    socketIo.to(`conversation:${id}`).emit('message:read', payload);
    // Reader's own other tabs/devices clear their Messages nav badge live.
    socketIo.to(`user:${req.user.id}`).emit('message:read', payload);
    const others = await db.conversationMember.findMany({
      where: { conversation_id: id, user_id: { not: req.user.id } },
      select: { user_id: true },
    });
    for (const o of others) socketIo.to(`user:${o.user_id}`).emit('message:read', payload);
  }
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
