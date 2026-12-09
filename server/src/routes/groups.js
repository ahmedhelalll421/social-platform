// Groups — CRUD, join/leave, members, roles, approvals, bans, posts,
// announcements, events, rules. Membership/privacy enforced on reads:
// hidden groups are invisible (404) to non-members; private group posts /
// members / events / rules require membership.
'use strict';

const express = require('express');
const {
  getDb, fail, asyncHandler, pagination, paginated, parseId, nowIso,
  requireAuth, authorSummary, isBlocked,
} = require('../services/_shims');
const { createNotification } = require('../services/notifications');
// Group posts ARE real posts (Post rows with group_id) — the engagement
// stack (reactions, comments, shares, saves, views) comes from the posts
// router instead of a parallel mini-implementation.
const { serializePost, serializePosts, createPostRecord, getPost, getPosts } = require('./posts');
const { upload, checkImageMagic, enforceKindLimits, persistUploads } = require('../middleware/upload');

const router = express.Router();
router.use(requireAuth);

const PRIVACIES = ['public', 'private', 'hidden'];
const GROUP_ROLES = ['member', 'moderator', 'admin'];

async function groupJson(db, group, viewerId) {
  const memberCount = await db.groupMember.count({
    where: { group_id: group.id, status: 'active' },
  });
  const postCount = await db.post.count({ where: { group_id: group.id } });
  const membership = viewerId
    ? await db.groupMember.findUnique({
        where: { group_id_user_id: { group_id: group.id, user_id: viewerId } },
      })
    : null;
  return {
    ...group,
    owner: await authorSummary(db, group.owner_id),
    memberCount,
    post_count: postCount,
    // Snake-case aliases: the client Group type reads `member_count` and a
    // `membership: { role, status }` object. Without them the client saw
    // `member_count` as undefined (rendered "0 members") and `membership`
    // as undefined (so every visitor, even the creator/admin, got a
    // "Join group" button that then failed with "Already a member").
    member_count: memberCount,
    membership: membership ? { role: membership.role, status: membership.status } : null,
    isMember: !!membership && membership.status === 'active',
    membershipStatus: membership ? membership.status : null,
    myRole: membership && membership.status === 'active' ? membership.role : null,
  };
}

async function loadGroup(db, id) {
  return db.group.findUnique({ where: { id } });
}

async function membershipOf(db, groupId, userId) {
  return db.groupMember.findUnique({
    where: { group_id_user_id: { group_id: groupId, user_id: userId } },
  });
}

async function isActiveMember(db, groupId, userId) {
  const m = await membershipOf(db, groupId, userId);
  return m && m.status === 'active';
}

async function isGroupAdmin(db, group, userId) {
  if (group.owner_id === userId) return true;
  const m = await membershipOf(db, group.id, userId);
  return m && m.status === 'active' && m.role === 'admin';
}

// Admins AND moderators can moderate content (pin/remove posts).
async function isGroupMod(db, group, userId) {
  if (group.owner_id === userId) return true;
  const m = await membershipOf(db, group.id, userId);
  return m && m.status === 'active' && (m.role === 'admin' || m.role === 'moderator');
}

// Hidden groups: 404 for non-members (and non-owner). Private/public: visible.
async function canSeeGroup(db, group, viewerId) {
  if (!group) return false;
  if (group.owner_id === viewerId) return true;
  if (group.privacy === 'hidden') return isActiveMember(db, group.id, viewerId);
  return true;
}

// Private/hidden content (posts, members, events, rules) requires membership.
async function canSeeGroupContent(db, group, viewerId) {
  if (group.privacy === 'public') return true;
  return (await isActiveMember(db, group.id, viewerId)) || group.owner_id === viewerId;
}

async function requireGroup(req, res, db) {
  const id = parseId(req.params.id);
  if (!id) { fail(res, 400, 'validation_error', 'Invalid group id'); return null; }
  const group = await loadGroup(db, id);
  if (!group || !(await canSeeGroup(db, group, req.user.id))) {
    fail(res, 404, 'not_found', 'Group not found');
    return null;
  }
  return group;
}

