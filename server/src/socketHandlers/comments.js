// Real-time comment presence: "X is writing a comment…" (Facebook-style).
// Auto-loaded by socket.js (register(io, socket) convention).
//
// Events:
//   client -> post:join { postId }        join the post's comment room
//   client -> post:leave { postId }
//   client -> comment:typing { postId, typing: boolean }
//   server -> comment:typing { postId, typing, user: {id, username,
//             display_name, avatar_url, is_verified} }  (room, not sender)
//
// Authorization mirrors reading comments: joining a room re-checks post
// visibility (audience, group privacy, private account, blocks) with the
// same canView() the REST routes use, and typing is only relayed for
// rooms this socket actually joined. Typing state is NEVER persisted —
// it lives in this socket's memory and is cleared on stop/disconnect.
'use strict';

const prisma = require('../db/prisma');
const { isBlockedBetween } = require('../utils/users');

const roomOf = (postId) => `post:${postId}`;

function register(io, socket) {
  const userId = socket.userId;
  if (!userId) return;
  // Posts this socket joined (visibility verified) and is typing on.
  const joined = new Set();
  const joining = new Map(); // postId -> Promise<boolean> (join in flight)
  const leftDuringJoin = new Set();
  const typingOn = new Set();
  let lastTypingEmit = 0;

  const me = () => {
    const u = socket.user || {};
    return {
      id: userId,
      username: u.username,
      display_name: u.display_name,
      avatar_url: u.avatar_url,
      is_verified: !!u.is_verified,
    };
  };

  const relayTyping = (postId, typing) => {
    socket.to(roomOf(postId)).emit('comment:typing', { postId, typing, user: me() });
  };

  // Visibility-checked room join, shared by post:join and comment:typing.
  // Typing can arrive before the join check finishes (panel just opened,
  // first keystroke) — it must wait for the same check, not be dropped.
  const ensureJoined = (postId) => {
    if (joined.has(postId)) return Promise.resolve(true);
    if (joining.has(postId)) return joining.get(postId);
    const attempt = (async () => {
      try {
        const { canView } = require('../routes/posts');
        const post = await prisma.post.findUnique({
          where: { id: postId },
          select: { id: true, user_id: true, group_id: true, visibility: true, is_draft: true },
        });
        if (!post) return false;
        if (userId !== post.user_id && (await isBlockedBetween(userId, post.user_id))) return false;
        if (!(await canView(post, userId))) return false;
        if (leftDuringJoin.has(postId)) { leftDuringJoin.delete(postId); return false; }
        joined.add(postId);
        socket.join(roomOf(postId));
        return true;
      } catch (e) {
        console.error('[socket/comments] post:join failed:', e.message);
        return false;
      } finally {
        joining.delete(postId);
      }
    })();
    joining.set(postId, attempt);
    return attempt;
  };

  socket.on('post:join', async (data, ack) => {
    const postId = parseInt(data && data.postId, 10);
    const ok = Number.isInteger(postId) && postId > 0 ? await ensureJoined(postId) : false;
    if (typeof ack === 'function') ack({ ok });
  });

  socket.on('post:leave', (data) => {
    const postId = parseInt(data && data.postId, 10);
    if (!Number.isInteger(postId)) return;
    if (typingOn.has(postId)) {
      typingOn.delete(postId);
      relayTyping(postId, false);
    }
    if (joining.has(postId)) leftDuringJoin.add(postId);
    joined.delete(postId);
    socket.leave(roomOf(postId));
  });

  socket.on('comment:typing', async (data) => {
    const postId = parseInt(data && data.postId, 10);
    if (!Number.isInteger(postId) || postId <= 0) return;
    const typing = !!(data && data.typing);
    // Wait out an in-flight join instead of dropping the first keystroke.
    if (typing && !(await ensureJoined(postId))) return;
    if (!joined.has(postId)) return;
    if (typing) {
      // Client re-emits every ~2s while typing; relay at most 1/s.
      const now = Date.now();
      if (typingOn.has(postId) && now - lastTypingEmit < 1000) return;
      lastTypingEmit = now;
      typingOn.add(postId);
    } else {
      if (!typingOn.has(postId)) return;
      typingOn.delete(postId);
    }
    relayTyping(postId, typing);
  });

  socket.on('disconnect', () => {
    // Tell every room this user was typing in, so indicators don't hang.
    for (const postId of typingOn) relayTyping(postId, false);
    typingOn.clear();
    joined.clear();
  });
}

module.exports = { register };
