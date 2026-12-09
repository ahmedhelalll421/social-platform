// PWA install handling.
// Android/desktop Chrome fire `beforeinstallprompt`; we capture it once
// (module level, before React mounts) so Settings/banner can trigger the
// native install dialog later. iOS Safari has no install prompt — the UI
// shows Share -> Add to Home Screen instructions instead.
import { useEffect, useState } from 'react'

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let deferredPrompt: BeforeInstallPromptEvent | null = null
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((fn) => fn())

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    deferredPrompt = e as BeforeInstallPromptEvent
    notify()
  })
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null
    notify()
  })
}

export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as { standalone?: boolean }).standalone === true
  )
}

export function isIosSafari(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent
  const isIos = /iPhone|iPad|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  // Only real Safari can Add to Home Screen as a standalone app;
  // Chrome/Firefox on iOS contain CriOS/FxiOS.
  return isIos && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS/.test(ua)
}

export interface InstallState {
  /** Running as an installed app already. */
  standalone: boolean
  /** Native install dialog available (Android/desktop Chrome). */
  canPrompt: boolean
  /** iOS Safari: show manual instructions. */
  iosSafari: boolean
  promptInstall: () => Promise<'accepted' | 'dismissed' | 'unavailable'>
}

export function useInstall(): InstallState {
  const [, setTick] = useState(0)
  useEffect(() => {
    const fn = () => setTick((t) => t + 1)
    listeners.add(fn)
    return () => { listeners.delete(fn) }
  }, [])
  return {
    standalone: isStandalone(),
    canPrompt: !!deferredPrompt,
    iosSafari: isIosSafari(),
    promptInstall: async () => {
      if (!deferredPrompt) return 'unavailable'
      const prompt = deferredPrompt
      deferredPrompt = null
      notify()
      await prompt.prompt()
      const { outcome } = await prompt.userChoice
      return outcome
    },
  }
}
