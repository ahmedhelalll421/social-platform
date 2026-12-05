// Redis client singleton.
//
// Configuration: REDIS_URL (e.g. redis://localhost:6379, or
// redis://:password@host:6379/0). When REDIS_URL is unset, every helper in
// this module degrades gracefully: getRedisClient() returns null and
// callers fall back to the pre-Redis in-memory behaviour. Redis is never
// allowed to crash the server at boot or per request — connection errors
// are logged (throttled) and callers treat Redis as unavailable.
//
// A separate connection factory (createQueueConnection) exists for BullMQ,
// which requires maxRetriesPerRequest: null on its connections.
'use strict';

const Redis = require('ioredis');

let client = null;
let warnedAt = 0;

function redisEnabled() {
  return !!process.env.REDIS_URL;
}

function logConnError(err) {
  const now = Date.now();
  if (now - warnedAt > 60 * 1000) {
    warnedAt = now;
    console.error(`[redis] connection error (REDIS_URL=${process.env.REDIS_URL ? 'set' : 'unset'}): ${err.message}`);
  }
}

/**
 * Lazily creates (or returns) the shared ioredis client.
 * Returns null when REDIS_URL is unset. Never throws for a missing or
 * unreachable Redis — the client is created with lazyConnect and errors
 * surface on use, where callers handle them.
 */
function getRedisClient() {
  if (client) return client;
  if (!process.env.REDIS_URL) {
    if (!getRedisClient._warnedUnset) {
      getRedisClient._warnedUnset = true;
      console.warn('[redis] REDIS_URL is not set — using in-memory fallbacks (rate limiting, caching and background jobs run locally, not shared across instances). Set REDIS_URL to enable shared state.');
    }
    return null;
  }
  client = new Redis(process.env.REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: 3,
    retryStrategy: (times) => Math.min(times * 100, 2000),
    enableReadyCheck: true,
  });
  client.on('error', logConnError);
  return client;
}

/** Dedicated connection for BullMQ (requires maxRetriesPerRequest: null). Returns null when REDIS_URL is unset. */
function createQueueConnection() {
  if (!process.env.REDIS_URL) return null;
  const conn = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: null, enableReadyCheck: false });
  conn.on('error', logConnError);
  return conn;
}

/** True when a Redis client exists and answers PING within `timeoutMs`. Result is cached for 10s so hot paths don't ping per request. */
let _availCache = { at: 0, value: false };
async function isRedisAvailable(timeoutMs = 2000) {
  const now = Date.now();
  if (now - _availCache.at < 10 * 1000) return _availCache.value;
  const c = getRedisClient();
  if (!c) {
    _availCache = { at: now, value: false };
    return false;
  }
  try {
    const res = await Promise.race([
      c.ping(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('ping timeout')), timeoutMs)),
    ]);
    _availCache = { at: now, value: res === 'PONG' };
    return _availCache.value;
  } catch (e) {
    logConnError(e);
    _availCache = { at: now, value: false };
    return false;
  }
}

async function closeRedis() {
  if (client) {
    const c = client;
    client = null;
    try {
      await c.quit();
    } catch (_) {
      try { c.disconnect(); } catch (_) { /* ignore */ }
    }
  }
}

module.exports = { getRedisClient, createQueueConnection, isRedisAvailable, redisEnabled, closeRedis };
