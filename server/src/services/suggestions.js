'use strict';

/**
 * Facebook-style feed suggestions.
 *
 * People you may know: ranked by mutual connections (people connected to
 * both sides of the follow graph), shared groups, follows-you, and
 * interest overlap with the viewer's existing interest profile.
 * The platform is a follow model, so the action is Follow (private
 * accounts get a follow request) — never a fake "Add friend".
 *
 * Suggested group posts: recent posts from PUBLIC groups the viewer has
 * not joined, ranked by interest affinity + people the viewer follows
 * who are members of the group + engagement + recency. One post per
 * group so the feed is not flooded.
 *
 * Dismissals (Remove / not interested / hide section) are persisted in
 * suggestion_dismissals. The people section dismissal expires after
 * 7 days (Facebook brings it back eventually); person/group dismissals
 * are permanent.
 */
const prisma = require('../db/prisma');
const { authorSummary, publicUser } = require('../utils/users');
const interests = require('./interests');

const SECTION_DISMISS_DAYS = 7;
const DISMISS_KINDS = ['person', 'group_post', 'group', 'people_section'];

async function dismissalsFor(userId) {
  const rows = await prisma.suggestionDismissal.findMany({ where: { user_id: userId } });
  const by = { person: new Set(), group_post: new Set(), group: new Set(), people_section: null };
  for (const r of rows) {
    if (r.kind === 'people_section') by.people_section = r;
    else if (by[r.kind]) by[r.kind].add(r.target_id);
  }
  return by;
}

function sectionDismissed(dismissals) {
  const row = dismissals.people_section;
  if (!row) return false;
  return Date.now() - new Date(row.updated_at || row.created_at).getTime()
    < SECTION_DISMISS_DAYS * 86400000;
}

async function dismiss(userId, kind, targetId) {
  if (!DISMISS_KINDS.includes(kind)) return false;
  const target = kind === 'people_section' ? 0 : Number(targetId);
  if (!Number.isInteger(target) || target < 0) return false;
  await prisma.suggestionDismissal.upsert({
    where: { user_id_kind_target_id: { user_id: userId, kind, target_id: target } },
    update: {},
    create: { user_id: userId, kind, target_id: target },
  });
  return true;
}

async function socialGraph(userId) {
  const [following, followers, blocks, mutes, requests, memberships] = await Promise.all([
    prisma.follow.findMany({ where: { follower_id: userId }, select: { following_id: true } }),
    prisma.follow.findMany({ where: { following_id: userId }, select: { follower_id: true } }),
    prisma.block.findMany({
      where: { OR: [{ blocker_id: userId }, { blocked_id: userId }] },
      select: { blocker_id: true, blocked_id: true },
    }),
    prisma.mute.findMany({ where: { muter_id: userId }, select: { muted_id: true } }),
    prisma.followRequest.findMany({
      where: { requester_id: userId, status: 'pending' }, select: { target_id: true },
    }),
    prisma.groupMember.findMany({ where: { user_id: userId }, select: { group_id: true, status: true } }),
  ]);
  const followingIds = new Set(following.map((f) => f.following_id));
  const followerIds = new Set(followers.map((f) => f.follower_id));
  return {
    followingIds,
    followerIds,
    connections: new Set([...followingIds, ...followerIds]),
    blockedIds: new Set(blocks.map((b) => (b.blocker_id === userId ? b.blocked_id : b.blocker_id))),
    mutedIds: new Set(mutes.map((m) => m.muted_id)),
    requestedIds: new Set(requests.map((r) => r.target_id)),
    myGroupIds: new Set(memberships.map((m) => m.group_id)),
    activeGroupIds: new Set(memberships.filter((m) => m.status === 'active').map((m) => m.group_id)),
  };
}

/** Interest overlap (0..~1) between a classified text/post and the viewer. */
function affinityScore(classified, affinity) {
  if (!affinity || affinity.optedOut || !classified || classified.size === 0) return 0;
  let score = 0;
  for (const [key, weight] of classified) {
    score += weight * (affinity.categories.get(key) || 0);
  }
  return score;
}

