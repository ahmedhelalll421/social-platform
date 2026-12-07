// For You recommendation scoring: quality + personal affinity + freshness
// + exploration - negative signals, then a diversity re-ranking pass.
'use strict';

const { classifyPost } = require('./interests');

const WEIGHTS = { completion: 0.4, like: 0.25, comment: 0.15, share: 0.1, followBoost: 0.1 };
function clamp01(v) { return Math.max(0, Math.min(1, Number(v) || 0)); }

// Backwards-compatible pure score used by older tests/callers.
function scoreVideo(stats) {
  const s = stats || {};
  const views = Math.max(0, s.views || 0);
  if (views === 0) return WEIGHTS.followBoost * (s.followsAuthor ? 1 : 0);
  const rate = (n) => Math.min(1, Math.max(0, n || 0) / views);
  return WEIGHTS.completion * rate(s.completed ?? s.completedViews)
    + WEIGHTS.like * rate(s.likes)
    + WEIGHTS.comment * rate(s.comments)
    + WEIGHTS.share * rate(s.shares)
    + WEIGHTS.followBoost * (s.followsAuthor ? 1 : 0);
}
function scoreBreakdown(stats) {
  const s = stats || {}; const views = Math.max(0, s.views || 0);
  const rate = (n) => (views === 0 ? 0 : Math.min(1, Math.max(0, n || 0) / views));
  return { views, completionRate: rate(s.completed ?? s.completedViews), likeRate: rate(s.likes),
    commentRate: rate(s.comments), shareRate: rate(s.shares),
    authorFollowBoost: s.followsAuthor ? 1 : 0, score: scoreVideo(s) };
}
function rankVideos(items) {
  return [...items].map((it) => ({ ...it, score: scoreVideo(it.stats || it) }))
    .sort((a, b) => b.score - a.score || new Date(b.created_at || 0) - new Date(a.created_at || 0));
}
function hash01(value) {
  let h = 2166136261; const s = String(value);
  for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 10000) / 10000;
}
function normalizedMapValue(map, key) {
  if (!map || key == null) return 0;
  const value = map.get(key) ?? map.get(String(key)) ?? 0;
  return clamp01(1 - Math.exp(-Math.max(0, value) / 6));
}