// POST /groups
router.post('/', asyncHandler(async (req, res) => {
  const db = getDb();
  const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
  const description = typeof req.body.description === 'string' ? req.body.description.trim() : null;
  const privacy = req.body.privacy || 'public';
  const coverUrl = typeof req.body.cover_url === 'string' ? req.body.cover_url : null;
  if (!name || name.length > 120) return fail(res, 400, 'validation_error', 'Group name is required (max 120 chars)');
  if (!PRIVACIES.includes(privacy)) return fail(res, 400, 'validation_error', 'privacy must be public, private or hidden');
  const group = await db.group.create({
    data: {
      owner_id: req.user.id,
      name,
      description,
      privacy,
      cover_url: coverUrl,
      members: { create: { user_id: req.user.id, role: 'admin', status: 'active' } },
    },
  });
  return res.status(201).json(await groupJson(db, group, req.user.id));
}));

// GET /groups — hidden groups excluded unless the viewer is a member.
router.get('/', asyncHandler(async (req, res) => {
  const db = getDb();
  const { page, limit, offset } = pagination(req);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const privacy = typeof req.query.privacy === 'string' ? req.query.privacy : '';
  const where = {
    AND: [
      {
        OR: [
          { privacy: { not: 'hidden' } },
          { members: { some: { user_id: req.user.id, status: 'active' } } },
        ],
      },
      ...(q
        ? [{
            OR: [
              { name: { contains: q, mode: 'insensitive' } },
              { description: { contains: q, mode: 'insensitive' } },
            ],
          }]
        : []),
      ...(PRIVACIES.includes(privacy) ? [{ privacy }] : []),
    ],
  };
  const total = await db.group.count({ where });
  const rows = await db.group.findMany({
    where,
    orderBy: { created_at: 'desc' },
    take: limit,
    skip: offset,
  });
  const items = [];
  for (const g of rows) items.push(await groupJson(db, g, req.user.id));
  return paginated(res, items, total, page, limit);
}));

// GET /groups/:id
router.get('/:id', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  return res.json(await groupJson(db, group, req.user.id));
}));

// PATCH /groups/:id — owner or group admin.
router.patch('/:id', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  if (!(await isGroupAdmin(db, group, req.user.id))) return fail(res, 403, 'forbidden', 'Only a group admin can edit the group');
  const updates = {};
  if (typeof req.body.name === 'string' && req.body.name.trim()) updates.name = req.body.name.trim().slice(0, 120);
  if (typeof req.body.description === 'string') updates.description = req.body.description;
  if (typeof req.body.privacy === 'string' && PRIVACIES.includes(req.body.privacy)) updates.privacy = req.body.privacy;
  if (typeof req.body.cover_url === 'string') updates.cover_url = req.body.cover_url;
  if (!Object.keys(updates).length) return fail(res, 400, 'validation_error', 'Nothing to update');
  const updated = await db.group.update({ where: { id: group.id }, data: updates });
  return res.json(await groupJson(db, updated, req.user.id));
}));

// DELETE /groups/:id — owner only (platform admins use /admin/groups via admin routes).
// FKs are ON DELETE CASCADE, so members/posts/events/rules go with it.
router.delete('/:id', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  if (group.owner_id !== req.user.id) return fail(res, 403, 'forbidden', 'Only the group owner can delete the group');
  await db.group.delete({ where: { id: group.id } });
  return res.json({ deleted: true, id: group.id });
}));

