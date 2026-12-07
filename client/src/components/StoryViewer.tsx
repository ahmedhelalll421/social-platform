import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, mediaUrl, displayName } from '../lib/api'
import type { Story, User } from '../lib/types'
import { useToast } from '../context/ToastContext'
import { useAuth } from '../context/AuthContext'
import { NameWithBadge, Avatar, timeAgo, fmtCount, normalizePage } from './ui'
import { useMentionAutocomplete } from './MentionAutocomplete'
import ReportDialog from './ReportDialog'

const STORY_MS = 6000
const REACTIONS = ['❤️', '🔥', '👏', '😮', '😂']
// Press-and-hold longer than this pauses; a quicker tap toggles pause.
const HOLD_MS = 250

interface ViewerRow extends User {
  view_id?: number
  viewed_at?: string
}

function expiresInLabel(expiresAt?: string | null, nowMs = Date.now()): string {
  if (!expiresAt) return ''
  const ms = new Date(expiresAt).getTime() - nowMs
  if (ms <= 0) return 'Expired'
  const mins = Math.floor(ms / 60000)
  if (mins < 1) return 'Expires in less than a minute'
  if (mins < 60) return `Expires in ${mins}m`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  if (h < 24) return m ? `Expires in ${h}h ${m}m` : `Expires in ${h}h`
  const d = Math.floor(h / 24)
  return `Expires in ${d}d ${h % 24}h`
}

