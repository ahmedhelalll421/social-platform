const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const { badRequest } = require('./errorHandler');
const storageSvc = require('../services/storage');

// Contract limits: 50 MB video / 10 MB image / 25 MB audio / 20 MB file.
const LIMITS = {
  image: 10 * 1024 * 1024,
  video: 50 * 1024 * 1024,
  audio: 25 * 1024 * 1024,
  file: 20 * 1024 * 1024,
};

const ALLOWED = {
  image: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
  video: ['video/mp4', 'video/webm', 'video/quicktime'],
  audio: ['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/webm', 'audio/mp4', 'audio/x-m4a'],
  file: ['application/pdf', 'text/plain', 'application/zip'],
};

const EXT_BY_MIME = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'application/zip': 'zip',
};

function kindOf(mime) {
  if (ALLOWED.image.includes(mime)) return 'image';
  if (ALLOWED.video.includes(mime)) return 'video';
  if (ALLOWED.audio.includes(mime)) return 'audio';
  if (ALLOWED.file.includes(mime)) return 'file';
  return null;
}

function uploadDirFor(kind) {
  const base = process.env.UPLOAD_DIR
    ? path.resolve(process.env.UPLOAD_DIR)
    : path.join(__dirname, '..', '..', '..', 'uploads');
  const dir = path.join(base, kind === 'file' ? 'files' : `${kind}s`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const kind = kindOf(file.mimetype) || 'file';
    cb(null, uploadDirFor(kind));
  },
  filename: (_req, file, cb) => {
    const ext = EXT_BY_MIME[file.mimetype] || path.extname(file.originalname).slice(1) || 'bin';
    cb(null, `${uuidv4()}.${ext}`);
  },
});

function fileFilter(_req, file, cb) {
  if (kindOf(file.mimetype)) return cb(null, true);
  return cb(badRequest(`Unsupported file type: ${file.mimetype}`, 'UNSUPPORTED_FILE_TYPE'));
}

/** Magic-byte signatures (first bytes) for the image formats we accept. */
const IMAGE_SIGNATURES = [
  { kind: 'jpeg', bytes: [0xff, 0xd8, 0xff] },
  { kind: 'png', bytes: [0x89, 0x50, 0x4e, 0x47] },
  { kind: 'gif', bytes: [0x47, 0x49, 0x46, 0x38] },
  // webp: RIFF....WEBP
  { kind: 'webp', bytes: [0x52, 0x49, 0x46, 0x46], webp: true },
];

function matchesImageSignature(buf) {
  return IMAGE_SIGNATURES.some((sig) => {
    if (!sig.bytes.every((b, i) => buf[i] === b)) return false;
    if (sig.webp) return buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50;
    return true;
  });
}

/**
 * Middleware to run after multer: verifies magic bytes for uploaded images
 * and deletes + rejects files whose content does not match their extension.
 * (Video/audio magic checks are expensive; those rely on mime + extension.)
 */
function checkImageMagic(req, _res, next) {
  const files = [
    ...(req.files ? (Array.isArray(req.files) ? req.files : Object.values(req.files).flat()) : []),
    ...(req.file ? [req.file] : []),
  ];
  for (const file of files) {
    if (!file.mimetype.startsWith('image/')) continue;
    try {
      const fd = fs.openSync(file.path, 'r');
      const buf = Buffer.alloc(12);
      fs.readSync(fd, buf, 0, 12, 0);
      fs.closeSync(fd);
      if (!matchesImageSignature(buf)) {
        fs.unlinkSync(file.path);
        return next(badRequest('Image content does not match its file type', 'INVALID_IMAGE'));
      }
    } catch (err) {
      return next(err);
    }
  }
  return next();
}

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: LIMITS.video }, // per-file kind limits are enforced below
});

/** Enforce the per-kind size limit after multer saved the file. */
async function enforceKindLimits(req, _res, next) {
  let capMb = 50;
  try {
    const { getSiteSettings } = require('../services/siteSettings');
    capMb = (await getSiteSettings()).max_upload_mb || 50;
  } catch (_) { /* default cap */ }
  const files = [
    ...(req.files ? (Array.isArray(req.files) ? req.files : Object.values(req.files).flat()) : []),
    ...(req.file ? [req.file] : []),
  ];
  for (const file of files) {
    const kind = kindOf(file.mimetype);
    const limit = Math.min(LIMITS[kind] || Infinity, capMb * 1024 * 1024);
    if (kind && file.size > limit) {
      try { fs.unlinkSync(file.path); } catch (_) {}
      return next(badRequest(`File exceeds ${Math.round(limit / 1024 / 1024)} MB upload limit`, 'FILE_TOO_LARGE'));
    }
  }
  return next();
}

/** Public URL path for a stored file (served at /uploads/<type>/<file>). */
function publicUrlFor(file) {
  // Cloud mode: persistUploads already pushed the file to Cloudinary
  // and recorded its delivery URL on the multer file object.
  if (file.publicUrl) return file.publicUrl;
  const kind = kindOf(file.mimetype) || 'file';
  const dir = kind === 'file' ? 'files' : `${kind}s`;
  return `/uploads/${dir}/${file.filename}`;
}

/**
 * Middleware to run after multer + magic/limit checks: when Cloudinary
 * is configured (production on Render — ephemeral disk), push every
 * uploaded file to Cloudinary and record file.publicUrl (+ probe meta
 * on file.cloudMeta) so routes store the https URL. The local temp
 * copy is deleted, except videos keep theirs until the transcode step
 * has run (it short-circuits to Cloudinary renditions and cleans up).
 * Without Cloudinary env vars this is a no-op (local disk, as before).
 * A failed cloud upload fails the request — silently keeping the file
 * on ephemeral disk would lose user media on the next restart.
 */
async function persistUploads(req, _res, next) {
  if (!storageSvc.isCloudStorage()) return next();
  const files = [
    ...(req.files ? (Array.isArray(req.files) ? req.files : Object.values(req.files).flat()) : []),
    ...(req.file ? [req.file] : []),
  ];
  try {
    for (const file of files) {
      const kind = kindOf(file.mimetype) || 'file';
      const result = await storageSvc.uploadToCloudinary(file.path, { kind });
      file.publicUrl = kind === 'image'
        ? storageSvc.imageDeliveryUrl(result.url)
        : result.url;
      file.cloudMeta = result;
      if (kind !== 'video') {
        try { fs.unlinkSync(file.path); } catch (_) { /* temp cleanup */ }
      }
    }
    return next();
  } catch (err) {
    for (const file of files) {
      try { fs.unlinkSync(file.path); } catch (_) { /* temp cleanup */ }
    }
    return next(err);
  }
}

module.exports = {
  upload,
  checkImageMagic,
  enforceKindLimits,
  persistUploads,
  publicUrlFor,
  kindOf,
  LIMITS,
  ALLOWED,
};