// POST /groups/:id/join — public instant, private = pending request, hidden = 404.
router.post('/:id/join', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid group id');
  const group = await loadGroup(db, id);
  if (!group) return fail(res, 404, 'not_found', 'Group not found');
  if (group.privacy === 'hidden' && !(await isActiveMember(db, id, req.user.id))) {
    return fail(res, 404, 'not_found', 'Group not found');
  }
  const existing = await membershipOf(db, id, req.user.id);
  // Already a member / request pending is not an error: return the group
  // with its membership state so the client can show "Joined" instead of
  // flashing an error toast ("Already a member").
  if (existing && existing.status === 'active') {
    return res.json({ alreadyMember: true, status: 'active', ...(await groupJson(db, group, req.user.id)) });
  }
  if (existing && existing.status === 'banned') return fail(res, 403, 'forbidden', 'You are banned from this group');
  if (existing && existing.status === 'pending') {
    return res.json({ alreadyRequested: true, status: 'pending', ...(await groupJson(db, group, req.user.id)) });
  }
  const status = group.privacy === 'public' ? 'active' : 'pending';
  if (existing) {
    await db.groupMember.update({
      where: { group_id_user_id: { group_id: id, user_id: req.user.id } },
      data: { status },
    });
  } else {
    await db.groupMember.create({
      data: { group_id: id, user_id: req.user.id, role: 'member', status },
    });
  }
  if (status === 'pending') {
    // Notify group admins/owner of the request.
    const admins = await db.groupMember.findMany({
      where: { group_id: id, status: 'active', role: 'admin' },
      select: { user_id: true },
    });
    const targets = new Set(admins.map((a) => a.user_id)); targets.add(group.owner_id);
    for (const t of targets) {
      if (t !== req.user.id) await createNotification({ recipientId: t, actorId: req.user.id, type: 'group_join', entityType: 'group', entityId: id, body: `requested to join ${group.name}` });
    }
  }
  return res.status(201).json({ groupId: id, status });
}));

// POST /groups/:id/members — group admin adds a member directly by user id
// or username (used by "invite members" at group creation). Public/private:
// added as active; hidden groups accept adds too (admin-only by design).
router.post('/:id/members', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  if (!(await isGroupAdmin(db, group, req.user.id))) {
    return fail(res, 403, 'forbidden', 'Only a group admin can add members');
  }
  const userId = parseId(req.body.user_id);
  const username = typeof req.body.username === 'string' ? req.body.username.trim() : '';
  let target = null;
  if (userId) target = await db.user.findUnique({ where: { id: userId } });
  else if (username) target = await db.user.findUnique({ where: { username } });
  if (!target || target.deleted_at || !target.is_active) {
    return fail(res, 404, 'not_found', 'User not found');
  }
  const existing = await membershipOf(db, group.id, target.id);
  if (existing && existing.status === 'active') {
    return res.json({ alreadyMember: true, user_id: target.id, username: target.username });
  }
  if (existing) {
    await db.groupMember.update({
      where: { group_id_user_id: { group_id: group.id, user_id: target.id } },
      data: { status: 'active', role: 'member' },
    });
  } else {
    await db.groupMember.create({
      data: { group_id: group.id, user_id: target.id, role: 'member', status: 'active' },
    });
  }
  await createNotification({ recipientId: target.id, actorId: req.user.id, type: 'group_join', entityType: 'group', entityId: group.id, body: `added you to ${group.name}` });
  return res.status(201).json({ added: true, user_id: target.id, username: target.username });
}));

// POST /groups/:id/leave — owner cannot leave (delete or transfer instead).
router.post('/:id/leave', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  if (group.owner_id === req.user.id) {
    return fail(res, 400, 'validation_error', 'The owner cannot leave the group; delete it or transfer ownership first');
  }
  const m = await membershipOf(db, group.id, req.user.id);
  if (!m || m.status !== 'active') return fail(res, 404, 'not_found', 'You are not a member of this group');
  await db.groupMember.delete({
    where: { group_id_user_id: { group_id: group.id, user_id: req.user.id } },
  });
  return res.json({ left: true, groupId: group.id });
}));

