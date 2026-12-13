const prisma = require('../db/prisma');

/** Public-safe user shape (never includes password_hash / totp_secret). */
function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    bio: row.bio,
    avatar_url: row.avatar_url,
    cover_url: row.cover_url,
    website: row.website,
    location: row.location,
    work: row.work,
    education: row.education,
    hometown: row.hometown,
    relationship: row.relationship,
    is_private: !!row.is_private,
    is_verified: !!row.is_verified,
    role: row.role,
    email_verified: !!row.email_verified,
    created_at: row.created_at,
  };
}

/**
 * Slim author shape for posts/comments in lists. The full publicUser
 * carries bio/cover/work/education/etc. (~17 fields) which the feed
 * never renders — through the ~1-4 KB/s tunnel that bloat is real
 * seconds per page. Same shape as services/_shims authorSummary.
 */
function authorSummary(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    avatar_url: row.avatar_url,
    is_verified: !!row.is_verified,
  };
}

/** Group ids where the user is an active member or the owner. */
async function memberGroupIds(userId) {
  if (!userId) return new Set();
  const [memberships, owned] = await Promise.all([
    prisma.groupMember.findMany({ where: { user_id: userId, status: 'active' }, select: { group_id: true } }),
    prisma.group.findMany({ where: { owner_id: userId }, select: { id: true } }),
  ]);
  return new Set([...memberships.map((m) => m.group_id), ...owned.map((g) => g.id)]);
}

/** true when viewer has an active paid subscription to creator
 * (a cancelled subscription keeps access until it expires). */
async function isSubscriber(viewerId, creatorId) {
  if (!viewerId || !creatorId || viewerId === creatorId) return false;
  const row = await prisma.creatorSubscription.findFirst({
    where: {
      subscriber_id: viewerId,
      creator_id: creatorId,
      status: { in: ['active', 'cancelled'] },
      expires_at: { gt: new Date() },
    },
    select: { id: true },
  }).catch(() => null);
  return !!row;
}

/**
 * Profile Posts/Videos visibility:
 * - self and super_admin see ALL posts, including group posts;
 * - a viewer sharing a group with the author sees that author's posts
 *   from their shared groups;
 * - everyone else sees only regular (non-group) posts, respecting
 *   visibility (public, plus followers-only when following, plus
 *   subscriber-only when the viewer has an active subscription).
 * viewer: req.user row or null. target: author row.
 */
async function profilePostsWhere(viewer, target, isFollowing = false) {
  const base = { user_id: target.id, is_draft: false };
  const viewerId = viewer ? viewer.id : null;
  if (viewerId === target.id || (viewer && viewer.role === 'super_admin')) return base;
  const visibilities = ['public'];
  if (isFollowing) visibilities.push('followers');
  if (viewerId && (await isSubscriber(viewerId, target.id))) visibilities.push('subscribers');
  const or = [
    { group_id: null, visibility: { in: visibilities } },
  ];
  if (viewerId) {
    const [mine, theirs] = await Promise.all([memberGroupIds(viewerId), memberGroupIds(target.id)]);
    const shared = [...mine].filter((id) => theirs.has(id));
    if (shared.length) or.push({ group_id: { in: shared } });
  }
  return { ...base, moderation_hidden: false, OR: or };
}

/**
 * Counts used on profiles. When viewer+target are given, the post count
 * matches exactly what that viewer can see in the Posts tab (super admin
 * includes group posts; private accounts show 0 to non-followers).
 */
async function userCounts(userId, viewer = null, target = null, isFollowing = false) {
  let postsWhere = { user_id: userId, is_draft: false };
  if (target) {
    const canSee = !target.is_private || isFollowing
      || (viewer && (viewer.id === target.id || viewer.role === 'super_admin'))
      || (viewer && (await isSubscriber(viewer.id, target.id)));
    postsWhere = canSee ? await profilePostsWhere(viewer, target, isFollowing) : null;
  }
  const [followers, following, posts] = await Promise.all([
    prisma.follow.count({ where: { following_id: userId } }),
    prisma.follow.count({ where: { follower_id: userId } }),
    postsWhere ? prisma.post.count({ where: postsWhere }) : Promise.resolve(0),
  ]);
  return { followers, following, posts };
}

/** true when either user has blocked the other. */
async function isBlockedBetween(a, b) {
  if (!a || !b) return false;
  const row = await prisma.block.findFirst({
    where: {
      OR: [
        { blocker_id: a, blocked_id: b },
        { blocker_id: b, blocked_id: a },
      ],
    },
    select: { id: true },
  });
  return !!row;
}

async function follows(followerId, followingId) {
  if (!followerId || !followingId) return false;
  const row = await prisma.follow.findUnique({
    where: { follower_id_following_id: { follower_id: followerId, following_id: followingId } },
    select: { id: true },
  });
  return !!row;
}

module.exports = { publicUser, authorSummary, userCounts, isBlockedBetween, follows, profilePostsWhere, memberGroupIds, isSubscriber };
