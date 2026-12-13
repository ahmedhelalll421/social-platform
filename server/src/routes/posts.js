const express = require('express');
const prisma = require('../db/prisma');
const { z, validateBody, validateQuery, paginationSchema } = require('../middleware/validate');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const { upload, checkImageMagic, enforceKindLimits, persistUploads, publicUrlFor, kindOf } = require('../middleware/upload');
const { writeAudit } = require('../middleware/audit');
const { authorSummary, isBlockedBetween, follows } = require('../utils/users');
const { notify } = require('../utils/notify');
const { getSocketIo } = require('../services/notifications');
const { parsePagination, pageResponse } = require('../utils/pagination');
const { badRequest, notFound, forbidden, conflict } = require('../middleware/errorHandler');
const soundsSvc = require('../services/sounds');
const { scoreFeedPost, diversify, aggregateVideoStats } = require('../services/recommender');
const { getViewerAffinity } = require('../services/interests');
const { getSiteSettings } = require('../services/siteSettings');

const router = express.Router();

const REACTION_TYPES = ['like', 'love', 'haha', 'wow', 'sad', 'angry'];

/**
 * A valid reaction type: one of the 6 named quick reactions, or any single
 * emoji (one grapheme cluster containing a pictographic character). Rejects
 * plain words, multi-emoji strings and empty values.
 */
function isReactionType(value) {
  if (typeof value !== 'string' || !value) return false;
  if (REACTION_TYPES.includes(value)) return true;
  let graphemes = [value];
  try {
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
      graphemes = [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(value)].map((s) => s.segment);
    } else {
      graphemes = [...value];
    }
  } catch (_) {
    graphemes = [...value];
  }
  return graphemes.length === 1 && /\p{Extended_Pictographic}/u.test(graphemes[0]);
}

/** Post row with live counts (like_count / comment_count / share_count). */
async function getPost(id) {
  const post = await prisma.post.findUnique({
    where: { id },
    include: { _count: { select: { likes: true, comments: true, shares: true } } },
  });
  if (!post) return null;
  const { _count, ...rest } = post;
  return {
    ...rest,
    like_count: _count.likes,
    comment_count: _count.comments,
    share_count: _count.shares,
  };
}

async function getMedia(postId) {
  return prisma.media.findMany({
    where: { post_id: postId },
    select: { id: true, kind: true, url: true, mime: true, size: true, width: true, height: true, duration: true, thumbnail_url: true },
  });
}

async function getReactions(postId) {
  const rows = await prisma.reaction.groupBy({
    by: ['type'],
    where: { post_id: postId },
    _count: { _all: true },
  });
  return rows.reduce((acc, r) => ({ ...acc, [r.type]: r._count._all }), {});
}

async function serializePost(row, viewerId, depth = 0) {
  if (!row) return null;
  const author = await prisma.user.findUnique({
    where: { id: row.user_id },
    select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
  });
  const [media, reactions, sound] = await Promise.all([
    getMedia(row.id), getReactions(row.id), soundsSvc.soundForPost(row),
  ]);
  const out = {
    ...row,
    edit_meta: soundsSvc.parseEditMeta(row),
    sound,
    is_draft: !!row.is_draft,
    author: authorSummary(author),
    media,
    reactions,
    reaction_count: Object.values(reactions).reduce((n, c) => n + c, 0),
    liked: false,
    is_liked: false,
    saved: false,
    is_saved: false,
    is_following: false,
    my_reaction: null,
    reposted: null,
    my_repost: false,
  };
  // Repost: nest the original post (one level — reposts always target the
  // original, never another repost) when the viewer may see it.
  if (row.repost_of_id && depth === 0) {
    const origRow = await getPost(row.repost_of_id);
    out.reposted = origRow && (await canView(origRow, viewerId)) ? await serializePost(origRow, viewerId, 1) : null;
  }
  if (viewerId) {
    const [liked, saved, r, mine, followingAuthor] = await Promise.all([
      prisma.like.findUnique({
        where: { user_id_post_id: { user_id: viewerId, post_id: row.id } },
        select: { id: true },
      }),
      prisma.savedPost.findUnique({
        where: { user_id_post_id: { user_id: viewerId, post_id: row.id } },
        select: { id: true },
      }),
      prisma.reaction.findFirst({
        where: { user_id: viewerId, post_id: row.id },
        select: { type: true },
      }),
      prisma.post.findFirst({
        where: { user_id: viewerId, repost_of_id: row.id },
        select: { id: true },
      }),
      viewerId === row.user_id ? Promise.resolve(false) : follows(viewerId, row.user_id),
    ]);
    out.liked = !!liked;
    out.is_liked = !!liked;
    out.saved = !!saved;
    out.is_saved = !!saved;
    out.is_following = !!followingAuthor;
    out.my_reaction = r ? r.type : null;
    out.my_repost = !!mine;
  }
  return out;
}

/** Batched getPost for a page of ids (1 query), order preserved. */
async function getPosts(ids) {
  if (!ids.length) return [];
  const rows = await prisma.post.findMany({
    where: { id: { in: ids } },
    include: { _count: { select: { likes: true, comments: true, shares: true } } },
  });
  const byId = new Map(rows.map((r) => {
    const { _count, ...rest } = r;
    return [r.id, { ...rest, like_count: _count.likes, comment_count: _count.comments, share_count: _count.shares }];
  }));
  return ids.map((id) => byId.get(id) || null);
}

/**
 * Batched serializePost for list endpoints (feed, groups, profile…).
 * serializePost costs ~9 queries PER post (author, media, reactions,
 * sound+creator+usage, viewer like/save/reaction/repost/follow) — a
 * 20-post feed page was ~180 queries. This does the same work in ~10
 * queries total regardless of page size. Output shape is identical.
 * Rows must already carry like_count/comment_count/share_count
 * (getPost/getPosts/feed include provide them).
 */
