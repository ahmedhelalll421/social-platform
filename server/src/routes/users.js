const express = require('express');
const prisma = require('../db/prisma');
const { z, validateBody, validateQuery, paginationSchema } = require('../middleware/validate');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const { upload, checkImageMagic, enforceKindLimits, persistUploads, publicUrlFor } = require('../middleware/upload');
const { writeAudit } = require('../middleware/audit');
const { publicUser, authorSummary, userCounts, isBlockedBetween, follows, profilePostsWhere, isSubscriber } = require('../utils/users');
const { notify } = require('../utils/notify');
const { getSocketIo } = require('../services/notifications');

/** Live follow state for both sides (reel follow button, profiles). */
function emitFollow(followerId, followingId, status) {
  try {
    const io = getSocketIo();
    if (io) io.to(`user:${followerId}`).to(`user:${followingId}`)
      .emit('user:follow', { followerId, followingId, status });
  } catch { /* best-effort */ }
}
const { parsePagination, pageResponse } = require('../utils/pagination');
const { badRequest, notFound, forbidden, conflict } = require('../middleware/errorHandler');

const router = express.Router();

// Profile websites are rendered as links. Only http(s) may ever be stored;
// javascript:/data:/vbscript: URLs are stored-XSS vectors.
const websiteSchema = z
  .string()
  .max(200)
  .nullable()
  .optional()
  .refine((value) => {
    if (value === null || value === undefined || value === '') return true;
    try {
      const url = new URL(value);
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch (_) {
      return false;
    }
  }, 'Website must be a valid http:// or https:// URL');

async function getUserById(id) {
  return prisma.user.findUnique({ where: { id } });
}

async function requireVisibleTarget(req, target) {
  if (!target || target.deleted_at) throw notFound('User not found');
  if (await isBlockedBetween(req.userId, target.id)) throw notFound('User not found');
}

/** Serialize a post row for list endpoints (saved/liked). */
async function postSummary(row, viewerId, depth = 0) {
  const [media, likes, comments, reactions, shares, saves] = await Promise.all([
    prisma.media.findMany({
      where: { post_id: row.id },
      select: { id: true, kind: true, url: true, mime: true, thumbnail_url: true },
    }),
    prisma.like.count({ where: { post_id: row.id } }),
    prisma.comment.count({ where: { post_id: row.id } }),
    prisma.reaction.groupBy({
      by: ['type'],
      where: { post_id: row.id },
      _count: { _all: true },
    }),
    prisma.share.count({ where: { post_id: row.id } }),
    prisma.savedPost.count({ where: { post_id: row.id } }),
  ]);
  const author = await getUserById(row.user_id);
  const group = row.group_id
    ? await prisma.group.findUnique({ where: { id: row.group_id }, select: { id: true, name: true } })
    : null;
  let liked = false;
  let saved = false;
  let myReaction = null;
  let myRepost = false;
  let following = false;
  if (viewerId) {
    const [l, s, r, mine, f] = await Promise.all([
      prisma.like.findUnique({ where: { user_id_post_id: { user_id: viewerId, post_id: row.id } }, select: { id: true } }),
      prisma.savedPost.findUnique({ where: { user_id_post_id: { user_id: viewerId, post_id: row.id } }, select: { id: true } }),
      prisma.reaction.findFirst({ where: { user_id: viewerId, post_id: row.id }, select: { type: true } }),
      prisma.post.findFirst({ where: { user_id: viewerId, repost_of_id: row.id }, select: { id: true } }),
      viewerId !== row.user_id
        ? prisma.follow.findUnique({ where: { follower_id_following_id: { follower_id: viewerId, following_id: row.user_id } }, select: { id: true } })
        : Promise.resolve(null),
    ]);
    liked = !!l;
    saved = !!s;
    myReaction = r ? r.type : null;
    myRepost = !!mine;
    following = !!f;
  }
  // Repost: nest the original post (one level — reposts always target the
  // original, never another repost).
  let reposted = null;
  if (row.repost_of_id && depth === 0) {
    const orig = await prisma.post.findUnique({ where: { id: row.repost_of_id } });
    if (orig) reposted = await postSummary(orig, viewerId, 1);
  }
  return {
    ...row,
    // Legacy shape: the old SQLite rows carried is_draft as 0/1 here
    // (posts.js serializePost coerces it to boolean; this helper does not).
    is_draft: row.is_draft ? 1 : 0,
    media,
    like_count: likes,
    comment_count: comments,
    share_count: shares,
    save_count: saves,
    author: authorSummary(author),
    group,
    reactions: reactions.reduce((acc, r) => ({ ...acc, [r.type]: r._count._all }), {}),
    reaction_count: reactions.reduce((n, r) => n + r._count._all, 0),
    my_reaction: myReaction,
    is_following: following,
    liked,
    is_liked: liked,
    saved,
    is_saved: saved,
    reposted,
    my_repost: myRepost,
  };
}

// ---------------------------------------------------------------- me
router.get('/me', requireAuth, async (req, res) => {
  const settings = await prisma.userSetting.findUnique({ where: { user_id: req.userId } });
  res.json({ ...publicUser(req.user), email: req.user.email, counts: await userCounts(req.userId), settings: settings || null });
});

router.patch(
  '/me',
  requireAuth,
  validateBody(
    z.object({
      username: z
        .string()
        .min(3)
        .max(30)
        .regex(/^[a-zA-Z0-9_]+$/, 'Username may only contain letters, numbers and _')
        .optional(),
      display_name: z.string().max(80).optional(),
      bio: z.string().max(500).nullable().optional(),
      website: websiteSchema,
      location: z.string().max(120).nullable().optional(),
      work: z.string().max(120).nullable().optional(),
      education: z.string().max(120).nullable().optional(),
      hometown: z.string().max(120).nullable().optional(),
      relationship: z.enum(['single', 'in_relationship', 'engaged', 'married', 'complicated', 'prefer_not_to_say']).nullable().optional(),
      is_private: z.boolean().optional(),
    })
  ),
  async (req, res, next) => {
    try {
      if (req.body.username !== undefined && req.body.username !== req.user.username) {
        const taken = await prisma.user.findUnique({
          where: { username: req.body.username },
          select: { id: true },
        });
        if (taken) throw conflict('Username is already taken', 'USERNAME_TAKEN');
      }
      const fields = ['username', 'display_name', 'bio', 'website', 'location', 'work', 'education', 'hometown', 'relationship', 'is_private'];
      const data = {};
      for (const f of fields) {
        if (req.body[f] !== undefined) data[f] = req.body[f];
      }
      if (!Object.keys(data).length) throw badRequest('Nothing to update');
      await prisma.user.update({ where: { id: req.userId }, data });
      res.json(publicUser(await getUserById(req.userId)));
    } catch (err) {
      next(err);
    }
  }
);

// ---------------------------------------------------------------- settings
// Legacy wire format: the notify_* flags are 0/1 (SQLite integers) — the
// tests pin notify_like to the number 1, and /notifications/preferences
// must match this endpoint exactly. Keep the mapping in both places.
const NOTIFY_FLAGS = ['notify_follow', 'notify_like', 'notify_comment', 'notify_mention', 'notify_message', 'notify_group'];
function settingsJson(row) {
  const { user_id, created_at, updated_at, ...settings } = row;
  for (const f of NOTIFY_FLAGS) {
    if (typeof settings[f] === 'boolean') settings[f] = settings[f] ? 1 : 0;
  }
  return settings;
}

router.get('/me/settings', requireAuth, async (req, res) => {
  const row = await prisma.userSetting.findUnique({ where: { user_id: req.userId } });
  if (!row) return res.json({});
  res.json(settingsJson(row));
});

router.patch(
  '/me/settings',
  requireAuth,
  validateBody(
    z.object({
      allow_messages_from: z.enum(['everyone', 'followers', 'none']).optional(),
      comment_privacy: z.enum(['everyone', 'followers', 'none']).optional(),
      mention_privacy: z.enum(['everyone', 'followers', 'none']).optional(),
      tag_privacy: z.enum(['everyone', 'followers', 'none']).optional(),
      story_privacy: z.enum(['everyone', 'followers', 'close_friends', 'none']).optional(),
      notify_follow: z.boolean().optional(),
      notify_like: z.boolean().optional(),
      notify_comment: z.boolean().optional(),
      notify_mention: z.boolean().optional(),
      notify_message: z.boolean().optional(),
      notify_group: z.boolean().optional(),
      show_online_status: z.boolean().optional(),
      personalized_ads: z.boolean().optional(),
      login_approval_enabled: z.boolean().optional(),
    })
  ),
  async (req, res, next) => {
    try {
      if (!Object.keys(req.body).length) throw badRequest('Nothing to update');
      // Login approvals are mandatory for admin/super_admin accounts.
      if (req.body.login_approval_enabled === false
        && (req.user.role === 'admin' || req.user.role === 'super_admin')) {
        throw forbidden('Login approvals cannot be turned off for admin accounts', 'LOGIN_APPROVAL_REQUIRED');
      }
      const row = await prisma.userSetting.upsert({
        where: { user_id: req.userId },
        update: { ...req.body },
        create: { user_id: req.userId, ...req.body },
      });
      res.json(settingsJson(row));
    } catch (err) {
      next(err);
    }
  }
);

// ---------------------------------------------------------------- avatar / cover
function imageUpload(field) {
  return [
    upload.single(field),
    enforceKindLimits,
    checkImageMagic,
    persistUploads,
    async (req, res, next) => {
      try {
        if (!req.file) throw badRequest('No image uploaded');
        const url = publicUrlFor(req.file);
        const col = field === 'avatar' ? 'avatar_url' : 'cover_url';
        await prisma.user.update({ where: { id: req.userId }, data: { [col]: url } });
        res.json({ [col]: url });
      } catch (err) {
        next(err);
      }
    },
  ];
}
router.post('/me/avatar', requireAuth, ...imageUpload('avatar'));
router.post('/me/cover', requireAuth, ...imageUpload('cover'));

// ---------------------------------------------------------------- saved / liked (must precede /:username)
router.get('/me/saved', requireAuth, async (req, res, next) => {
  try {
    const pg = parsePagination(req.query);
    const where = { user_id: req.userId };
    const [total, rows] = await Promise.all([
      prisma.savedPost.count({ where }),
      prisma.savedPost.findMany({
        where,
        include: { post: true },
        orderBy: { created_at: 'desc' },
        take: pg.limit,
        skip: pg.offset,
      }),
    ]);
    const items = await Promise.all(rows.map((sp) => postSummary(sp.post, req.userId)));
    res.json(pageResponse(items, total, pg));
  } catch (err) {
    next(err);
  }
});

router.get('/me/liked', requireAuth, async (req, res, next) => {
  try {
    const pg = parsePagination(req.query);
    const where = { user_id: req.userId, post_id: { not: null } };
    const [total, rows] = await Promise.all([
      prisma.like.count({ where }),
      prisma.like.findMany({
        where,
        include: { post: true },
        orderBy: { created_at: 'desc' },
        take: pg.limit,
        skip: pg.offset,
      }),
    ]);
    const items = await Promise.all(rows.map((l) => postSummary(l.post, req.userId)));
    res.json(pageResponse(items, total, pg));
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- data export
router.get('/me/export', requireAuth, async (req, res, next) => {
  try {
    const user = { ...req.user };
    delete user.password_hash;
    delete user.totp_secret;
    const [settings, posts, comments, likes, following, followers, saved, notifications, sessions] =
      await Promise.all([
        prisma.userSetting.findUnique({ where: { user_id: req.userId } }),
        prisma.post.findMany({ where: { user_id: req.userId } }),
        prisma.comment.findMany({ where: { user_id: req.userId } }),
        prisma.like.findMany({ where: { user_id: req.userId } }),
        prisma.follow.findMany({ where: { follower_id: req.userId } }),
        prisma.follow.findMany({ where: { following_id: req.userId } }),
        prisma.savedPost.findMany({ where: { user_id: req.userId } }),
        prisma.notification.findMany({ where: { user_id: req.userId } }),
        prisma.session.findMany({
          where: { user_id: req.userId },
          select: { id: true, device_info: true, ip: true, created_at: true, expires_at: true, revoked: true },
        }),
      ]);
    res.json({
      exported_at: new Date().toISOString(),
      user,
      settings,
      posts,
      comments,
      likes,
      following,
      followers,
      saved_posts: saved,
      notifications,
      sessions,
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- follow requests (me)
router.get('/me/follow-requests', requireAuth, async (req, res, next) => {
  try {
    const pg = parsePagination(req.query);
    const where = { target_id: req.userId, status: 'pending' };
    const [total, rows] = await Promise.all([
      prisma.followRequest.count({ where }),
      prisma.followRequest.findMany({
        where,
        include: {
          requester: { select: { username: true, display_name: true, avatar_url: true } },
        },
        orderBy: { created_at: 'desc' },
        take: pg.limit,
        skip: pg.offset,
      }),
    ]);
    const items = rows.map((fr) => {
      const { requester, ...rest } = fr;
      return { ...rest, username: requester.username, display_name: requester.display_name, avatar_url: requester.avatar_url };
    });
    res.json(pageResponse(items, total, pg));
  } catch (err) {
    next(err);
  }
});

router.post('/me/follow-requests/:id/accept', requireAuth, async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const fr = await prisma.followRequest.findFirst({
      where: { id, target_id: req.userId, status: 'pending' },
    });
    if (!fr) throw notFound('Follow request not found');
    await prisma.$transaction([
      prisma.followRequest.update({ where: { id }, data: { status: 'accepted' } }),
      prisma.follow.upsert({
        where: { follower_id_following_id: { follower_id: fr.requester_id, following_id: req.userId } },
        update: {},
        create: { follower_id: fr.requester_id, following_id: req.userId },
      }),
    ]);
    await notify({ userId: fr.requester_id, actorId: req.userId, type: 'follow_accepted', entityType: 'user', entityId: req.userId });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post('/me/follow-requests/:id/reject', requireAuth, async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const fr = await prisma.followRequest.findFirst({
      where: { id, target_id: req.userId, status: 'pending' },
    });
    if (!fr) throw notFound('Follow request not found');
    await prisma.followRequest.update({ where: { id }, data: { status: 'rejected' } });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- username availability (must precede /:username)
router.get('/check-username', requireAuth, async (req, res, next) => {
  try {
    const username = typeof req.query.username === 'string' ? req.query.username.trim() : '';
    if (!/^[a-zA-Z0-9_]{3,30}$/.test(username)) {
      return res.json({ available: false, reason: 'Username must be 3–30 letters, numbers or _' });
    }
    if (username === req.user.username) return res.json({ available: true, current: true });
    const taken = await prisma.user.findUnique({ where: { username }, select: { id: true } });
    res.json({ available: !taken });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- search (must precede /:username)
router.get('/search', optionalAuth, validateQuery(paginationSchema.extend({ q: z.string().min(1).max(100) })), async (req, res, next) => {
  try {
    const pg = parsePagination(req.query);
    const q = req.query.q;
    const where = {
      OR: [
        { username: { contains: q, mode: 'insensitive' } },
        { display_name: { contains: q, mode: 'insensitive' } },
      ],
      deleted_at: null,
      is_active: true,
    };
    const [total, rows] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        orderBy: { username: 'asc' },
        take: pg.limit,
        skip: pg.offset,
      }),
    ]);
    const visible = [];
    for (const u of rows) {
      if (req.userId && (await isBlockedBetween(req.userId, u.id))) continue;
      visible.push({ ...publicUser(u), counts: await userCounts(u.id) });
    }
    res.json(pageResponse(visible, total, pg));
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- public profile
const { getUserHighlights } = require('./stories');

router.get('/:username/highlights', requireAuth, getUserHighlights);

router.get('/:username', optionalAuth, async (req, res, next) => {
  try {
    const target = await prisma.user.findUnique({ where: { username: req.params.username } });
    const viewerIsAdmin = req.user && ['moderator', 'admin', 'super_admin'].includes(req.user.role);
    if (!target || target.deleted_at || (!target.is_active && !viewerIsAdmin && req.userId !== target.id)) throw notFound('User not found');
    const viewerId = req.userId || null;
    if (viewerId && (await isBlockedBetween(viewerId, target.id))) throw notFound('User not found');
    const isFollowing = viewerId && viewerId !== target.id ? await follows(viewerId, target.id) : false;
    const pendingRequest = viewerId
      ? !!(await prisma.followRequest.findFirst({
          where: { requester_id: viewerId, target_id: target.id, status: 'pending' },
          select: { id: true },
        }))
      : false;
    const canSeePosts = !target.is_private || isFollowing || viewerId === target.id || (req.user && req.user.role === 'super_admin');
    // Active-story state for the Instagram-style profile ring. Respects
    // the same audience rules as the story feed: private accounts and
    // close-friends-only stories are visible to followers (and self).
    let activeStory = { has_active: false, has_unseen: false, count: 0, latest_id: null };
    if (viewerId && canSeePosts) {
      const rows = await prisma.story.findMany({
        where: { user_id: target.id, expires_at: { gte: new Date() } },
        orderBy: { created_at: 'asc' },
        select: { id: true, close_friends_only: true },
      });
      const visibleRows = rows.filter(
        (r) => viewerId === target.id || !r.close_friends_only || isFollowing
      );
      if (visibleRows.length) {
        const viewed = viewerId === target.id
          ? visibleRows.length
          : await prisma.storyView.count({
              where: { viewer_id: viewerId, story_id: { in: visibleRows.map((r) => r.id) } },
            });
        activeStory = {
          has_active: true,
          has_unseen: viewerId !== target.id && viewed < visibleRows.length,
          count: visibleRows.length,
          latest_id: visibleRows[visibleRows.length - 1].id,
        };
      }
    }
    res.json({
      ...publicUser(target),
      counts: await userCounts(target.id, req.user || null, target, isFollowing),
      is_following: isFollowing,
      follow_request_pending: pendingRequest,
      is_private: !!target.is_private,
      posts_visible: canSeePosts,
      active_story: activeStory,
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- user posts
router.get('/:id/posts', optionalAuth, validateQuery(paginationSchema), async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) throw badRequest('Invalid user id');
    const target = await getUserById(id);
    const viewerIsAdmin = req.user && ['moderator', 'admin', 'super_admin'].includes(req.user.role);
    // Suspended users' content stays visible to admins (and self) only.
    if (!target || target.deleted_at || (!target.is_active && !viewerIsAdmin && req.userId !== target.id)) throw notFound('User not found');
    const viewerId = req.userId || null;
    if (viewerId && (await isBlockedBetween(viewerId, target.id))) throw notFound('User not found');
    const isSelf = viewerId === target.id;
    const isSuperAdmin = !!(req.user && req.user.role === 'super_admin');
    const isFollowing = viewerId ? await follows(viewerId, target.id) : false;
    if (target.is_private && !isSelf && !isFollowing && !isSuperAdmin
      && !(viewerId && (await isSubscriber(viewerId, target.id)))) {
      return res.json({ items: [], page: 1, limit: req.query.limit, total: 0, hasMore: false, private: true });
    }
    const { page, limit, offset } = parsePagination(req.query);
    // Super admin sees all posts incl. group posts; shared-group members
    // see posts from shared groups; others only regular profile posts.
    const where = await profilePostsWhere(req.user || null, target, isFollowing);
    const [total, rows] = await Promise.all([
      prisma.post.count({ where }),
      prisma.post.findMany({
        where,
        orderBy: { created_at: 'desc' },
        take: limit,
        skip: offset,
      }),
    ]);
    const items = await Promise.all(rows.map((p) => postSummary(p, viewerId)));
    res.json(pageResponse(items, total, { page, limit }));
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- follow / unfollow
router.post('/:id/follow', requireAuth, async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) throw badRequest('Invalid user id');
    if (id === req.userId) throw badRequest('You cannot follow yourself');
    const target = await getUserById(id);
    await requireVisibleTarget(req, target);
    if (await follows(req.userId, id)) return res.json({ status: 'following' });

    if (target.is_private) {
      const existing = await prisma.followRequest.findUnique({
        where: { requester_id_target_id: { requester_id: req.userId, target_id: id } },
      });
      if (existing && existing.status === 'pending') return res.json({ status: 'requested' });
      await prisma.followRequest.upsert({
        where: { requester_id_target_id: { requester_id: req.userId, target_id: id } },
        update: { status: 'pending' },
        create: { requester_id: req.userId, target_id: id, status: 'pending' },
      });
      await notify({ userId: id, actorId: req.userId, type: 'follow_request', entityType: 'user', entityId: req.userId, body: 'requested to follow you' });
      emitFollow(req.userId, id, 'requested');
      return res.json({ status: 'requested' });
    }
    await prisma.follow.upsert({
      where: { follower_id_following_id: { follower_id: req.userId, following_id: id } },
      update: {},
      create: { follower_id: req.userId, following_id: id },
    });
    await notify({ userId: id, actorId: req.userId, type: 'follow', entityType: 'user', entityId: req.userId, body: 'started following you' });
    writeAudit(req.userId, 'users.follow', { targetId: id }, req.ip);
    emitFollow(req.userId, id, 'following');
    require('../services/developerApi').emitWebhookEvent('follow.created', [req.userId, id], { follower_id: req.userId, following_id: id });
    res.json({ status: 'following' });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id/follow', requireAuth, async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) throw badRequest('Invalid user id');
    await prisma.$transaction([
      prisma.follow.deleteMany({ where: { follower_id: req.userId, following_id: id } }),
      prisma.followRequest.deleteMany({ where: { requester_id: req.userId, target_id: id } }),
    ]);
    emitFollow(req.userId, id, 'not_following');
    res.json({ status: 'not_following' });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- followers / following
/** Viewer-relative follow state for a page of users (batched, no N+1):
 *  is_following = viewer follows them, follows_me = they follow viewer,
 *  follow_requested = viewer's pending request to a private account. */
async function followStates(viewerId, ids) {
  const empty = { following: new Set(), followers: new Set(), requested: new Set() };
  if (!viewerId || !ids.length) return empty;
  const [mine, theirs, pending] = await Promise.all([
    prisma.follow.findMany({
      where: { follower_id: viewerId, following_id: { in: ids } },
      select: { following_id: true },
    }),
    prisma.follow.findMany({
      where: { following_id: viewerId, follower_id: { in: ids } },
      select: { follower_id: true },
    }),
    prisma.followRequest.findMany({
      where: { requester_id: viewerId, target_id: { in: ids }, status: 'pending' },
      select: { target_id: true },
    }),
  ]);
  return {
    following: new Set(mine.map((r) => r.following_id)),
    followers: new Set(theirs.map((r) => r.follower_id)),
    requested: new Set(pending.map((r) => r.target_id)),
  };
}

function withFollowState(user, states) {
  return {
    ...publicUser(user),
    is_following: states.following.has(user.id),
    follows_me: states.followers.has(user.id),
    follow_requested: states.requested.has(user.id),
  };
}

router.get('/:id/followers', optionalAuth, async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const target = await getUserById(id);
    if (!target || target.deleted_at) throw notFound('User not found');
    const pg = parsePagination(req.query);
    const where = { following_id: id };
    const [total, rows] = await Promise.all([
      prisma.follow.count({ where }),
      prisma.follow.findMany({
        where,
        include: { follower: true },
        orderBy: { created_at: 'desc' },
        take: pg.limit,
        skip: pg.offset,
      }),
    ]);
    const states = await followStates(req.userId, rows.map((f) => f.follower.id));
    const items = rows.map((f) => withFollowState(f.follower, states));
    res.json(pageResponse(items, total, pg));
  } catch (err) {
    next(err);
  }
});

router.get('/:id/following', optionalAuth, async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const target = await getUserById(id);
    if (!target || target.deleted_at) throw notFound('User not found');
    const pg = parsePagination(req.query);
    const where = { follower_id: id };
    const [total, rows] = await Promise.all([
      prisma.follow.count({ where }),
      prisma.follow.findMany({
        where,
        include: { following: true },
        orderBy: { created_at: 'desc' },
        take: pg.limit,
        skip: pg.offset,
      }),
    ]);
    const states = await followStates(req.userId, rows.map((f) => f.following.id));
    const items = rows.map((f) => withFollowState(f.following, states));
    res.json(pageResponse(items, total, pg));
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- block / mute / restrict
function relationRoutes(kind, table, aCol, bCol) {
  const delegate = {
    blocks: () => prisma.block,
    mutes: () => prisma.mute,
    restrictions: () => prisma.restriction,
  }[table];
  const uniqueWhere = (me, id) => ({
    [`${aCol}_${bCol}`]: { [aCol]: me, [bCol]: id },
  });
  router.post(`/:id/${kind}`, requireAuth, async (req, res, next) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!Number.isInteger(id) || id === req.userId) throw badRequest(`Invalid user id`);
      const target = await getUserById(id);
      if (!target || target.deleted_at) throw notFound('User not found');
      await delegate().upsert({
        where: uniqueWhere(req.userId, id),
        update: {},
        create: { [aCol]: req.userId, [bCol]: id },
      });
      if (kind === 'block') {
        // Blocking also removes any follow in either direction.
        await prisma.follow.deleteMany({
          where: {
            OR: [
              { follower_id: req.userId, following_id: id },
              { follower_id: id, following_id: req.userId },
            ],
          },
        });
      }
      writeAudit(req.userId, `users.${kind}`, { targetId: id }, req.ip);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });
  router.delete(`/:id/${kind}`, requireAuth, async (req, res, next) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!Number.isInteger(id)) throw badRequest('Invalid user id');
      await delegate().deleteMany({ where: { [aCol]: req.userId, [bCol]: id } });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });
}
relationRoutes('block', 'blocks', 'blocker_id', 'blocked_id');
relationRoutes('mute', 'mutes', 'muter_id', 'muted_id');
relationRoutes('restrict', 'restrictions', 'restrictor_id', 'restricted_id');

// ---------------------------------------------------------------- report user
router.post(
  '/:id/report',
  requireAuth,
  validateBody(z.object({
    reason: z.string().min(1).max(1000).optional(),
    category: z.string().max(50).optional(),
    details: z.string().max(2000).optional(),
  })),
  async (req, res, next) => {
    try {
      const { createReport, ReportError } = require('../services/reports');
      const { report, duplicate } = await createReport({
        reporterId: req.userId, targetType: 'user',
        targetId: parseInt(req.params.id, 10),
        category: req.body.category, details: req.body.details, reason: req.body.reason,
      });
      res.status(duplicate ? 200 : 201).json({ id: report.id, status: 'open', duplicate: !!duplicate });
    } catch (err) {
      if (err && err.name === 'ReportError') return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      next(err);
    }
  }
);

module.exports = router;