async function peopleSuggestions(userId, limit = 12) {
  const [graph, dismissals, affinity] = await Promise.all([
    socialGraph(userId), dismissalsFor(userId), interests.getViewerAffinity(userId),
  ]);
  if (sectionDismissed(dismissals)) return { items: [], section_dismissed: true };

  const excluded = new Set([
    userId, ...graph.followingIds, ...graph.blockedIds, ...graph.mutedIds,
    ...graph.requestedIds, ...dismissals.person,
  ]);
  const pool = new Set();
  const add = (id) => { if (id && !excluded.has(id)) pool.add(id); };

  // Friends-of-friends through the follow graph, follow-backs, and
  // members of groups the viewer is in.
  const conn = [...graph.connections];
  const [fofOut, fofIn, groupMates] = await Promise.all([
    conn.length ? prisma.follow.findMany({
      where: { follower_id: { in: conn } }, select: { following_id: true }, take: 2000,
    }) : [],
    conn.length ? prisma.follow.findMany({
      where: { following_id: { in: conn } }, select: { follower_id: true }, take: 2000,
    }) : [],
    graph.activeGroupIds.size ? prisma.groupMember.findMany({
      where: { group_id: { in: [...graph.activeGroupIds] }, status: 'active' },
      select: { user_id: true, group_id: true }, take: 2000,
    }) : [],
  ]);
  fofOut.forEach((f) => add(f.following_id));
  fofIn.forEach((f) => add(f.follower_id));
  graph.followerIds.forEach(add);
  const sharedGroups = new Map();
  for (const m of groupMates) {
    if (m.user_id === userId) continue;
    if (!sharedGroups.has(m.user_id)) sharedGroups.set(m.user_id, new Set());
    sharedGroups.get(m.user_id).add(m.group_id);
    add(m.user_id);
  }
  // Fallback so new/small accounts still get a carousel: popular + new
  // public accounts, ranked below anyone with a real connection.
  if (pool.size < limit * 2) {
    const popular = await prisma.user.findMany({
      where: { deleted_at: null, is_active: true, is_banned: false },
      orderBy: [{ followers: { _count: 'desc' } }, { created_at: 'desc' }],
      select: { id: true }, take: 60,
    }).catch(() => []);
    popular.forEach((u) => add(u.id));
  }
  if (pool.size === 0) return { items: [], section_dismissed: false };

  const candidateIds = [...pool].slice(0, 400);
  const [users, candidateFollows] = await Promise.all([
    prisma.user.findMany({
      where: {
        id: { in: candidateIds }, deleted_at: null, is_active: true, is_banned: false,
      },
      include: { _count: { select: { followers: true } } },
    }),
    prisma.follow.findMany({
      where: { OR: [{ follower_id: { in: candidateIds } }, { following_id: { in: candidateIds } }] },
      select: { follower_id: true, following_id: true }, take: 5000,
    }),
  ]);
  // Mutual connections: connected to the candidate AND to the viewer.
  const mutuals = new Map(candidateIds.map((id) => [id, new Set()]));
  for (const f of candidateFollows) {
    if (mutuals.has(f.following_id) && graph.connections.has(f.follower_id)) {
      mutuals.get(f.following_id).add(f.follower_id);
    }
    if (mutuals.has(f.follower_id) && graph.connections.has(f.following_id)) {
      mutuals.get(f.follower_id).add(f.following_id);
    }
  }

  let scored = users.map((u) => {
    const mutualCount = mutuals.get(u.id)?.size || 0;
    const shared = sharedGroups.get(u.id)?.size || 0;
    const followsYou = graph.followerIds.has(u.id);
    const score = mutualCount * 10 + shared * 4 + (followsYou ? 5 : 0)
      + Math.min(3, Math.log10(1 + (u._count?.followers || 0)));
    return { user: u, mutualCount, shared, followsYou, score };
  }).sort((a, b) => b.score - a.score);

  // Interest boost for the top slice only (classifying everyone's posts
  // would be wasteful): overlap between their recent posts and the
  // viewer's interest profile.
  if (affinity && !affinity.optedOut && affinity.categories.size) {
    const top = scored.slice(0, 60);
    const posts = await prisma.post.findMany({
      where: {
        user_id: { in: top.map((s) => s.user.id) }, is_draft: false,
        group_id: null, visibility: 'public', moderation_hidden: false,
      },
      select: {
        user_id: true, caption: true,
        hashtags: { select: { hashtag: true } },
      },
      orderBy: { created_at: 'desc' }, take: 300,
    }).catch(() => []);
    const byUser = new Map();
    for (const p of posts) {
      if (!byUser.has(p.user_id)) byUser.set(p.user_id, []);
      if (byUser.get(p.user_id).length < 5) byUser.get(p.user_id).push(p);
    }
    for (const s of top) {
      const own = byUser.get(s.user.id) || [];
      const classified = interests.classifyText(
        own.map((p) => `${p.caption || ''} ${p.hashtags.map((h) => h.hashtag).join(' ')}`).join(' ')
      );
      s.interestScore = affinityScore(classified, affinity);
      s.score += s.interestScore * 6;
    }
    scored = scored.sort((a, b) => b.score - a.score);
  }

  const chosen = scored.slice(0, limit);
  // Mini avatars for the mutual row ("37 mutual connections").
  const mutualIds = [...new Set(chosen.flatMap((s) => [...(mutuals.get(s.user.id) || [])].slice(0, 3)))];
  const mutualUsers = mutualIds.length ? await prisma.user.findMany({
    where: { id: { in: mutualIds } },
    select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
  }) : [];
  const mutualById = new Map(mutualUsers.map((u) => [u.id, authorSummary(u)]));

  const items = chosen.map((s) => {
    const reason = s.mutualCount > 0
      ? `${s.mutualCount} mutual connection${s.mutualCount === 1 ? '' : 's'}`
      : s.shared > 0
        ? `In ${s.shared} group${s.shared === 1 ? '' : 's'} with you`
        : s.followsYou
          ? 'Follows you'
          : (s.interestScore || 0) > 0.05
            ? 'Based on your interests'
            : 'Suggested for you';
    return {
      ...publicUser(s.user),
      followers_count: s.user._count?.followers || 0,
      mutual_count: s.mutualCount,
      mutual_friends: [...(mutuals.get(s.user.id) || [])].slice(0, 3)
        .map((id) => mutualById.get(id)).filter(Boolean),
      shared_groups: s.shared,
      follows_you: s.followsYou,
      reason,
    };
  });
  return { items, section_dismissed: false };
}

