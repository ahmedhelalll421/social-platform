// Shared helpers for the FEATURES routes (groups, messages, stories,
// search, admin, notifications, videos, calls, media, push).
//
// PostgreSQL + Prisma edition (2026-12-01): the better-sqlite3 singleton
// is gone. `getDb()` now returns the PrismaClient singleton
// (server/src/db/prisma.js); every helper that touches the DB is async
// and must be awaited. The pure helpers (fail, asyncHandler, pagination,
// paginated, parseId, nowIso, publicUser) and the upload helpers are
// unchanged. Auth comes from the core middleware (../middleware/auth);
// if that file is ever missing, auth fails closed (no fallback verifier).
//
// NOTE on the `db` first argument: the DB helpers below still accept it
// (callers pass the value from getDb()) but they use the Prisma client
// directly; the argument is ignored and kept only so call sites read the
// same as before.
'use strict';

const path = require('path');
const fs = require('fs');

function tryRequire(p) {
  try {
    return require(p);
  } catch (e) {
    if (e && e.code === 'MODULE_NOT_FOUND') return null;
    throw e;
  }
}

/* ---------------- database ---------------- */

let _db = null;

function getDb() {
  if (_db) return _db;
  _db = require('../db/prisma');
  return _db;
}

// Test harness / tooling hook: allow injecting a db instance.
function setDb(db) {
  _db = db;
}

/* ---------------- errors / pagination ---------------- */

function fail(res, status, code, message) {
  // Normalize to the contract's SCREAMING_SNAKE_CASE codes (core uses uppercase).
  return res.status(status).json({ error: { code: String(code).toUpperCase(), message } });
}

function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function pagination(req) {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
  return { page, limit, offset: (page - 1) * limit };
}

function paginated(res, items, total, page, limit) {
  return res.json({
    items,
    page,
    limit,
    total,
    hasMore: page * limit < total,
  });
}

