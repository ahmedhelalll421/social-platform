import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { getUploads, subscribeUploads } from '../lib/uploadProgress'

interface Display {
  pct: number
  label: string
  fading: boolean
}

/**
 * Thin progress bar fixed to the very top of the screen, shown while any
 * upload is in flight (profile photo, story, post, group cover, message
 * media). Shows the real percentage; when the last upload finishes it
 * completes to 100% and fades out on its own — no blocking loader.
 */
export default function TopProgressBar() {
  const uploads = useSyncExternalStore(subscribeUploads, getUploads)
  const [display, setDisplay] = useState<Display | null>(null)
  const prevCount = useRef(0)

  useEffect(() => {
    const was = prevCount.current
    prevCount.current = uploads.length
    if (uploads.length > 0) {
      const avg = Math.round(uploads.reduce((s, u) => s + u.pct, 0) / uploads.length)
      const latest = uploads[uploads.length - 1]
      const label = uploads.length > 1 ? `${latest.label} (+${uploads.length - 1} more)` : latest.label
      // Cap at 99 while active: 100% of the bytes sent still waits for the
      // server's reply, and a bar sitting at 100% looks finished when it
      // isn't. The completion animation takes it to a real 100%.
      setDisplay({ pct: Math.max(4, Math.min(99, avg)), label, fading: false })
      return
    }
    if (was > 0) {
      setDisplay((d) => (d ? { ...d, pct: 100, fading: false } : d))
      const t1 = window.setTimeout(() => setDisplay((d) => (d ? { ...d, fading: true } : d)), 400)
      const t2 = window.setTimeout(() => setDisplay(null), 900)
      return () => {
        window.clearTimeout(t1)
        window.clearTimeout(t2)
      }
    }
  }, [uploads])

  if (!display) return null
  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-[110]" role="progressbar"
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={display.pct} aria-label={display.label}>
      <div
        className={`h-[3px] bg-gradient-to-r from-brand-500 via-brand-600 to-accent-500 shadow-[0_0_10px_rgb(99_102_241/0.65)] transition-[width,opacity] duration-300 ease-out ${display.fading ? 'opacity-0' : 'opacity-100'}`}
        style={{ width: `${display.pct}%` }}
      />
      <div
        className={`absolute right-3 top-2.5 flex items-center gap-2 rounded-full bg-zinc-900/90 py-1.5 pl-3 pr-2.5 text-xs font-semibold text-white shadow-pop ring-1 ring-white/10 backdrop-blur-md transition-opacity duration-300 animate-pop-in dark:bg-white/95 dark:text-zinc-900 dark:ring-black/5 ${display.fading ? 'opacity-0' : 'opacity-100'}`}
      >
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-400" />
        <span className="max-w-[55vw] truncate">{display.label}</span>
        <span className="tabular-nums text-brand-300 dark:text-brand-600">{display.pct}%</span>
      </div>
    </div>
  )
}
