'use strict';

/**
 * Interest taxonomy + audience insights.
 *
 * Signals are first-party only: watch time/completion, likes, comments,
 * shares, saves, follows, searches, hashtags, sounds and groups. Scores
 * decay with a 30-day half-life-ish curve. Users who turn personalized
 * ads/interests off are excluded from insights, segments and exports.
 */
const prisma = require('../db/prisma');

const CATEGORIES = {
  fitness: { label: 'Fitness · لياقة وجيم', keywords: ['fitness', 'gym', 'workout', 'muscle', 'protein', 'جيم', 'تمرين', 'عضلات', 'لياقة', 'كمال اجسام', 'بروتين'] },
  comedy: { label: 'Comedy · كوميديا', keywords: ['comedy', 'funny', 'meme', 'ضحك', 'كوميديا', 'نكتة', 'ميم'] },
  music: { label: 'Music · موسيقى', keywords: ['music', 'song', 'beat', 'dance', 'موسيقى', 'اغنية', 'أغنية', 'رقص', 'ايقاع', 'إيقاع'] },
  nursing_education: { label: 'Nursing & Education · تمريض وتعليم', keywords: ['nursing', 'nurse', 'medical', 'anatomy', 'education', 'study', 'تمريض', 'ممرض', 'تشريح', 'طب', 'تعليم', 'دراسة', 'مذاكرة'] },
  food: { label: 'Food · أكل وطبخ', keywords: ['food', 'recipe', 'cooking', 'chef', 'اكل', 'أكل', 'طبخ', 'وصفة', 'مطبخ'] },
  travel: { label: 'Travel · سفر', keywords: ['travel', 'trip', 'tourism', 'سفر', 'رحلة', 'سياحة'] },
  fashion_beauty: { label: 'Fashion & Beauty · موضة وجمال', keywords: ['fashion', 'beauty', 'makeup', 'style', 'موضة', 'مكياج', 'جمال', 'ستايل'] },
  gaming: { label: 'Gaming · ألعاب', keywords: ['gaming', 'game', 'gamer', 'العاب', 'ألعاب', 'جيمينج'] },
  technology: { label: 'Technology · تقنية', keywords: ['technology', 'tech', 'phone', 'ai', 'تقنية', 'تكنولوجيا', 'هاتف', 'ذكاء اصطناعي'] },
  sports: { label: 'Sports · رياضة', keywords: ['football', 'soccer', 'sport', 'كرة', 'كورة', 'رياضة', 'مباراة'] },
  movies: { label: 'Movies & Series · أفلام ومسلسلات', keywords: ['movie', 'film', 'series', 'cinema', 'فيلم', 'مسلسل', 'سينما'] },
  business: { label: 'Business · بيزنس', keywords: ['business', 'marketing', 'money', 'startup', 'بيزنس', 'تسويق', 'فلوس', 'مشروع'] },
  nature: { label: 'Nature · طبيعة', keywords: ['nature', 'sea', 'mountain', 'طبيعة', 'بحر', 'جبل'] },
  pets: { label: 'Pets · حيوانات أليفة', keywords: ['cat', 'dog', 'pet', 'قطة', 'كلب', 'حيوان'] },
  cars: { label: 'Cars · عربيات', keywords: ['car', 'cars', 'auto', 'عربية', 'سيارة', 'عربيات'] },
  cinematic: { label: 'Cinematic · سينمائي', keywords: ['cinematic', 'drama', 'سينمائي', 'دراما'] },
};

function normalizeText(value) {
  return String(value || '').toLowerCase().replace(/[#@_]+/g, ' ');
}

function classifyText(value) {
  const text = normalizeText(value);
  const out = new Map();
  if (!text.trim()) return out;
  for (const [key, cat] of Object.entries(CATEGORIES)) {
    let hits = 0;
    for (const kw of cat.keywords) {
      if (text.includes(kw.toLowerCase())) hits += 1;
    }
    if (hits) out.set(key, Math.min(1, 0.55 + hits * 0.22));
  }
  return out;
}

function classifyPost(post) {
  const parts = [post?.caption || ''];
  if (Array.isArray(post?.hashtags)) parts.push(post.hashtags.map((h) => h.hashtag || h).join(' '));
  if (post?.sound) parts.push(post.sound.title || '', post.sound.category || '', post.sound.mood || '', post.sound.tags || '');
  if (post?.group) parts.push(post.group.name || '', post.group.description || '');
  const out = classifyText(parts.join(' '));
  const soundCategory = post?.sound?.category;
  if (soundCategory && CATEGORIES[soundCategory]) {
    out.set(soundCategory, Math.max(out.get(soundCategory) || 0, 0.9));
  }
  return out;
}

function decay(at, now = Date.now()) {
  const ageDays = Math.max(0, (now - new Date(at).getTime()) / 86400000);
  return Math.exp(-ageDays / 30);
}

function cairoHour(date) {
  try {
    return Number(new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Cairo', hour: '2-digit', hourCycle: 'h23',
    }).format(new Date(date)));
  } catch {
    return new Date(date).getUTCHours();
  }
}

