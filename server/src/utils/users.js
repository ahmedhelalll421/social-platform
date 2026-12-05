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

/** Counts used on profiles. */
async function userCounts(userId) {
  const [followers, following, posts] = await Promise.all([
    prisma.follow.count({ where: { following_id: userId } }),
    prisma.follow.count({ where: { follower_id: userId } }),
    prisma.post.count({ where: { user_id: userId, is_draft: false } }),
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

module.exports = { publicUser, authorSummary, userCounts, isBlockedBetween, follows };
