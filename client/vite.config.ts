import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { gzipSync, brotliCompressSync, constants as zlibConstants } from 'node:zlib'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

// The public tunnel (localhost.run) is extremely slow (~3 KB/s), so serving
// pre-gzipped static files matters: the 450 KB JS bundle gzips to ~130 KB.
// vite preview has no compression built in, so this middleware serves gzip
// from dist/ itself. It only handles real files under dist/; /api, /uploads
// and /socket.io fall through to the proxies below.
function gzipStatic(): Plugin {
  const cache = new Map<string, { gz: Buffer; br: Buffer }>()
  const types: Record<string, string> = {
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
  }
  return {
    name: 'gzip-static-preview',
    configurePreviewServer(server) {
      server.middlewares.use(async (req, res, next) => {
        try {
          const rawUrl = (req.url || '/').split('?')[0]
          const path = rawUrl === '/' ? '/index.html' : rawUrl
          const ext = path.slice(path.lastIndexOf('.'))
          if (!types[ext]) return next()
          const accept = String(req.headers['accept-encoding'] || '')
          // Brotli is ~10-15% smaller than gzip for our JS; serve it when the
          // browser supports it, gzip otherwise.
          const useBr = accept.includes('br')
          if (!useBr && !accept.includes('gzip')) return next()
          const file = join(process.cwd(), 'dist', path.replace(/^\//, ''))
          let entry = cache.get(file)
          if (!entry) {
            const raw = await readFile(file)
            entry = {
              gz: gzipSync(raw, { level: 9 }),
              br: brotliCompressSync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 } }),
            }
            cache.set(file, entry)
          }
          const body = useBr ? entry.br : entry.gz
          res.setHeader('Content-Type', types[ext])
          res.setHeader('Content-Encoding', useBr ? 'br' : 'gzip')
          res.setHeader('Content-Length', body.length)
          // Hashed /assets/* files are immutable; index.html must revalidate.
          res.setHeader(
            'Cache-Control',
            path.startsWith('/assets/')
              ? 'public, max-age=31536000, immutable'
              : 'no-cache',
          )
          res.end(body)
        } catch {
          next()
        }
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), gzipStatic()],
  server: {
    port: 5173,
    // Allow the public tunnel host (changes per tunnel); local dev only.
    allowedHosts: true,
    proxy: {
      '/api': { target: 'http://localhost:4000', changeOrigin: true },
      '/uploads': { target: 'http://localhost:4000', changeOrigin: true },
      '/socket.io': { target: 'http://localhost:4000', ws: true, changeOrigin: true },
    },
  },
  preview: {
    port: 5173,
    host: true,
    allowedHosts: true,
    proxy: {
      '/api': { target: 'http://localhost:4000', changeOrigin: true },
      '/uploads': { target: 'http://localhost:4000', changeOrigin: true },
      '/socket.io': { target: 'http://localhost:4000', ws: true, changeOrigin: true },
    },
  },
})
