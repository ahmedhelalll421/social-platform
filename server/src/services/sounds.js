'use strict';

/**
 * Reusable sounds (TikTok-style).
 *
 * Audio extraction without ffmpeg: production media lives on Cloudinary,
 * which derives an audio-only MP3 from a stored video with the f_mp3
 * transformation — the derived URL is what we store as audio_url, and
 * Cloudinary extracts + CDN-caches it on first play. Local-disk uploads
 * (dev/tests) keep the source video URL; browsers play its audio track
 * through an <audio> element just fine.
 *
 * Playback model: a reel that reuses a sound keeps its own video file;
 * the client plays the sound as a synced <audio> track and mixes the
 * original audio volume per edit_meta. No re-encode on the 512MB free
 * tier, and volume/trim stay adjustable.
 */
const prisma = require('../db/prisma');
const { authorSummary } = require('../utils/users');
const { isCloudinaryUrl, parseCloudinaryUrl } = require('./storage');
const { classifyText } = require('./interests');

/** Audio-only delivery URL for a stored video URL. */
function audioUrlFor(videoUrl) {
  if (!videoUrl) return videoUrl;
  if (isCloudinaryUrl(videoUrl)) {
    const parsed = parseCloudinaryUrl(videoUrl);
    if (parsed && parsed.resourceType === 'video') {
      return videoUrl
        .replace('/video/upload/', '/video/upload/f_mp3,ac_mp3/')
        .replace(/\.[a-z0-9]+$/i, '.mp3');
    }
  }
  return videoUrl;
}

/** Poster frame URL at `seconds` for a Cloudinary video (cover picker). */
function coverUrlFor(videoUrl, seconds) {
  if (!videoUrl || !isCloudinaryUrl(videoUrl)) return null;
  const t = Math.max(0, Math.min(3600, Number(seconds) || 0));
  return videoUrl
    .replace('/video/upload/', `/video/upload/so_${t.toFixed(1)},w_720,c_limit,f_jpg,q_auto/`)
    .replace(/\.[a-z0-9]+$/i, '.jpg');
}

async function serializeSound(sound, usageCount, extra = {}) {
  if (!sound) return null;
  const creator = sound.creator || (sound.creator_id ? await prisma.user.findUnique({
    where: { id: sound.creator_id },
    select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
  }) : null);
  const usage = usageCount !== undefined
    ? usageCount
    : await prisma.post.count({ where: { sound_id: sound.id, is_draft: false } });
  return {
    id: sound.id,
    title: sound.title,
    audio_url: sound.audio_url,
    cover_url: sound.cover_url,
    duration: sound.duration,
    source_post_id: sound.source_post_id,
    creator: creator ? authorSummary(creator) : {
      id: null, username: 'social', display_name: 'Social',
      avatar_url: null, is_verified: true,
    },
    usage_count: usage,
    category: sound.category || 'original',
    mood: sound.mood || null,
    tags: sound.tags ? String(sound.tags).split(',').map((x) => x.trim()).filter(Boolean) : [],
    source_type: sound.source_type || 'original',
    license: sound.license || (sound.source_type === 'generated'
      ? 'Generated in-app royalty-free loop' : 'Original user audio'),
    attribution: sound.attribution || null,
    is_generated: sound.source_type === 'generated',
    is_original: sound.source_type !== 'generated',
    favorite_count: extra.favorite_count || 0,
    is_favorited: !!extra.is_favorited,
    recent_uses_24h: extra.recent_uses_24h || 0,
    recent_uses_7d: extra.recent_uses_7d || 0,
    recent_views_7d: extra.recent_views_7d || 0,
    velocity_score: extra.velocity_score || 0,
    rising: !!extra.rising,
    rank: extra.rank || null,
    next_milestone: extra.next_milestone || null,
    created_at: sound.created_at,
  };
}

