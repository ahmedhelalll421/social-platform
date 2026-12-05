// Video transcoding — ffmpeg pipeline (system ffmpeg binary, NOT an npm
// ffmpeg package). Runs async in the background: uploads return immediately
// with status 'processing' and the media row is updated when ffmpeg finishes.
// Never loses the upload: on any ffmpeg failure the original file is kept
// and the row is marked status 'failed' with the error logged.
//
// Outputs per video:
//   uploads/videos/<id>/original.<ext>  — the uploaded file, moved here
//   uploads/videos/<id>/720p.mp4        — H.264 + AAC, 720p, crf 23, faststart
//   uploads/videos/<id>/thumb.jpg       — poster frame at ~1s, 720w
// ffprobe fills media.duration / width / height.
// Stories use uploads/videos/story-<id>/, message media
// uploads/videos/message-<id>/ with the same three files.
//
// Standalone test/usage:
//   node server/src/services/transcode.js --file <path-to-video>
//   (prints probe + output paths; DATABASE_URL env selects the DB, and the
//   standalone run does NOT touch the DB unless --media-id is also given.)
'use strict';

const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';
// Memory guard for small instances (Render free = 512 MB): transcodes
// run strictly one at a time, ffmpeg threads/preset are env-tunable,
// and videos above TRANSCODE_MAX_MB skip the rendition (original stays
// playable, poster still extracted). In Cloudinary mode none of this
// runs — renditions are derived URLs (see services/storage.js).
const TRANSCODE_MAX_MB = parseInt(process.env.TRANSCODE_MAX_MB || '0', 10);
const TRANSCODE_PRESET = process.env.TRANSCODE_PRESET || 'fast';
const TRANSCODE_THREADS = process.env.TRANSCODE_THREADS || '0';
const storageSvc = require('./storage');

function uploadBaseDir() {
  const envDir = process.env.UPLOAD_DIR;
  return envDir
    ? path.isAbsolute(envDir)
      ? envDir
      : path.resolve(__dirname, '..', '..', envDir)
    : path.join(__dirname, '..', '..', '..', 'uploads');
}

/** Public URL prefix for a file stored under the uploads dir.
 * Returns null when the path is outside the uploads tree (e.g. a custom
 * --out-dir in standalone CLI mode) — the file still exists on disk. */
function publicUrlForAbs(absPath) {
  const base = uploadBaseDir();
  const rel = path.relative(base, absPath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return `/uploads/${rel.split(path.sep).join('/')}`;
}

function runCmd(cmd, args, opts) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { ...(opts || {}) });
    let stderr = '';
    child.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 65536) stderr = stderr.slice(-65536);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve({ stderr });
      else reject(new Error(`${cmd} exited ${code}: ${stderr.slice(-2000)}`));
    });
  });
}

/** Probe a video file with ffprobe. Returns {duration, width, height, codec}. */
function probe(filePath) {
  return new Promise((resolve, reject) => {
    execFile(
      FFPROBE,
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { maxBuffer: 10 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return reject(new Error(`ffprobe failed: ${err.message}`));
        try {
          const data = JSON.parse(stdout);
          const video = (data.streams || []).find((s) => s.codec_type === 'video') || {};
          resolve({
            duration: data.format && data.format.duration ? parseFloat(data.format.duration) : null,
            width: video.width || null,
            height: video.height || null,
            codec: video.codec_name || null,
          });
        } catch (e) {
          reject(new Error(`ffprobe output unparsable: ${e.message}`));
        }
      }
    );
  });
}

/**
 * Transcode one file into a 720p H.264/AAC MP4 + poster thumbnail inside
 * `outDir`. The input file is NOT deleted. Returns
 * { renditionPath, renditionUrl, thumbPath, thumbUrl, probe }.
 */
let transcodeChain = Promise.resolve();
function transcodeFile(inputPath, outDir) {
  // Serialize: parallel x264 encodes are how a 512 MB instance OOMs.
  const run = transcodeChain.then(() => transcodeFileInner(inputPath, outDir));
  transcodeChain = run.catch(() => {});
  return run;
}

