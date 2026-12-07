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

async function serializeSound(sound, usageCount) {
  if (!sound) return null;
  const creator = sound.creator || (await prisma.user.findUnique({
    where: { id: sound.creator_id },
    select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
  }));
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
    creator: authorSummary(creator),
    usage_count: usage,
    is_original: true,
    created_at: sound.created_at,
  };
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
async function ensureOriginalSound({ postId, userId, username, videoUrl, thumbnailUrl, duration }) {
  const existing = await prisma.sound.findUnique({ where: { source_post_id: postId } });
  if (existing) {
    await prisma.post.update({ where: { id: postId }, data: { sound_id: existing.id } }).catch(() => {});
    return existing;
  }
  const sound = await prisma.sound.create({
    data: {
      creator_id: userId,
      title: `Original sound · الصوت الأصلي — @${username}`,
      audio_url: audioUrlFor(videoUrl),
      cover_url: thumbnailUrl || coverUrlFor(videoUrl, 1),
      duration: duration || null,
      source_post_id: postId,
    },
  });
  await prisma.post.update({ where: { id: postId }, data: { sound_id: sound.id } });
  return sound;
}

const FILTERS = ['none', 'vivid', 'warm', 'cool', 'mono', 'sepia', 'bright', 'contrast'];

/**
 * Sanitize studio edit metadata (JSON string from the client) into a
 * safe, bounded object. Returns null for empty/invalid input.
 */
function sanitizeEditMeta(raw) {
  if (!raw) return null;
  let meta;
  try {
    meta = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch (_) {
    return null;
  }
  if (!meta || typeof meta !== 'object') return null;
  const num = (v, min, max, dflt) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
  };
  const overlays = Array.isArray(meta.overlays)
    ? meta.overlays.slice(0, 20).map((o) => ({
        type: o && o.type === 'sticker' ? 'sticker' : 'text',
        text: String((o && o.text) || '').slice(0, 80),
        x: num(o && o.x, 0, 100, 50),
        y: num(o && o.y, 0, 100, 50),
        size: num(o && o.size, 12, 96, 32),
        color: /^#[0-9a-fA-F]{6}$/.test((o && o.color) || '') ? o.color : '#ffffff',
      })).filter((o) => o.text)
    : [];
  const out = {
    trim_start: num(meta.trim_start, 0, 3600, 0),
    trim_end: meta.trim_end == null ? null : num(meta.trim_end, 0, 3600, null),
    speed: [0.5, 1, 1.5, 2].includes(Number(meta.speed)) ? Number(meta.speed) : 1,
    filter: FILTERS.includes(meta.filter) ? meta.filter : 'none',
    overlays,
    sound_volume: num(meta.sound_volume, 0, 1, 1),
    original_volume: num(meta.original_volume, 0, 1, 0),
    cover_time: meta.cover_time == null ? null : num(meta.cover_time, 0, 3600, null),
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
  ensureOriginalSound,
  sanitizeEditMeta,
  parseEditMeta,
  FILTERS,
};