async function serializePosts(rows, viewerId) {
  const posts = rows.filter(Boolean);
  if (!posts.length) return [];
  const ids = posts.map((r) => r.id);
  const authorIds = [...new Set(posts.map((r) => r.user_id))];
  const repostIds = [...new Set(posts.map((r) => r.repost_of_id).filter(Boolean))];
  const [authors, media, reactionRows, sounds, liked, saved, myReactions, myReposts, following] =
    await Promise.all([
      prisma.user.findMany({
        where: { id: { in: authorIds } },
        select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
      }),
      prisma.media.findMany({
        where: { post_id: { in: ids } },
        select: { id: true, post_id: true, kind: true, url: true, mime: true, size: true, width: true, height: true, duration: true, thumbnail_url: true },
        orderBy: { id: 'asc' },
      }),
      prisma.reaction.groupBy({
        by: ['post_id', 'type'], where: { post_id: { in: ids } }, _count: { _all: true },
      }),
      soundsSvc.soundsForPosts(posts),
      viewerId
        ? prisma.like.findMany({ where: { user_id: viewerId, post_id: { in: ids } }, select: { post_id: true } })
        : Promise.resolve([]),
      viewerId
        ? prisma.savedPost.findMany({ where: { user_id: viewerId, post_id: { in: ids } }, select: { post_id: true } })
        : Promise.resolve([]),
      viewerId
        ? prisma.reaction.findMany({ where: { user_id: viewerId, post_id: { in: ids } }, select: { post_id: true, type: true } })
        : Promise.resolve([]),
      viewerId
        ? prisma.post.findMany({ where: { user_id: viewerId, repost_of_id: { in: ids } }, select: { repost_of_id: true } })
        : Promise.resolve([]),
      viewerId
        ? prisma.follow.findMany({ where: { follower_id: viewerId, following_id: { in: authorIds } }, select: { following_id: true } })
        : Promise.resolve([]),
    ]);
  const authorById = new Map(authors.map((a) => [a.id, a]));
  const mediaByPost = new Map();
  for (const m of media) {
    const { post_id, ...rest } = m;
    if (!mediaByPost.has(post_id)) mediaByPost.set(post_id, []);
    mediaByPost.get(post_id).push(rest);
  }
  const reactionsByPost = new Map();
  for (const r of reactionRows) {
    if (!reactionsByPost.has(r.post_id)) reactionsByPost.set(r.post_id, {});
    reactionsByPost.get(r.post_id)[r.type] = r._count._all;
  }
  const likedSet = new Set(liked.map((x) => x.post_id));
  const savedSet = new Set(saved.map((x) => x.post_id));
  const myReactionByPost = new Map(myReactions.map((x) => [x.post_id, x.type]));
  const myRepostSet = new Set(myReposts.map((x) => x.repost_of_id));
  const followingSet = new Set(following.map((x) => x.following_id));

  // Nested originals for reposts, themselves batch-serialized (1 level).
  let repostedById = new Map();
  if (repostIds.length) {
    const origRows = (await getPosts(repostIds)).filter(Boolean);
    const visible = [];
    for (const orig of origRows) {
      // canView is per-post (group/private rules); reposts are a small
      // subset of any page, so this stays bounded.
      if (await canView(orig, viewerId)) visible.push(orig);
    }
    const serialized = await serializePosts(visible, viewerId);
    repostedById = new Map(serialized.map((x) => [x.id, x]));
  }

  return posts.map((row) => ({
    ...row,
    edit_meta: soundsSvc.parseEditMeta(row),
    sound: sounds.get(row.id) || null,
    is_draft: !!row.is_draft,
    author: authorSummary(authorById.get(row.user_id) || null),
    media: mediaByPost.get(row.id) || [],
    reactions: reactionsByPost.get(row.id) || {},
    reaction_count: Object.values(reactionsByPost.get(row.id) || {}).reduce((n, c) => n + c, 0),
    liked: likedSet.has(row.id),
    is_liked: likedSet.has(row.id),
    saved: savedSet.has(row.id),
    is_saved: savedSet.has(row.id),
    is_following: viewerId && viewerId !== row.user_id ? followingSet.has(row.user_id) : false,
    my_reaction: myReactionByPost.get(row.id) || null,
    reposted: row.repost_of_id ? (repostedById.get(row.repost_of_id) || null) : null,
    my_repost: myRepostSet.has(row.id),
  }));
}

/** Visibility: can `viewerId` see this post? */
async function canView(post, viewerId) {
  if (!post) return false;
  if (post.is_draft) return viewerId === post.user_id;
  if (post.moderation_hidden && viewerId !== post.user_id) return false;
  if (viewerId === post.user_id) return true;
  // Subscriber-only posts: author (above) or an active paid subscription
  // (a cancelled one keeps access until it expires). Wins over group
  // privacy if a group post is ever switched to this visibility.
  if (post.visibility === 'subscribers') {
    if (!viewerId) return false;
    const sub = await prisma.creatorSubscription.findFirst({
      where: {
        subscriber_id: viewerId,
        creator_id: post.user_id,
        status: { in: ['active', 'cancelled'] },
        expires_at: { gt: new Date() },
      },
      select: { id: true },
    });
    return !!sub;
  }
  // Group posts are governed by the GROUP's privacy, not the post's own
  // visibility field (group posts are always stored visibility 'public'):
  // public groups are open to everyone, private/hidden groups to members.
  if (post.group_id) {
    const group = await prisma.group.findUnique({
      where: { id: post.group_id },
      select: { privacy: true, owner_id: true },
    });
    if (!group) return false;
    if (group.privacy === 'public') return true;
    if (!viewerId) return false;
    if (group.owner_id === viewerId) return true;
    const m = await prisma.groupMember.findUnique({
      where: { group_id_user_id: { group_id: post.group_id, user_id: viewerId } },
      select: { status: true },
    });
    return !!m && m.status === 'active';
  }
  if (post.visibility === 'private') return false;
  // Private accounts: followers only, whatever the post visibility.
  const author = await prisma.user.findUnique({
    where: { id: post.user_id },
    select: { is_private: true },
  });
  if (author && author.is_private) {
    if (!viewerId) return false;
    if (!(await follows(viewerId, post.user_id))) return false;
  }
  if (post.visibility === 'public') return true;
  if (!viewerId) return false;
  if (post.visibility === 'followers') return follows(viewerId, post.user_id);
  return false; // private
}

async function requirePostVisible(req, post) {
  if (!post) throw notFound('Post not found');
  if (req.userId && req.userId !== post.user_id && (await isBlockedBetween(req.userId, post.user_id))) {
    throw notFound('Post not found');
  }
  if (!(await canView(post, req.userId))) throw forbidden('You cannot view this post');
}

