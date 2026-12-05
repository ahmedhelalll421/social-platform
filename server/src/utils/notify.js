'use strict';

/**
 * Notification helper shared by route modules (auth/users/posts).
 *
 * This used to be a bare DB insert + Web Push, which meant likes,
 * comments, follows, mentions, shares and reposts never reached the
 * recipient live — the bell badge only moved on a page refresh. It now
 * delegates to the full notifications service, which persists the row,
 * honours preferences/blocks, emits `notification:new` +
 * `notification:count` to the recipient's Socket.IO room, and sends
 * Web Push. One code path for every notification type.
 *
 * Async: callers MUST await it when the notification has to be visible
 * to the very next request (e.g. the like → unread-count flow in tests).
 * Returns the created notification id, or null when suppressed/failed.
 * Bodies must be verb phrases WITHOUT the actor's name ("liked your
 * post") — the client renders "<ActorName> <body>".
 */
const { createNotification } = require('../services/notifications');

async function notify({ userId, actorId, type, entityType, entityId, body }) {
  try {
    const row = await createNotification({
      recipientId: userId,
      actorId,
      type,
      entityType,
      entityId,
      body,
    });
    return row ? row.id : null;
  } catch (err) {
    console.error('[notify] failed:', err.message);
    return null;
  }
}

module.exports = { notify };
