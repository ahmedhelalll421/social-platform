// Built-in chat stickers + GIF validation.
// Stickers are original emoji-style stickers (no external assets): the
// client renders the emoji large with a gradient blob, Messenger-style.
// The allowlist is mirrored in client/src/lib/stickers.ts — keep in sync.
'use strict';

const STICKER_IDS = [
  'heart', 'laugh', 'love-eyes', 'wow', 'cry', 'angry', 'thumbs-up',
  'fire', 'party', 'clap', 'cool', 'sleepy', 'cat', 'dog', 'rocket',
  'coffee', 'star', 'check', 'wave', 'pray', 'muscle', 'kiss',
  'thinking', 'mind-blown',
];

// Hosts allowed for GIF-by-URL messages (also in CSP img-src).
// GIPHY serves from media.giphy.com, media0..media4.giphy.com, i.giphy.com.
const GIF_HOSTS = ['res.cloudinary.com', 'media.tenor.com', 'media.giphy.com', 'i.giphy.com'];
const GIF_HOST_PATTERNS = [/^media\d*\.giphy\.com$/];

function isValidSticker(id) {
  return typeof id === 'string' && STICKER_IDS.includes(id);
}

function isValidGifUrl(url) {
  if (typeof url !== 'string' || url.length > 2048) return false;
  // Device-uploaded GIFs land on Cloudinary (https) or local /uploads/.
  if (url.startsWith('/uploads/')) return true;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' &&
      (GIF_HOSTS.includes(u.hostname) || GIF_HOST_PATTERNS.some((re) => re.test(u.hostname)));
  } catch {
    return false;
  }
}

/**
 * Validate/normalize a client-sent message kind.
 * Returns { kind, body, mediaUrl, mediaKind } or { error }.
 */
function validateMessageKind({ kind, body, mediaUrl, mediaKind }) {
  const k = kind || 'text';
  if (k === 'text') return { kind: 'text', body, mediaUrl, mediaKind };
  if (k === 'sticker') {
    if (!isValidSticker(body)) return { error: 'Invalid sticker' };
    return { kind: 'sticker', body, mediaUrl: null, mediaKind: null };
  }
  if (k === 'gif') {
    if (!mediaUrl || !isValidGifUrl(mediaUrl)) {
      return { error: 'GIF URL must be an https link from Tenor, Giphy or Cloudinary' };
    }
    return { kind: 'gif', body: null, mediaUrl, mediaKind: 'gif' };
  }
  if (k === 'post_share') {
    // Reference to a post/reel; the route validates shared_post_id and
    // the sender's right to view it. Optional text rides along.
    return { kind: 'post_share', body: body || null, mediaUrl: null, mediaKind: null };
  }
  return { error: 'Invalid message kind' };
}

module.exports = { STICKER_IDS, GIF_HOSTS, isValidSticker, isValidGifUrl, validateMessageKind };
