'use strict';

/**
 * Serve the built React client (client/dist) from the API process.
 *
 * Used by the single-service deployment (Render free tier: one web
 * service serves the API, Socket.IO, /uploads AND the SPA — see
 * docs/RENDER_DEPLOY.md). Locally the Vite preview server still serves
 * the client and proxies /api here; this middleware only activates when
 * a client build is found on disk, so dev behaviour is unchanged when
 * client/dist does not exist. Set SERVE_CLIENT=0 to force-disable.
 *
 * Text assets (js/css/html/json/svg) are brotli/gzip-compressed once and
 * cached in memory, mirroring the Vite preview plugin — the JS bundle
 * is ~350 KB raw, ~90 KB brotli, which matters on slow connections and
 * on Render's cold starts. Hashed /assets/* files are immutable-cached;
 * index.html is never stored, so phones can't keep a stale HTML shell
 * pointing at hashed assets deleted by a later deploy.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const express = require('express');

const COMPRESSIBLE = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

function findClientDist() {
  if (process.env.SERVE_CLIENT === '0') return null;
  const candidates = [
    process.env.CLIENT_DIST,
    // Repo layout: server/src -> ../../client/dist
    path.join(__dirname, '..', '..', '..', 'client', 'dist'),
    // Docker layout: /app/server/src -> /app/client/dist (same as above,
    // kept explicit for clarity if the tree is ever flattened)
    path.join(__dirname, '..', '..', 'client', 'dist'),
  ].filter(Boolean);
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'index.html'))) return path.resolve(dir);
    } catch (_) { /* keep looking */ }
  }
  return null;
}

function serveClient() {
  const dist = findClientDist();
  if (!dist) return null;
  const indexHtml = path.join(dist, 'index.html');
  const cache = new Map(); // file -> { raw, gz, br, mtimeMs }

  function compressed(file) {
    const stat = fs.statSync(file);
    let entry = cache.get(file);
    if (!entry || entry.mtimeMs !== stat.mtimeMs) {
      const raw = fs.readFileSync(file);
      entry = {
        mtimeMs: stat.mtimeMs,
        raw,
        gz: zlib.gzipSync(raw, { level: 9 }),
        br: zlib.brotliCompressSync(raw, {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
        }),
      };
      cache.set(file, entry);
    }
    return entry;
  }

  const staticMw = express.static(dist, {
    index: false,
    fallthrough: true,
    setHeaders(res, filePath) {
      if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  });

  return function serveClientMw(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const urlPath = req.path || '/';
    if (
      urlPath.startsWith('/api/') || urlPath === '/api' ||
      urlPath.startsWith('/uploads/') ||
      urlPath.startsWith('/socket.io/')
    ) {
      return next();
    }

    const ext = path.extname(urlPath).toLowerCase();
    const isAsset = urlPath.startsWith('/assets/');
    // Real file with a compressible type -> serve pre-compressed.
    if (COMPRESSIBLE[ext]) {
      const file = path.join(dist, urlPath.replace(/^\/+/, ''));
      if (file.startsWith(dist) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        const accept = String(req.headers['accept-encoding'] || '');
        const entry = compressed(file);
        const body = accept.includes('br') ? entry.br
          : accept.includes('gzip') ? entry.gz : entry.raw;
        res.setHeader('Content-Type', COMPRESSIBLE[ext]);
        if (body !== entry.raw) {
          res.setHeader('Content-Encoding', accept.includes('br') ? 'br' : 'gzip');
          res.setHeader('Vary', 'Accept-Encoding');
        }
        res.setHeader('Content-Length', body.length);
        res.setHeader(
          'Cache-Control',
          isAsset ? 'public, max-age=31536000, immutable'
            : urlPath === '/favicon.svg' ? 'public, max-age=86400'
            : 'no-store'
        );
        return res.end(req.method === 'HEAD' ? undefined : body);
      }
      if (isAsset) return next(); // missing hashed asset -> honest 404
    }

    // Non-compressible real files (icons, manifest, sw.js is .js above,
    // images) go through express.static; SPA routes fall back to index.
    return staticMw(req, res, (err) => {
      if (err) return next(err);
      if (ext && ext !== '.html') return next(); // unknown file -> 404
      const accept = String(req.headers.accept || '');
      if (accept && !accept.includes('text/html') && !accept.includes('*/*')) {
        return next();
      }
      const entry = compressed(indexHtml);
      const enc = String(req.headers['accept-encoding'] || '');
      const body = enc.includes('br') ? entry.br
        : enc.includes('gzip') ? entry.gz : entry.raw;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      if (body !== entry.raw) {
        res.setHeader('Content-Encoding', enc.includes('br') ? 'br' : 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
      }
      res.setHeader('Content-Length', body.length);
      res.setHeader('Cache-Control', 'no-store');
      return res.end(req.method === 'HEAD' ? undefined : body);
    });
  };
}

module.exports = { serveClient, findClientDist };
