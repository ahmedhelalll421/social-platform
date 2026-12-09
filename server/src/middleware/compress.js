'use strict';

/**
 * Response compression for the JSON API.
 *
 * The site is reached through a ~1-4 KB/s tunnel, so uncompressed JSON
 * is the difference between a feed that loads in <1s and one that takes
 * ~5s (measured: /api/posts/feed 5,755B raw vs 882B gzip). No
 * `compression` package is installed, so this is a small zlib-based
 * equivalent: brotli when the client accepts it, gzip otherwise,
 * only for compressible content types above a 1KB threshold.
 *
 * Mounted on /api only — /uploads (images/video, range requests) and
 * Socket.IO are never touched. ETag/304 handling stays with Express:
 * it computes the ETag from the uncompressed body and short-circuits
 * conditional GETs before the body reaches this middleware.
 */
const zlib = require('zlib');

const THRESHOLD = 1024;
const COMPRESSIBLE = /^(application\/json|text\/)/;

function compressApi(req, res, next) {
  const accept = String(req.headers['accept-encoding'] || '');
  const encoding = accept.includes('br') ? 'br' : accept.includes('gzip') ? 'gzip' : null;

  // Let browsers revalidate API GETs with the ETag instead of heuristic
  // caching: unchanged feed/notifications come back as a tiny 304.
  if (req.method === 'GET' && !res.getHeader('Cache-Control')) {
    res.setHeader('Cache-Control', 'private, no-cache');
  }
  if (!encoding || req.method === 'HEAD') return next();

  const chunks = [];
  let total = 0;
  const write = res.write.bind(res);
  const end = res.end.bind(res);

  res.write = (chunk, enc, cb) => {
    if (chunk) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof enc === 'string' ? enc : undefined);
      chunks.push(buf);
      total += buf.length;
    }
    if (typeof enc === 'function') enc();
    else if (typeof cb === 'function') cb();
    return true;
  };

  res.end = (chunk, enc, cb) => {
    if (chunk && typeof chunk !== 'function') {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof enc === 'string' ? enc : undefined);
      chunks.push(buf);
      total += buf.length;
    }
    const done = typeof chunk === 'function' ? chunk : typeof enc === 'function' ? enc : cb;
    const type = String(res.getHeader('Content-Type') || '');
    const already = res.getHeader('Content-Encoding');
    const noTransform = /no-transform/.test(String(res.getHeader('Cache-Control') || ''));
    if (total < THRESHOLD || already || noTransform || !COMPRESSIBLE.test(type) || res.statusCode === 204 || res.statusCode === 304) {
      res.write = write;
      res.end = end;
      for (const c of chunks) write(c);
      return end(done);
    }
    const body = Buffer.concat(chunks, total);
    // Async compression: the *Sync variants block the event loop for
    // every concurrent request (measured: p50 32ms single -> 734ms at
    // concurrency 20 on a small instance). zlib's async API runs on
    // the libuv threadpool instead.
    const compress = encoding === 'br'
      ? (buf, cb) => zlib.brotliCompress(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }, cb)
      : (buf, cb) => zlib.gzip(buf, { level: 6 }, cb);
    res.write = write;
    res.end = end;
    compress(body, (err, compressed) => {
      if (err || !compressed) return end(body, done);
      res.setHeader('Content-Encoding', encoding);
      res.setHeader('Content-Length', compressed.length);
      res.setHeader('Vary', 'Accept-Encoding');
      return end(compressed, done);
    });
    return undefined;
  };

  return next();
}

module.exports = { compressApi };