/** Batched soundForPost for a page of posts: 3 queries total, not 3/post. */
async function soundsForPosts(posts) {
  const out = new Map();
  const soundIds = [...new Set(posts.map((x) => x.sound_id).filter(Boolean))];
  if (!soundIds.length) return out;
  const sounds = await prisma.sound.findMany({ where: { id: { in: soundIds } } });
  const creatorIds = [...new Set(sounds.map((x) => x.creator_id).filter(Boolean))];
  const [creators, usageRows] = await Promise.all([
    creatorIds.length
      ? prisma.user.findMany({
        where: { id: { in: creatorIds } },
        select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
      })
      : Promise.resolve([]),
    prisma.post.groupBy({
      by: ['sound_id'], where: { sound_id: { in: soundIds }, is_draft: false }, _count: { _all: true },
    }),
  ]);
  const creatorById = new Map(creators.map((c) => [c.id, c]));
  const usageById = new Map(usageRows.map((r) => [r.sound_id, r._count._all]));
  const byId = new Map();
  for (const sound of sounds) {
    byId.set(sound.id, await serializeSound(
      { ...sound, creator: creatorById.get(sound.creator_id) || null },
      usageById.get(sound.id) || 0
    ));
  }
  for (const post of posts) {
    const base = post.sound_id ? byId.get(post.sound_id) : null;
    out.set(post.id, base
      ? { ...base, is_original_for_post: base.source_post_id === post.id }
      : null);
  }
  return out;
}

/** Sound identity block embedded in a post/reel payload (or null). */
async function soundForPost(post) {
  if (!post || !post.sound_id) return null;
  const sound = await prisma.sound.findUnique({ where: { id: post.sound_id } });
  if (!sound) return null;
  const out = await serializeSound(sound);
  out.is_original_for_post = sound.source_post_id === post.id;
  return out;
}

/**
 * Register a published reel's own audio as its original sound and link
 * the post to it. Idempotent per source post.
 */
async function ensureOriginalSound({ postId, userId, username, videoUrl, thumbnailUrl, duration, caption }) {
  const existing = await prisma.sound.findUnique({ where: { source_post_id: postId } });
  if (existing) {
    await prisma.post.update({ where: { id: postId }, data: { sound_id: existing.id } }).catch(() => {});
    return existing;
  }
  const categories = [...classifyText(caption || '').keys()];
  const sound = await prisma.sound.create({
    data: {
      creator_id: userId,
      title: `Original sound — @${username}`,
      audio_url: audioUrlFor(videoUrl),
      cover_url: thumbnailUrl || coverUrlFor(videoUrl, 1),
      duration: duration || null,
      source_post_id: postId,
      category: categories[0] || 'original',
      mood: categories.includes('comedy') ? 'funny' : categories.includes('fitness') ? 'energetic' : null,
      tags: categories.join(',') || null,
      source_type: 'original',
      license: 'Original user audio',
      attribution: `@${username}`,
    },
  });
  await prisma.post.update({ where: { id: postId }, data: { sound_id: sound.id } });
  return sound;
}

const FILTERS = ['none', 'vivid', 'warm', 'cool', 'mono', 'sepia', 'bright', 'contrast',
  'golden', 'rose', 'ocean', 'noir', 'pastel', 'dramatic'];
const EFFECTS = ['none', 'sparkle', 'hearts', 'vignette', 'grain', 'neon', 'confetti'];
const TRANSITIONS = ['none', 'fade', 'zoom', 'slide', 'blur'];
const FONTS = ['sans', 'serif', 'mono', 'rounded', 'bold'];
const ANIMATIONS = ['none', 'pop', 'typewriter', 'fade', 'bounce'];
const VOICE_EFFECTS = ['none', 'deep', 'chipmunk', 'robot', 'echo'];

/**
 * Sanitize studio edit metadata (JSON string from the client) into a
 * safe, bounded object. Returns null for empty/invalid input.
 */
