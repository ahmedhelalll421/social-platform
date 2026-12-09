// PWA readiness check (no DB needed): node scripts/check-pwa.mjs
// Validates manifest, icons (real PNG dimensions), index.html tags,
// service worker strategy markers, and assetlinks structure.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const pub = path.join(root, 'client', 'public')
const fail = (msg) => { console.error('FAIL:', msg); process.exit(1) }

const manifest = JSON.parse(fs.readFileSync(path.join(pub, 'manifest.webmanifest'), 'utf8'))
for (const key of ['name', 'short_name', 'start_url', 'scope', 'display', 'theme_color', 'background_color']) {
  if (!manifest[key]) fail(`manifest missing ${key}`)
}
if (manifest.display !== 'standalone') fail('manifest display must be standalone')

function pngSize(file) {
  const buf = fs.readFileSync(file)
  if (buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') fail(`${file} is not a PNG`)
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)]
}

const seen = new Set()
for (const icon of manifest.icons) {
  const file = path.join(pub, icon.src)
  if (!fs.existsSync(file)) fail(`icon missing: ${icon.src}`)
  const [w, h] = pngSize(file)
  if (icon.sizes !== `${w}x${h}`) fail(`icon ${icon.src} declares ${icon.sizes}, actual ${w}x${h}`)
  seen.add(`${w}:${icon.purpose || 'any'}`)
}
for (const need of ['192:any', '512:any', '512:maskable']) {
  if (!seen.has(need)) fail(`manifest missing icon ${need}`)
}
const [aw, ah] = pngSize(path.join(pub, 'icons/apple-touch-icon.png'))
if (aw !== 180 || ah !== 180) fail(`apple-touch-icon must be 180x180, got ${aw}x${ah}`)

const html = fs.readFileSync(path.join(root, 'client/index.html'), 'utf8')
for (const needle of ['rel="manifest"', 'apple-touch-icon', 'apple-mobile-web-app-capable',
  'apple-mobile-web-app-status-bar-style', 'apple-touch-startup-image', 'theme-color']) {
  if (!html.includes(needle)) fail(`index.html missing ${needle}`)
}

const sw = fs.readFileSync(path.join(pub, 'sw.js'), 'utf8')
for (const needle of ["addEventListener('fetch'", "addEventListener('push'", '/offline.html',
  "startsWith('/api/')", "startsWith('/socket.io/')"]) {
  if (!sw.includes(needle)) fail(`sw.js missing ${needle}`)
}
if (!fs.existsSync(path.join(pub, 'offline.html'))) fail('offline.html missing')

const links = JSON.parse(fs.readFileSync(path.join(pub, '.well-known/assetlinks.json'), 'utf8'))
if (links[0]?.relation?.[0] !== 'delegate_permission/common.handle_all_urls') fail('assetlinks relation wrong')

console.log('PWA check OK: manifest, icons, iOS tags, service worker, assetlinks structure')
