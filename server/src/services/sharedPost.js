// Shared post/reel cards inside chat messages (kind = 'post_share').
// Privacy: the card is serialized per viewer — a recipient who cannot
// view the post (private/followers-only/group/blocked/deleted/draft)
// gets an "unavailable" placeholder with no caption or media leaked.
'use strict';

const { canViewPost, authorSummary, follows } = require('./_shims');

async function getSharedPostRow(db, postId) {
  if (!postId) return null;
  return db.post.findUnique({ where: { id: postId } });
}

/** May `viewerId` send this post into a chat? Same visibility rule. */
async function canSharePost(db, postId, viewerId) {
  const post = await getSharedPostRow(db, postId);
  if (!post) return { post: null, ok: false };
  return { post, ok: await canViewPost(db, post, viewerId) };
}

function parseEditMeta(post) {
  if (!post.edit_meta) return null;
  try { return JSON.parse(post.edit_meta); } catch (e) { return null; }
}

/**
 * Post-shaped summary for the chat card + full-screen reel viewer,
 * or { id, unavailable: true } when the viewer may not see it.
 */
async function sharedPostJson(db, postId, viewerId) {
  if (!postId) return null;
  const post = await getSharedPostRow(db, postId);
  if (!post || !(await canViewPost(db, post, viewerId))) {
    return { id: postId, unavailable: true };
  }
  const [author, media, likeCount, commentCount, shareCount, saveCount, liked, saved, reaction, following, reactionRows] =
    await Promise.all([
      authorSummary(db, post.user_id),
      db.media.findMany({
        where: { post_id: post.id },
        select: { id: true, kind: true, url: true, mime: true, width: true, height: true, duration: true, thumbnail_url: true },
        orderBy: { id: 'asc' },
      }),
      db.like.count({ where: { post_id: post.id } }),
      db.comment.count({ where: { post_id: post.id } }),
      db.share.count({ where: { post_id: post.id } }),
      db.savedPost.count({ where: { post_id: post.id } }),
      viewerId
        ? db.like.findUnique({ where: { user_id_post_id: { user_id: viewerId, post_id: post.id } }, select: { id: true } })
        : null,
      viewerId
        ? db.savedPost.findUnique({ where: { user_id_post_id: { user_id: viewerId, post_id: post.id } }, select: { id: true } })
        : null,
      viewerId
        ? db.reaction.findFirst({ where: { user_id: viewerId, post_id: post.id }, select: { type: true } })
        : null,
      viewerId && viewerId !== post.user_id ? follows(db, viewerId, post.user_id) : false,
      db.reaction.groupBy({ by: ['type'], where: { post_id: post.id }, _count: { _all: true } }),
    ]);
  const reactions = reactionRows.reduce((acc, r) => ({ ...acc, [r.type]: r._count._all }), {});
  const isReel = media.some((m) => m.kind === 'video');
  return {
    id: post.id,
    user_id: post.user_id,
    author,
    caption: post.caption,
    media_type: post.media_type,
    visibility: post.visibility,
    group_id: post.group_id,
    media,
    is_reel: isReel,
    like_count: likeCount,
    comment_count: commentCount,
    share_count: shareCount,
    save_count: saveCount,
    is_liked: !!liked,
    liked: !!liked,
    is_saved: !!saved,
    saved: !!saved,
    is_following: !!following,
    my_reaction: reaction ? reaction.type : null,
    reactions,
    reaction_count: Object.values(reactions).reduce((n, c) => n + c, 0),
    allow_comments: post.allow_comments !== false,
    edit_meta: parseEditMeta(post),
    sound: null,
    created_at: post.created_at,
  };
}

/** Notification / preview label for a post_share message. */
function shareLabel(shared) {
  return shared && shared.is_reel ? 'sent a reel' : 'sent a post';
}

module.exports = { canSharePost, sharedPostJson, shareLabel };