// GET /groups/:id/members
router.get('/:id/members', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  if (!(await canSeeGroupContent(db, group, req.user.id))) return fail(res, 403, 'forbidden', 'Members list requires group membership');
  const { page, limit, offset } = pagination(req);
  const status = typeof req.query.status === 'string' ? req.query.status : 'active';
  const where = { group_id: group.id, ...(status === 'all' ? {} : { status }) };
  const total = await db.groupMember.count({ where });
  const rows = await db.groupMember.findMany({
    where,
    include: {
      user: { select: { username: true, display_name: true, avatar_url: true, is_verified: true } },
    },
    orderBy: { id: 'asc' },
    take: limit,
    skip: offset,
  });
  return paginated(res, rows.map((gm) => ({
    ...gm,
    username: gm.user.username,
    display_name: gm.user.display_name,
    avatar_url: gm.user.avatar_url,
    is_verified: gm.user.is_verified,
  })), total, page, limit);
}));

// POST /groups/:id/members/:uid/role — group admin only.
router.post('/:id/members/:uid/role', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  const uid = parseId(req.params.uid);
  const role = req.body && req.body.role;
  if (!uid) return fail(res, 400, 'validation_error', 'Invalid user id');
  if (!GROUP_ROLES.includes(role)) return fail(res, 400, 'validation_error', 'role must be member, moderator or admin');
  if (!(await isGroupAdmin(db, group, req.user.id))) return fail(res, 403, 'forbidden', 'Only a group admin can change roles');
  if (uid === group.owner_id) return fail(res, 400, 'validation_error', 'Cannot change the owner role');
  const m = await membershipOf(db, group.id, uid);
  if (!m || m.status !== 'active') return fail(res, 404, 'not_found', 'Member not found');
  await db.groupMember.update({
    where: { group_id_user_id: { group_id: group.id, user_id: uid } },
    data: { role },
  });
  return res.json({ groupId: group.id, userId: uid, role });
}));

// POST /groups/:id/members/:uid/approve — group admin only.
router.post('/:id/members/:uid/approve', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  const uid = parseId(req.params.uid);
  if (!uid) return fail(res, 400, 'validation_error', 'Invalid user id');
  if (!(await isGroupAdmin(db, group, req.user.id))) return fail(res, 403, 'forbidden', 'Only a group admin can approve requests');
  const m = await membershipOf(db, group.id, uid);
  if (!m || m.status !== 'pending') return fail(res, 404, 'not_found', 'No pending request for this user');
  await db.groupMember.update({
    where: { group_id_user_id: { group_id: group.id, user_id: uid } },
    data: { status: 'active' },
  });
  await createNotification({ recipientId: uid, actorId: req.user.id, type: 'group_approved', entityType: 'group', entityId: group.id, body: `approved your request to join ${group.name}` });
  return res.json({ groupId: group.id, userId: uid, status: 'active' });
}));

// POST /groups/:id/members/:uid/remove — group admin only.
router.post('/:id/members/:uid/remove', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  const uid = parseId(req.params.uid);
  if (!uid) return fail(res, 400, 'validation_error', 'Invalid user id');
  if (!(await isGroupAdmin(db, group, req.user.id))) return fail(res, 403, 'forbidden', 'Only a group admin can remove members');
  if (uid === group.owner_id) return fail(res, 400, 'validation_error', 'Cannot remove the group owner');
  const m = await membershipOf(db, group.id, uid);
  if (!m) return fail(res, 404, 'not_found', 'Member not found');
  await db.groupMember.delete({
    where: { group_id_user_id: { group_id: group.id, user_id: uid } },
  });
  return res.json({ removed: true, groupId: group.id, userId: uid });
}));

// POST /groups/:id/members/:uid/ban — group admin only.
router.post('/:id/members/:uid/ban', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  const uid = parseId(req.params.uid);
  if (!uid) return fail(res, 400, 'validation_error', 'Invalid user id');
  if (!(await isGroupAdmin(db, group, req.user.id))) return fail(res, 403, 'forbidden', 'Only a group admin can ban members');
  if (uid === group.owner_id) return fail(res, 400, 'validation_error', 'Cannot ban the group owner');
  const m = await membershipOf(db, group.id, uid);
  if (!m) return fail(res, 404, 'not_found', 'Member not found');
  await db.groupMember.update({
    where: { group_id_user_id: { group_id: group.id, user_id: uid } },
    data: { status: 'banned' },
  });
  return res.json({ banned: true, groupId: group.id, userId: uid });
}));

