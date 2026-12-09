import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'
import { stripSensitiveUrlParams } from './lib/api'
import { initAppShell } from './lib/appShell'

// A copied link must never carry a session credential into the app.
stripSensitiveUrlParams()

// Android app only (UA-gated): iOS-like font/emoji + native bar theming.
initAppShell()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// Stale-bundle guard: an open tab keeps running the old JS after a
// deploy (chat/typing fixes then "don't work" until a manual refresh).
// On focus/visibility return, compare the served index bundle with the
// one this page loaded and reload once if it changed.
const loadedBundle = document.querySelector('script[src*="assets/index-"]')?.getAttribute('src')
let checkingBundle = false
async function checkForNewBundle() {
  if (!loadedBundle || checkingBundle || document.visibilityState !== 'visible') return
  checkingBundle = true
  try {
    const html = await (await fetch('/', { cache: 'no-store' })).text()
    const current = html.match(/assets\/index-[^"]+\.js/)?.[0]
    if (current && !loadedBundle.endsWith(current)) {
      const key = `bundle-reloaded-${current}`
      if (!sessionStorage.getItem(key)) {
        sessionStorage.setItem(key, '1')
        window.location.reload()
      }
    }
  } catch { /* offline — try again next focus */ } finally { checkingBundle = false }
}
window.addEventListener('focus', checkForNewBundle)
document.addEventListener('visibilitychange', checkForNewBundle)

// PWA service worker (app shell + offline + push). Production only, so
// dev/HMR is never served from cache. Registration is idempotent; the
// push flow in lib/push.ts reuses the same registration.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => { /* unsupported/private mode */ })
  })
}