function sanitizeEditMeta(raw) {
  if (!raw) return null;
  let meta;
  try { meta = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (_) { return null; }
  if (!meta || typeof meta !== 'object') return null;
  const num = (v, min, max, dflt) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
  };
  const color = (v, dflt = '#ffffff') => (/^#[0-9a-fA-F]{6}$/.test(v || '') ? v : dflt);
  const safeUrl = (v) => {
    const url = String(v || '');
    return /^(https:\/\/|generated:\/\/|\/uploads\/)/.test(url) && url.length <= 1000 ? url : null;
  };
  const overlays = Array.isArray(meta.overlays)
    ? meta.overlays.slice(0, 30).map((o) => ({
        type: ['sticker', 'gif'].includes(o && o.type) ? o.type : 'text',
        text: String((o && o.text) || '').slice(0, 120),
        url: o && o.type === 'gif' ? safeUrl(o.url) : null,
        x: num(o && o.x, 0, 100, 50),
        y: num(o && o.y, 0, 100, 50),
        size: num(o && o.size, 12, 160, 32),
        color: color(o && o.color),
        background: o && o.background ? color(o.background, '#000000') : null,
        font: FONTS.includes(o && o.font) ? o.font : 'sans',
        animation: ANIMATIONS.includes(o && o.animation) ? o.animation : 'none',
        start: num(o && o.start, 0, 3600, 0),
        end: o && o.end == null ? null : num(o.end, 0, 3600, null),
      })).filter((o) => o.text || o.url)
    : [];
  const clips = Array.isArray(meta.clips)
    ? meta.clips.slice(0, 10).map((c, i) => ({
        media_index: Math.round(num(c && c.media_index, 0, 9, i)),
        trim_start: num(c && c.trim_start, 0, 3600, 0),
        trim_end: c && c.trim_end == null ? null : num(c.trim_end, 0, 3600, null),
        speed: [0.5, 0.75, 1, 1.25, 1.5, 2].includes(Number(c && c.speed)) ? Number(c.speed) : 1,
        transition: TRANSITIONS.includes(c && c.transition) ? c.transition : 'none',
        filter: FILTERS.includes(c && c.filter) ? c.filter : 'none',
      })).filter((c) => c.trim_end == null || c.trim_end > c.trim_start)
    : [];
  const drawing = Array.isArray(meta.drawing)
    ? meta.drawing.slice(0, 30).map((path) => ({
        color: color(path && path.color, '#ff2d55'),
        width: num(path && path.width, 1, 18, 5),
        points: Array.isArray(path && path.points)
          ? path.points.slice(0, 250).map((pt) => ({
              x: num(pt && pt.x, 0, 100, 50), y: num(pt && pt.y, 0, 100, 50),
            }))
          : [],
      })).filter((path) => path.points.length > 1)
    : [];
  const out = {
    version: 2,
    trim_start: num(meta.trim_start, 0, 3600, 0),
    trim_end: meta.trim_end == null ? null : num(meta.trim_end, 0, 3600, null),
    speed: [0.5, 0.75, 1, 1.25, 1.5, 2].includes(Number(meta.speed)) ? Number(meta.speed) : 1,
    speed_ramp: meta.speed_ramp && typeof meta.speed_ramp === 'object' ? {
      from: num(meta.speed_ramp.from, 0.5, 2, 1),
      to: num(meta.speed_ramp.to, 0.5, 2, 1),
    } : null,
    filter: FILTERS.includes(meta.filter) ? meta.filter : 'none',
    effect: EFFECTS.includes(meta.effect) ? meta.effect : 'none',
    beauty: num(meta.beauty, 0, 1, 0),
    zoom: num(meta.zoom, 1, 3, 1),
    overlays,
    clips,
    drawing,
    sound_volume: num(meta.sound_volume, 0, 1, 1),
    original_volume: num(meta.original_volume, 0, 1, 0),
    voiceover_url: safeUrl(meta.voiceover_url),
    voiceover_volume: num(meta.voiceover_volume, 0, 1, 1),
    voice_effect: VOICE_EFFECTS.includes(meta.voice_effect) ? meta.voice_effect : 'none',
    cover_time: meta.cover_time == null ? null : num(meta.cover_time, 0, 3600, null),
    cover_text: String(meta.cover_text || '').slice(0, 80),
  };
  if (out.trim_end != null && out.trim_end <= out.trim_start) out.trim_end = null;
  return out;
}

function parseEditMeta(post) {
  if (!post || !post.edit_meta) return null;
  try {
    return JSON.parse(post.edit_meta);
  } catch (_) {
    return null;
  }
}

module.exports = {
  audioUrlFor,
  coverUrlFor,
  serializeSound,
  soundForPost,
  soundsForPosts,
  ensureOriginalSound,
  sanitizeEditMeta,
  parseEditMeta,
  FILTERS, EFFECTS, TRANSITIONS,
};
