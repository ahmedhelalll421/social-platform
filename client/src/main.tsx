import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'
import { stripSensitiveUrlParams } from './lib/api'

// A copied link must never carry a session credential into the app.
stripSensitiveUrlParams()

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