async function transcodeFileInner(inputPath, outDir) {
  if (!fs.existsSync(inputPath)) throw new Error(`Input file not found: ${inputPath}`);
  fs.mkdirSync(outDir, { recursive: true });
  const info = await probe(inputPath);
  const sizeMb = fs.statSync(inputPath).size / 1024 / 1024;
  if (TRANSCODE_MAX_MB > 0 && sizeMb > TRANSCODE_MAX_MB) {
    // Too big to transcode safely here: poster only, original playable.
    const thumbPath = path.join(outDir, 'thumb.jpg');
    const seek = info.duration && info.duration > 1.2 ? '1' : '0.1';
    await runCmd(FFMPEG, [
      '-y', '-ss', seek, '-i', inputPath,
      '-frames:v', '1', '-vf', 'scale=720:-2', '-q:v', '3', thumbPath,
    ]);
    console.log(`[transcode] ${sizeMb.toFixed(1)}MB > TRANSCODE_MAX_MB=${TRANSCODE_MAX_MB}: rendition skipped`);
    return {
      renditionPath: null,
      renditionUrl: null,
      thumbPath,
      thumbUrl: publicUrlForAbs(thumbPath),
      probe: info,
      skipped: true,
    };
  }
  const renditionPath = path.join(outDir, '720p.mp4');
  const thumbPath = path.join(outDir, 'thumb.jpg');
  // 720p H.264 + AAC, crf 23, preset fast, yuv420p, faststart.
  // scale=-2:720 keeps aspect ratio, never upscales beyond 720p height.
  await runCmd(FFMPEG, [
    '-y', '-i', inputPath,
    '-vf', 'scale=-2:720',
    '-c:v', 'libx264', '-crf', '23', '-preset', TRANSCODE_PRESET,
    '-threads', TRANSCODE_THREADS,
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k',
    '-movflags', '+faststart',
    renditionPath,
  ]);
  // Poster frame at ~1s (or 0.1s if the clip is shorter), 720w.
  const seek = info.duration && info.duration > 1.2 ? '1' : '0.1';
  await runCmd(FFMPEG, [
    '-y', '-ss', seek, '-i', inputPath,
    '-frames:v', '1',
    '-vf', 'scale=720:-2',
    '-q:v', '3',
    thumbPath,
  ]);
  return {
    renditionPath,
    renditionUrl: publicUrlForAbs(renditionPath),
    thumbPath,
    thumbUrl: publicUrlForAbs(thumbPath),
    probe: info,
  };
}

function mediaRowDir(kind, id) {
  const sub = kind === 'post' ? String(id) : kind === 'story' ? `story-${id}` : `message-${id}`;
  return path.join(uploadBaseDir(), 'videos', sub);
}