export default function StoryViewer({ stories, index, onClose, onNavigate, onViewed }: {
  stories: Story[]; index: number; onClose: () => void; onNavigate: (i: number) => void
  onViewed?: (storyId: number) => void
}) {
  const story = stories[index]
  const { user: me } = useAuth()
  const [progress, setProgress] = useState(0)
  const [reply, setReply] = useState('')
  const [paused, setPaused] = useState(false)
  const [viewCount, setViewCount] = useState(0)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [showViewers, setShowViewers] = useState(false)
  const [viewers, setViewers] = useState<ViewerRow[]>([])
  const [viewersLoading, setViewersLoading] = useState(false)
  const [sheetTab, setSheetTab] = useState<'viewers' | 'reactions'>('viewers')
  const [reactions, setReactions] = useState<{ id: number; emoji: string; created_at: string; user: User }[]>([])
  const [floatKey, setFloatKey] = useState(0)
  const [showReport, setShowReport] = useState(false)
  const timer = useRef<number | null>(null)
  const progressRef = useRef(0)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const replyRef = useRef<HTMLInputElement>(null)
  const holdTimer = useRef<number | null>(null)
  const holdPausedRef = useRef(false)
  const downAtRef = useRef(0)
  const wasPausedBeforeSheetRef = useRef(false)
  const { toast } = useToast()

  // @mention autocomplete in the reply box (story author first).
  const mention = useMentionAutocomplete({
    value: reply,
    setValue: setReply,
    inputRef: replyRef,
    contextUsers: [story?.author],
  })

  const isOwner = !!me && !!story && me.id === story.user_id

  // Keep the "Expires in …" label fresh.
  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 30000)
    return () => window.clearInterval(t)
  }, [])

  useEffect(() => {
    setProgress(0)
    progressRef.current = 0
    setShowViewers(false)
    setViewers([])
    if (story) {
      setViewCount(story.view_count ?? story.viewCount ?? 0)
      // Optimistic: tell the tray right away so the author's ring can turn
      // gray as soon as their last unseen story is opened.
      onViewed?.(story.id)
      api.viewStory(story.id)
        .then((r) => {
          const n = (r as { viewCount?: number } | null)?.viewCount
          if (typeof n === 'number') setViewCount(n)
        })
        .catch(() => {})
    }
    // Keyed on story id (not the object): the tray flips `viewed` on the
    // story object when onViewed fires, which must not restart progress.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, story?.id])

  // Progress timer — resumes from the saved progress, so pausing mid-story
  // never restarts the countdown.
  useEffect(() => {
    if (paused || !story) return
    const startedAt = Date.now() - progressRef.current * STORY_MS
    timer.current = window.setInterval(() => {
      const p = (Date.now() - startedAt) / STORY_MS
      if (p >= 1) {
        window.clearInterval(timer.current!)
        progressRef.current = 0
        if (index < stories.length - 1) onNavigate(index + 1)
        else onClose()
      } else {
        progressRef.current = p
        setProgress(p)
      }
    }, 50)
    return () => { if (timer.current) window.clearInterval(timer.current) }
  }, [index, paused, story, stories.length, onNavigate, onClose])

  // A paused story must pause its video too, not just the progress bar.
  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    if (paused) v.pause()
    else v.play().catch(() => {})
  }, [paused, index])

  if (!story) return null

  const react = async (type: string) => {
    try { await api.reactStory(story.id, type); toast('Reaction sent', 'success') }
    catch { toast('Could not send your reaction. Please try again.', 'error') }
  }
  const sendReply = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!reply.trim()) return
    try { await api.replyStory(story.id, reply.trim()); setReply(''); toast('Reply sent', 'success') }
    catch { toast('Could not send your reply. Please try again.', 'error') }
  }

  // Owner: load reactions so they can float up Instagram-style.
  useEffect(() => {
    if (!isOwner || !story) { setReactions([]); return }
    let alive = true
    api.storyReactions(story.id)
      .then((d) => { if (alive) { setReactions(d.items); setFloatKey((k) => k + 1) } })
      .catch(() => {})
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [story?.id, isOwner])

  const openViewers = async () => {
    if (!isOwner) return
    wasPausedBeforeSheetRef.current = paused
    setPaused(true)
    setShowViewers(true)
    setViewersLoading(true)
    try {
      const data = await api.storyViewers(story.id)
      setViewers(normalizePage(data).items as ViewerRow[])
    } catch {
      toast('Could not load viewers. Please try again.', 'error')
    } finally {
      setViewersLoading(false)
    }
  }
  const closeViewers = () => {
    setShowViewers(false)
    if (!wasPausedBeforeSheetRef.current) setPaused(false)
  }

  const clearHold = () => {
    if (holdTimer.current) { window.clearTimeout(holdTimer.current); holdTimer.current = null }
  }

  // Instagram-style pause on the story itself:
  //  - press-and-hold (>250ms) pauses while held, resumes on release
  //  - quick tap toggles pause/resume
  // Taps on buttons/inputs never toggle (they bubble up here otherwise).
  const onMediaPointerDown = (e: React.PointerEvent) => {
    if (showViewers) return
    if ((e.target as HTMLElement).closest('button, input, textarea, form, a, [data-no-pause]')) return
    downAtRef.current = Date.now()
    holdTimer.current = window.setTimeout(() => {
      holdPausedRef.current = true
      setPaused(true)
    }, HOLD_MS)
  }
  const onMediaPointerUp = () => {
    clearHold()
    if (holdPausedRef.current) {
      holdPausedRef.current = false
      setPaused(false)
      return
    }
    if (Date.now() - downAtRef.current < HOLD_MS) setPaused((p) => !p)
  }
  const onMediaPointerLeave = () => {
    clearHold()
    if (holdPausedRef.current) {
      holdPausedRef.current = false
      setPaused(false)
    }
  }

  const expiryExact = story.expires_at
    ? new Date(story.expires_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
    : ''

  return (
    <div className="fixed inset-0 z-50 flex animate-fade-in items-center justify-center bg-zinc-950/95 backdrop-blur-md" onClick={onClose}>
      <div
        className="relative h-full w-full max-w-md overflow-hidden bg-black shadow-pop ring-1 ring-white/10 sm:h-[92vh] sm:animate-pop-in sm:rounded-[1.75rem]"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={onMediaPointerDown}
        onPointerUp={onMediaPointerUp}
        onPointerLeave={onMediaPointerLeave}
        onPointerCancel={onMediaPointerLeave}
      >
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-28 bg-gradient-to-b from-black/55 to-transparent" />
        <div className="absolute inset-x-3 top-3.5 z-20 flex gap-1.5">
          {stories.map((s, i) => (
            <div key={s.id} className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/25 shadow-sm">
              <div className="h-full rounded-full bg-white shadow-[0_0_6px_rgb(255_255_255/0.6)] transition-[width] duration-100 ease-linear" style={{ width: i < index ? '100%' : i === index ? `${progress * 100}%` : '0%' }} />
            </div>
          ))}
        </div>
        <div className="absolute inset-x-0 top-7 z-20 flex items-center justify-between gap-2 px-4">
          <div className="flex min-w-0 items-center gap-2.5 text-white">
            <span className="ring-story shrink-0 rounded-full p-[2px]">
              <Avatar user={story.author} size={32} className="border-2 border-black" link />
            </span>
            <span className="truncate text-[15px] font-bold tracking-tight drop-shadow"><NameWithBadge user={story.author} /></span>
            <span className="shrink-0 text-xs font-medium tabular-nums text-white/75 drop-shadow">{timeAgo(story.created_at)}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {isOwner && (
              <button onClick={openViewers} aria-label="See who viewed this story"
                className="press flex items-center gap-1.5 rounded-full bg-black/45 px-2.5 py-1.5 text-xs font-semibold tabular-nums text-white ring-1 ring-white/15 backdrop-blur-md transition-colors hover:bg-black/60">
                👁 {fmtCount(viewCount)}
              </button>
            )}
            <span className="hidden rounded-full bg-black/45 px-2.5 py-1.5 text-[11px] font-medium tabular-nums text-white/85 ring-1 ring-white/15 backdrop-blur-md sm:inline"
              title={expiryExact ? `Expires ${expiryExact}` : undefined}>
              {expiresInLabel(story.expires_at, nowMs)}
            </span>
            {!isOwner && (
              <button onClick={() => { setPaused(true); setShowReport(true) }} aria-label="Report story · الإبلاغ عن القصة"
                className="press flex h-9 items-center justify-center rounded-full bg-black/45 px-3 text-xs font-semibold text-white ring-1 ring-white/15 backdrop-blur-md transition-colors hover:bg-black/60">
                🚩 Report
              </button>
            )}
            <button onClick={onClose} aria-label="Close story" className="press flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-black/45 text-xl leading-none text-white ring-1 ring-white/15 backdrop-blur-md transition-colors hover:bg-black/60">×</button>
          </div>
        </div>
        <p className="absolute inset-x-0 top-[4.25rem] z-20 px-4 text-center text-[11px] font-medium tabular-nums text-white/80 drop-shadow sm:hidden"
          title={expiryExact ? `Expires ${expiryExact}` : undefined}>
          {expiresInLabel(story.expires_at, nowMs)}
        </p>
        {story.media_kind === 'video' ? (
          <video key={story.id} ref={videoRef} src={mediaUrl(story.media_url)} autoPlay muted={false} playsInline className="h-full w-full object-contain" />
        ) : (
          <img key={story.id} src={mediaUrl(story.media_url)} alt={story.caption ?? ''} className="h-full w-full object-contain" draggable={false} />
        )}
        {isOwner && reactions.length > 0 && !showViewers && (
          <div key={floatKey} className="pointer-events-none absolute inset-x-0 bottom-36 z-20 flex justify-center" aria-hidden="true">
            <div className="relative h-0 w-56">
              {reactions.slice(0, 12).map((r, i) => (
                <span key={r.id}
                  className="absolute bottom-0 animate-float-up text-[34px] leading-none drop-shadow-[0_2px_8px_rgb(0_0_0/0.45)]"
                  style={{ left: `${8 + ((i * 37) % 78)}%`, animationDelay: `${i * 0.28}s` }}>
                  {r.emoji}
                </span>
              ))}
            </div>
          </div>
        )}
        {paused && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
            <span className="flex h-[72px] w-[72px] animate-pop-in items-center justify-center rounded-full bg-black/55 text-3xl text-white ring-1 ring-white/20 backdrop-blur-md">⏸</span>
          </div>
        )}
        {story.caption && (
          <p className="absolute inset-x-0 bottom-28 z-20 mx-auto max-w-sm px-6 text-center text-sm font-medium leading-relaxed text-white [text-shadow:0_1px_8px_rgb(0_0_0/0.6)]">{story.caption}</p>
        )}
        <button aria-label="Previous story" onClick={() => index > 0 && onNavigate(index - 1)}
          className="press absolute left-3 top-1/2 z-20 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-xl leading-none text-white ring-1 ring-white/15 backdrop-blur-md transition-all hover:bg-black/60 disabled:pointer-events-none disabled:opacity-30" disabled={index === 0}>‹</button>
        <button aria-label="Next story" onClick={() => index < stories.length - 1 ? onNavigate(index + 1) : onClose()}
          className="press absolute right-3 top-1/2 z-20 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-xl leading-none text-white ring-1 ring-white/15 backdrop-blur-md transition-all hover:bg-black/60">›</button>
        <button onClick={() => setPaused((p) => !p)} className="press absolute bottom-28 right-3 z-20 rounded-full bg-black/45 px-3 py-1.5 text-xs font-semibold text-white ring-1 ring-white/15 backdrop-blur-md transition-colors hover:bg-black/60">
          {paused ? '▶ Resume' : '⏸ Pause'}
        </button>
        <div className="absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/85 via-black/40 to-transparent px-3 pb-5 pt-10">
          <div className="mb-3 flex justify-center gap-1.5">
            {REACTIONS.map((r) => (
              <button key={r} onClick={() => react(r)} className="press flex h-11 w-11 items-center justify-center rounded-full text-[26px] leading-none transition-all duration-150 hover:scale-125 hover:bg-white/10">{r}</button>
            ))}
          </div>
          <form onSubmit={sendReply} className="flex items-center gap-2.5">
            <div className="relative min-w-0 flex-1">
              <input ref={replyRef} value={reply} onChange={mention.onChange}
                onKeyDown={mention.onKeyDown} onBlur={mention.onBlur} placeholder="Reply to story…"
                className="w-full rounded-full border border-white/35 bg-black/30 px-4 py-2.5 text-sm text-white outline-none backdrop-blur-md transition-all duration-150 placeholder:text-white/60 focus:border-white/70 focus:bg-black/45 focus:ring-4 focus:ring-white/15" />
              {mention.dropdown}
            </div>
            <button className="press shrink-0 rounded-full bg-white px-5 py-2.5 text-sm font-bold text-zinc-900 shadow-sm transition-all duration-150 hover:bg-brand-50">Send</button>
          </form>
        </div>

        {showViewers && (
          <div className="absolute inset-0 z-30 flex animate-fade-in flex-col justify-end bg-black/60 backdrop-blur-[2px]" onClick={closeViewers}>
            <div className="max-h-[70%] animate-slide-up overflow-hidden rounded-t-[1.75rem] bg-surface text-ink shadow-pop dark:bg-zinc-900 dark:text-zinc-50"
              onClick={(e) => e.stopPropagation()} data-no-pause>
              <div className="border-b border-line/80 px-5 py-4 dark:border-zinc-800">
                <div className="mx-auto mb-2.5 h-1 w-11 rounded-full bg-zinc-300/80 dark:bg-zinc-700" />
                <p className="section-title tabular-nums">👁 {fmtCount(viewCount)} {viewCount === 1 ? 'view' : 'views'}</p>
                {expiryExact && <p className="mt-0.5 text-xs tabular-nums muted">Expires {expiryExact}</p>}
                <div className="mt-3 flex gap-1 rounded-full bg-surface-2 p-1 dark:bg-zinc-800/70">
                  <button onClick={() => setSheetTab('viewers')} className={`tab-btn ${sheetTab === 'viewers' ? 'tab-btn-active' : ''}`}>Viewers · المشاهدون</button>
                  <button onClick={() => setSheetTab('reactions')} className={`tab-btn ${sheetTab === 'reactions' ? 'tab-btn-active' : ''}`}>Reactions · التفاعلات ({reactions.length})</button>
                </div>
              </div>
              <div className="overflow-y-auto px-3 py-2" style={{ maxHeight: '50vh' }}>
                {sheetTab === 'reactions' ? (
                  reactions.length === 0 ? (
                    <p className="py-8 text-center text-sm muted">No reactions yet · لا تفاعلات بعد.</p>
                  ) : reactions.map((r) => (
                    <div key={r.id} className="flex items-center gap-3 rounded-2xl px-2 py-2.5 transition-colors hover:bg-zinc-900/[0.03] dark:hover:bg-white/[0.04] animate-list-in">
                      <Avatar user={r.user} size={36} link />
                      <div className="min-w-0 flex-1">
                        <Link to={`/profile/${r.user.username}`} className="block truncate text-sm font-semibold tracking-tight hover:underline hover:underline-offset-2"><NameWithBadge user={r.user} /></Link>
                        <p className="mt-0.5 truncate text-[13px] muted">@{r.user.username}</p>
                      </div>
                      <span className="text-[26px] leading-none animate-reaction-pop">{r.emoji}</span>
                      <span className="shrink-0 text-xs tabular-nums faint">{timeAgo(r.created_at)}</span>
                    </div>
                  ))
                ) : (<>
                {viewersLoading && <p className="animate-pulse py-8 text-center text-sm muted">Loading viewers…</p>}
                {!viewersLoading && viewers.length === 0 && (
                  <p className="py-8 text-center text-sm muted">No one has seen this story yet.</p>
                )}
                {viewers.map((v) => (
                  <div key={v.view_id ?? v.id} className="flex items-center gap-3 rounded-2xl px-2 py-2.5 transition-colors hover:bg-zinc-900/[0.03] dark:hover:bg-white/[0.04]">
                    <Avatar user={v} size={36} link />
                    <div className="min-w-0 flex-1">
                      <Link to={`/profile/${v.username}`} className="block truncate text-sm font-semibold tracking-tight hover:underline hover:underline-offset-2"><NameWithBadge user={v} /></Link>
                      <p className="mt-0.5 truncate text-[13px] muted">@{v.username}</p>
                    </div>
                    {v.viewed_at && <span className="shrink-0 text-xs tabular-nums faint">{timeAgo(v.viewed_at)}</span>}
                  </div>
                ))}
                </>)}
              </div>
              <button onClick={closeViewers} className="w-full border-t border-line/80 py-3.5 text-sm font-bold text-brand-600 transition-colors hover:bg-brand-50 active:bg-brand-100 dark:border-zinc-800 dark:text-brand-400 dark:hover:bg-brand-500/10 dark:active:bg-brand-500/15">Close</button>
            </div>
          </div>
        )}
        {showReport && story && (
          <ReportDialog targetType="story" targetId={story.id} ownerId={story.user_id}
            ownerName={displayName(story.author)}
            onClose={() => { setShowReport(false); setPaused(false) }} />
        )}
      </div>
    </div>
  )
}
