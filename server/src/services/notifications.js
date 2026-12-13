// Notifications service.
// createNotification() honours user_settings preferences and, when a
// Socket.IO server has been attached (setSocketIo / io passed in), emits
// `notification:new` + `notification:count` to the recipient's `user:<id>`
// room. Wire-in points for the CORE routes (auth/users/posts workers):
//   - likes:    createNotification({recipientId: post.user_id, actorId, type:'like', entityType:'post', entityId: postId, body})
//   - comments: type 'comment', entityType 'post' (or 'comment' for replies)
//   - follows:  type 'follow', entityType 'user', entityId: actorId
//   - mentions: type 'mention', entityType 'post'|'comment', entityId
//   - groups:   type 'group', entityType 'group'|'group_post', entityId
//                (join requests, approvals, announcements)
//   - messages: type 'message', entityType 'conversation', entityId
//   - stories:  type 'story_reply', entityType 'story', entityId
// This module is already wired into the features worker's own routes
// (stories, groups, messages). The socket helper in
// server/src/socketHandlers/notifications.js re-exports the emit functions.
//
// Prisma edition (2026-12-01): createNotification() is async and MUST be
// awaited by callers (it persists the row before returning).
'use strict';

const { getDb, nowIso, isBlocked } = require('./_shims');

// Platform identity for system notifications (report outcomes, new-report
// admin alerts, admin actions, verification/trial events...). These are
// created with actorId: null, which used to render as "Unknown / UN" in
// the client. They now always carry this actor summary instead.
const SYSTEM_ACTOR = {
  id: 0,
  username: 'social',
  display_name: 'Social',
  avatar_url: null,
  is_verified: true,
  is_system: true,
};
const DELETED_ACTOR = {
  id: 0,
  username: null,
  display_name: 'Deleted user',
  avatar_url: null,
  is_verified: false,
  is_deleted: true,
};

/**
 * Resolve the actor summary to ship with a notification payload.
 * Real actor when one exists and is alive; platform identity for
 * system events (actor_id null); "Deleted user" when the actor row is
 * gone/anonymised. Never null, so the client never renders "Unknown".
 */
function resolveNotificationActor(actorId, actorUser) {
  if (actorId && actorUser && !actorUser.deleted_at) {
    const { deleted_at, ...summary } = actorUser;
    return summary;
  }
  if (actorId) return { ...DELETED_ACTOR, id: actorId };
  return { ...SYSTEM_ACTOR };
}

async function fetchNotificationActor(prisma, actorId) {
  if (!actorId) return resolveNotificationActor(null, null);
  const user = await prisma.user.findUnique({
    where: { id: actorId },
    select: {
      id: true, username: true, display_name: true, avatar_url: true,
      is_verified: true, deleted_at: true,
    },
  }).catch(() => null);
  return resolveNotificationActor(actorId, user);
}

/** Batched fetchNotificationActor for a page: 1 query, Map actorId->actor. */
async function fetchNotificationActors(prisma, actorIds) {
  const ids = [...new Set(actorIds.filter(Boolean))];
  const users = ids.length
    ? await prisma.user.findMany({
      where: { id: { in: ids } },
      select: {
        id: true, username: true, display_name: true, avatar_url: true,
        is_verified: true, deleted_at: true,
      },
    }).catch(() => [])
    : [];
  const byId = new Map(users.map((u) => [u.id, u]));
  const out = new Map();
  for (const id of ids) out.set(id, resolveNotificationActor(id, byId.get(id) || null));
  out.set(null, resolveNotificationActor(null, null));
  return out;
}

// Push is fire-and-forget and lazily required so a missing VAPID config
// (or a test env without the table) can never break notification creation.
function pushUrlFor(entityType, entityId, type) {
  if (type === 'verification_request') return '/admin?tab=verification';
  if (type === 'report_new') return '/admin?tab=reports';
  if (type === 'report_outcome') return '/notifications';
  if (type === 'login_approval' || type === 'login_denied') return '/settings#login-security';
  if (type && type.startsWith('verification_')) return '/settings#get-verified';
  if (type === 'live_started') return entityId ? `/live/${entityId}` : '/live';
  switch (entityType) {
    case 'live': return entityId ? `/live/${entityId}` : '/live';
    case 'post': case 'comment': return entityId ? `/post/${entityId}` : '/notifications';
    case 'conversation': return entityId ? `/messages?c=${entityId}` : '/messages';
    case 'user': return '/notifications';
    case 'group': case 'group_post': return entityId ? `/groups/${entityId}` : '/groups';
    case 'story': return '/notifications';
    default: return '/notifications';
  }
}
async function sendPushForNotification(row) {
  try {
    const push = require('./push');
    let title = SYSTEM_ACTOR.display_name;
    if (row.actor_id) {
      const actor = await fetchNotificationActor(getDb(), row.actor_id);
      title = actor.display_name || actor.username || title;
    }
    push.sendPushToUser(row.user_id, {
      title,
      body: row.body || '',
      type: row.type,
      entityType: row.entity_type,
      entityId: row.entity_id,
      url: pushUrlFor(row.entity_type, row.entity_id, row.type),
      tag: `notif-${row.id}`,
    }).catch(() => {});
  } catch (e) { /* push unavailable: notification itself already persisted */ }
}

// Map notification type -> user_settings column. Unknown types default to send.
const TYPE_PREFERENCE = {
  follow: 'notify_follow',
  like: 'notify_like',
  comment: 'notify_comment',
  mention: 'notify_mention',
  message: 'notify_message',
  missed_call: 'notify_message',
  group: 'notify_group',
  group_join: 'notify_group',
  group_approved: 'notify_group',
  group_announcement: 'notify_group',
  story_reply: 'notify_comment',
  story_reaction: 'notify_like',
  reaction: 'notify_like',
};