/** Prisma where-clause restricting a post list to what `viewerId` may see. */
function visibilityWhere(viewerId) {
  // Public posts count only when the author is not private, or the viewer
  // follows the (private) author — private accounts are followers-only.
  const publicClause = viewerId
    ? {
        visibility: 'public',
        author: {
          OR: [
            { is_private: false },
            { followers: { some: { follower_id: viewerId } } },
          ],
        },
      }
    : { visibility: 'public', author: { is_private: false } };
  const or = [publicClause];
  if (viewerId) {
    or.push({ user_id: viewerId });
    or.push({
      visibility: 'followers',
      author: { followers: { some: { follower_id: viewerId } } },
    });
    or.push({
      visibility: 'subscribers',
      author: {
        subscriptions_received: {
          some: {
            subscriber_id: viewerId,
            status: { in: ['active', 'cancelled'] },
            expires_at: { gt: new Date() },
          },
        },
      },
    });
  }
  const where = { is_draft: false, group_id: null, moderation_hidden: false, OR: or };
  if (viewerId) {
    // Either direction of a block hides the author's posts.
    where.author = {
      blocks_made: { none: { blocked_id: viewerId } },
      blocks_received: { none: { blocker_id: viewerId } },
    };
    where.hidden_by = { none: { user_id: viewerId } };
  }
  return where;
}