/** Resolve an absolute path from a stored /uploads/... URL. */
function absFromUrl(url) {
  if (!url) return null;
  const rel = url.replace(/^\/uploads\//, '');
  return path.join(uploadBaseDir(), rel);
}

function getPrisma() {
  // Lazy require so the standalone CLI can run without a DB.
  return require('../db/prisma');
}

async function setMediaStatus(mediaId, status, patch) {
  const prisma = getPrisma();
  await prisma.media.update({
    where: { id: mediaId },
    data: { status, ...(patch || {}) },
  });
}

/**
 * Cloud mode: the original already lives on Cloudinary, which derives
 * the 720p rendition + poster from URL transformations — no local
 * ffmpeg (and no 512 MB OOM risk). Returns rendition urls or null when
 * the stored URL is not a Cloudinary URL. Also removes the local temp
 * copy persistUploads kept for videos.
 */
function cloudRenditionsFor(url) {
  if (!storageSvc.isCloudinaryUrl(url)) return null;
  const renditions = storageSvc.cloudinaryRenditions(url);
  try {
    const base = path.basename(new URL(url).pathname);
    const temp = path.join(uploadBaseDir(), 'videos', base);
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  } catch (_) { /* temp cleanup is best-effort */ }
  return renditions;
}

/**
 * Transcode a post media row (kind 'video'). Moves the original into
 * uploads/videos/<mediaId>/original.<ext>, updates media.url, then writes
 * the 720p rendition + thumbnail and probe data. Fire-and-forget safe:
 * every failure leaves the original playable and marks status 'failed'.
 * Returns a promise resolving to the result object (or throws).
 */
async function transcodeMedia(mediaId) {
  const prisma = getPrisma();
  const media = await prisma.media.findUnique({ where: { id: mediaId } });
  if (!media) throw new Error(`Media ${mediaId} not found`);
  if (media.kind !== 'video') throw new Error(`Media ${mediaId} is not a video (kind=${media.kind})`);
  const cloud = cloudRenditionsFor(media.url);
  if (cloud) {
    let info = {};
    try { info = await probe(media.url); } catch (_) { /* metadata optional */ }
    await setMediaStatus(mediaId, 'ready', {
      renditions: JSON.stringify(cloud),
      thumbnail_url: cloud.thumb,
      duration: info.duration || media.duration || null,
      width: info.width || media.width || null,
      height: info.height || media.height || null,
    });
    return { mediaId, renditions: cloud, cloud: true };
  }
  const src = absFromUrl(media.url);
  if (!src || !fs.existsSync(src)) throw new Error(`Original file missing for media ${mediaId}: ${media.url}`);

  await setMediaStatus(mediaId, 'processing');
  const outDir = mediaRowDir('post', mediaId);
  try {
    fs.mkdirSync(outDir, { recursive: true });
    // Move the original into the rendition dir (keeps original + outputs together).
    const ext = path.extname(src).slice(1) || 'mp4';
    const originalPath = path.join(outDir, `original.${ext}`);
    if (path.resolve(src) !== path.resolve(originalPath)) {
      fs.renameSync(src, originalPath);
      await prisma.media.update({
        where: { id: mediaId },
        data: { url: publicUrlForAbs(originalPath) },
      });
    }
    const result = await transcodeFile(originalPath, outDir);
    const renditions = JSON.stringify({
      original: publicUrlForAbs(originalPath),
      '720p': result.renditionUrl,
      thumb: result.thumbUrl,
    });
    await setMediaStatus(mediaId, 'ready', {
      renditions,
      thumbnail_url: result.thumbUrl,
      duration: result.probe.duration,
      width: result.probe.width,
      height: result.probe.height,
    });
    return { mediaId, ...result, renditions: JSON.parse(renditions) };
  } catch (err) {
    console.error(`[transcode] media ${mediaId} failed:`, err.message);
    try {
      await setMediaStatus(mediaId, 'failed', { error: String(err.message).slice(0, 500) });
    } catch (_) { /* DB write failed too; original file is still on disk */ }
    throw err;
  }
}

/**
 * Transcode a story video. Stories have no media row: outputs go to
 * uploads/videos/story-<id>/ and the stories row records transcoded_url /
 * thumbnail_url / duration / transcode_status.
 */
async function transcodeStory(storyId) {
  const prisma = getPrisma();
  const story = await prisma.story.findUnique({ where: { id: storyId } });
  if (!story) throw new Error(`Story ${storyId} not found`);
  if (story.media_kind !== 'video') return null;
  const cloudStory = cloudRenditionsFor(story.media_url);
  if (cloudStory) {
    let info = {};
    try { info = await probe(story.media_url); } catch (_) { /* optional */ }
    await prisma.story.update({
      where: { id: storyId },
      data: {
        transcoded_url: cloudStory['720p'],
        thumbnail_url: cloudStory.thumb,
        duration: info.duration || story.duration || null,
        transcode_status: 'ready',
      },
    });
    return { storyId, renditions: cloudStory, cloud: true };
  }
  const src = absFromUrl(story.media_url);
  if (!src || !fs.existsSync(src)) throw new Error(`Original file missing for story ${storyId}: ${story.media_url}`);
  const outDir = mediaRowDir('story', storyId);
  await prisma.story.update({ where: { id: storyId }, data: { transcode_status: 'processing' } });
  try {
    fs.mkdirSync(outDir, { recursive: true });
    const ext = path.extname(src).slice(1) || 'mp4';
    const originalPath = path.join(outDir, `original.${ext}`);
    if (path.resolve(src) !== path.resolve(originalPath)) {
      fs.renameSync(src, originalPath);
      await prisma.story.update({
        where: { id: storyId },
        data: { media_url: publicUrlForAbs(originalPath) },
      });
    }
    const result = await transcodeFile(originalPath, outDir);
    await prisma.story.update({
      where: { id: storyId },
      data: {
        transcoded_url: result.renditionUrl,
        thumbnail_url: result.thumbUrl,
        duration: result.probe.duration,
        transcode_status: 'ready',
      },
    });
    return { storyId, ...result };
  } catch (err) {
    console.error(`[transcode] story ${storyId} failed:`, err.message);
    try {
      await prisma.story.update({ where: { id: storyId }, data: { transcode_status: 'failed' } });
    } catch (_) {}
    throw err;
  }
}

/**
 * Transcode a message video (messages store media_url directly).
 * Outputs to uploads/videos/message-<id>/; messages row records
 * transcoded_url / thumbnail_url / transcode_status.
 */
async function transcodeMessage(messageId) {
  const prisma = getPrisma();
  const msg = await prisma.message.findUnique({ where: { id: messageId } });
  if (!msg) throw new Error(`Message ${messageId} not found`);
  if (msg.media_kind !== 'video') return null;
  const cloudMsg = cloudRenditionsFor(msg.media_url);
  if (cloudMsg) {
    await prisma.message.update({
      where: { id: messageId },
      data: {
        transcoded_url: cloudMsg['720p'],
        thumbnail_url: cloudMsg.thumb,
        transcode_status: 'ready',
      },
    });
    return { messageId, renditions: cloudMsg, cloud: true };
  }
  const src = absFromUrl(msg.media_url);
  if (!src || !fs.existsSync(src)) throw new Error(`Original file missing for message ${messageId}: ${msg.media_url}`);
  const outDir = mediaRowDir('message', messageId);
  await prisma.message.update({ where: { id: messageId }, data: { transcode_status: 'processing' } });
  try {
    fs.mkdirSync(outDir, { recursive: true });
    const ext = path.extname(src).slice(1) || 'mp4';
    const originalPath = path.join(outDir, `original.${ext}`);
    if (path.resolve(src) !== path.resolve(originalPath)) {
      fs.renameSync(src, originalPath);
      await prisma.message.update({
        where: { id: messageId },
        data: { media_url: publicUrlForAbs(originalPath) },
      });
    }
    const result = await transcodeFile(originalPath, outDir);
    await prisma.message.update({
      where: { id: messageId },
      data: {
        transcoded_url: result.renditionUrl,
        thumbnail_url: result.thumbUrl,
        transcode_status: 'ready',
      },
    });
    return { messageId, ...result };
  } catch (err) {
    console.error(`[transcode] message ${messageId} failed:`, err.message);
    try {
      await prisma.message.update({ where: { id: messageId }, data: { transcode_status: 'failed' } });
    } catch (_) {}
    throw err;
  }
}

/** Fire-and-forget wrapper: never throws to the upload path. */
function transcodeMediaAsync(mediaId) {
  transcodeMedia(mediaId).catch(() => { /* already logged + marked failed */ });
}
function transcodeStoryAsync(storyId) {
  transcodeStory(storyId).catch(() => {});
}
function transcodeMessageAsync(messageId) {
  transcodeMessage(messageId).catch(() => {});
}

// ---- standalone CLI: node server/src/services/transcode.js --file <path> [--media-id N] [--out-dir <dir>]
if (require.main === module) {
  const args = process.argv.slice(2);
  const fileIdx = args.indexOf('--file');
  const mediaIdx = args.indexOf('--media-id');
  const outIdx = args.indexOf('--out-dir');
  (async () => {
    if (fileIdx === -1 || !args[fileIdx + 1]) {
      console.error('Usage: node server/src/services/transcode.js --file <video-path> [--media-id N] [--out-dir <dir>]');
      process.exit(2);
    }
    const file = path.resolve(args[fileIdx + 1]);
    try {
      const info = await probe(file);
      console.log('[transcode] probe:', JSON.stringify(info));
      if (mediaIdx !== -1 && args[mediaIdx + 1]) {
        const result = await transcodeMedia(Number(args[mediaIdx + 1]));
        console.log('[transcode] done:', JSON.stringify(result, null, 2));
      } else {
        const outDir = outIdx !== -1 && args[outIdx + 1]
          ? path.resolve(args[outIdx + 1])
          : path.join(uploadBaseDir(), 'videos', `cli-${Date.now()}`);
        const result = await transcodeFile(file, outDir);
        console.log('[transcode] done:', JSON.stringify(result, null, 2));
      }
    } catch (err) {
      console.error('[transcode] failed:', err.message);
      process.exit(1);
    }
  })();
}

module.exports = {
  probe,
  transcodeFile,
  transcodeMedia,
  transcodeMediaAsync,
  transcodeStory,
  transcodeStoryAsync,
  transcodeMessage,
  transcodeMessageAsync,
  mediaRowDir,
  uploadBaseDir,
  publicUrlForAbs,
};