// ---- group posts ----
// Group posts are real Post rows (group_id set), so the feed renders with
// the same PostCard as the main timeline: reactions (incl. emoji),
// comments, share/repost, saves and view counts all work through the
// normal /api/posts endpoints. Pinned posts sort first.
router.get('/:id/posts', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  if (!(await canSeeGroupContent(db, group, req.user.id))) return fail(res, 403, 'forbidden', 'Group posts require membership');
  const { page, limit, offset } = pagination(req);
  const where = { group_id: group.id, OR: [{ moderation_hidden: false }, { user_id: req.user.id }] };
  const total = await db.post.count({ where });
  const rows = await db.post.findMany({
    where,
    orderBy: [{ is_pinned: 'desc' }, { created_at: 'desc' }, { id: 'desc' }],
    take: limit,
    skip: offset,
  });
  const items = [];
  items.push(...await serializePosts((await getPosts(rows.map((p) => p.id))).filter(Boolean), req.user.id));
  return paginated(res, items, total, page, limit);
}));

// Create a group post — accepts multipart media (like the main composer)
// or a plain JSON { caption } (the old clients and the tests use JSON).
router.post('/:id/posts', upload.array('media', 10), enforceKindLimits, checkImageMagic, persistUploads, asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  if (!(await isActiveMember(db, group.id, req.user.id)) && group.owner_id !== req.user.id) {
    return fail(res, 403, 'forbidden', 'Only group members can post');
  }
  const caption = typeof req.body.caption === 'string' ? req.body.caption.trim() : '';
  const mediaUrl = typeof req.body.media_url === 'string' ? req.body.media_url : null;
  const files = req.files || [];
  if (!caption && !files.length && !mediaUrl) return fail(res, 400, 'validation_error', 'caption or media is required');
  if (caption.length > 5000) return fail(res, 400, 'validation_error', 'caption is too long (max 5000 chars)');
  const postId = await createPostRecord({
    userId: req.user.id,
    username: req.user.username,
    caption,
    visibility: 'public',
    location: typeof req.body.location === 'string' ? req.body.location : undefined,
    group_id: group.id,
    files,
  });
  // Legacy single media_url (old clients): attach it as a Media row.
  if (mediaUrl && !files.length) {
    await db.media.create({ data: { post_id: postId, user_id: req.user.id, kind: 'image', url: mediaUrl } });
    await db.post.update({ where: { id: postId }, data: { media_type: 'image' } });
  }
  return res.status(201).json(await serializePost(await getPost(postId), req.user.id));
}));

// POST /groups/:id/posts/:postId/pin — admin/moderator pins or unpins a
// post to the top of the group feed (Facebook-style). { pinned } optional:
// omitted toggles the current state.
router.post('/:id/posts/:postId/pin', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  if (!(await isGroupMod(db, group, req.user.id))) return fail(res, 403, 'forbidden', 'Only a group admin or moderator can pin posts');
  const postId = parseId(req.params.postId);
  const post = postId ? await db.post.findFirst({ where: { id: postId, group_id: group.id } }) : null;
  if (!post) return fail(res, 404, 'not_found', 'Post not found in this group');
  const pinned = req.body && req.body.pinned !== undefined ? !!req.body.pinned : !post.is_pinned;
  await db.post.update({ where: { id: post.id }, data: { is_pinned: pinned } });
  return res.json(await serializePost(await getPost(post.id), req.user.id));
}));

// DELETE /groups/:id/posts/:postId — admin/moderator removes any post in
// the group. The author can also delete via DELETE /api/posts/:id.
router.delete('/:id/posts/:postId', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  if (!(await isGroupMod(db, group, req.user.id))) return fail(res, 403, 'forbidden', 'Only a group admin or moderator can remove posts');
  const postId = parseId(req.params.postId);
  const post = postId ? await db.post.findFirst({ where: { id: postId, group_id: group.id } }) : null;
  if (!post) return fail(res, 404, 'not_found', 'Post not found in this group');
  await db.post.delete({ where: { id: post.id } });
  return res.json({ deleted: true, id: post.id });
}));

