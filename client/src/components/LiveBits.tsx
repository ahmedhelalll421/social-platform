import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { liveApi, liveHostAsUser, type LiveSession } from '../lib/live'
import { Avatar, fmtCount } from './ui'
import { IconEye, IconLive, IconPlus } from './icons'

/** Red LIVE pill used on cards, rooms and strips. */
export function LiveBadge({ className = '' }: { className?: string }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-md bg-gradient-to-b from-rose-500 to-rose-600 px-1.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-white shadow-sm ${className}`}>
      <span className="h-1.5 w-1.5 animate-live-dot rounded-full bg-white" aria-hidden />
      Live
    </span>
  )
}

export function ViewerPill({ count, className = '' }: { count: number; className?: string }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-full bg-black/45 px-2 py-0.5 text-[11px] font-bold tabular-nums text-white backdrop-blur-sm ${className}`}>
      <IconEye size={12} /> {fmtCount(count)}
    </span>
  )
}

/** Poll the live list (discovery strip, navbar dot, story rings). */
export function useLives(pollMs = 30_000): { lives: LiveSession[]; loaded: boolean } {
  const [lives, setLives] = useState<LiveSession[]>([])
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    let alive = true
    const load = () => liveApi.list()
      .then((rows) => { if (alive) { setLives(rows); setLoaded(true) } })
      .catch(() => { if (alive) setLoaded(true) })
    void load()
    if (!pollMs) return () => { alive = false }
    const t = window.setInterval(load, pollMs)
    return () => { alive = false; window.clearInterval(t) }
  }, [pollMs])
  return { lives, loaded }
}

/**
 * TikTok-style live strip for Home: pulsing-ring avatars that open the
 * room, plus a Go Live entry. Renders nothing when nobody is live so
 * the feed stays clean (discovery lives in the navbar /live page).
 */
export function LiveStrip({ lives }: { lives: LiveSession[] }) {
  if (lives.length === 0) return null
  return (
    <div className="border-b border-line/80 px-4 py-3 dark:border-zinc-800/80">
      <div className="flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-1.5 text-sm font-extrabold tracking-tight">
          <IconLive size={17} className="text-rose-500" /> Live now
        </h2>
        <Link to="/live" className="link text-[13px]">See all</Link>
      </div>
      <div className="no-scrollbar -mx-4 mt-2.5 flex gap-4 overflow-x-auto px-4 pb-1">
        <Link to="/live/start" className="group flex w-[64px] shrink-0 flex-col items-center gap-1.5">
          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-gradient-to-b from-rose-500 to-rose-600 text-white shadow-sm transition-transform duration-150 group-hover:scale-105 group-active:scale-95">
            <IconPlus size={24} />
          </span>
          <span className="w-full truncate text-center text-[11px] font-semibold text-rose-600 dark:text-rose-400">Go live</span>
        </Link>
        {lives.map((live) => (
          <Link key={live.id} to={`/live/${live.id}`} className="group flex w-[64px] shrink-0 flex-col items-center gap-1.5"
            aria-label={`Watch ${live.host.displayName} live — ${live.title}`}>
            <span className="relative transition-transform duration-200 group-hover:scale-105 group-active:scale-95">
              <span className="block animate-live-ring rounded-full">
                <Avatar user={liveHostAsUser(live.host)} size={56} className="border-[3px] border-surface dark:border-zinc-950" />
              </span>
              <span className="absolute -bottom-1.5 left-1/2 -translate-x-1/2">
                <LiveBadge />
              </span>
            </span>
            <span className="mt-1 w-full truncate text-center text-[11px] font-medium text-ink-2 dark:text-zinc-300">
              {live.host.displayName}
            </span>
            <span className="-mt-1 flex items-center gap-0.5 text-[10px] font-semibold tabular-nums text-ink-3 dark:text-zinc-500">
              <IconEye size={11} /> {fmtCount(live.viewerCount)}
            </span>
          </Link>
        ))}
      </div>
    </div>
  )
}

/** Elapsed "12:34" / "1:02:03" since a live started (real start time). */
export function useElapsed(startedAt: string | null): string {
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!startedAt) return
    const t = window.setInterval(() => setTick((n) => n + 1), 1000)
    return () => window.clearInterval(t)
  }, [startedAt])
  if (!startedAt) return ''
  const s = Math.max(0, Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m)
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(sec).padStart(2, '0')}`
}
