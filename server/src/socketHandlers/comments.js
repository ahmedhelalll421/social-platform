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

  socket.on('post:join', async (data) => {
    try {
      const postId = parseInt(data && data.postId, 10);
      if (!Number.isInteger(postId) || postId <= 0) return;
      if (joined.has(postId)) return;
      // Lazy require: routes/posts pulls in upload middleware etc.; loading
      // it here (once, cached) avoids any load-order cycle at boot.
      const { canView } = require('../routes/posts');
      const post = await prisma.post.findUnique({
        where: { id: postId },
        select: { id: true, user_id: true, group_id: true, visibility: true, is_draft: true },
      });
      if (!post) return;
      if (userId !== post.user_id && (await isBlockedBetween(userId, post.user_id))) return;
      if (!(await canView(post, userId))) return;
      joined.add(postId);
      socket.join(roomOf(postId));
    } catch (e) {
      console.error('[socket/comments] post:join failed:', e.message);
    }
  });

  socket.on('post:leave', (data) => {
    const postId = parseInt(data && data.postId, 10);
    if (!Number.isInteger(postId)) return;
    if (typingOn.has(postId)) {
      typingOn.delete(postId);
      relayTyping(postId, false);
    }
    joined.delete(postId);
    socket.leave(roomOf(postId));
  });

  socket.on('comment:typing', (data) => {
    const postId = parseInt(data && data.postId, 10);
    if (!Number.isInteger(postId) || !joined.has(postId)) return;
    const typing = !!(data && data.typing);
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