function extractHashtags(caption) {
  return [...new Set([...(caption || '').matchAll(/#(\w+)/g)].map((m) => m[1].toLowerCase()))];
}

function extractMentionUsernames(caption) {
  return [...new Set([...(caption || '').matchAll(/@([a-zA-Z0-9_]{3,30})/g)].map((m) => m[1]))];
}

// ---------------------------------------------------------------- create
/**
 * Shared post creation (feed posts AND group posts): creates the post row,
 * media rows (+ video transcode), hashtags and mentions. Group posts pass
 * group_id (and optionally is_announcement); feed posts leave them null.
 * Returns the created post id.
 */
async function createPostRecord({ userId, username, caption, visibility, location, is_draft, group_id, is_announcement, files, voiceover_file, sound_id, allow_comments, allow_duet, edit_meta }) {
  const kinds = (files || []).map((f) => kindOf(f.mimetype));
  let media_type = 'text';
  if (kinds.length) {
    const hasImage = kinds.includes('image');
    const hasVideo = kinds.includes('video');
    media_type = hasImage && hasVideo ? 'mixed' : hasVideo ? 'video' : hasImage ? 'image' : 'mixed';
    if (kinds.includes('audio') || kinds.includes('file')) media_type = 'mixed';
  }
  // Reused sound must exist (only user-uploaded original audio is in
  // the sounds table — no external catalog).
  let soundId = null;
  if (sound_id) {
    const sound = await prisma.sound.findUnique({ where: { id: sound_id }, select: { id: true } });
    if (!sound) throw badRequest('Sound not found', 'SOUND_NOT_FOUND');
    soundId = sound.id;
  }
  const cleanEditMeta = soundsSvc.sanitizeEditMeta(edit_meta);
  if (cleanEditMeta && voiceover_file) cleanEditMeta.voiceover_url = publicUrlFor(voiceover_file);
  const post = await prisma.post.create({
    data: {
      user_id: userId,
      caption,
      media_type,
      visibility,
      is_draft: !!is_draft,
      location: location || null,
      group_id: group_id || null,
      is_announcement: !!is_announcement,
      sound_id: soundId,
      allow_comments: allow_comments !== false,
      allow_duet: allow_duet !== false,
      edit_meta: cleanEditMeta ? JSON.stringify(cleanEditMeta) : null,
    },
  });
  const postId = post.id;

  // Video uploads return immediately with status 'processing'; ffmpeg
  // transcodes in the background (see services/transcode.js). The
  // original file is never lost — a failed transcode keeps it and marks
  // the row status 'failed'. Transcodes go through the Redis job queue
  // (services/jobs.js) when REDIS_URL is set; without Redis the queue
  // falls back to the same direct fire-and-forget call.
  const { enqueueTranscodeMedia } = require('../services/jobs');
  const allFiles = [...(files || []), ...(voiceover_file ? [voiceover_file] : [])];
  for (const file of allFiles) {
    const kind = kindOf(file.mimetype);
    const media = await prisma.media.create({
      data: {
        post_id: postId,
        user_id: userId,
        kind,
        url: publicUrlFor(file),
        mime: file.mimetype,
        size: file.size,
      },
    });
    if (kind === 'video') {
      await prisma.media.update({ where: { id: media.id }, data: { status: 'processing' } });
      enqueueTranscodeMedia(media.id);
    }
  }
  // Published reel without a reused sound → register its own audio as
  // a reusable original sound (TikTok sound identity).
  if (!soundId && !is_draft && media_type === 'video') {
    const videoFile = (files || []).find((f) => kindOf(f.mimetype) === 'video');
    if (videoFile) {
      await soundsSvc.ensureOriginalSound({
        postId,
        userId,
        username,
        videoUrl: publicUrlFor(videoFile),
        thumbnailUrl: null,
        duration: (videoFile.cloudMeta && videoFile.cloudMeta.duration) || null,
        caption,
      }).catch(() => { /* sound registration is best-effort */ });
    }
  }
  for (const tag of extractHashtags(caption)) {
    await prisma.postHashtag.create({ data: { post_id: postId, hashtag: tag } });
  }

  for (const name of extractMentionUsernames(caption)) {
    const mentioned = await prisma.user.findUnique({
      where: { username: name },
      select: { id: true },
    });
    if (mentioned && mentioned.id !== userId) {
      await prisma.mention.create({
        data: { post_id: postId, mentioned_user_id: mentioned.id, mentioner_id: userId },
      });
      await notify({ userId: mentioned.id, actorId: userId, type: 'mention', entityType: 'post', entityId: postId, body: 'mentioned you in a post' });
    }
  }
  return postId;
}

router.post(
  '/',
  requireAuth,
  upload.fields([{ name: 'media', maxCount: 10 }, { name: 'voiceover', maxCount: 1 }]),
  enforceKindLimits,
  checkImageMagic,
  persistUploads,
  validateBody(
    z.object({
      caption: z.string().max(5000).optional().default(''),
      visibility: z.enum(['public', 'followers', 'private', 'subscribers']).default('public'),
      location: z.string().max(200).optional(),
      is_draft: z.coerce.boolean().optional().default(false),
      sound_id: z.coerce.number().int().positive().optional(),
      allow_comments: z.union([z.boolean(), z.enum(['true', 'false'])]).optional()
        .transform((v) => v !== false && v !== 'false'),
      allow_duet: z.union([z.boolean(), z.enum(['true', 'false'])]).optional()
        .transform((v) => v !== false && v !== 'false'),
      edit_meta: z.string().max(40000).optional(),
    })
  ),
  async (req, res, next) => {
    try {
      const { caption, visibility, location, is_draft, sound_id, allow_comments, allow_duet, edit_meta } = req.body;
      const postId = await createPostRecord({
        userId: req.userId,
        username: req.user.username,
        caption,
        visibility,
        location,
        is_draft,
        files: (req.files && req.files.media) || [],
        voiceover_file: req.files && req.files.voiceover ? req.files.voiceover[0] : null,
        sound_id,
        allow_comments,
        allow_duet,
        edit_meta,
      });
      writeAudit(req.userId, 'posts.create', { postId }, req.ip);
      require('../services/developerApi').emitWebhookEvent('post.created', [req.userId], { post_id: postId, author_id: req.userId, caption });
      // A new post can change trending results — drop cached trending pages.
      require('../services/cache').invalidateTrending();
      res.status(201).json(await serializePost(await getPost(postId), req.userId));
    } catch (err) {
      next(err);
    }
  }
);

// ---------------------------------------------------------------- feed
// Home feed, ranked per viewer like the reels algorithm:
//   tab=foryou (default) — interest affinity + friends/follows + author
//     affinity + engagement velocity + freshness + exploration, minus
//     seen/muted/reported, with a diversity pass (no same-author spam).
//   tab=following — chronological, only people the viewer follows (+ own).
// Ranking is deterministic for a given session seed, so offset pagination
// over the ranked candidate pool is stable with no duplicates.
const feedQuerySchema = paginationSchema.extend({
  tab: z.enum(['foryou', 'following']).default('foryou'),
  session_id: z.string().max(80).optional(),
});

async function rankFeed(viewerId, rows, sessionSeed) {
  const ids = rows.map((p) => p.id);
  const authorIds = [...new Set(rows.map((p) => p.user_id))];
  const emptyAffinity = { optedOut: true, categories: new Map(), authors: new Map(), hashtags: new Map(), sounds: new Map() };
  const [stats, affinity, followsOut, followsIn, seenRows, likedMedia] = await Promise.all([
    aggregateVideoStats(prisma, ids),
    viewerId ? getViewerAffinity(viewerId).catch(() => emptyAffinity) : Promise.resolve(emptyAffinity),
    viewerId
      ? prisma.follow.findMany({ where: { follower_id: viewerId, following_id: { in: authorIds } }, select: { following_id: true } })
      : Promise.resolve([]),
    viewerId
      ? prisma.follow.findMany({ where: { following_id: viewerId, follower_id: { in: authorIds } }, select: { follower_id: true } })
      : Promise.resolve([]),
    viewerId
      ? prisma.postView.findMany({
        where: { user_id: viewerId, post_id: { in: ids }, created_at: { gte: new Date(Date.now() - 3 * 86400000) } },
        select: { post_id: true },
      }).catch(() => [])
      : Promise.resolve([]),
    // Media-type preference from what the viewer liked/saved recently.
    viewerId
      ? prisma.like.findMany({
        where: { user_id: viewerId, post_id: { not: null } },
        orderBy: { created_at: 'desc' }, take: 200,
        select: { post: { select: { media_type: true } } },
      }).catch(() => [])
      : Promise.resolve([]),
  ]);
  const followingSet = new Set(followsOut.map((f) => f.following_id));
  const followerSet = new Set(followsIn.map((f) => f.follower_id));
  const seenSet = new Set(seenRows.map((r) => r.post_id));
  const mediaCounts = new Map();
  for (const l of likedMedia) {
    const t = l.post?.media_type || 'text';
    mediaCounts.set(t, (mediaCounts.get(t) || 0) + 1);
  }
  const mediaTotal = [...mediaCounts.values()].reduce((a, b) => a + b, 0);
  const ranked = rows.map((post) => {
    const followsAuthor = followingSet.has(post.user_id);
    const rec = scoreFeedPost({
      post,
      stats: stats.get(post.id),
      affinity,
      followsAuthor,
      mutualFriend: followsAuthor && followerSet.has(post.user_id),
      ownPost: post.user_id === viewerId,
      seen: seenSet.has(post.id),
      mediaPreference: mediaTotal >= 5
        ? (mediaCounts.get(post.media_type || 'text') || 0) / mediaTotal : 0,
      sessionSeed,
    });
    return { post, ...rec };
  }).sort((a, b) => b.score - a.score || new Date(b.post.created_at) - new Date(a.post.created_at));
  return diversify(ranked);
}

router.get('/feed', optionalAuth, validateQuery(feedQuerySchema), async (req, res, next) => {
  try {
    const pg = parsePagination(req.query);
    const viewerId = req.userId || null;
    const tab = req.query.tab || 'foryou';
    const where = visibilityWhere(viewerId);
    if (tab === 'following' && viewerId) {
      const followed = await prisma.follow.findMany({
        where: { follower_id: viewerId }, select: { following_id: true },
      });
      where.user_id = { in: [...followed.map((f) => f.following_id), viewerId] };
    }
    // Muted authors never appear in the home feed (either tab).
    let mutedIds = new Set();
    if (viewerId) {
      const mutes = await prisma.mute.findMany({
        where: { muter_id: viewerId }, select: { muted_id: true },
      }).catch(() => []);
      mutedIds = new Set(mutes.map((m) => m.muted_id));
    }
    const include = {
      _count: { select: { likes: true, comments: true, shares: true } },
      hashtags: { select: { hashtag: true } },
    };
    let pageRows;
    let total;
    let recommendations = new Map();
    if (tab === 'following') {
      const [count, rows] = await Promise.all([
        prisma.post.count({ where }),
        prisma.post.findMany({
          where, include,
          orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
          take: pg.limit + mutedIds.size, skip: pg.offset,
        }),
      ]);
      total = count;
      pageRows = rows.filter((p) => !mutedIds.has(p.user_id)).slice(0, pg.limit);
    } else {
      // Candidate pool: most recent visible posts, then ranked per viewer.
      const pool = await prisma.post.findMany({
        where, include,
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        take: 500,
      });
      const candidates = pool.filter((p) => !mutedIds.has(p.user_id));
      const sessionSeed = req.query.session_id
        || `${viewerId || 'anon'}:${new Date().toISOString().slice(0, 10)}`;
      const algoOn = (await getSiteSettings().catch(() => ({}))).feed_algorithm_enabled !== false;
      const ranked = algoOn
        ? await rankFeed(viewerId, candidates, sessionSeed)
        : candidates.map((post) => ({ post, score: 0, reasons: [] }));
      total = ranked.length;
      const page = ranked.slice(pg.offset, pg.offset + pg.limit);
      pageRows = page.map((r) => r.post);
      recommendations = new Map(page.map((r) => [r.post.id, { score: r.score, reasons: r.reasons }]));
    }
    const items = await serializePosts(
      pageRows.map((p) => {
        const { _count, hashtags, ...rest } = p;
        return { ...rest, like_count: _count.likes, comment_count: _count.comments, share_count: _count.shares };
      }),
      viewerId
    );
    for (const item of items) {
      if (item && recommendations.has(item.id)) item.recommendation = recommendations.get(item.id);
    }
    res.json({ ...pageResponse(items, total, pg), tab });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- get / patch / delete
router.get('/:id', optionalAuth, async (req, res, next) => {
  try {
    const post = await getPost(parseInt(req.params.id, 10));
    await requirePostVisible(req, post);
    res.json(await serializePost(post, req.userId || null));
  } catch (err) {
    next(err);
  }
});

router.patch(
  '/:id',
  requireAuth,
  validateBody(
    z.object({
      caption: z.string().max(5000).optional(),
      visibility: z.enum(['public', 'followers', 'private', 'subscribers']).optional(),
      location: z.string().max(200).nullable().optional(),
      is_draft: z.boolean().optional(),
    })
  ),
  async (req, res, next) => {
    try {
      const post = await getPost(parseInt(req.params.id, 10));
      if (!post) throw notFound('Post not found');
      if (post.user_id !== req.userId) throw forbidden('Only the author can edit this post');
      const data = {};
      for (const [k, v] of Object.entries(req.body)) data[k] = v;
      if (!Object.keys(data).length) throw badRequest('Nothing to update');
      await prisma.post.update({ where: { id: post.id }, data });
      if (req.body.caption !== undefined) {
        await prisma.postHashtag.deleteMany({ where: { post_id: post.id } });
        for (const tag of extractHashtags(req.body.caption)) {
          await prisma.postHashtag.create({ data: { post_id: post.id, hashtag: tag } });
        }
      }
      res.json(await serializePost(await getPost(post.id), req.userId));
    } catch (err) {
      next(err);
    }
  }
);

router.delete('/:id', requireAuth, async (req, res, next) => {
  try {
    const post = await getPost(parseInt(req.params.id, 10));
    if (!post) throw notFound('Post not found');
    const isMod = ['moderator', 'admin', 'super_admin'].includes(req.user.role);
    // Group admins/moderators may remove posts in their own group (the
    // group admin tool), even when they didn't write the post.
    let allowed = post.user_id === req.userId || isMod;
    if (!allowed && post.group_id) {
      const g = await prisma.group.findUnique({ where: { id: post.group_id }, select: { owner_id: true } });
      if (g) {
        if (g.owner_id === req.userId) allowed = true;
        else {
          const m = await prisma.groupMember.findUnique({
            where: { group_id_user_id: { group_id: post.group_id, user_id: req.userId } },
            select: { role: true, status: true },
          });
          allowed = !!m && m.status === 'active' && (m.role === 'admin' || m.role === 'moderator');
        }
      }
    }
    if (!allowed) throw forbidden('Only the author can delete this post');
    await prisma.post.delete({ where: { id: post.id } });
    writeAudit(req.userId, 'posts.delete', { postId: post.id }, req.ip);
    require('../services/cache').invalidateTrending();
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- like / unlike
router.post('/:id/like', requireAuth, async (req, res, next) => {
  try {
    const post = await getPost(parseInt(req.params.id, 10));
    await requirePostVisible(req, post);
    const existingLike = await prisma.like.findUnique({
      where: { user_id_post_id: { user_id: req.userId, post_id: post.id } },
      select: { id: true },
    });
    await prisma.like.upsert({
      where: { user_id_post_id: { user_id: req.userId, post_id: post.id } },
      update: {},
      create: { user_id: req.userId, post_id: post.id },
    });
    // Only a NEW like notifies — re-liking must not spam the owner.
    if (!existingLike) {
      await notify({ userId: post.user_id, actorId: req.userId, type: 'like', entityType: 'post', entityId: post.id, body: 'liked your post' });
    }
    const counts = await emitCounts(post.id, req.userId, 'like');
    res.json({ liked: true, like_count: counts ? counts.like_count : await prisma.like.count({ where: { post_id: post.id } }) });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id/like', requireAuth, async (req, res, next) => {
  try {
    const post = await getPost(parseInt(req.params.id, 10));
    if (!post) throw notFound('Post not found');
    await prisma.like.deleteMany({ where: { user_id: req.userId, post_id: post.id } });
    const counts = await emitCounts(post.id, req.userId, 'like');
    res.json({ liked: false, like_count: counts ? counts.like_count : await prisma.like.count({ where: { post_id: post.id } }) });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- react
// One reaction per user per post: changing it REPLACES the old one (atomic
// upsert on the @@unique([user_id, post_id]) key — no race can leave two
// rows behind, so the total count never grows as if a second person
// reacted). Accepts the 6 named types or any single emoji.
router.post(
  '/:id/react',
  requireAuth,
  async (req, res, next) => {
    try {
      const post = await getPost(parseInt(req.params.id, 10));
      await requirePostVisible(req, post);
      const type = req.body && req.body.type;
      if (!isReactionType(type)) {
        throw badRequest('type must be a reaction name or a single emoji');
      }
      const existing = await prisma.reaction.findUnique({
        where: { user_id_post_id: { user_id: req.userId, post_id: post.id } },
        select: { type: true },
      });
      await prisma.reaction.upsert({
        where: { user_id_post_id: { user_id: req.userId, post_id: post.id } },
        update: { type },
        create: { user_id: req.userId, post_id: post.id, type },
      });
      // Notify the post owner on a new or changed reaction (not when the
      // same reaction is re-sent, and never for your own post — notify()
      // suppresses self-notifications).
      if (!existing || existing.type !== type) {
        const REACTION_EMOJI = { like: '👍', love: '❤️', haha: '😂', wow: '😮', sad: '😢', angry: '😡' };
        await notify({
          userId: post.user_id, actorId: req.userId, type: 'reaction',
          entityType: 'post', entityId: post.id,
          body: `reacted ${REACTION_EMOJI[type] || type} to your post`,
        });
      }
      require('../services/developerApi').emitWebhookEvent('reaction.created', [req.userId, post.user_id], { post_id: post.id, author_id: req.userId, type });
      const counts = await emitCounts(post.id, req.userId, 'reaction');
      res.json({
        my_reaction: type,
        reactions: counts ? counts.reactions : await getReactions(post.id),
        reaction_count: counts ? counts.reaction_count : undefined,
        like_count: counts ? counts.like_count : undefined,
      });
    } catch (err) {
      next(err);
    }
  }
);

// Remove my reaction (toggle off).
router.delete('/:id/react', requireAuth, async (req, res, next) => {
  try {
    const post = await getPost(parseInt(req.params.id, 10));
    await requirePostVisible(req, post);
    await prisma.reaction.deleteMany({ where: { user_id: req.userId, post_id: post.id } });
    const counts = await emitCounts(post.id, req.userId, 'reaction');
    res.json({
      my_reaction: null,
      reactions: counts ? counts.reactions : await getReactions(post.id),
      reaction_count: counts ? counts.reaction_count : undefined,
      like_count: counts ? counts.like_count : undefined,
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- comments
async function serializeComment(row, viewerId) {
  const author = await prisma.user.findUnique({
    where: { id: row.user_id },
    select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
  });
  const liked = viewerId
    ? !!(await prisma.like.findUnique({
        where: { user_id_comment_id: { user_id: viewerId, comment_id: row.id } },
        select: { id: true },
      }))
    : false;
  return { ...row, like_count: row.like_count ?? 0, edited: !!row.edited_at, author: authorSummary(author), liked, liked_by_me: liked, is_liked: liked };
}

/** Best-effort live event to everyone viewing this post's comments. */
function emitToPost(postId, event, payload) {
  try {
    const io = getSocketIo();
    if (io) io.to(`post:${postId}`).emit(event, payload);
  } catch { /* live update is best-effort */ }
}

/** Live engagement counts for everyone viewing this post/reel. */
async function emitCounts(postId, actorId, kind) {
  try {
    const [like_count, comment_count, share_count, save_count, reactions] = await Promise.all([
      prisma.like.count({ where: { post_id: postId } }),
      prisma.comment.count({ where: { post_id: postId } }),
      prisma.share.count({ where: { post_id: postId } }),
      prisma.savedPost.count({ where: { post_id: postId } }),
      getReactions(postId),
    ]);
    const reaction_count = Object.values(reactions).reduce((n, c) => n + c, 0);
    // Absolute counts (never deltas): applying an event twice, or an
    // optimistic update plus this event, can never double-count.
    // `at` lets clients drop an out-of-order older event.
    const payload = {
      postId, like_count, comment_count, share_count, save_count,
      reactions, reaction_count, actorId, kind, at: Date.now(),
    };
    emitToPost(postId, 'post:counts', payload);
    return payload;
  } catch { /* live update is best-effort */ return null; }
}

router.get('/:id/comments', optionalAuth, validateQuery(paginationSchema), async (req, res, next) => {
  try {
    const post = await getPost(parseInt(req.params.id, 10));
    await requirePostVisible(req, post);
    const pg = parsePagination(req.query);
    const where = { post_id: post.id, OR: [{ moderation_hidden: false }, { user_id: req.userId || -1 }] };
    const [total, rows] = await Promise.all([
      prisma.comment.count({ where }),
      prisma.comment.findMany({
        where,
        orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
        take: pg.limit,
        skip: pg.offset,
      }),
    ]);
    const items = await Promise.all(rows.map((c) => serializeComment(c, req.userId || null)));
    res.json(pageResponse(items, total, pg));
  } catch (err) {
    next(err);
  }
});

router.post(
  '/:id/comments',
  requireAuth,
  validateBody(z.object({ body: z.string().trim().min(1).max(2000), parent_id: z.number().int().positive().optional() })),
  async (req, res, next) => {
    try {
      const post = await getPost(parseInt(req.params.id, 10));
      await requirePostVisible(req, post);
      if (post.allow_comments === false && req.userId !== post.user_id) {
        throw forbidden('Comments are turned off for this post');
      }
      let parent = null;
      if (req.body.parent_id) {
        parent = await prisma.comment.findFirst({
          where: { id: req.body.parent_id, post_id: post.id },
          select: { id: true, user_id: true },
        });
        if (!parent) throw badRequest('Parent comment not found on this post');
      }
      const comment = await prisma.comment.create({
        data: {
          post_id: post.id,
          user_id: req.userId,
          parent_id: req.body.parent_id || null,
          body: req.body.body,
        },
      });
      const notified = new Set();
      await notify({ userId: post.user_id, actorId: req.userId, type: 'comment', entityType: 'post', entityId: post.id, body: 'commented on your post' });
      notified.add(post.user_id);
      // Reply → notify the parent comment's author (unless they already
      // got the post-owner notification above).
      if (parent && parent.user_id !== req.userId && !notified.has(parent.user_id)) {
        await notify({ userId: parent.user_id, actorId: req.userId, type: 'comment', entityType: 'post', entityId: post.id, body: 'replied to your comment' });
        notified.add(parent.user_id);
      }
      // @mentions in comments notify like mentions in posts.
      for (const name of extractMentionUsernames(req.body.body)) {
        const mentioned = await prisma.user.findUnique({
          where: { username: name },
          select: { id: true },
        });
        if (mentioned && mentioned.id !== req.userId && !notified.has(mentioned.id)) {
          await prisma.mention.create({
            data: { post_id: post.id, mentioned_user_id: mentioned.id, mentioner_id: req.userId },
          }).catch(() => {});
          await notify({ userId: mentioned.id, actorId: req.userId, type: 'mention', entityType: 'post', entityId: post.id, body: 'mentioned you in a comment' });
          notified.add(mentioned.id);
        }
      }
      const serialized = await serializeComment(comment, req.userId);
      // Live-insert for other viewers of this post's comments (the author
      // already has it from the response; clients dedupe by id).
      emitToPost(post.id, 'comment:new', { postId: post.id, comment: serialized });
      emitCounts(post.id, req.userId, 'comment');
      require('../services/developerApi').emitWebhookEvent('comment.created', [req.userId, post.user_id], { comment_id: comment.id, post_id: post.id, author_id: req.userId, body: comment.body });
      res.status(201).json(serialized);
    } catch (err) {
      next(err);
    }
  }
);

// Comment-level routes live on their own router so they serve BOTH the
// contract path /api/comments/:id (via routes/comments.js, auto-mounted by
// app.js) and the legacy /api/posts/comments/:id path (mounted below).
// Previously they were only on the posts router, so the client's
// /api/comments/:id calls 404'd.
const commentsRouter = express.Router();

commentsRouter.patch(
  '/:id',
  requireAuth,
  // Trim first so a whitespace-only "edit" is rejected like an empty one.
  validateBody(z.object({ body: z.string().trim().min(1).max(2000) })),
  async (req, res, next) => {
    try {
      const comment = await prisma.comment.findUnique({ where: { id: parseInt(req.params.id, 10) } });
      if (!comment) throw notFound('Comment not found');
      if (comment.user_id !== req.userId) throw forbidden('Only the author can edit this comment');
      const updated = await prisma.comment.update({
        where: { id: comment.id },
        data: { body: req.body.body, edited_at: new Date() },
      });
      // Notify only mentions the edit ADDED — re-notifying everyone who
      // was already mentioned would spam on every typo fix.
      const before = new Set(extractMentionUsernames(comment.body).map((n) => n.toLowerCase()));
      for (const name of extractMentionUsernames(req.body.body)) {
        if (before.has(name.toLowerCase())) continue;
        const mentioned = await prisma.user.findUnique({
          where: { username: name },
          select: { id: true },
        });
        if (mentioned && mentioned.id !== req.userId) {
          await prisma.mention.create({
            data: { post_id: comment.post_id, mentioned_user_id: mentioned.id, mentioner_id: req.userId },
          }).catch(() => {});
          await notify({ userId: mentioned.id, actorId: req.userId, type: 'mention', entityType: 'post', entityId: comment.post_id, body: 'mentioned you in a comment' });
        }
      }
      const serialized = await serializeComment(updated, req.userId);
      emitToPost(comment.post_id, 'comment:updated', { postId: comment.post_id, comment: serialized });
      res.json(serialized);
    } catch (err) {
      next(err);
    }
  }
);

commentsRouter.delete('/:id', requireAuth, async (req, res, next) => {
  try {
    const comment = await prisma.comment.findUnique({ where: { id: parseInt(req.params.id, 10) } });
    if (!comment) throw notFound('Comment not found');
    const post = await prisma.post.findUnique({ where: { id: comment.post_id } });
    const isMod = ['moderator', 'admin', 'super_admin'].includes(req.user.role);
    if (comment.user_id !== req.userId && post.user_id !== req.userId && !isMod) {
      throw forbidden('Not allowed to delete this comment');
    }
    await prisma.comment.delete({ where: { id: comment.id } });
    emitToPost(comment.post_id, 'comment:deleted', { postId: comment.post_id, commentId: comment.id });
    emitCounts(comment.post_id, req.userId, 'comment');
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

commentsRouter.post('/:id/like', requireAuth, async (req, res, next) => {
  try {
    const comment = await prisma.comment.findUnique({ where: { id: parseInt(req.params.id, 10) } });
    if (!comment) throw notFound('Comment not found');
    const existing = await prisma.like.findUnique({
      where: { user_id_comment_id: { user_id: req.userId, comment_id: comment.id } },
      select: { id: true },
    });
    // Toggle, race-safe: deleteMany (never throws P2025 if a double-tap
    // already removed the row) and an authoritative recount — a rapid
    // double-tap used to surface a bare "Record not found" toast.
    const setCount = async () => {
      const likeCount = await prisma.like.count({ where: { comment_id: comment.id } });
      await prisma.comment.updateMany({ where: { id: comment.id }, data: { like_count: likeCount } });
      return likeCount;
    };
    const emitLike = (liked, likeCount) => {
      try {
        const io = getSocketIo();
        if (io) io.emit('comment:like', { commentId: comment.id, postId: comment.post_id, like_count: likeCount, userId: req.userId, liked });
      } catch { /* live update is best-effort */ }
    };
    if (existing) {
      await prisma.like.deleteMany({ where: { id: existing.id } });
      const likeCount = await setCount();
      emitLike(false, likeCount);
      return res.json({ liked: false, liked_by_me: false, like_count: likeCount });
    }
    try {
      await prisma.like.create({ data: { user_id: req.userId, comment_id: comment.id } });
    } catch (e) {
      // Lost a create race with another tap: the like already exists.
      if (e && e.code === 'P2002') return res.json({ liked: true, liked_by_me: true, like_count: await setCount() });
      throw e;
    }
    await notify({ userId: comment.user_id, actorId: req.userId, type: 'like', entityType: 'post', entityId: comment.post_id, body: 'liked your comment' });
    const likeCount = await setCount();
    emitLike(true, likeCount);
    res.json({ liked: true, liked_by_me: true, like_count: likeCount });
  } catch (err) {
    next(err);
  }
});

// Legacy alias: /api/posts/comments/:id keeps working.
router.use('/comments', commentsRouter);

// ---------------------------------------------------------------- share / save / hide / report / view
router.post('/:id/share', requireAuth, async (req, res, next) => {
  try {
    const post = await getPost(parseInt(req.params.id, 10));
    await requirePostVisible(req, post);
    await prisma.share.create({ data: { user_id: req.userId, post_id: post.id } });
    await notify({ userId: post.user_id, actorId: req.userId, type: 'share', entityType: 'post', entityId: post.id, body: 'shared your post' });
    const counts = await emitCounts(post.id, req.userId, 'share');
    res.json({ shared: true, share_count: counts ? counts.share_count : await prisma.share.count({ where: { post_id: post.id } }) });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------- repost / unrepost
// A repost is a real post in the feed (repost_of_id -> original) so it shows
// up in the timeline; an optional caption makes it a quote repost.
router.post(
  '/:id/repost',
  requireAuth,
  validateBody(z.object({ caption: z.string().max(5000).optional().default('') })),
  async (req, res, next) => {
    try {
      const orig = await getPost(parseInt(req.params.id, 10));
      await requirePostVisible(req, orig);
      // Reposting puts the post on the public feed: a post from a
      // private/hidden group must never leak out that way. Public-group
      // posts may be reposted (the nested original stays group-gated).
      if (orig.group_id) {
        const g = await prisma.group.findUnique({ where: { id: orig.group_id }, select: { privacy: true } });
        if (g && g.privacy !== 'public') throw forbidden('Posts from private groups cannot be reposted');
      }
      // Reposting a repost reposts the original — nesting depth stays 1.
      const targetId = orig.repost_of_id || orig.id;
      const existing = await prisma.post.findFirst({
        where: { user_id: req.userId, repost_of_id: targetId },
        select: { id: true },
      });
      if (existing) throw conflict('You already reposted this post', 'ALREADY_REPOSTED');
      const target = targetId === orig.id ? orig : await getPost(targetId);
      const repost = await prisma.post.create({
        data: {
          user_id: req.userId,
          caption: req.body.caption || null,
          media_type: 'text',
          visibility: 'public',
          repost_of_id: targetId,
        },
      });
      await prisma.share.create({ data: { user_id: req.userId, post_id: targetId } });
      await notify({ userId: target.user_id, actorId: req.userId, type: 'share', entityType: 'post', entityId: targetId, body: 'reposted your post' });
      emitCounts(targetId, req.userId, 'share');
      res.status(201).json(await serializePost(await getPost(repost.id), req.userId));
    } catch (err) {
      next(err);
    }
  }
);

router.delete('/:id/repost', requireAuth, async (req, res, next) => {
  try {
    const targetId = parseInt(req.params.id, 10);
    const mine = await prisma.post.findFirst({ where: { user_id: req.userId, repost_of_id: targetId } });
    if (!mine) throw notFound('Repost not found');
    // Remove anything attached to the repost post first, then the post itself.
    await prisma.$transaction([
      prisma.like.deleteMany({ where: { post_id: mine.id } }),
      prisma.reaction.deleteMany({ where: { post_id: mine.id } }),
      prisma.comment.deleteMany({ where: { post_id: mine.id } }),
      prisma.savedPost.deleteMany({ where: { post_id: mine.id } }),
      prisma.hiddenPost.deleteMany({ where: { post_id: mine.id } }),
      prisma.postView.deleteMany({ where: { post_id: mine.id } }),
      prisma.share.deleteMany({ where: { post_id: mine.id } }),
      prisma.mention.deleteMany({ where: { post_id: mine.id } }),
      prisma.postHashtag.deleteMany({ where: { post_id: mine.id } }),
      prisma.media.deleteMany({ where: { post_id: mine.id } }),
      prisma.post.delete({ where: { id: mine.id } }),
    ]);
    await prisma.share.deleteMany({ where: { user_id: req.userId, post_id: targetId } });
    const counts = await emitCounts(targetId, req.userId, 'share');
    res.json({ reposted: false, share_count: counts ? counts.share_count : await prisma.share.count({ where: { post_id: targetId } }) });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/save', requireAuth, async (req, res, next) => {
  try {
    const post = await getPost(parseInt(req.params.id, 10));
    await requirePostVisible(req, post);
    await prisma.savedPost.upsert({
      where: { user_id_post_id: { user_id: req.userId, post_id: post.id } },
      update: {},
      create: { user_id: req.userId, post_id: post.id },
    });
    const counts = await emitCounts(post.id, req.userId, 'save');
    res.json({ saved: true, save_count: counts ? counts.save_count : undefined });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id/save', requireAuth, async (req, res, next) => {
  try {
    const post = await getPost(parseInt(req.params.id, 10));
    if (!post) throw notFound('Post not found');
    await prisma.savedPost.deleteMany({ where: { user_id: req.userId, post_id: post.id } });
    const counts = await emitCounts(post.id, req.userId, 'save');
    res.json({ saved: false, save_count: counts ? counts.save_count : undefined });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/hide', requireAuth, async (req, res, next) => {
  try {
    const post = await getPost(parseInt(req.params.id, 10));
    if (!post) throw notFound('Post not found');
    await prisma.hiddenPost.upsert({
      where: { user_id_post_id: { user_id: req.userId, post_id: post.id } },
      update: {},
      create: { user_id: req.userId, post_id: post.id },
    });
    res.json({ hidden: true });
  } catch (err) {
    next(err);
  }
});

router.post(
  '/:id/report',
  requireAuth,
  validateBody(z.object({
    reason: z.string().min(1).max(1000).optional(),
    category: z.string().max(50).optional(),
    details: z.string().max(2000).optional(),
    target_type: z.enum(['post', 'video']).optional(),
  })),
  async (req, res, next) => {
    try {
      const post = await getPost(parseInt(req.params.id, 10));
      if (!post) throw notFound('Post not found');
      const { createReport } = require('../services/reports');
      const { report, duplicate } = await createReport({
        reporterId: req.userId,
        targetType: req.body.target_type || (post.media_type === 'video' ? 'video' : 'post'),
        targetId: post.id,
        category: req.body.category, details: req.body.details, reason: req.body.reason,
      });
      res.status(duplicate ? 200 : 201).json({ id: report.id, status: 'open', duplicate: !!duplicate });
    } catch (err) {
      if (err && err.name === 'ReportError') return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      next(err);
    }
  }
);


router.post(
  '/:id/view',
  optionalAuth,
  validateBody(
    z.object({
      watch_seconds: z.number().min(0).default(0),
      completed: z.boolean().default(false),
      replay: z.boolean().default(false),
    })
  ),
  async (req, res, next) => {
    try {
      const post = await getPost(parseInt(req.params.id, 10));
      if (!post) throw notFound('Post not found');
      if (!(await canView(post, req.userId || null))) throw forbidden('You cannot view this post');
      // View rows are always recorded (watch analytics), but the public
      // view counter increments only the FIRST time this user views the
      // post — re-renders, re-opens and replays must not inflate it.
      // Anonymous viewers cannot be deduped, so each of their calls counts.
      const prior = req.userId
        ? await prisma.postView.findFirst({
            where: { user_id: req.userId, post_id: post.id },
            select: { id: true },
          })
        : null;
      await prisma.postView.create({
        data: {
          user_id: req.userId || null,
          post_id: post.id,
          watch_seconds: req.body.watch_seconds,
          completed: req.body.completed,
          replay: req.body.replay,
        },
      });
      let viewCount = post.view_count;
      if (!prior) {
        const updated = await prisma.post.update({
          where: { id: post.id },
          data: { view_count: { increment: 1 } },
          select: { view_count: true },
        });
        viewCount = updated.view_count;
      }
      res.json({ ok: true, view_count: viewCount, counted: !prior });
    } catch (err) {
      next(err);
    }
  }
);

module.exports = router;
module.exports.commentsRouter = commentsRouter;
// Shared with the groups router: group posts ARE posts now (group_id set),
// so the groups routes serialize/create through these helpers instead of
// duplicating the whole engagement stack.
module.exports.serializePost = serializePost;
module.exports.serializePosts = serializePosts;
module.exports.getPosts = getPosts;
module.exports.createPostRecord = createPostRecord;
module.exports.canView = canView;
module.exports.getPost = getPost;