const postSelect = {
  id: true, user_id: true, caption: true, media_type: true, sound_id: true, created_at: true,
  hashtags: { select: { hashtag: true } },
  sound: { select: { id: true, title: true, category: true, mood: true, tags: true, creator_id: true } },
  group: { select: { name: true, description: true } },
};

async function userSettings(userId) {
  return prisma.userSetting.findUnique({ where: { user_id: userId } }).catch(() => null);
}

async function collectSignals(userId, since) {
  const dateWhere = { gte: since };
  const [watch, views, likes, comments, shares, saves, follows, searches, memberships] = await Promise.all([
    prisma.reelWatchEvent.findMany({
      where: { user_id: userId, created_at: dateWhere },
      include: { post: { select: postSelect } },
      orderBy: { created_at: 'desc' }, take: 1000,
    }).catch(() => []),
    prisma.postView.findMany({
      where: { user_id: userId, created_at: dateWhere },
      include: { post: { select: postSelect } },
      orderBy: { created_at: 'desc' }, take: 500,
    }),
    prisma.like.findMany({
      where: { user_id: userId, post_id: { not: null }, created_at: dateWhere },
      include: { post: { select: postSelect } }, orderBy: { created_at: 'desc' }, take: 500,
    }),
    prisma.comment.findMany({
      where: { user_id: userId, created_at: dateWhere },
      include: { post: { select: postSelect } }, orderBy: { created_at: 'desc' }, take: 500,
    }),
    prisma.share.findMany({
      where: { user_id: userId, created_at: dateWhere },
      include: { post: { select: postSelect } }, orderBy: { created_at: 'desc' }, take: 300,
    }),
    prisma.savedPost.findMany({
      where: { user_id: userId, created_at: dateWhere },
      include: { post: { select: postSelect } }, orderBy: { created_at: 'desc' }, take: 300,
    }),
    prisma.follow.findMany({
      where: { follower_id: userId, created_at: dateWhere },
      select: { following_id: true, created_at: true }, orderBy: { created_at: 'desc' }, take: 200,
    }),
    prisma.searchEvent.findMany({
      where: { user_id: userId, created_at: dateWhere },
      orderBy: { created_at: 'desc' }, take: 300,
    }).catch(() => []),
    prisma.groupMember.findMany({
      where: { user_id: userId, status: 'active' },
      include: { group: { select: { name: true, description: true } } }, take: 100,
    }),
  ]);

  const followedPosts = follows.length
    ? await prisma.post.findMany({
      where: { user_id: { in: follows.map((f) => f.following_id) }, is_draft: false, created_at: dateWhere },
      select: postSelect, orderBy: { created_at: 'desc' }, take: 300,
    })
    : [];

  const signals = [];
  const addPost = (post, weight, at, type, extra = {}) => {
    if (!post) return;
    signals.push({ categories: classifyPost(post), weight, at, type, post, ...extra });
  };
  for (const e of watch) {
    const completion = Math.max(0, Math.min(1.5, e.completion_rate || 0));
    const weight = e.skipped ? -1.2 : 0.6 + completion * 2.4 + Math.min(2, e.replay_count || 0) * 1.1;
    addPost(e.post, weight, e.created_at, 'watch', { watch: e });
  }
  // Legacy views only add a little; detailed watch events carry the signal.
  for (const e of views) addPost(e.post, e.completed ? 1.1 : 0.35, e.created_at, 'view');
  for (const e of likes) addPost(e.post, 2.2, e.created_at, 'like');
  for (const e of comments) addPost(e.post, 3, e.created_at, 'comment', { text: e.body });
  for (const e of shares) addPost(e.post, 3.6, e.created_at, 'share');
  for (const e of saves) addPost(e.post, 3.2, e.created_at, 'save');
  for (const p of followedPosts) addPost(p, 0.55, p.created_at, 'follow');
  for (const e of searches) {
    signals.push({ categories: classifyText(e.query), weight: 2.4, at: e.created_at, type: 'search', text: e.query });
  }
  for (const m of memberships) {
    signals.push({
      categories: classifyText(`${m.group?.name || ''} ${m.group?.description || ''}`),
      weight: 1.6, at: m.created_at || new Date(), type: 'group',
    });
  }
  return { signals, watch, views, likes, comments, shares, saves, follows, searches };
}

