// Redis-backed background jobs (BullMQ) with a no-Redis fallback.
//
// Job types:
//   - 'story-expiry'        — delete expired non-highlight stories (replaces
//                             the setInterval storyJanitor when Redis is up;
//                             see startJobWorker fallback in src/index.js).
//   - 'notification-fanout' — {recipientId, actorId, type, entityType,
//                             entityId, body} -> services/notifications.js
//   - 'transcode-media'     — {mediaId}   -> services/transcode.js
//   - 'transcode-story'     — {storyId}   -> services/transcode.js
//   - 'transcode-message'   — {messageId} -> services/transcode.js
//   - 'send-email'          — {to, subject, text} -> services/mail.js
//                             (SMTP latency/retries off the request path;
//                             verification codes stay valid 15 min, well
//                             beyond queue delay + retry backoff)
//
// When REDIS_URL is unset the queue is unavailable and enqueueJob() falls
// back to running the work inline (direct function call, fire-and-forget
// for transcodes) so uploads/notifications still work on a single instance.
// Nothing in this module ever throws at require time.
'use strict';

const { getRedisClient, createQueueConnection, redisEnabled } = require('./redis');

const QUEUE_NAME = 'social-jobs';
const STORY_EXPIRY_INTERVAL_MS = 15 * 60 * 1000;

let queue = null;
let worker = null;
let workerConnection = null;
let queueConnection = null;

function getQueue() {
  if (queue) return queue;
  if (!redisEnabled()) return null;
  try {
    // eslint-disable-next-line global-require
    const { Queue } = require('bullmq');
    queueConnection = createQueueConnection();
    queue = new Queue(QUEUE_NAME, { connection: queueConnection });
    return queue;
  } catch (e) {
    console.error('[jobs] could not create queue:', e.message);
    return null;
  }
}

/** Fallback execution when Redis is unavailable: run the job inline. */
function runInline(type, data) {
  try {
    if (type === 'transcode-media') {
      const { transcodeMediaAsync } = require('./transcode');
      transcodeMediaAsync(Number(data.mediaId));
    } else if (type === 'transcode-story') {
      const { transcodeStoryAsync } = require('./transcode');
      transcodeStoryAsync(Number(data.storyId));
    } else if (type === 'transcode-message') {
      const { transcodeMessageAsync } = require('./transcode');
      transcodeMessageAsync(Number(data.messageId));
    } else if (type === 'notification-fanout') {
      // createNotification is async (Prisma edition) — fire and forget,
      // errors are logged, never thrown into the request path.
      const { createNotification } = require('./notifications');
      Promise.resolve(createNotification({
        recipientId: data.recipientId,
        actorId: data.actorId,
        type: data.type,
        entityType: data.entityType,
        entityId: data.entityId,
        body: data.body,
      })).catch((e) => console.error('[jobs] inline notification-fanout failed:', e.message));
    } else if (type === 'send-email') {
      const { sendMailDirect } = require('./mail');
      Promise.resolve(sendMailDirect(data))
        .catch((e) => console.error('[jobs] inline send-email failed:', e.message));
    } else if (type === 'story-expiry') {
      // expireStories is async (Prisma edition).
      const { getDb } = require('./_shims');
      const { expireStories } = require('./storyJanitor');
      Promise.resolve(expireStories(getDb()))
        .then((result) => {
          if (result && result.deleted > 0) console.log(`[jobs] story-expiry (inline) expired ${result.deleted} stories`);
        })
        .catch((e) => console.error('[jobs] inline story-expiry failed:', e.message));
    } else {
      console.warn(`[jobs] unknown job type (inline fallback): ${type}`);
    }
  } catch (e) {
    console.error(`[jobs] inline fallback for ${type} failed:`, e.message);
  }
}

/**
 * Enqueue a job. Returns a promise resolving to {queued:true, jobId} when
 * Redis is up, or {queued:false, fallback:true} when the work was run
 * inline instead. Never throws.
 */
async function enqueueJob(type, data, opts = {}) {
  const q = getQueue();
  if (!q) {
    runInline(type, data);
    return { queued: false, fallback: true };
  }
  try {
    const job = await q.add(type, data || {}, {
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: 100,
      removeOnFail: 100,
      ...opts,
    });
    return { queued: true, jobId: String(job.id) };
  } catch (e) {
    console.error(`[jobs] enqueue ${type} failed, running inline:`, e.message);
    runInline(type, data);
    return { queued: false, fallback: true, error: e.message };
  }
}

