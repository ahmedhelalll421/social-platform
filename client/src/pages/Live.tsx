import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, mediaUrl } from '../lib/api'
import { LIVE_CATEGORIES, liveApi, liveHostAsUser, type LiveSession } from '../lib/live'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { LiveBadge, ViewerPill, useElapsed } from '../components/LiveBits'
import { Avatar, EmptyState, ErrorState, Spinner, VerifiedBadge, fmtCount } from '../components/ui'
import {
  IconEye, IconFlipCamera, IconHeartFilled, IconImage, IconLive, IconMic, IconMicOff,
  IconPlus, IconSearch, IconSparkles, IconVideo, IconVideoOff,
} from '../components/icons'

export const LIVE_FILTERS = [
  { id: 'none', label: 'Original', css: 'none' },
  { id: 'vivid', label: 'Vivid', css: 'saturate(1.45) contrast(1.08)' },
  { id: 'warm', label: 'Warm', css: 'sepia(0.32) saturate(1.25) brightness(1.05)' },
  { id: 'soft', label: 'Soft', css: 'brightness(1.12) contrast(0.92) saturate(1.1)' },
  { id: 'mono', label: 'Mono', css: 'grayscale(1) contrast(1.1)' },
] as const

export function liveFilterCss(id: string | null | undefined): string {
  return LIVE_FILTERS.find((f) => f.id === id)?.css ?? 'none'
}

