'use strict';

/**
 * Media storage adapter — local disk (dev) or Cloudinary (production).
 *
 * Why: Render's free tier has an ephemeral filesystem (no persistent
 * disk), so anything written to server/uploads vanishes on restart or
 * redeploy. When CLOUDINARY_CLOUD_NAME / CLOUDINARY_API_KEY /
 * CLOUDINARY_API_SECRET are set, every upload is pushed to Cloudinary
 * (free tier: 25 credits/mo shared pool, no card) and the database
 * stores the Cloudinary https URL instead of /uploads/... . When they
 * are unset, behaviour is exactly as before: files stay on local disk
 * under UPLOAD_DIR and are served at /uploads/<kind>/<file>.
 *
 * No Cloudinary SDK dependency: signed uploads are a plain multipart
 * POST with a SHA-1 signature, streamed from disk so a 50 MB video
 * never sits in RAM (Render free has 512 MB total).
 *
 * Cloudinary also replaces local ffmpeg transcoding in cloud mode:
 * rendition/thumbnail URLs are derived from the stored URL with
 * transformation segments (see cloudinaryRenditions), so the 512 MB
 * instance never runs x264. services/transcode.js short-circuits to
 * this when the stored URL is a Cloudinary URL.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');

function cloudinaryConfig() {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (!cloudName || !apiKey || !apiSecret) return null;
  return { cloudName, apiKey, apiSecret };
}

function isCloudStorage() {
  return cloudinaryConfig() !== null;
}

function sign(params, apiSecret) {
  const toSign = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
  return crypto.createHash('sha1').update(toSign + apiSecret).digest('hex');
}

/**
 * Stream one local file to Cloudinary.
 * kind: 'image' | 'video' | 'audio' | 'file' (audio uploads as video
 * resource type on Cloudinary; generic files as raw).
 * Returns { url, publicId, resourceType, width, height, duration, bytes }.
 */
function uploadToCloudinary(localPath, { kind, folder } = {}) {
  const cfg = cloudinaryConfig();
  if (!cfg) return Promise.reject(new Error('Cloudinary is not configured'));
  const resourceType = kind === 'image' ? 'image' : kind === 'file' ? 'raw' : 'video';
  const publicId = path.basename(localPath, path.extname(localPath));
  const timestamp = Math.floor(Date.now() / 1000);
  const params = {
    folder: folder || `social/${kind || 'file'}s`,
    public_id: publicId,
    timestamp,
  };
  const signature = sign(params, cfg.apiSecret);
  const boundary = `----social${crypto.randomBytes(12).toString('hex')}`;
  const filename = path.basename(localPath);

  const fields = { ...params, api_key: cfg.apiKey, signature };
  let head = '';
  for (const [k, v] of Object.entries(fields)) {
    head += `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`;
  }
  head += `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`;
  const tail = `\r\n--${boundary}--\r\n`;
  const fileSize = fs.statSync(localPath).size;

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: 'api.cloudinary.com',
        path: `/v1_1/${cfg.cloudName}/${resourceType}/upload`,
        method: 'POST',
        headers: {
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': Buffer.byteLength(head) + fileSize + Buffer.byteLength(tail),
        },
        timeout: 120000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          let json;
          try {
            json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch (_) {
            return reject(new Error(`Cloudinary upload: unparsable response (HTTP ${res.statusCode})`));
          }
          if (res.statusCode >= 300 || json.error) {
            return reject(new Error(`Cloudinary upload failed: ${(json.error && json.error.message) || res.statusCode}`));
          }
          resolve({
            url: json.secure_url,
            publicId: json.public_id,
            resourceType: json.resource_type,
            width: json.width || null,
            height: json.height || null,
            duration: json.duration || null,
            bytes: json.bytes || fileSize,
          });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Cloudinary upload timed out')));
    req.on('error', reject);
    req.write(head);
    const stream = fs.createReadStream(localPath);
    stream.on('error', (err) => req.destroy(err));
    stream.on('end', () => req.end(tail));
    stream.pipe(req, { end: false });
  });
}

/** True for https://res.cloudinary.com/... delivery URLs. */
function isCloudinaryUrl(url) {
  return typeof url === 'string' && /^https:\/\/res\.cloudinary\.com\//.test(url);
}

/**
 * Parse { cloudName, resourceType, publicId } out of a delivery URL,
 * tolerating transformation segments and the version segment:
 *   /<cloud>/<resource>/upload/[transforms/]v123/<folder>/<id>.<ext>
 */
function parseCloudinaryUrl(url) {
  if (!isCloudinaryUrl(url)) return null;
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean);
    const [cloudName, resourceType, delivery, ...rest] = parts;
    if (delivery !== 'upload' || !rest.length) return null;
    const versionIdx = rest.findIndex((p) => /^v\d+$/.test(p));
    const idParts = versionIdx >= 0 ? rest.slice(versionIdx + 1) : rest;
    if (!idParts.length) return null;
    const publicId = idParts.join('/').replace(/\.[a-z0-9]+$/i, '');
    return { cloudName, resourceType, publicId };
  } catch (_) {
    return null;
  }
}

/** Insert a transformation segment into a Cloudinary delivery URL. */
function withTransform(url, transform) {
  const parsed = parseCloudinaryUrl(url);
  if (!parsed) return url;
  return url.replace(
    `/${parsed.resourceType}/upload/`,
    `/${parsed.resourceType}/upload/${transform}/`
  );
}

/**
 * Delivery URL for an image: auto format/quality, capped width. The
 * stored original is untouched; Cloudinary derives + CDN-caches this.
 */
function imageDeliveryUrl(url) {
  if (!isCloudinaryUrl(url)) return url;
  return withTransform(url, 'f_auto,q_auto,w_1600,c_limit');
}

/**
 * Video rendition + poster derived from the stored original — the
 * cloud replacement for the local ffmpeg 720p + thumb pipeline.
 * c_limit never upscales; vc_h264/ac_aac match the local pipeline.
 */
function cloudinaryRenditions(url) {
  if (!isCloudinaryUrl(url)) return null;
  const rendition = withTransform(
    url,
    'w_1280,h_720,c_limit,vc_h264,ac_aac,q_auto'
  ).replace(/\.[a-z0-9]+$/i, '.mp4');
  const thumb = withTransform(url, 'so_1,w_720,c_limit,f_jpg,q_auto')
    .replace(/\.[a-z0-9]+$/i, '.jpg');
  return { original: url, '720p': rendition, thumb };
}

/** Delete a Cloudinary asset by its delivery URL. Best-effort. */
function deleteFromCloudinary(url) {
  const cfg = cloudinaryConfig();
  const parsed = parseCloudinaryUrl(url);
  if (!cfg || !parsed) return Promise.resolve(false);
  const timestamp = Math.floor(Date.now() / 1000);
  const params = { public_id: parsed.publicId, timestamp };
  const body = new URLSearchParams({
    ...params,
    api_key: cfg.apiKey,
    signature: sign(params, cfg.apiSecret),
  }).toString();
  return new Promise((resolve) => {
    const req = https.request(
      {
        hostname: 'api.cloudinary.com',
        path: `/v1_1/${cfg.cloudName}/${parsed.resourceType}/destroy`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body),
        },
        timeout: 30000,
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode < 300));
      }
    );
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
    req.end(body);
  });
}

module.exports = {
  isCloudStorage,
  uploadToCloudinary,
  deleteFromCloudinary,
  isCloudinaryUrl,
  parseCloudinaryUrl,
  imageDeliveryUrl,
  cloudinaryRenditions,
};