// Announcements: POST creates an announcement post (admin only); GET lists them.
router.post('/:id/announcements', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  if (!(await isGroupAdmin(db, group, req.user.id))) return fail(res, 403, 'forbidden', 'Only a group admin can post announcements');
  const caption = typeof req.body.caption === 'string' ? req.body.caption.trim() : '';
  if (!caption) return fail(res, 400, 'validation_error', 'caption is required');
  const postId = await createPostRecord({
    userId: req.user.id,
    username: req.user.username,
    caption,
    visibility: 'public',
    group_id: group.id,
    is_announcement: true,
    files: [],
  });
  const members = await db.groupMember.findMany({
    where: { group_id: group.id, status: 'active', user_id: { not: req.user.id } },
    select: { user_id: true },
  });
  for (const m of members) {
    await createNotification({ recipientId: m.user_id, actorId: req.user.id, type: 'group_announcement', entityType: 'group', entityId: group.id, body: `posted an announcement in ${group.name}` });
  }
  return res.status(201).json(await serializePost(await getPost(postId), req.user.id));
}));

router.get('/:id/announcements', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  if (!(await canSeeGroupContent(db, group, req.user.id))) return fail(res, 403, 'forbidden', 'Announcements require membership');
  const { page, limit, offset } = pagination(req);
  const where = { group_id: group.id, is_announcement: true };
  const total = await db.post.count({ where });
  const rows = await db.post.findMany({
    where,
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    take: limit,
    skip: offset,
  });
  const items = [];
  items.push(...await serializePosts((await getPosts(rows.map((p) => p.id))).filter(Boolean), req.user.id));
  return paginated(res, items, total, page, limit);
}));

// ---- events ----
router.get('/:id/events', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  if (!(await canSeeGroupContent(db, group, req.user.id))) return fail(res, 403, 'forbidden', 'Events require membership');
  const { page, limit, offset } = pagination(req);
  const total = await db.groupEvent.count({ where: { group_id: group.id } });
  const rows = await db.groupEvent.findMany({
    where: { group_id: group.id },
    orderBy: { starts_at: 'asc' },
    take: limit,
    skip: offset,
  });
  const items = [];
  for (const e of rows) {
    items.push({ ...e, creator: await authorSummary(db, e.creator_id) });
  }
  return paginated(res, items, total, page, limit);
}));

router.post('/:id/events', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  if (!(await isActiveMember(db, group.id, req.user.id)) && group.owner_id !== req.user.id) {
    return fail(res, 403, 'forbidden', 'Only group members can create events');
  }
  const title = typeof req.body.title === 'string' ? req.body.title.trim() : '';
  const startsAt = typeof req.body.starts_at === 'string' ? req.body.starts_at : null;
  if (!title) return fail(res, 400, 'validation_error', 'title is required');
  if (!startsAt || Number.isNaN(Date.parse(startsAt))) return fail(res, 400, 'validation_error', 'starts_at must be a valid ISO date');
  const event = await db.groupEvent.create({
    data: {
      group_id: group.id,
      creator_id: req.user.id,
      title,
      description: typeof req.body.description === 'string' ? req.body.description : null,
      starts_at: new Date(startsAt),
      location: typeof req.body.location === 'string' ? req.body.location : null,
    },
  });
  return res.status(201).json(event);
}));

