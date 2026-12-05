// Short-lived Redis cache for hot read endpoints.
//
// All helpers are no-ops (return null / false) when Redis is unavailable,
// so the API works identically with or without Redis — just slower.
// Keys are namespaced `cache:` and values are JSON. Never throws.
'use strict';

const { getRedisClient } = require('./redis');

const TRENDING_VIDEOS_PREFIX = 'cache:trending:videos:';
const TRENDING_SEARCH_PREFIX = 'cache:trending:search:';

function trendingVideosKey(userId, page, limit) {
  return `${TRENDING_VIDEOS_PREFIX}${userId}:${page}:${limit}`;
}

function trendingSearchKey(page, limit) {
  return `${TRENDING_SEARCH_PREFIX}${page}:${limit}`;
}

async function cacheGet(key) {
  const client = getRedisClient();
  if (!client) return null;
  try {
    const raw = await client.get(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    console.error(`[cache] GET ${key} failed:`, e.message);
    return null;
  }
}

async function cacheSet(key, value, ttlSeconds) {
  const client = getRedisClient();
  if (!client) return false;
  try {
    await client.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    return true;
  } catch (e) {
    console.error(`[cache] SET ${key} failed:`, e.message);
    return false;
  }
}

async function cacheDel(key) {
  const client = getRedisClient();
  if (!client) return false;
  try {
    await client.del(key);
    return true;
  } catch (e) {
    console.error(`[cache] DEL ${key} failed:`, e.message);
    return false;
  }
}

/** Delete every key matching a pattern, via SCAN (never KEYS). */
async function cacheDelPattern(pattern) {
  const client = getRedisClient();
  if (!client) return 0;
  try {
    let cursor = '0';
    let deleted = 0;
    do {
      const [next, keys] = await client.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
      cursor = next;
      if (keys.length) deleted += await client.del(...keys);
    } while (cursor !== '0');
    return deleted;
  } catch (e) {
    console.error(`[cache] DEL pattern ${pattern} failed:`, e.message);
    return 0;
  }
}

/**
 * Invalidate all cached trending responses. Call after any write that can
 * change trending results (new post, deleted post). Fire-and-forget safe.
 */
async function invalidateTrending() {
  const a = await cacheDelPattern(`${TRENDING_VIDEOS_PREFIX}*`);
  const b = await cacheDelPattern(`${TRENDING_SEARCH_PREFIX}*`);
  if (a + b > 0) console.log(`[cache] invalidated ${a + b} trending key(s)`);
  return a + b;
}

module.exports = {
  cacheGet,
  cacheSet,
  cacheDel,
  cacheDelPattern,
  invalidateTrending,
  trendingVideosKey,
  trendingSearchKey,
};