function summarizeSignals(signals, now = Date.now()) {
  const raw = new Map();
  const recent = new Map();
  const prior = new Map();
  const authors = new Map();
  const hashtags = new Map();
  const sounds = new Map();
  const contentTypes = { reels: 0, posts: 0, stories: 0 };
  const hours = Array.from({ length: 24 }, () => 0);
  let arabic = 0;
  let latin = 0;

  for (const s of signals) {
    const d = decay(s.at, now);
    const ageDays = (now - new Date(s.at).getTime()) / 86400000;
    hours[cairoHour(s.at)] += Math.max(0.2, Math.abs(s.weight)) * d;
    const text = `${s.post?.caption || ''} ${s.text || ''}`;
    arabic += (text.match(/[\u0600-\u06FF]/g) || []).length;
    latin += (text.match(/[A-Za-z]/g) || []).length;
    if (s.post) {
      if (s.post.media_type === 'video') contentTypes.reels += Math.max(0, s.weight) * d;
      else contentTypes.posts += Math.max(0, s.weight) * d;
      if (s.weight > 0) {
        authors.set(s.post.user_id, (authors.get(s.post.user_id) || 0) + s.weight * d);
        for (const h of s.post.hashtags || []) {
          const tag = h.hashtag || h;
          hashtags.set(tag, (hashtags.get(tag) || 0) + s.weight * d);
        }
        if (s.post.sound_id) sounds.set(s.post.sound_id, (sounds.get(s.post.sound_id) || 0) + s.weight * d);
      }
    }
    for (const [cat, strength] of s.categories.entries()) {
      const value = s.weight * strength * d;
      raw.set(cat, (raw.get(cat) || 0) + value);
      if (ageDays <= 7) recent.set(cat, (recent.get(cat) || 0) + value);
      else if (ageDays <= 30) prior.set(cat, (prior.get(cat) || 0) + value);
    }
  }

  const interests = [...raw.entries()]
    .filter(([, v]) => v > 0.05)
    .map(([key, value]) => ({
      key,
      label: CATEGORIES[key]?.label || key,
      score: Math.round(100 * (1 - Math.exp(-Math.max(0, value) / 10))),
      raw_score: Number(value.toFixed(3)),
      recent_score: Number((recent.get(key) || 0).toFixed(3)),
      prior_score: Number((prior.get(key) || 0).toFixed(3)),
      trend: (recent.get(key) || 0) > (prior.get(key) || 0) * 0.45 ? 'rising' : 'steady',
    }))
    .sort((a, b) => b.score - a.score || b.raw_score - a.raw_score);

  const totalType = contentTypes.reels + contentTypes.posts + contentTypes.stories;
  const bestTimes = hours
    .map((score, hour) => ({ hour, label: `${String(hour).padStart(2, '0')}:00`, score: Number(score.toFixed(2)) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  return {
    interests,
    authors, hashtags, sounds,
    contentTypes: {
      reels: totalType ? Math.round((contentTypes.reels / totalType) * 100) : 0,
      posts: totalType ? Math.round((contentTypes.posts / totalType) * 100) : 0,
      stories: totalType ? Math.round((contentTypes.stories / totalType) * 100) : 0,
    },
    bestTimes,
    language: arabic === 0 && latin === 0 ? 'unknown' : arabic >= latin ? 'arabic' : 'english',
    language_mix: {
      arabic: arabic + latin ? Math.round((arabic / (arabic + latin)) * 100) : 0,
      english: arabic + latin ? Math.round((latin / (arabic + latin)) * 100) : 0,
    },
  };
}

async function getUserInsights(userId, opts = {}) {
  const now = opts.now || Date.now();
  const [user, settings, followerCount, followingCount, postCount, storyViews] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true, username: true, display_name: true, avatar_url: true, is_verified: true,
        role: true, created_at: true, last_seen_at: true, deleted_at: true,
      },
    }),
    userSettings(userId),
    prisma.follow.count({ where: { following_id: userId } }),
    prisma.follow.count({ where: { follower_id: userId } }),
    prisma.post.count({ where: { user_id: userId, is_draft: false } }),
    prisma.storyView.count({ where: { viewer_id: userId } }).catch(() => 0),
  ]);
  if (!user || user.deleted_at) return null;
  const optedOut = settings?.personalized_ads === false;
  const base = {
    user,
    opted_out: optedOut,
    personalized_ads: !optedOut,
    followers: followerCount,
    following: followingCount,
    posts: postCount,
    joined_at: user.created_at,
  };
  if (optedOut) {
    return {
      ...base, interests: [], activity_level: 'opted_out', best_times: [],
      engagement: {}, content_types: { reels: 0, posts: 0, stories: 0 },
      language: 'unknown', language_mix: { arabic: 0, english: 0 },
      top_hashtags: [], top_sounds: [], top_authors: [],
    };
  }

  const resetAt = settings?.interests_reset_at ? new Date(settings.interests_reset_at).getTime() : 0;
  const since = new Date(Math.max(now - 90 * 86400000, resetAt));
  const data = await collectSignals(userId, since);
  const summary = summarizeSignals(data.signals, now);
  summary.contentTypes.stories = storyViews ? Math.min(35, storyViews) : 0;
  const typeTotal = summary.contentTypes.reels + summary.contentTypes.posts + summary.contentTypes.stories;
  if (typeTotal && summary.contentTypes.stories) {
    for (const k of Object.keys(summary.contentTypes)) {
      summary.contentTypes[k] = Math.round((summary.contentTypes[k] / typeTotal) * 100);
    }
  }

  const last30 = now - 30 * 86400000;
  const recentSignals = data.signals.filter((s) => new Date(s.at).getTime() >= last30);
  const watchSeconds = data.watch.reduce((a, e) => a + (e.watch_seconds || 0), 0);
  const completions = data.watch.length
    ? data.watch.reduce((a, e) => a + Math.min(1, e.completion_rate || 0), 0) / data.watch.length
    : 0;
  const watchedPosts = new Set(data.watch.map((e) => e.post_id)).size || new Set(data.views.map((e) => e.post_id)).size;
  const engagementActions = data.likes.length + data.comments.length + data.shares.length + data.saves.length;
  const activityScore = recentSignals.length + watchSeconds / 60;
  const activityLevel = activityScore >= 120 ? 'power' : activityScore >= 45 ? 'high' : activityScore >= 12 ? 'medium' : 'low';

  const topHashtags = [...summary.hashtags.entries()]
    .sort((a, b) => b[1] - a[1]).slice(0, 10)
    .map(([tag, score]) => ({ tag, score: Number(score.toFixed(2)) }));
  const soundIds = [...summary.sounds.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id]) => id);
  const soundRows = soundIds.length
    ? await prisma.sound.findMany({ where: { id: { in: soundIds } }, select: { id: true, title: true, category: true, mood: true } })
    : [];
  const authorIds = [...summary.authors.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id]) => id);
  const authorRows = authorIds.length
    ? await prisma.user.findMany({
      where: { id: { in: authorIds } },
      select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
    })
    : [];

  return {
    ...base,
    interests: summary.interests,
    activity_level: activityLevel,
    activity_score: Math.round(activityScore),
    best_times: summary.bestTimes,
    engagement: {
      watch_events: data.watch.length,
      watch_minutes: Number((watchSeconds / 60).toFixed(1)),
      avg_completion_rate: Number(completions.toFixed(3)),
      replay_count: data.watch.reduce((a, e) => a + (e.replay_count || 0), 0),
      skip_rate: data.watch.length ? Number((data.watch.filter((e) => e.skipped).length / data.watch.length).toFixed(3)) : 0,
      likes: data.likes.length,
      comments: data.comments.length,
      shares: data.shares.length,
      saves: data.saves.length,
      searches: data.searches.length,
      engagement_rate: watchedPosts ? Number((engagementActions / watchedPosts).toFixed(3)) : 0,
    },
    content_types: summary.contentTypes,
    language: summary.language,
    language_mix: summary.language_mix,
    top_hashtags: topHashtags,
    top_sounds: soundRows.map((s) => ({ ...s, score: Number((summary.sounds.get(s.id) || 0).toFixed(2)) })),
    top_authors: authorRows.map((a) => ({ ...a, score: Number((summary.authors.get(a.id) || 0).toFixed(2)) })),
    _affinity: {
      categories: new Map(summary.interests.map((i) => [i.key, i.score / 100])),
      authors: summary.authors,
      hashtags: summary.hashtags,
      sounds: summary.sounds,
    },
  };
}

