import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { appHaptic, isSocialApp } from '../lib/appShell'

// Swipe left/right between the main tabs inside the Android app, in
// bottom-bar order. Create (the center + button) is not a tab.
const TABS = ['/', '/reels', '/messages', '/notifications']

const MIN_DX = 70 // px of horizontal travel
const MAX_DY = 64 // px of vertical drift allowed
const MAX_MS = 650 // gesture must be a swipe, not a slow drag
const EDGE_PX = 24 // leave screen edges to the system back gesture

function startsInHorizontalScroller(el: Element | null): boolean {
  let node: Element | null = el
  while (node && node !== document.body) {
    if (node instanceof HTMLElement && node.scrollWidth > node.clientWidth + 4) {
      const overflowX = getComputedStyle(node).overflowX
      if (overflowX === 'auto' || overflowX === 'scroll') return true
    }
    node = node.parentElement
  }
  return false
}

function shouldIgnore(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true
  // Typing, sliders/seek bars, and anything explicitly opted out.
  if (target.closest(
    'input, textarea, select, [contenteditable="true"], [data-no-swipe]',
  )) return true
  // A modal/sheet/viewer is open: the swipe belongs to it.
  if (document.querySelector('[aria-modal="true"]')) return true
  // Stories tray, carousels, chip strips, etc. scroll horizontally.
  if (startsInHorizontalScroller(target)) return true
  return false
}

/** Renders nothing; installs touch handlers in the Android app only. */
export default function SwipeNav() {
  const navigate = useNavigate()
  const location = useLocation()
  const pathRef = useRef(location.pathname)
  pathRef.current = location.pathname

  useEffect(() => {
    if (!isSocialApp) return
    let startX = 0
    let startY = 0
    let startT = 0
    let tracking = false

    const onTouchStart = (e: TouchEvent) => {
      tracking = false
      if (e.touches.length !== 1) return
      const t = e.touches[0]
      if (t.clientX < EDGE_PX || t.clientX > window.innerWidth - EDGE_PX) return
      if (!TABS.includes(pathRef.current)) return
      if (shouldIgnore(e.target)) return
      startX = t.clientX
      startY = t.clientY
      startT = performance.now()
      tracking = true
    }

    const onTouchEnd = (e: TouchEvent) => {
      if (!tracking) return
      tracking = false
      const t = e.changedTouches[0]
      if (!t) return
      const dx = t.clientX - startX
      const dy = t.clientY - startY
      const dt = performance.now() - startT
      if (Math.abs(dx) < MIN_DX) return
      if (Math.abs(dy) > MAX_DY || Math.abs(dx) < Math.abs(dy) * 1.8) return
      if (dt > MAX_MS && Math.abs(dx) / dt < 0.35) return

      const index = TABS.indexOf(pathRef.current)
      // Swipe left -> next tab, swipe right -> previous tab.
      const next = index + (dx < 0 ? 1 : -1)
      if (next < 0 || next >= TABS.length) return // clamp at the ends

      appHaptic()
      const main = document.getElementById('app-main')
      if (main) {
        const cls = dx < 0 ? 'swipe-in-next' : 'swipe-in-prev'
        main.classList.remove('swipe-in-next', 'swipe-in-prev')
        // Restart the animation even on rapid consecutive swipes.
        void main.offsetWidth
        main.classList.add(cls)
        window.setTimeout(() => main.classList.remove(cls), 320)
      }
      navigate(TABS[next])
    }

    const onTouchCancel = () => { tracking = false }

    // Passive: never block scrolling (Reels vertical feed, page scroll).
    window.addEventListener('touchstart', onTouchStart, { passive: true })
    window.addEventListener('touchend', onTouchEnd, { passive: true })
    window.addEventListener('touchcancel', onTouchCancel, { passive: true })
    return () => {
      window.removeEventListener('touchstart', onTouchStart)
      window.removeEventListener('touchend', onTouchEnd)
      window.removeEventListener('touchcancel', onTouchCancel)
    }
  }, [navigate])

  return null
}
