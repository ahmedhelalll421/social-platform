import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api, mediaUrl, displayName } from '../lib/api'
import type { Post, Sound } from '../lib/types'
import { useToast } from '../context/ToastContext'
import { Avatar, EmptyState, ErrorState, Spinner, VerifiedBadge, fmtCount } from '../components/ui'
import { IconChevronLeft, IconHeartFilled, IconPlay } from '../components/icons'
import { coverPoster } from '../lib/reelEdit'
import { useReelViewer } from '../components/ReelViewer'
import { isGeneratedSound, stopGeneratedPreview, toggleGeneratedPreview } from '../lib/generatedSound'

/** TikTok-style sound page: identity, creator, usage, reels grid. */
export default function SoundPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { toast } = useToast()
  const openReelViewer = useReelViewer()
  const [sound, setSound] = useState<Sound | null>(null)
  const [reels, setReels] = useState<Post[]>([])
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [playing, setPlaying] = useState(false)
  const audioRef = useRef<HTMLAudioElement>(null)

  const load = async (p: number, append: boolean) => {
    setLoading(true)
    try {
      const d = await api.getSound(Number(id), p)
      setSound(d.sound)
      setReels((prev) => (append ? [...prev, ...d.reels.items] : d.reels.items))
      setHasMore(d.reels.hasMore)
      setPage(p)
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sound not found')
    } finally { setLoading(false) }
  }

  useEffect(() => { load(1, false) }, [id]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => stopGeneratedPreview(), [])
  const togglePlay = () => {
    if (sound && isGeneratedSound(sound.audio_url)) {
      setPlaying(toggleGeneratedPreview(sound.audio_url))
      return
    }
    const a = audioRef.current
    if (!a) return
    if (playing) { a.pause(); setPlaying(false) }
    else a.play().then(() => setPlaying(true)).catch(() => toast('Could not play sound · مش قادر أشغّل الصوت', 'error'))
  }
  const toggleFavorite = async () => {
    if (!sound) return
    const next = !sound.is_favorited
    setSound({ ...sound, is_favorited: next, favorite_count: Math.max(0, (sound.favorite_count || 0) + (next ? 1 : -1)) })
    try {
      if (next) await api.favoriteSound(sound.id)
      else await api.unfavoriteSound(sound.id)
    } catch {
      toast('Could not update favorites · مقدرتش أحدّث المفضلة', 'error')
      load(1, false)
    }
  }

  if (loading && !sound) return <Spinner label="Loading sound…" />
  if (error || !sound) {
    return <div className="mx-auto max-w-2xl px-4 py-6"><ErrorState message={error || 'Sound not found'} onRetry={() => load(1, false)} /></div>
  }

  return (
    <div className="mx-auto max-w-2xl px-3 py-4 animate-fade-in sm:px-4">
      <button onClick={() => navigate(-1)} aria-label="Back"
        className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-2 dark:bg-zinc-800">
        <IconChevronLeft size={18} />
      </button>

      <div className="mt-4 flex items-center gap-4">
        <button onClick={togglePlay} aria-label={playing ? 'Pause sound' : 'Play sound'}
          className="relative h-24 w-24 shrink-0 overflow-hidden rounded-full bg-gradient-to-br from-brand-500 to-fuchsia-600 shadow-pop ring-4 ring-zinc-900/10 dark:ring-white/10">
          <span className={`block h-full w-full ${playing ? 'animate-spin' : ''}`} style={{ animationDuration: '6s' }}>
            {sound.cover_url
              ? <img src={mediaUrl(sound.cover_url)} alt="" className="h-full w-full object-cover" />
              : <span className="flex h-full w-full items-center justify-center text-4xl text-white">♪</span>}
          </span>
          <span className="absolute inset-0 flex items-center justify-center bg-black/30 text-white">
            {playing ? <span className="text-xl font-bold">❚❚</span> : <IconPlay size={30} />}
          </span>
        </button>
        {!isGeneratedSound(sound.audio_url) && (
          <audio ref={audioRef} src={mediaUrl(sound.audio_url)} loop preload="metadata"
            onPause={() => setPlaying(false)} onPlay={() => setPlaying(true)} />
        )}
        <div className="min-w-0 flex-1">
          <h1 className="break-words text-xl font-extrabold leading-snug tracking-tight">{sound.title}</h1>
          {sound.creator && (
            <Link to={`/profile/${sound.creator.username}`} className="mt-1.5 flex items-center gap-1.5 text-sm font-semibold muted">
              <Avatar user={sound.creator} size={22} />
              {displayName(sound.creator)} @{sound.creator.username}
              {sound.creator.is_verified ? <VerifiedBadge size={14} /> : null}
            </Link>
          )}
          <p className="mt-1 text-sm faint">
            {fmtCount(sound.usage_count)} videos · فيديو بيستخدم الصوت ده
            {sound.duration ? ` · ${Math.round(sound.duration)}s` : ''}
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5 text-[11px] font-bold">
            {sound.rising && <span className="rounded-full bg-rose-500 px-2.5 py-1 text-white">↗ Rising · صاعد</span>}
            {sound.is_generated && <span className="rounded-full bg-emerald-500 px-2.5 py-1 text-white">Royalty-free generated loop</span>}
            {sound.category && <span className="rounded-full bg-surface-2 px-2.5 py-1 capitalize dark:bg-zinc-800">{sound.category}</span>}
            {sound.mood && <span className="rounded-full bg-surface-2 px-2.5 py-1 capitalize dark:bg-zinc-800">{sound.mood}</span>}
            {!!sound.recent_uses_7d && <span className="rounded-full bg-surface-2 px-2.5 py-1 dark:bg-zinc-800">{sound.recent_uses_7d} uses this week</span>}
            {!!sound.recent_views_7d && <span className="rounded-full bg-surface-2 px-2.5 py-1 dark:bg-zinc-800">{fmtCount(sound.recent_views_7d)} views this week</span>}
            {sound.next_milestone && <span className="rounded-full bg-surface-2 px-2.5 py-1 dark:bg-zinc-800">Next milestone {fmtCount(sound.next_milestone)}</span>}
          </div>
          {sound.license && <p className="mt-2 text-xs faint">{sound.license}{sound.attribution ? ` · ${sound.attribution}` : ''}</p>}
        </div>
      </div>

      <div className="mt-5 flex gap-2">
        <button onClick={() => navigate(`/studio?sound=${sound.id}`)}
          className="flex-1 rounded-full bg-rose-500 py-3.5 text-[15px] font-bold text-white shadow-lg transition-all hover:bg-rose-600 active:scale-[0.98]">
          ♪ Use this sound · استخدم الصوت ده
        </button>
        <button onClick={toggleFavorite} aria-label={sound.is_favorited ? 'Remove saved sound' : 'Save sound'}
          className={`rounded-full px-5 py-3.5 text-[15px] font-bold shadow-lg transition-all active:scale-[0.98] ${sound.is_favorited ? 'bg-rose-100 text-rose-600 dark:bg-rose-950/60' : 'bg-surface-2 text-ink dark:bg-zinc-800 dark:text-zinc-100'}`}>
          {sound.is_favorited ? '♥ Saved' : '♡ Save'} {sound.favorite_count ? fmtCount(sound.favorite_count) : ''}
        </button>
      </div>

      <h2 className="mt-6 text-sm font-bold">Videos using this sound · فيديوهات بتستخدم الصوت</h2>
      {reels.length === 0 ? (
        <div className="py-6"><EmptyState title="No videos yet" body="Be the first to use this sound." /></div>
      ) : (
        <div className="mt-3 grid grid-cols-3 gap-1.5">
          {reels.map((r) => {
            const video = r.media?.find((m) => m.kind === 'video')
            const poster = coverPoster(video?.url, r.edit_meta?.cover_time, video?.thumbnail_url)
            return (
              <button key={r.id} type="button" aria-label="Watch as reel · شوفه كريل"
                onClick={() => openReelViewer({ posts: reels, index: reels.findIndex((x) => x.id === r.id) })}
                className="group relative aspect-[3/4] overflow-hidden rounded-2xl bg-zinc-900 text-left">
                {poster
                  ? <img src={mediaUrl(poster)} alt="" loading="lazy" className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105" />
                  : <span className="flex h-full w-full items-center justify-center text-3xl text-white/60">♪</span>}
                <span className="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/75 to-transparent px-2 pb-1.5 pt-6 text-xs font-semibold text-white">
                  <IconHeartFilled size={13} className="text-rose-500" /> {fmtCount(r.like_count || 0)}
                  <span className="ml-auto truncate">@{r.author?.username}</span>
                </span>
              </button>
            )
          })}
        </div>
      )}
      {hasMore && (
        <button onClick={() => load(page + 1, true)} disabled={loading} className="btn-ghost mt-4 w-full !py-3">
          {loading ? 'Loading…' : 'Load more · حمّل أكتر'}
        </button>
      )}
    </div>
  )
}