const affinityCache = new Map();
function clearAffinityCache(userId) {
  if (userId) affinityCache.delete(userId);
  else affinityCache.clear();
}

async function getViewerAffinity(userId) {
  const cached = affinityCache.get(userId);
  if (cached && Date.now() - cached.at < 30000) return cached.value;
  const settings = await userSettings(userId);
  let value;
  if (settings?.personalized_ads === false) {
    value = { optedOut: true, categories: new Map(), authors: new Map(), hashtags: new Map(), sounds: new Map() };
  } else {
    const insights = await getUserInsights(userId);
    value = !insights || insights.opted_out
      ? { optedOut: true, categories: new Map(), authors: new Map(), hashtags: new Map(), sounds: new Map() }
      : { optedOut: false, ...insights._affinity };
  }
  affinityCache.set(userId, { at: Date.now(), value });
  return value;
}

function publicInsights(insights) {
  if (!insights) return null;
  const { _affinity, ...rest } = insights;
  return rest;
}

async function getAudience(filters = {}) {
  const where = { deleted_at: null, is_active: true, is_banned: false };
  if (filters.verified === 'true' || filters.verified === true) where.is_verified = true;
  if (filters.verified === 'false' || filters.verified === false) where.is_verified = false;
  if (filters.joined_after) where.created_at = { ...(where.created_at || {}), gte: new Date(filters.joined_after) };
  if (filters.joined_before) where.created_at = { ...(where.created_at || {}), lte: new Date(filters.joined_before) };
  const users = await prisma.user.findMany({
    where, select: { id: true }, orderBy: { last_seen_at: 'desc' }, take: 300,
  });
  const profiles = [];
  for (const u of users) {
    const insight = await getUserInsights(u.id);
    if (!insight || insight.opted_out) continue;
    if (filters.min_followers && insight.followers < Number(filters.min_followers)) continue;
    if (filters.activity && insight.activity_level !== filters.activity) continue;
    if (filters.interest) {
      const hit = insight.interests.find((i) => i.key === filters.interest);
      if (!hit || hit.score < Number(filters.min_score || 1)) continue;
      insight.matched_interest = hit;
    }
    profiles.push(publicInsights(insight));
  }

  const segments = Object.entries(CATEGORIES).map(([key, cat]) => {
    const members = profiles.filter((p) => p.interests.some((i) => i.key === key && i.score >= 15));
    const recent = members.reduce((a, p) => a + (p.interests.find((i) => i.key === key)?.recent_score || 0), 0);
    const prior = members.reduce((a, p) => a + (p.interests.find((i) => i.key === key)?.prior_score || 0), 0);
    return {
      key,
      label: cat.label,
      size: members.length,
      growth_pct: prior > 0 ? Math.round(((recent - prior * 0.35) / Math.max(1, prior)) * 100) : (recent > 0 ? 100 : 0),
      avg_engagement_rate: members.length
        ? Number((members.reduce((a, p) => a + (p.engagement.engagement_rate || 0), 0) / members.length).toFixed(3))
        : 0,
      avg_score: members.length
        ? Math.round(members.reduce((a, p) => a + (p.interests.find((i) => i.key === key)?.score || 0), 0) / members.length)
        : 0,
    };
  }).filter((s) => s.size > 0).sort((a, b) => b.size - a.size || b.growth_pct - a.growth_pct);

  return {
    total_users_scanned: users.length,
    eligible_users: profiles.length,
    segments,
    users: profiles.sort((a, b) => (b.matched_interest?.score || b.activity_score || 0) - (a.matched_interest?.score || a.activity_score || 0)),
    taxonomy: Object.entries(CATEGORIES).map(([key, v]) => ({ key, label: v.label })),
  };
}

module.exports = {
  CATEGORIES,
  classifyText,
  classifyPost,
  summarizeSignals,
  getUserInsights,
  getViewerAffinity,
  clearAffinityCache,
  publicInsights,
  getAudience,
};
