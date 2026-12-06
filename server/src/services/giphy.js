// GIPHY GIF search proxy. The API key (env GIPHY_API_KEY) stays
// server-side; the client only ever talks to /api/gifs/*.
//
// Beta keys allow ~100 upstream calls/hour, so results are cached:
// trending for 10 minutes, searches for 2 minutes, and concurrent
// identical requests share one in-flight upstream call.
'use strict';

const API_BASE = 'https://api.giphy.com/v1/gifs';
const RATING = 'pg-13';
const TRENDING_TTL_MS = 10 * 60 * 1000;
const SEARCH_TTL_MS = 2 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 8000;

const cache = new Map(); // key -> { at, ttl, data }
const inflight = new Map(); // key -> Promise

let fetchImpl = (...args) => fetch(...args);

function trimGif(g) {
  const images = g.images || {};
  const preview = images.fixed_width || images.fixed_height || images.original || {};
  const full = images.downsized_medium || images.original || preview;
  if (!preview.url || !full.url) return null;
  return {
    id: g.id,
    title: g.title || '',
    preview_url: preview.url,
    url: full.url,
    width: parseInt(full.width, 10) || parseInt(preview.width, 10) || null,
    height: parseInt(full.height, 10) || parseInt(preview.height, 10) || null,
    preview_width: parseInt(preview.width, 10) || null,
    preview_height: parseInt(preview.height, 10) || null,
  };
}

async function fetchGiphy(path, params) {
  const key = process.env.GIPHY_API_KEY;
  if (!key) {
    const err = new Error('GIPHY_API_KEY is not configured');
    err.code = 'GIF_NOT_CONFIGURED';
    throw err;
  }
  const qs = new URLSearchParams({ api_key: key, rating: RATING, ...params });
  let res;
  try {
    res = await fetchImpl(`${API_BASE}/${path}?${qs}`, {
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      headers: { accept: 'application/json' },
    });
  } catch (e) {
    const err = new Error(`GIPHY request failed: ${e.message}`);
    err.code = 'GIF_UPSTREAM';
    throw err;
  }
  if (!res.ok) {
    const err = new Error(`GIPHY responded ${res.status}`);
    err.code = 'GIF_UPSTREAM';
    err.status = res.status;
    throw err;
  }
  const json = await res.json();
  const items = (json.data || []).map(trimGif).filter(Boolean);
  const pagination = json.pagination || {};
  return {
    items,
    total: pagination.total_count ?? items.length,
    offset: pagination.offset ?? 0,
    count: pagination.count ?? items.length,
  };
}

function cached(cacheKey, ttl, loader) {
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < hit.ttl) return Promise.resolve(hit.data);
  if (inflight.has(cacheKey)) return inflight.get(cacheKey);
  const promise = loader()
    .then((data) => {
      cache.set(cacheKey, { at: Date.now(), ttl, data });
      return data;
    })
    .finally(() => inflight.delete(cacheKey));
  inflight.set(cacheKey, promise);
  return promise;
}

function clampLimit(limit) {
  const n = parseInt(limit, 10);
  return Number.isInteger(n) ? Math.min(50, Math.max(1, n)) : 24;
}

function clampOffset(offset) {
  const n = parseInt(offset, 10);
  return Number.isInteger(n) && n > 0 ? Math.min(4999, n) : 0;
}

async function trending({ limit, offset } = {}) {
  const lim = clampLimit(limit);
  const off = clampOffset(offset);
  return cached(`trending:${lim}:${off}`, TRENDING_TTL_MS, () =>
    fetchGiphy('trending', { limit: String(lim), offset: String(off) }));
}

async function search({ q, limit, offset } = {}) {
  const query = String(q || '').trim().slice(0, 100);
  const lim = clampLimit(limit);
  const off = clampOffset(offset);
  return cached(`search:${query.toLowerCase()}:${lim}:${off}`, SEARCH_TTL_MS, () =>
    fetchGiphy('search', { q: query, limit: String(lim), offset: String(off), lang: 'en' }));
}

module.exports = {
  trending,
  search,
  trimGif,
  // Test hooks.
  _setFetch(fn) { fetchImpl = fn; },
  _clearCache() { cache.clear(); inflight.clear(); },
};