async function suggestedGroupPosts(userId, limit = 6) {
  const [graph, dismissals, affinity] = await Promise.all([
    socialGraph(userId), dismissalsFor(userId), interests.getViewerAffinity(userId),
  ]);
  const since = new Date(Date.now() - 60 * 86400000);
  const rows = await prisma.post.findMany({
    where: {
      group_id: { not: null },
      is_draft: false,
      moderation_hidden: false,
      created_at: { gte: since },
      group: { privacy: 'public', moderation_hidden: false },
      author: { deleted_at: null, is_active: true, is_banned: false },
      hidden_by: { none: { user_id: userId } },
    },
    include: {
      _count: { select: { likes: true, comments: true, shares: true } },
      group: { select: { id: true, name: true, description: true, cover_url: true, privacy: true } },
      hashtags: { select: { hashtag: true } },
    },
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    take: 120,
  });
  const eligible = rows.filter((p) =>
    !graph.myGroupIds.has(p.group_id)
    && !dismissals.group_post.has(p.id)
    && !dismissals.group.has(p.group_id)
    && !graph.blockedIds.has(p.user_id)
    && !graph.mutedIds.has(p.user_id));
  if (!eligible.length) return [];

  // People the viewer follows who are members of each candidate group.
  const groupIds = [...new Set(eligible.map((p) => p.group_id))];
  const [friendMembers, memberCounts] = await Promise.all([
    graph.followingIds.size ? prisma.groupMember.findMany({
      where: {
        group_id: { in: groupIds }, status: 'active',
        user_id: { in: [...graph.followingIds] },
      },
      select: { group_id: true, user_id: true }, take: 1000,
    }) : [],
    prisma.groupMember.groupBy({
      by: ['group_id'], where: { group_id: { in: groupIds }, status: 'active' },
      _count: { _all: true },
    }),
  ]);
  const friendsInGroup = new Map();
  for (const m of friendMembers) {
    if (!friendsInGroup.has(m.group_id)) friendsInGroup.set(m.group_id, []);
    friendsInGroup.get(m.group_id).push(m.user_id);
  }
  const memberCountBy = new Map(memberCounts.map((c) => [c.group_id, c._count._all]));
  const friendIds = [...new Set(friendMembers.map((m) => m.user_id))].slice(0, 60);
  const friendUsers = friendIds.length ? await prisma.user.findMany({
    where: { id: { in: friendIds } },
    select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
  }) : [];
  const friendById = new Map(friendUsers.map((u) => [u.id, authorSummary(u)]));

  const now = Date.now();
  const scored = eligible.map((p) => {
    const friends = friendsInGroup.get(p.group_id) || [];
    const interestScore = affinityScore(interests.classifyPost(p), affinity);
    const engagement = Math.log10(1 + p._count.likes + p._count.comments * 2 + p._count.shares * 3);
    const ageDays = Math.max(0, (now - new Date(p.created_at).getTime()) / 86400000);
    const recency = Math.exp(-ageDays / 14);
    const score = interestScore * 10 + friends.length * 6
      + (graph.followingIds.has(p.user_id) ? 4 : 0) + engagement * 2 + recency * 3;
    const reason = friends.length > 0
      ? `${friends.length} ${friends.length === 1 ? 'person' : 'people'} you follow ${friends.length === 1 ? 'is' : 'are'} in this group`
      : interestScore > 0.05
        ? 'Based on your interests'
        : 'Suggested for you';
    return { post: p, friends, interestScore, score, reason };
  }).sort((a, b) => b.score - a.score);

  // One suggested post per group.
  const seenGroups = new Set();
  const chosen = [];
  for (const s of scored) {
    if (seenGroups.has(s.post.group_id)) continue;
    seenGroups.add(s.post.group_id);
    chosen.push(s);
    if (chosen.length >= limit) break;
  }
  return chosen.map((s) => ({
    post: s.post,
    group: { ...s.post.group, member_count: memberCountBy.get(s.post.group_id) || 0 },
    friends_in_group: s.friends.length,
    friend_members: s.friends.slice(0, 3).map((id) => friendById.get(id)).filter(Boolean),
    reason: s.reason,
  }));
}

module.exports = {
  peopleSuggestions,
  suggestedGroupPosts,
  dismiss,
  DISMISS_KINDS,
  SECTION_DISMISS_DAYS,
};
