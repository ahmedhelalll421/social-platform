// Android WebView app shell integration.
//
// The native wrapper (android-webview/) appends "SocialApp/<version>" to
// the user agent. Everything app-only (iOS-like font/emoji, swipe tab
// navigation, native status-bar theming) is gated on that marker so the
// regular website in browsers is completely unaffected.

export const isSocialApp =
  typeof navigator !== 'undefined' && /SocialApp\//.test(navigator.userAgent)

interface SocialNativeBridge {
  setTheme?: (dark: boolean) => void
  haptic?: () => void
}

function nativeBridge(): SocialNativeBridge | undefined {
  return (window as unknown as { SocialNative?: SocialNativeBridge }).SocialNative
}

export function appHaptic() {
  try { nativeBridge()?.haptic?.() } catch { /* older app build */ }
  try { navigator.vibrate?.(10) } catch { /* unsupported */ }
}

let initialized = false

/** Call once at startup (main.tsx). No-op outside the Android app. */
export function initAppShell() {
  if (!isSocialApp || initialized) return
  initialized = true
  document.documentElement.classList.add('social-app')

  // iPhone-style emoji: Twemoji (COLR color font, SIL OFL 1.1 — see
  // twemoji-colr-font). Loaded lazily and only inside the app, so
  // browsers never download the ~476 KB font. This is the closest
  // legally bundleable match to Apple Color Emoji, which (like SF Pro)
  // is Apple-licensed and cannot be shipped.
  import('twemoji-colr-font/twemoji.css').catch(() => { /* fall back to system emoji */ })

  // Keep the native status/navigation bars matched to the site theme.
  const syncTheme = () => {
    try {
      nativeBridge()?.setTheme?.(document.documentElement.classList.contains('dark'))
    } catch { /* older app build without the bridge */ }
  }
  syncTheme()
  new MutationObserver(syncTheme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class'],
  })
}