function enqueueTranscodeMedia(mediaId) {
  return enqueueJob('transcode-media', { mediaId: Number(mediaId) });
}
function enqueueTranscodeStory(storyId) {
  return enqueueJob('transcode-story', { storyId: Number(storyId) });
}
function enqueueTranscodeMessage(messageId) {
  return enqueueJob('transcode-message', { messageId: Number(messageId) });
}
function enqueueNotificationFanout(payload) {
  return enqueueJob('notification-fanout', payload);
}
function enqueueEmail(payload) {
  return enqueueJob('send-email', payload);
}
function enqueueStoryExpiry() {
  return enqueueJob('story-expiry', {});
}

async function processJob(job) {
  const { name, data } = job;
  if (name === 'send-email') {
    const { sendMailDirect } = require('./mail');
    const result = await sendMailDirect(data);
    if (!result.sent && !result.stub) throw new Error(result.error || 'email send failed');
    return result;
  }
  if (name === 'story-expiry') {
    const { getDb } = require('./_shims');
    const { expireStories } = require('./storyJanitor');
    const result = await expireStories(getDb());
    if (result.deleted > 0) console.log(`[jobs] story-expiry expired ${result.deleted} stories`);
    return result;
  }
  if (name === 'notification-fanout') {
    const { createNotification } = require('./notifications');
    const row = await createNotification({
      recipientId: data.recipientId,
      actorId: data.actorId,
      type: data.type,
      entityType: data.entityType,
      entityId: data.entityId,
      body: data.body,
    });
    return { created: !!row };
  }
  if (name === 'transcode-media') {
    const { transcodeMedia } = require('./transcode');
    return transcodeMedia(Number(data.mediaId));
  }
  if (name === 'transcode-story') {
    const { transcodeStory } = require('./transcode');
    return transcodeStory(Number(data.storyId));
  }
  if (name === 'transcode-message') {
    const { transcodeMessage } = require('./transcode');
    return transcodeMessage(Number(data.messageId));
  }
  throw new Error(`Unknown job type: ${name}`);
}

/**
 * Start the BullMQ worker. Returns true when the worker is running.
 * Returns false when Redis is not configured — the caller (src/index.js)
 * must then fall back to the setInterval storyJanitor.
 * Schedules the repeating story-expiry job (every 15 min) plus one
 * immediate run at boot.
 */
function startJobWorker() {
  if (!redisEnabled()) {
    console.log('[jobs] REDIS_URL not set — job worker disabled (inline fallbacks active)');
    return false;
  }
  if (worker) return true;
  try {
    // eslint-disable-next-line global-require
    const { Worker } = require('bullmq');
    workerConnection = createQueueConnection();
    worker = new Worker(QUEUE_NAME, processJob, { connection: workerConnection, concurrency: parseInt(process.env.JOB_CONCURRENCY || '1', 10) });
    worker.on('completed', (job) => console.log(`[jobs] completed ${job.name} #${job.id}`));
    worker.on('failed', (job, err) => console.error(`[jobs] failed ${job ? job.name : '?'} #${job ? job.id : '?'}:`, err.message));
    worker.on('error', (err) => console.error('[jobs] worker error:', err.message));
    const q = getQueue();
    // One immediate expiry sweep, then a repeatable job every 15 minutes.
    enqueueStoryExpiry().catch(() => {});
    q.add('story-expiry', {}, { repeat: { every: STORY_EXPIRY_INTERVAL_MS }, jobId: 'story-expiry-repeat' })
      .catch((e) => console.error('[jobs] could not schedule repeating story-expiry:', e.message));
    console.log('[jobs] worker started (queue: social-jobs, story-expiry every 15 min)');
    return true;
  } catch (e) {
    console.error('[jobs] could not start worker:', e.message);
    return false;
  }
}

async function stopJobWorker() {
  const tasks = [];
  if (worker) tasks.push(worker.close().catch(() => {}));
  if (queue) tasks.push(queue.close().catch(() => {}));
  await Promise.all(tasks);
  worker = null;
  queue = null;
  for (const c of [workerConnection, queueConnection]) {
    if (c) { try { await c.quit(); } catch (_) { try { c.disconnect(); } catch (_) {} } }
  }
  workerConnection = null;
  queueConnection = null;
}

module.exports = {
  QUEUE_NAME,
  STORY_EXPIRY_INTERVAL_MS,
  getQueue,
  enqueueJob,
  enqueueTranscodeMedia,
  enqueueTranscodeStory,
  enqueueTranscodeMessage,
  enqueueNotificationFanout,
  enqueueEmail,
  enqueueStoryExpiry,
  startJobWorker,
  stopJobWorker,
  processJob,
  _redisClient: getRedisClient,
};