function parseId(value) {
  const n = parseInt(value, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function nowIso() {
  return new Date().toISOString();
}

function publicUser(row) {
  if (!row) return null;
  const { password_hash, totp_secret, ...rest } = row; // eslint-disable-line no-unused-vars
  return rest;
}

/* ---------------- auth (prefer core middleware) ---------------- */

function coreAuth() {
  return tryRequire('../middleware/auth');
}

// Fail closed if the core session-bound auth middleware is unavailable.
// There is deliberately no fallback JWT verifier here: a second, weaker
// auth path is exactly how revoked sessions stay alive.
function missingCoreAuth(_req, res, _next) {
  return fail(res, 500, 'server_error', 'Auth unavailable');
}

const _coreAuth = coreAuth();
const requireAuth = (_coreAuth && _coreAuth.requireAuth) || missingCoreAuth;
const requireRole =
  (_coreAuth && _coreAuth.requireRole) || (() => missingCoreAuth);

/* ---------------- blocks / visibility ---------------- */

async function isBlocked(db, aId, bId) {
  if (!aId || !bId || aId === bId) return false;
  const prisma = db && db.block ? db : getDb();
  const row = await prisma.block.findFirst({
    where: {
      OR: [
        { blocker_id: aId, blocked_id: bId },
        { blocker_id: bId, blocked_id: aId },
      ],
    },
    select: { id: true },
  });
  return !!row;
}

async function follows(db, followerId, followingId) {
  const prisma = db && db.follow ? db : getDb();
  const row = await prisma.follow.findUnique({
    where: {
      follower_id_following_id: { follower_id: followerId, following_id: followingId },
    },
    select: { id: true },
  });
  return !!row;
}

// Contract visibility: public | followers | private | subscribers.
// Private accounts are followers-only, whatever the post visibility.
async function canViewPost(db, post, viewerId) {
  if (!post) return false;
  if (post.is_draft && post.user_id !== viewerId) return false;
  if (post.moderation_hidden && post.user_id !== viewerId) return false;
  // Subscriber-only posts: author or active paid subscription (cancelled
  // keeps access until expiry). Checked before group privacy and the
  // private-account gate so a paying subscriber is never locked out,
  // and a switched group post never leaks to the whole group.
  if (post.visibility === 'subscribers') {
    if (post.user_id === viewerId) return true;
    if (!viewerId) return false;
    if (await isBlocked(db, viewerId, post.user_id)) return false;
    const prisma = db && db.creatorSubscription ? db : getDb();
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
  // Group posts are governed by the group's privacy: public groups are
  // open, private/hidden groups are members-only (search/explore use this
  // helper, so a private-group post can never surface globally).
  if (post.group_id) {
    const prisma = db && db.group ? db : getDb();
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
  if (await isBlocked(db, viewerId, post.user_id)) return false;
  if (post.user_id !== viewerId) {
    const prisma = db && db.user ? db : getDb();
    const author = await prisma.user.findUnique({
      where: { id: post.user_id },
      select: { is_private: true },
    });
    if (author && author.is_private && !(await follows(db, viewerId, post.user_id))) return false;
  }
  if (post.visibility === 'public') return true;
  if (post.visibility === 'private') return post.user_id === viewerId;
  if (post.visibility === 'followers') {
    return post.user_id === viewerId || (await follows(db, viewerId, post.user_id));
  }
  return false;
}

/**
 * Batched canViewPost: same rules, ~5 queries for any list size
 * (explore previously ran canViewPost — up to 4 queries — for each of
 * its 500 candidate rows, sequentially). Returns boolean[] aligned
 * with `posts`.
 */
async function canViewPosts(db, posts, viewerId) {
  const prisma = db && db.post ? db : getDb();
  const authorIds = [...new Set(posts.map((x) => x && x.user_id).filter(Boolean))];
  const groupIds = [...new Set(posts.map((x) => x && x.group_id).filter(Boolean))];
  const [authors, groups, memberships, followRows, blockRows, subRows] = await Promise.all([
    authorIds.length
      ? prisma.user.findMany({ where: { id: { in: authorIds } }, select: { id: true, is_private: true } })
      : Promise.resolve([]),
    groupIds.length
      ? prisma.group.findMany({ where: { id: { in: groupIds } }, select: { id: true, privacy: true, owner_id: true } })
      : Promise.resolve([]),
    viewerId && groupIds.length
      ? prisma.groupMember.findMany({
        where: { group_id: { in: groupIds }, user_id: viewerId, status: 'active' },
        select: { group_id: true },
      })
      : Promise.resolve([]),
    viewerId && authorIds.length
      ? prisma.follow.findMany({
        where: { follower_id: viewerId, following_id: { in: authorIds } },
        select: { following_id: true },
      })
      : Promise.resolve([]),
    viewerId && authorIds.length
      ? prisma.creatorSubscription.findMany({
        where: {
          subscriber_id: viewerId,
          creator_id: { in: authorIds },
          status: { in: ['active', 'cancelled'] },
          expires_at: { gt: new Date() },
        },
        select: { creator_id: true },
      }).catch(() => [])
      : Promise.resolve([]),
    viewerId && authorIds.length
      ? prisma.block.findMany({
        where: {
          OR: [
            { blocker_id: viewerId, blocked_id: { in: authorIds } },
            { blocked_id: viewerId, blocker_id: { in: authorIds } },
          ],
        },
        select: { blocker_id: true, blocked_id: true },
      })
      : Promise.resolve([]),
  ]);
  const authorById = new Map(authors.map((a) => [a.id, a]));
  const groupById = new Map(groups.map((g) => [g.id, g]));
  const memberOf = new Set(memberships.map((m) => m.group_id));
  const following = new Set(followRows.map((f) => f.following_id));
  const blockedWith = new Set(blockRows.map((b) => (b.blocker_id === viewerId ? b.blocked_id : b.blocker_id)));
  const subscribedTo = new Set((subRows || []).map((r) => r.creator_id));
  return posts.map((post) => {
    if (!post) return false;
    if (post.is_draft && post.user_id !== viewerId) return false;
    if (post.moderation_hidden && post.user_id !== viewerId) return false;
    if (post.group_id) {
      const group = groupById.get(post.group_id);
      if (!group) return false;
      if (group.privacy === 'public') return true;
      if (!viewerId) return false;
      if (group.owner_id === viewerId) return true;
      return memberOf.has(post.group_id);
    }
    if (viewerId && viewerId !== post.user_id && blockedWith.has(post.user_id)) return false;
    if (post.visibility === 'subscribers') {
      return post.user_id === viewerId || subscribedTo.has(post.user_id);
    }
    if (post.user_id !== viewerId) {
      const author = authorById.get(post.user_id);
      if (author && author.is_private && !following.has(post.user_id)) return false;
    }
    if (post.visibility === 'public') return true;
    if (post.visibility === 'private') return post.user_id === viewerId;
    if (post.visibility === 'followers') return post.user_id === viewerId || following.has(post.user_id);
    return false;
  });
}

async function postCounts(db, postId) {
  const prisma = db && db.like ? db : getDb();
  const [likes, comments, shares, views] = await Promise.all([
    prisma.like.count({ where: { post_id: postId } }),
    prisma.comment.count({ where: { post_id: postId } }),
    prisma.share.count({ where: { post_id: postId } }),
    prisma.postView.count({ where: { post_id: postId } }),
  ]);
  return { likes, comments, shares, views };
}

async function authorSummary(db, userId) {
  const prisma = db && db.user ? db : getDb();
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
  });
  return u || null;
}

/* ---------------- uploads (prefer core middleware) ---------------- */

function uploadDirFor(type) {
  const envDir = process.env.UPLOAD_DIR; // e.g. ../uploads (relative to server/)
  if (envDir) {
    return path.isAbsolute(envDir)
      ? path.join(envDir, type)
      : path.resolve(__dirname, '..', '..', envDir, type);
  }
  return path.join(__dirname, '..', '..', '..', 'uploads', type);
}

const ALLOWED = {
  image: { exts: ['.jpg', '.jpeg', '.png', '.webp', '.gif'], mimes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] },
  video: { exts: ['.mp4', '.webm', '.mov'], mimes: ['video/mp4', 'video/webm', 'video/quicktime'] },
  audio: { exts: ['.mp3', '.wav', '.ogg', '.webm'], mimes: ['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/webm'] },
  file: { exts: ['.pdf', '.txt', '.zip'], mimes: ['application/pdf', 'text/plain', 'application/zip'] },
};

function getMulter() {
  const coreUpload = tryRequire('../middleware/upload');
  if (coreUpload) return coreUpload; // core owns validation/limits; use it as-is
  return null;
}

// Returns an express middleware accepting a single file `field` of `kind`
// (image|video|audio|file|media). When the core upload middleware exists,
// it is used (multer instance + magic-byte check + per-kind limits, files
// stored under uploads/<images|videos|audios|files>/ with publicUrlFor);
// otherwise a local multer shim is used (uploads/<kind>/, singular).
function uploadSingle(field, kind) {
  const coreUpload = getMulter();
  if (coreUpload && coreUpload.upload && typeof coreUpload.upload.single === 'function') {
    const { upload, checkImageMagic, enforceKindLimits, persistUploads, publicUrlFor } = coreUpload;
    return (req, res, next) => {
      upload.single(field)(req, res, (err) => {
        if (err) return next(err); // core errorHandler formats {error:{code,message}}
        if (!req.file) return next();
        checkImageMagic(req, res, (err2) => {
          if (err2) return next(err2);
          enforceKindLimits(req, res, (err3) => {
            if (err3) return next(err3);
            // Cloud mode (Render): push to Cloudinary before the URL is
            // recorded; no-op on local disk. See middleware/upload.js.
            const persist = persistUploads || ((_req, _res, n) => n());
            persist(req, res, (err4) => {
              if (err4) return next(err4);
              try { req.file.storedUrl = publicUrlFor(req.file); } catch (_) { /* ignore */ }
              return next();
            });
          });
        });
      });
    };
  }
  if (coreUpload) {
    // Core upload module shape is unknown; support common exports.
    if (coreUpload.uploadSingle) return coreUpload.uploadSingle(field, kind);
    if (coreUpload.single) return coreUpload.single(field);
    if (typeof coreUpload === 'function') return coreUpload(field, kind);
  }
  let multer;
  try {
    multer = require('multer');
  } catch (e) {
    return (req, res, next) => fail(res, 500, 'server_error', 'Uploads unavailable: multer not installed');
  }
  const kinds = kind === 'media' ? ['image', 'video', 'audio', 'file'] : [kind];
  const exts = kinds.flatMap((k) => ALLOWED[k].exts);
  const mimes = kinds.flatMap((k) => ALLOWED[k].mimes);
  const maxSize =
    kind === 'video' ? 50 * 1024 * 1024 : kind === 'image' ? 10 * 1024 * 1024 : kind === 'audio' ? 25 * 1024 * 1024 : 20 * 1024 * 1024;
  const storage = multer.diskStorage({
    destination: (req, file, cb) => {
      const sub = kind === 'media' ? 'file' : kind;
      const dir = uploadDirFor(sub);
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      cb(null, `${Date.now()}-${Math.random().toString(36).slice(2, 10)}${ext}`);
    },
  });
  const upload = multer({
    storage,
    limits: { fileSize: maxSize },
    fileFilter: (req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      if (!exts.includes(ext) && !mimes.includes(file.mimetype)) {
        return cb(new Error(`Unsupported file type: ${ext || file.mimetype}`));
      }
      cb(null, true);
    },
  });
  return (req, res, next) => {
    upload.single(field)(req, res, (err) => {
      if (err) return fail(res, 400, 'invalid_file', err.message || 'File upload failed');
      next();
    });
  };
}

function fileUrl(req, kind, filename) {
  const sub = kind === 'media' ? 'file' : kind;
  return `/uploads/${sub}/${filename}`;
}

// Public URL of the file uploaded on this request: prefers the core
// upload module's stored URL (plural dirs), falls back to the shim path.
function uploadedUrl(req, kind) {
  if (req.file && req.file.storedUrl) return req.file.storedUrl;
  if (req.file) return fileUrl(req, kind, req.file.filename);
  return null;
}

module.exports = {
  getDb,
  setDb,
  fail,
  asyncHandler,
  pagination,
  paginated,
  parseId,
  nowIso,
  publicUser,
  requireAuth,
  requireRole,
  isBlocked,
  follows,
  canViewPost,
  canViewPosts,
  postCounts,
  authorSummary,
  uploadSingle,
  uploadDirFor,
  fileUrl,
  uploadedUrl,
  tryRequire,
};