router.patch('/:id/events/:eventId', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  const eventId = parseId(req.params.eventId);
  const event = eventId
    ? await db.groupEvent.findFirst({ where: { id: eventId, group_id: group.id } })
    : null;
  if (!event) return fail(res, 404, 'not_found', 'Event not found');
  if (event.creator_id !== req.user.id && !(await isGroupAdmin(db, group, req.user.id))) {
    return fail(res, 403, 'forbidden', 'Only the creator or a group admin can edit the event');
  }
  const updates = {};
  if (typeof req.body.title === 'string' && req.body.title.trim()) updates.title = req.body.title.trim();
  if (typeof req.body.description === 'string') updates.description = req.body.description;
  if (typeof req.body.starts_at === 'string' && !Number.isNaN(Date.parse(req.body.starts_at))) updates.starts_at = new Date(req.body.starts_at);
  if (typeof req.body.location === 'string') updates.location = req.body.location;
  if (!Object.keys(updates).length) return fail(res, 400, 'validation_error', 'Nothing to update');
  const updated = await db.groupEvent.update({ where: { id: eventId }, data: updates });
  return res.json(updated);
}));

router.delete('/:id/events/:eventId', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  const eventId = parseId(req.params.eventId);
  const event = eventId
    ? await db.groupEvent.findFirst({ where: { id: eventId, group_id: group.id } })
    : null;
  if (!event) return fail(res, 404, 'not_found', 'Event not found');
  if (event.creator_id !== req.user.id && !(await isGroupAdmin(db, group, req.user.id))) {
    return fail(res, 403, 'forbidden', 'Only the creator or a group admin can delete the event');
  }
  await db.groupEvent.delete({ where: { id: eventId } });
  return res.json({ deleted: true, id: eventId });
}));

// ---- rules ----
router.get('/:id/rules', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  if (!(await canSeeGroupContent(db, group, req.user.id))) return fail(res, 403, 'forbidden', 'Rules require membership');
  const { page, limit, offset } = pagination(req);
  const total = await db.groupRule.count({ where: { group_id: group.id } });
  const rows = await db.groupRule.findMany({
    where: { group_id: group.id },
    orderBy: { id: 'asc' },
    take: limit,
    skip: offset,
  });
  return paginated(res, rows, total, page, limit);
}));

router.post('/:id/rules', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  if (!(await isGroupAdmin(db, group, req.user.id))) return fail(res, 403, 'forbidden', 'Only a group admin can add rules');
  const title = typeof req.body.title === 'string' ? req.body.title.trim() : '';
  if (!title) return fail(res, 400, 'validation_error', 'title is required');
  const rule = await db.groupRule.create({
    data: {
      group_id: group.id,
      title,
      body: typeof req.body.body === 'string' ? req.body.body : null,
    },
  });
  return res.status(201).json(rule);
}));

router.patch('/:id/rules/:ruleId', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  if (!(await isGroupAdmin(db, group, req.user.id))) return fail(res, 403, 'forbidden', 'Only a group admin can edit rules');
  const ruleId = parseId(req.params.ruleId);
  const rule = ruleId
    ? await db.groupRule.findFirst({ where: { id: ruleId, group_id: group.id } })
    : null;
  if (!rule) return fail(res, 404, 'not_found', 'Rule not found');
  const updates = {};
  if (typeof req.body.title === 'string' && req.body.title.trim()) updates.title = req.body.title.trim();
  if (typeof req.body.body === 'string') updates.body = req.body.body;
  if (!Object.keys(updates).length) return fail(res, 400, 'validation_error', 'Nothing to update');
  const updated = await db.groupRule.update({ where: { id: ruleId }, data: updates });
  return res.json(updated);
}));

router.delete('/:id/rules/:ruleId', asyncHandler(async (req, res) => {
  const db = getDb();
  const group = await requireGroup(req, res, db);
  if (!group) return;
  if (!(await isGroupAdmin(db, group, req.user.id))) return fail(res, 403, 'forbidden', 'Only a group admin can delete rules');
  const ruleId = parseId(req.params.ruleId);
  const rule = ruleId
    ? await db.groupRule.findFirst({ where: { id: ruleId, group_id: group.id } })
    : null;
  if (!rule) return fail(res, 404, 'not_found', 'Rule not found');
  await db.groupRule.delete({ where: { id: ruleId } });
  return res.json({ deleted: true, id: ruleId });
}));

module.exports = router;
module.exports.router = router;