let _io = null;
function setSocketIo(io) {
  _io = io || null;
}
function getSocketIo() {
  return _io;
}

async function getUnreadCount(userId) {
  const prisma = getDb();
  return prisma.notification.count({ where: { user_id: userId, is_read: false } });
}

async function preferenceAllows(recipientId, type) {
  const col = TYPE_PREFERENCE[type];
  if (!col) return true; // unknown type: no preference column, send it
  const prisma = getDb();
  const settings = await prisma.userSetting.findUnique({
    where: { user_id: recipientId },
    select: { [col]: true },
  });
  if (!settings) return true; // no settings row yet: defaults are all on
  return settings[col] !== false;
}

/**
 * Create + persist a notification, honouring preferences/blocks.
 * Returns the created row, or null when suppressed (self, blocked, opted out).
 * @param {object} opts {recipientId, actorId, type, entityType, entityId, body, io?}
 */
async function createNotification(opts) {
  const { recipientId, actorId, type, entityType, entityId, body } = opts || {};
  if (!recipientId || !type) return null;
  // allowSelf: admin alerts must reach an admin even when the admin is
  // the actor (e.g. the owner testing a verification request on his own
  // account) — otherwise the sole admin silently gets nothing.
  if (actorId && Number(actorId) === Number(recipientId) && !opts.allowSelf) return null; // no self-notifications
  const prisma = getDb();
  if (actorId && !opts.allowSelf && (await isBlocked(prisma, recipientId, actorId))) return null;
  if (!(await preferenceAllows(recipientId, type))) return null;

  const text = body || (await defaultBody(actorId, type, entityType));
  const row = await prisma.notification.create({
    data: {
      user_id: recipientId,
      actor_id: actorId || null,
      type,
      entity_type: entityType || null,
      entity_id: entityId || null,
      body: text,
      is_read: false,
    },
  });
  const io = opts.io || _io;
  if (io && row) {
    // Include the actor summary in the live payload so the client can
    // toast/prepend without a refetch round-trip over the slow tunnel.
    const actor = await fetchNotificationActor(prisma, row.actor_id);
    emitNotification(io, row, actor);
  }
  // Web Push: recipient must have a subscription AND the preference check
  // above already passed for this type. Fire-and-forget; prune on 404/410.
  if (row) sendPushForNotification(row);
  return row;
}

// Bodies are verb phrases WITHOUT the actor's name: the client renders
// "<ActorName> <body>" and Web Push uses the actor name as the title, so
// embedding the name here produced "Bob bob liked your post".
async function defaultBody(actorId, type, entityType) {
  switch (type) {
    case 'follow': return 'started following you';
    case 'follow_request': return 'requested to follow you';
    case 'follow_accepted': return 'accepted your follow request';
    case 'like': return `liked your ${entityType || 'post'}`;
    case 'reaction': return 'reacted to your post';
    case 'comment': return `commented on your ${entityType || 'post'}`;
    case 'mention': return 'mentioned you';
    case 'message': return 'sent you a message';
    case 'share': return 'shared your post';
    case 'group': return 'invited you to a group';
    case 'group_join': return 'requested to join your group';
    case 'group_approved': return 'approved your request to join the group';
    case 'group_announcement': return 'posted an announcement in your group';
    case 'story_reply': return 'replied to your story';
    case 'story_reaction': return 'reacted to your story';
    case 'login_approval': return 'New login attempt — approve or deny it';
    case 'login_denied': return 'A login attempt was denied';
    default: return 'interacted with you';
  }
}

/** Emit notification:new + notification:count to user:<id> room. */
function emitNotification(io, notification, actor) {
  if (!io || !notification) return;
  const target = io.to ? io.to(`user:${notification.user_id}`) : io;
  target.emit('notification:new', {
    id: notification.id,
    userId: notification.user_id,
    actorId: notification.actor_id,
    type: notification.type,
    entityType: notification.entity_type,
    entityId: notification.entity_id,
    body: notification.body,
    isRead: !!notification.is_read,
    createdAt: notification.created_at,
    // Snake-case aliases + actor summary so the client can prepend the
    // payload straight into the notification list (same shape as
    // GET /api/notifications items) without a refetch.
    user_id: notification.user_id,
    actor_id: notification.actor_id,
    entity_type: notification.entity_type,
    entity_id: notification.entity_id,
    is_read: notification.is_read ? 1 : 0,
    created_at: notification.created_at,
    actor: actor || resolveNotificationActor(notification.actor_id, null),
  });
  emitUnreadCount(io, notification.user_id);
}

function emitUnreadCount(io, userId) {
  if (!io) return;
  getUnreadCount(userId)
    .then((count) => {
      io.to(`user:${userId}`).emit('notification:count', { userId, unreadCount: count });
    })
    .catch(() => {
      // DB unavailable (e.g. socket-only boot): emit without a count.
      io.to(`user:${userId}`).emit('notification:count', { userId, unreadCount: null });
    });
}

module.exports = {
  SYSTEM_ACTOR,
  DELETED_ACTOR,
  resolveNotificationActor,
  fetchNotificationActor,
  fetchNotificationActors,
  createNotification,
  getUnreadCount,
  preferenceAllows,
  emitNotification,
  emitUnreadCount,
  setSocketIo,
  getSocketIo,
  TYPE_PREFERENCE,
};