function scoreCandidate({ post, stats = {}, affinity, followsAuthor = false, seen = false, sessionSeed = '', now = Date.now() }) {
  const views = Math.max(0, stats.views || 0);
  const denom = views + 12;
  const completion = stats.watchEvents > 0
    ? clamp01(stats.completionSum / stats.watchEvents)
    : (views ? clamp01((stats.completed ?? stats.completedViews ?? 0) / views) : 0);
  const watchRatio = stats.watchEvents > 0
    ? clamp01((stats.watchSeconds || 0) / Math.max(1, stats.durationSeconds || 0)) : completion;
  const replayRate = stats.watchEvents > 0 ? clamp01((stats.replays || 0) / stats.watchEvents) : 0;
  const likeRate = clamp01(((stats.likes || 0) + 0.4) / denom * 4);
  const commentRate = clamp01(((stats.comments || 0) + 0.15) / denom * 5);
  const shareRate = clamp01(((stats.shares || 0) + 0.08) / denom * 6);
  const saveRate = clamp01(((stats.saves || 0) + 0.08) / denom * 6);
  const skipRate = stats.watchEvents > 0 ? clamp01((stats.skips || 0) / stats.watchEvents) : 0;
  const reportRate = clamp01((stats.reports || 0) / Math.max(1, views));
  const ageHours = Math.max(0, (now - new Date(post.created_at).getTime()) / 3600000);
  const freshness = Math.exp(-ageHours / 96);
  const exploration = views < 25 ? 0.09 * (1 - views / 25) : 0;
  const jitter = hash01(`${sessionSeed}:${post.id}`) * 0.035;

  let categoryAffinity = 0; let bestCategory = null;
  let hashtagAffinity = 0; let bestHashtag = null;
  const personal = affinity && !affinity.optedOut;
  if (personal) {
    for (const [cat, strength] of classifyPost(post).entries()) {
      const value = clamp01(affinity.categories?.get(cat) || 0) * strength;
      if (value > categoryAffinity) { categoryAffinity = value; bestCategory = cat; }
    }
    for (const h of post.hashtags || []) {
      const tag = h.hashtag || h;
      const value = normalizedMapValue(affinity.hashtags, tag);
      if (value > hashtagAffinity) { hashtagAffinity = value; bestHashtag = tag; }
    }
  }
  const authorAffinity = personal ? normalizedMapValue(affinity.authors, post.user_id) : 0;
  const soundAffinity = personal && post.sound_id ? normalizedMapValue(affinity.sounds, post.sound_id) : 0;

  const reasons = [];
  if (completion >= 0.65 && stats.watchEvents >= 2) reasons.push({ code: 'high_completion', label: 'People watch it to the end' });
  if (categoryAffinity >= 0.25) reasons.push({ code: 'interest', label: `Matches your interests${bestCategory ? ` (${bestCategory})` : ''}` });
  if (authorAffinity >= 0.25 || followsAuthor) reasons.push({ code: 'author', label: 'From a creator you interact with' });
  if (soundAffinity >= 0.25) reasons.push({ code: 'sound', label: 'Sound you engage with' });
  if (hashtagAffinity >= 0.25) reasons.push({ code: 'hashtag', label: `Hashtag you like${bestHashtag ? ` #${bestHashtag}` : ''}` });
  if (freshness >= 0.72) reasons.push({ code: 'fresh', label: 'Fresh upload' });
  if (exploration >= 0.045) reasons.push({ code: 'exploration', label: 'New creator discovery' });
  if (!reasons.length) reasons.push({ code: 'popular', label: 'Popular with viewers' });

  const score = completion * 0.27 + watchRatio * 0.12 + replayRate * 0.08
    + likeRate * 0.1 + commentRate * 0.07 + shareRate * 0.08 + saveRate * 0.08
    + categoryAffinity * 0.16 + authorAffinity * 0.1 + hashtagAffinity * 0.06
    + soundAffinity * 0.05 + (followsAuthor ? 0.05 : 0) + freshness * 0.09
    + exploration + jitter - skipRate * 0.16 - reportRate * 0.35 - (seen ? 0.28 : 0);
  return { score: Number(score.toFixed(6)), reasons: reasons.slice(0, 3),
    signals: { completion, watchRatio, replayRate, likeRate, commentRate, shareRate, saveRate,
      skipRate, freshness, exploration, categoryAffinity, authorAffinity, hashtagAffinity, soundAffinity } };
}

// Home-feed scoring: same personal-affinity core as reels, re-weighted for
// feed posts (friends/follows and interests matter more, watch signals
// only exist for videos) + engagement velocity + media-type preference.
function scoreFeedPost({ post, stats = {}, affinity, followsAuthor = false,
  mutualFriend = false, ownPost = false, seen = false, mediaPreference = 0,
  sessionSeed = '', now = Date.now() }) {
  const base = scoreCandidate({
    post, stats, affinity, followsAuthor, seen: false, sessionSeed, now,
  });
  const ageHours = Math.max(0.25, (now - new Date(post.created_at).getTime()) / 3600000);
  const engagement = (stats.likes || 0) + 2 * (stats.comments || 0)
    + 3 * (stats.shares || 0) + 2 * (stats.saves || 0);
  // Velocity: engagement per hour, log-scaled so one viral post cannot
  // bury everything; decays as the post ages.
  const velocity = clamp01(Math.log1p(engagement / ageHours) / 2.2);
  const reasons = [...base.reasons];
  const addReason = (code, label) => {
    if (!reasons.some((r) => r.code === code)) reasons.unshift({ code, label });
  };
  if (mutualFriend) addReason('friend', 'From your friend');
  else if (followsAuthor) addReason('following', 'From someone you follow');
  if (velocity >= 0.45) addReason('trending', 'Getting a lot of engagement');
  if (ownPost) addReason('own', 'Your post');
  const score = base.score
    // Feed is personal-first: interests/authors outweigh freshness and
    // exploration (which dominate the reels weighting in scoreCandidate).
    + (base.signals.categoryAffinity || 0) * 0.3
    + (base.signals.authorAffinity || 0) * 0.15
    + (base.signals.hashtagAffinity || 0) * 0.1
    + (mutualFriend ? 0.22 : followsAuthor ? 0.13 : 0)
    + velocity * 0.12
    + clamp01(mediaPreference) * 0.05
    + (ownPost ? 0.04 : 0)
    - (seen ? 0.3 : 0);
  return { score: Number(score.toFixed(6)), reasons: reasons.slice(0, 3),
    signals: { ...base.signals, velocity, mutualFriend, followsAuthor } };
}

function diversify(ranked, limit = ranked.length) {
  const remaining = [...ranked]; const out = [];
  const authorCounts = new Map(); const soundCounts = new Map(); const hashtagCounts = new Map();
  while (remaining.length && out.length < limit) {
    let bestIdx = 0; let bestValue = -Infinity;
    for (let i = 0; i < remaining.length; i += 1) {
      const item = remaining[i]; const post = item.post || item;
      let penalty = Math.min(0.34, (authorCounts.get(post.user_id) || 0) * 0.17);
      if (post.sound_id) penalty += Math.min(0.24, (soundCounts.get(post.sound_id) || 0) * 0.12);
      for (const h of post.hashtags || []) penalty += Math.min(0.08, (hashtagCounts.get(h.hashtag || h) || 0) * 0.025);
      const value = item.score - penalty - (out.length < 3 ? i * 0.004 : 0);
      if (value > bestValue) { bestValue = value; bestIdx = i; }
    }
    const [picked] = remaining.splice(bestIdx, 1); out.push(picked);
    const post = picked.post || picked;
    authorCounts.set(post.user_id, (authorCounts.get(post.user_id) || 0) + 1);
    if (post.sound_id) soundCounts.set(post.sound_id, (soundCounts.get(post.sound_id) || 0) + 1);
    for (const h of post.hashtags || []) {
      const tag = h.hashtag || h;
      hashtagCounts.set(tag, (hashtagCounts.get(tag) || 0) + 1);
    }
  }
  return out;
}

async function aggregateVideoStats(prisma, postIds, opts = {}) {
  const out = new Map();
  for (const id of postIds) {
    out.set(id, { views: 0, completed: 0, completedViews: 0, likes: 0, comments: 0, shares: 0,
      saves: 0, watchEvents: 0, watchSeconds: 0, durationSeconds: 0, completionSum: 0,
      replays: 0, skips: 0, reports: 0 });
  }
  if (!postIds.length) return out;
  const since = opts.since ? new Date(opts.since) : null;
  const where = { post_id: { in: postIds }, ...(since ? { created_at: { gte: since } } : {}) };
  const groupCount = (delegate, extra = {}) => delegate.groupBy({
    by: ['post_id'], where: { ...where, ...extra }, _count: { _all: true },
  });
  const [views, completed, likes, comments, shares, saves, watch, skipped, reports] = await Promise.all([
    groupCount(prisma.postView), groupCount(prisma.postView, { completed: true }),
    groupCount(prisma.like), groupCount(prisma.comment), groupCount(prisma.share),
    groupCount(prisma.savedPost),
    prisma.reelWatchEvent.groupBy({ by: ['post_id'], where, _count: { _all: true },
      _sum: { watch_seconds: true, duration_seconds: true, completion_rate: true, replay_count: true } }).catch(() => []),
    groupCount(prisma.reelWatchEvent, { skipped: true }).catch(() => []),
    prisma.report.groupBy({ by: ['target_id'],
      where: { target_type: 'video', target_id: { in: postIds }, ...(since ? { created_at: { gte: since } } : {}) },
      _count: { _all: true } }).catch(() => []),
  ]);
  for (const r of views) if (out.has(r.post_id)) out.get(r.post_id).views = r._count._all;
  for (const r of completed) if (out.has(r.post_id)) {
    out.get(r.post_id).completed = r._count._all;
    out.get(r.post_id).completedViews = r._count._all;
  }
  for (const r of likes) if (r.post_id && out.has(r.post_id)) out.get(r.post_id).likes = r._count._all;
  for (const r of comments) if (out.has(r.post_id)) out.get(r.post_id).comments = r._count._all;
  for (const r of shares) if (out.has(r.post_id)) out.get(r.post_id).shares = r._count._all;
  for (const r of saves) if (out.has(r.post_id)) out.get(r.post_id).saves = r._count._all;
  for (const r of watch) {
    const s = out.get(r.post_id); if (!s) continue;
    s.watchEvents = r._count._all;
    s.watchSeconds = r._sum.watch_seconds || 0;
    s.durationSeconds = r._sum.duration_seconds || 0;
    s.completionSum = r._sum.completion_rate || 0;
    s.replays = r._sum.replay_count || 0;
    s.views = Math.max(s.views, s.watchEvents);
  }
  for (const r of skipped) if (out.has(r.post_id)) out.get(r.post_id).skips = r._count._all;
  for (const r of reports) if (out.has(r.target_id)) out.get(r.target_id).reports = r._count._all;
  return out;
}

async function followedAuthorIds(prisma, viewerId, authorIds) {
  if (!viewerId || !authorIds.length) return new Set();
  const rows = await prisma.follow.findMany({
    where: { follower_id: viewerId, following_id: { in: authorIds } },
    select: { following_id: true },
  });
  return new Set(rows.map((r) => r.following_id));
}

module.exports = { WEIGHTS, scoreVideo, scoreBreakdown, rankVideos, scoreCandidate, scoreFeedPost,
  diversify, aggregateVideoStats, followedAuthorIds, hash01 };