function LiveCard({ live }: { live: LiveSession }) {
  const elapsed = useElapsed(live.startedAt)
  const cover = mediaUrl(live.coverUrl)
  return (
    <Link to={`/live/${live.id}`}
      className="group relative block overflow-hidden rounded-3xl bg-zinc-900 shadow-card ring-1 ring-black/5 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lift active:scale-[0.99] dark:ring-white/10"
      aria-label={`Watch ${live.host.displayName} live: ${live.title}`}>
      <div className="relative aspect-[3/4] w-full">
        {cover ? (
          <img src={cover} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover transition-transform duration-300 group-hover:scale-105" />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center bg-gradient-to-br from-brand-700 via-accent-600 to-rose-500">
            <Avatar user={liveHostAsUser(live.host)} size={84} className="ring-4 ring-white/25" />
          </div>
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/5 to-black/35" aria-hidden />
        <div className="absolute left-2.5 top-2.5 flex items-center gap-1.5">
          <LiveBadge />
          <ViewerPill count={live.viewerCount} />
        </div>
        {elapsed && (
          <span className="absolute right-2.5 top-2.5 rounded-full bg-black/45 px-2 py-0.5 text-[11px] font-bold tabular-nums text-white backdrop-blur-sm">
            {elapsed}
          </span>
        )}
        <div className="absolute inset-x-0 bottom-0 p-3 text-white">
          <p className="line-clamp-2 text-[15px] font-extrabold leading-snug tracking-tight [text-shadow:0_1px_8px_rgb(0_0_0/0.6)]">{live.title}</p>
          <div className="mt-2 flex items-center gap-2">
            <Avatar user={liveHostAsUser(live.host)} size={28} className="ring-2 ring-rose-500" />
            <span className="flex min-w-0 items-center gap-1 text-[13px] font-bold">
              <span className="truncate">{live.host.displayName}</span>
              {live.host.verified && <VerifiedBadge size={13} />}
            </span>
            <span className="ml-auto flex shrink-0 items-center gap-1 text-xs font-bold tabular-nums text-white/85">
              <IconHeartFilled size={13} className="text-rose-400" /> {fmtCount(live.likesCount)}
            </span>
          </div>
          <p className="mt-1 truncate text-[11px] font-semibold text-white/70">
            {live.category}{live.tags.length ? ` · ${live.tags.map((t) => `#${t}`).join(' ')}` : ''}
          </p>
        </div>
      </div>
    </Link>
  )
}

export default function Live() {
  const { user } = useAuth()
  const [lives, setLives] = useState<LiveSession[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [category, setCategory] = useState<string>('All')
  const [query, setQuery] = useState('')

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    try {
      setLives(await liveApi.list())
      setError('')
    } catch (e) {
      if (!quiet) setError(e instanceof Error ? e.message : 'Could not load live rooms')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
    const t = window.setInterval(() => void load(true), 15_000)
    return () => window.clearInterval(t)
  }, [load])

  const myLive = user ? lives.find((l) => l.host.id === user.id) : undefined
  const categories = useMemo(() => {
    const present = new Set(lives.map((l) => l.category))
    return LIVE_CATEGORIES.filter((c) => c === 'All' || present.has(c) || category === c)
  }, [lives, category])
  const visible = lives.filter((l) => {
    if (category !== 'All' && l.category !== category) return false
    const q = query.trim().toLowerCase()
    if (!q) return true
    return `${l.title} ${l.host.displayName} ${l.host.username} ${l.category} ${l.tags.join(' ')}`.toLowerCase().includes(q)
  })

  return (
    <div className="mx-auto max-w-5xl px-3 py-4 animate-fade-in sm:px-4 sm:py-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="page-title flex items-center gap-2">
            <IconLive size={26} className="text-rose-500" /> Live
          </h1>
          <p className="mt-0.5 text-sm muted">
            {lives.length > 0
              ? `${lives.length} ${lives.length === 1 ? 'creator is' : 'creators are'} live right now`
              : 'Watch creators live, send gifts, and join as a guest'}
          </p>
        </div>
        <Link to="/live/start"
          className="inline-flex items-center gap-2 rounded-full bg-gradient-to-b from-rose-500 to-rose-600 px-5 py-2.5 text-sm font-extrabold text-white shadow-sm transition-all hover:from-rose-600 hover:to-rose-700 active:scale-[0.97]">
          <IconVideo size={18} /> Go live
        </Link>
      </div>

      {myLive && (
        <Link to={`/live/${myLive.id}`}
          className="mt-4 flex items-center gap-3 rounded-card bg-gradient-to-r from-rose-600 to-rose-500 p-4 text-white shadow-sm transition-all hover:shadow-lift active:scale-[0.99]">
          <span className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/20">
            <IconLive size={24} />
            <span className="absolute -right-0.5 -top-0.5 h-3 w-3 animate-live-dot rounded-full bg-white ring-2 ring-rose-500" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-extrabold tracking-tight">You are live — {myLive.title}</span>
            <span className="flex items-center gap-1 text-[13px] text-white/85">
              <IconEye size={14} /> {fmtCount(myLive.viewerCount)} watching · tap to return to your room
            </span>
          </span>
          <LiveBadge className="!bg-white !text-rose-600" />
        </Link>
      )}

      <div className="relative mt-4">
        <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-3 dark:text-zinc-500">
          <IconSearch size={17} />
        </span>
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search live rooms, creators, topics…"
          aria-label="Search live rooms" className="input !rounded-full !pl-10" />
      </div>

      <div className="no-scrollbar -mx-3 mt-3 flex gap-2 overflow-x-auto px-3 pb-1 sm:-mx-4 sm:px-4" role="tablist" aria-label="Live categories">
        {categories.map((c) => (
          <button key={c} role="tab" aria-selected={category === c} onClick={() => setCategory(c)}
            className={`shrink-0 rounded-full px-4 py-2 text-sm font-bold transition-all active:scale-95 ${
              category === c
                ? 'bg-zinc-900 text-white shadow-sm dark:bg-white dark:text-zinc-900'
                : 'bg-surface text-ink-2 ring-1 ring-inset ring-line hover:text-ink dark:bg-zinc-900 dark:text-zinc-300 dark:ring-zinc-800 dark:hover:text-white'}`}>
            {c}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4" aria-label="Loading live rooms">
          {[0, 1, 2, 3].map((i) => <div key={i} className="skeleton aspect-[3/4] !rounded-3xl" />)}
        </div>
      ) : error ? (
        <div className="mt-5"><ErrorState message={error} onRetry={() => void load()} /></div>
      ) : visible.length === 0 ? (
        <div className="mt-5">
          <EmptyState
            title={lives.length === 0 ? 'Nobody is live right now' : 'No live rooms match'}
            body={lives.length === 0
              ? 'Be the first — go live, meet your audience face to face, and earn gifts in real time.'
              : 'Try another category or search term.'}
            action={<Link to="/live/start" className="btn-danger px-6 !py-2.5"><IconVideo size={18} /> Go live</Link>} />
        </div>
      ) : (
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {visible.map((live) => <LiveCard key={live.id} live={live} />)}
        </div>
      )}
    </div>
  )
}

/* ---------------- Go live setup (/live/start) ---------------- */

export function GoLive() {
  const navigate = useNavigate()
  const { toast } = useToast()
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const [title, setTitle] = useState('')
  const [category, setCategory] = useState<string>('Chat')
  const [tags, setTags] = useState('')
  const [coverUrl, setCoverUrl] = useState<string | null>(null)
  const [coverBusy, setCoverBusy] = useState(false)
  const [saveReplay, setSaveReplay] = useState(true)
  const [filter, setFilter] = useState<string>('none')
  const [facing, setFacing] = useState<'user' | 'environment'>('user')
  const [micOn, setMicOn] = useState(true)
  const [camOn, setCamOn] = useState(true)
  const [camError, setCamError] = useState('')
  const [agreed, setAgreed] = useState(false)
  const [starting, setStarting] = useState(false)

  const startPreview = useCallback(async (mode: 'user' | 'environment') => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: mode, width: { ideal: 720 }, height: { ideal: 1280 } },
        audio: true,
      })
      streamRef.current = stream
      setCamError('')
      if (videoRef.current) {
        videoRef.current.srcObject = stream
        await videoRef.current.play().catch(() => {})
      }
    } catch {
      // Camera denied/busy: fall back to audio-only so the host can
      // still go live (the room shows their avatar + cover).
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
        streamRef.current = stream
        setCamOn(false)
        setCamError('Camera unavailable — you can still go live with audio only.')
      } catch {
        setCamError('Camera and microphone are blocked. Allow access in your browser settings to go live.')
      }
    }
  }, [])

  useEffect(() => {
    void startPreview('user')
    return () => streamRef.current?.getTracks().forEach((t) => t.stop())
  }, [startPreview])

  const flip = async () => {
    const next = facing === 'user' ? 'environment' : 'user'
    setFacing(next)
    await startPreview(next)
  }

  const toggleMic = () => {
    const track = streamRef.current?.getAudioTracks()[0]
    if (track) { track.enabled = !track.enabled; setMicOn(track.enabled) }
  }
  const toggleCam = () => {
    const track = streamRef.current?.getVideoTracks()[0]
    if (track) { track.enabled = !track.enabled; setCamOn(track.enabled) }
  }

  const uploadCover = async (file: File | undefined) => {
    if (!file) return
    setCoverBusy(true)
    try {
      const media = await api.uploadMedia(file, undefined, 'Uploading live cover…')
      setCoverUrl(media.url)
      toast('Cover added', 'success')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not upload cover', 'error')
    } finally {
      setCoverBusy(false)
    }
  }

  const start = async () => {
    if (!title.trim()) { toast('Give your live a title', 'error'); return }
    if (!agreed) { toast('Please accept the live guidelines first', 'error'); return }
    setStarting(true)
    try {
      const live = await liveApi.create({
        title: title.trim(),
        category,
        tags: tags.split(/[,\s]+/).map((t) => t.replace(/^#/, '').trim()).filter(Boolean).slice(0, 8),
        coverUrl,
        saveReplay,
      })
      try {
        sessionStorage.setItem(`live-filter-${live.id}`, filter)
        sessionStorage.setItem(`live-facing-${live.id}`, facing)
      } catch { /* private mode */ }
      streamRef.current?.getTracks().forEach((t) => t.stop())
      navigate(`/live/${live.id}`, { replace: true })
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not start your live', 'error')
      setStarting(false)
    }
  }

  const controlBtn = 'flex h-11 w-11 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur-md transition-all hover:bg-black/65 active:scale-90'

  return (
    <div className="mx-auto max-w-5xl px-3 py-4 animate-fade-in sm:px-4 sm:py-6">
      <h1 className="page-title flex items-center gap-2">
        <IconLive size={26} className="text-rose-500" /> Go live
      </h1>
      <p className="mt-0.5 text-sm muted">Set up your room, check your camera, then start streaming.</p>

      <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,380px)_1fr]">
        {/* Camera preview */}
        <div className="relative mx-auto aspect-[3/4] w-full max-w-[380px] overflow-hidden rounded-[2rem] bg-zinc-950 shadow-lift ring-1 ring-black/10 dark:ring-white/10">
          <video ref={videoRef} autoPlay muted playsInline
            className={`h-full w-full object-cover ${facing === 'user' ? '-scale-x-100' : ''} ${camOn ? '' : 'invisible'}`}
            style={{ filter: liveFilterCss(filter) }} />
          {!camOn && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-zinc-900 to-zinc-800 px-6 text-center text-white">
              <IconVideoOff size={40} className="text-white/60" />
              <p className="text-sm font-semibold text-white/85">{camError || 'Camera is off — viewers will see your cover and avatar.'}</p>
            </div>
          )}
          <span className="absolute left-3 top-3 rounded-full bg-black/45 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider text-white backdrop-blur-sm">
            Preview
          </span>
          <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-2.5">
            <button type="button" onClick={toggleMic} aria-label={micOn ? 'Mute microphone' : 'Unmute microphone'} className={controlBtn}>
              {micOn ? <IconMic size={20} /> : <IconMicOff size={20} className="text-rose-400" />}
            </button>
            <button type="button" onClick={() => void flip()} aria-label="Flip camera" className={controlBtn}>
              <IconFlipCamera size={20} />
            </button>
            <button type="button" onClick={toggleCam} aria-label={camOn ? 'Turn camera off' : 'Turn camera on'} className={controlBtn}>
              {camOn ? <IconVideo size={20} /> : <IconVideoOff size={20} className="text-rose-400" />}
            </button>
          </div>
        </div>

        {/* Setup form */}
        <div className="card space-y-4 p-5 sm:p-6">
          <div>
            <label className="label" htmlFor="live-title">Title</label>
            <input id="live-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={100}
              placeholder="What is your live about?" className="input mt-1.5" />
          </div>
          <div>
            <span className="label">Category</span>
            <div className="mt-2 flex flex-wrap gap-2">
              {LIVE_CATEGORIES.filter((c) => c !== 'All').map((c) => (
                <button key={c} type="button" onClick={() => setCategory(c)} aria-pressed={category === c}
                  className={`rounded-full px-3.5 py-1.5 text-[13px] font-bold transition-all active:scale-95 ${
                    category === c
                      ? 'bg-rose-500 text-white shadow-sm'
                      : 'bg-surface-2 text-ink-2 ring-1 ring-inset ring-line hover:text-ink dark:bg-white/[0.06] dark:text-zinc-300 dark:ring-zinc-700 dark:hover:text-white'}`}>
                  {c}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label className="label" htmlFor="live-tags">Tags</label>
            <input id="live-tags" value={tags} onChange={(e) => setTags(e.target.value)}
              placeholder="music, qna, egypt (comma separated)" className="input mt-1.5" />
          </div>
          <div className="flex items-center gap-3">
            {coverUrl ? (
              <img src={mediaUrl(coverUrl)} alt="Live cover" className="h-16 w-12 rounded-xl object-cover ring-1 ring-line dark:ring-zinc-700" />
            ) : (
              <span className="flex h-16 w-12 items-center justify-center rounded-xl bg-surface-2 text-ink-3 ring-1 ring-inset ring-line dark:bg-white/[0.06] dark:ring-zinc-700">
                <IconImage size={20} />
              </span>
            )}
            <div>
              <label className="btn-secondary cursor-pointer px-4 !py-2 text-sm">
                {coverBusy ? 'Uploading…' : coverUrl ? 'Change cover' : 'Add a cover'}
                <input type="file" accept="image/*" className="hidden" disabled={coverBusy}
                  onChange={(e) => void uploadCover(e.target.files?.[0])} />
              </label>
              <p className="mt-1 text-xs muted">Shown on the Live page before people join.</p>
            </div>
          </div>
          <div>
            <span className="label flex items-center gap-1.5"><IconSparkles size={16} className="text-brand-500" /> Filter</span>
            <div className="mt-2 flex flex-wrap gap-2">
              {LIVE_FILTERS.map((f) => (
                <button key={f.id} type="button" onClick={() => setFilter(f.id)} aria-pressed={filter === f.id}
                  className={`rounded-full px-3.5 py-1.5 text-[13px] font-bold transition-all active:scale-95 ${
                    filter === f.id
                      ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900'
                      : 'bg-surface-2 text-ink-2 ring-1 ring-inset ring-line hover:text-ink dark:bg-white/[0.06] dark:text-zinc-300 dark:ring-zinc-700 dark:hover:text-white'}`}>
                  {f.label}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-xs muted">Filters apply to your preview in this version.</p>
          </div>
          <label className="flex cursor-pointer items-center justify-between gap-3 rounded-2xl bg-surface-2/70 px-4 py-3 ring-1 ring-inset ring-zinc-900/[0.04] dark:bg-white/[0.04] dark:ring-white/[0.06]">
            <span>
              <span className="block text-sm font-bold">Save replay</span>
              <span className="block text-xs muted">Post a recording of this live as a reel when you end.</span>
            </span>
            <input type="checkbox" checked={saveReplay} onChange={(e) => setSaveReplay(e.target.checked)}
              className="h-5 w-5 shrink-0 accent-rose-500" aria-label="Save replay" />
          </label>
          <label className="flex cursor-pointer items-start gap-2.5 text-sm leading-relaxed muted">
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)}
              className="mt-0.5 h-4.5 w-4.5 shrink-0 accent-rose-500" />
            <span>
              I agree to the <Link to="/terms" className="link">Terms</Link> and live guidelines: no hate, harassment,
              dangerous acts or copyrighted broadcasts. Lives can be reported and ended by moderators.
            </span>
          </label>
          {camError && camOn && <p className="text-sm font-medium text-amber-600 dark:text-amber-400">{camError}</p>}
          <button type="button" onClick={() => void start()} disabled={starting || !title.trim() || !agreed}
            className="flex w-full items-center justify-center gap-2 rounded-full bg-gradient-to-b from-rose-500 to-rose-600 py-3.5 text-base font-extrabold text-white shadow-sm transition-all hover:from-rose-600 hover:to-rose-700 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50">
            {starting ? <Spinner label="Starting…" /> : <><IconLive size={20} /> Start live</>}
          </button>
          <p className="flex items-center justify-center gap-1 text-center text-xs faint">
            <IconPlus size={12} /> Up to 50 viewers can watch the video stream at once in this version.
          </p>
        </div>
      </div>
    </div>
  )
}
