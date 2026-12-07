import { api } from './api'

export interface WatchEventInput {
  post_id: number
  watch_seconds: number
  duration_seconds: number
  completion_rate: number
  replay_count: number
  skipped: boolean
  completed: boolean
}

const sessionId = `reels-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
let queue: WatchEventInput[] = []
let timer: number | null = null
let flushing = false

export function reelSessionId(): string {
  return sessionId
}

export async function flushWatchEvents(): Promise<void> {
  if (flushing || !queue.length) return
  flushing = true
  const events = queue.splice(0, 50)
  try {
    await api.watchEvents(sessionId, events)
  } catch {
    // Keep a bounded retry queue; recommendation signals are best-effort
    // and must never interrupt playback.
    queue = [...events, ...queue].slice(0, 100)
  } finally {
    flushing = false
  }
}

export function recordWatchEvent(event: WatchEventInput) {
  if (!event.post_id || event.watch_seconds < 0.25) return
  queue.push(event)
  if (queue.length >= 8) {
    void flushWatchEvents()
    return
  }
  if (timer == null) {
    timer = window.setTimeout(() => {
      timer = null
      void flushWatchEvents()
    }, 5000)
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => { void flushWatchEvents() })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushWatchEvents()
  })
}
