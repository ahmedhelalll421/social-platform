import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api'
import type { Post } from '../lib/types'
import { EmptyState, ErrorState, Spinner, normalizePage } from '../components/ui'
import { ReelCard, ReelCommentsSheet, useReelSound } from '../components/ReelViewer'
import { ReelAdSlide } from '../components/AdCard'
import { flushWatchEvents, reelSessionId } from '../lib/watchEvents'
import { IconClapperboard, IconLive, IconSearch, IconTrending } from '../components/icons'

type Tab = 'foryou' | 'following' | 'trending'

export default function Reels() {
  const [tab, setTab] = useState<Tab>('foryou')
  const [posts, setPosts] = useState<Post[]>([])
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(true)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const { muted, toggleMute } = useReelSound()
  const [commentsFor, setCommentsFor] = useState<Post | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  const fetchPage = useCallback(async (t: Tab, p: number) => {
    if (t === 'foryou') return api.videosForYou(p, reelSessionId())
    if (t === 'following') return api.videosFollowing(p)
    return api.videosTrending(p)
  }, [])

  const load = useCallback(async (t: Tab, p: number, append: boolean) => {
    setLoading(true)
    try {
      const data = await fetchPage(t, p)
      const { items, hasMore: more } = normalizePage<Post>(data)
      setPosts((prev) => {
        if (!append) return items
        const seen = new Set(prev.map((x) => x.id))
        return [...prev, ...items.filter((x) => !seen.has(x.id))]
      })
      setHasMore(more)
      setPage(p)
      setError('')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load videos') }
    finally { setLoading(false) }
  }, [fetchPage])

  useEffect(() => { load(tab, 1, false); setActiveIdx(0) }, [tab, load])
  useEffect(() => () => { void flushWatchEvents() }, [])

  // Slides = reels with a sponsored slide after every 6th reel. The
  // underlying post list/pagination is untouched; ad slides are pure
  // presentation and fetch/report independently.
  type Slide = { kind: 'reel'; post: Post } | { kind: 'ad'; afterPost: Post; slot: number }
  const slides: Slide[] = []
  posts.forEach((post, i) => {
    slides.push({ kind: 'reel', post })
    if (i % 6 === 5) slides.push({ kind: 'ad', afterPost: post, slot: (i - 5) / 6 })
  })

  // IntersectionObserver: autoplay the visible reel
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const obs = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          const idx = Number((entry.target as HTMLElement).dataset.index)
          setActiveIdx(idx)
          if (idx >= slides.length - 3 && hasMore && !loading) load(tab, page + 1, true)
        }
      }
    }, { root: container, threshold: 0.6 })
    container.querySelectorAll('[data-index]').forEach((el) => obs.observe(el))
    return () => obs.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [posts, hasMore, loading, tab, page, load])

  const skipToNext = useCallback((fromIdx: number) => {
    const container = containerRef.current
    const next = container?.querySelector<HTMLElement>(`[data-index="${fromIdx + 1}"]`)
    next?.scrollIntoView({ behavior: 'smooth' })
  }, [])

  const centerTabs: { id: Tab; label: string }[] = [
    { id: 'following', label: 'Following' },
    { id: 'foryou', label: 'For You' },
  ]

  return (
    <div className="relative mx-auto h-[calc(100dvh-57px-64px)] max-w-md overflow-hidden bg-black lg:h-[calc(100dvh-57px)]">
      {/* TikTok-style top bar over the video: studio icon left, centered
          Following | For You with underline, trending + search right. */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-30 bg-gradient-to-b from-black/60 via-black/25 to-transparent pb-6 pt-2">
        <div className="pointer-events-auto relative flex h-11 items-center justify-center px-3">
          <span className="absolute left-3 flex items-center gap-1">
            <Link to="/studio" aria-label="Reels studio"
              className="flex h-10 w-10 items-center justify-center rounded-full text-white drop-shadow-[0_1px_6px_rgb(0_0_0/0.7)] transition-transform hover:bg-white/15 active:scale-90">
              <IconClapperboard size={24} />
            </Link>
            <Link to="/live" aria-label="Live"
              className="flex h-10 w-10 items-center justify-center rounded-full text-white drop-shadow-[0_1px_6px_rgb(0_0_0/0.7)] transition-transform hover:bg-white/15 active:scale-90">
              <IconLive size={24} />
            </Link>
          </span>
          <nav className="flex items-center gap-6" aria-label="Reels feeds">
            {centerTabs.map((t) => (
              <button key={t.id} onClick={() => setTab(t.id)} aria-pressed={tab === t.id}
                className={`relative pb-1.5 text-[17px] leading-none transition-all active:scale-95 ${tab === t.id ? 'font-extrabold text-white' : 'font-semibold text-white/65 hover:text-white/90'}`}>
                <span className="[text-shadow:0_1px_8px_rgb(0_0_0/0.65)]">{t.label}</span>
                <span aria-hidden className={`absolute -bottom-0.5 left-1/2 h-[3px] -translate-x-1/2 rounded-full bg-white transition-all duration-300 ${tab === t.id ? 'w-7 opacity-100' : 'w-0 opacity-0'}`} />
              </button>
            ))}
          </nav>
          <div className="absolute right-3 flex items-center gap-1">
            <button onClick={() => setTab('trending')} aria-label="Trending" aria-pressed={tab === 'trending'}
              className={`flex h-10 w-10 items-center justify-center rounded-full drop-shadow-[0_1px_6px_rgb(0_0_0/0.7)] transition-all hover:bg-white/15 active:scale-90 ${tab === 'trending' ? 'bg-white/20 text-white' : 'text-white'}`}>
              <IconTrending size={23} />
            </button>
            <Link to="/search" aria-label="Search"
              className="flex h-10 w-10 items-center justify-center rounded-full text-white drop-shadow-[0_1px_6px_rgb(0_0_0/0.7)] transition-transform hover:bg-white/15 active:scale-90">
              <IconSearch size={23} />
            </Link>
          </div>
        </div>
        {tab === 'trending' && (
          <p className="pointer-events-none mt-0.5 text-center text-xs font-bold uppercase tracking-widest text-white/85 [text-shadow:0_1px_8px_rgb(0_0_0/0.65)]">Trending</p>
        )}
      </div>

      {loading && posts.length === 0 ? <div className="flex h-full items-center justify-center"><Spinner label="Loading reels…" /></div>
        : error ? <div className="px-4 pt-20"><ErrorState message={error} onRetry={() => load(tab, 1, false)} /></div>
        : posts.length === 0 ? (
          <div className="px-4 pt-20"><EmptyState title="No videos here yet"
            body={tab === 'following' ? 'Follow people who post videos to see them here.' : 'Be the first to upload a video.'}
            action={<Link to="/studio" className="btn-primary">Open reels studio</Link>} /></div>
        ) : (
          <div ref={containerRef} className="no-scrollbar h-full snap-y snap-mandatory overflow-y-auto overscroll-contain">
            {slides.map((slide, i) => (
              <div key={slide.kind === 'reel' ? `reel-${slide.post.id}` : `ad-${slide.slot}-${slide.afterPost.id}`}
                data-index={i} className="h-full snap-start">
                {slide.kind === 'reel' ? (
                  <ReelCard post={slide.post} active={i === activeIdx} muted={muted}
                    onToggleMute={toggleMute}
                    onOpenComments={setCommentsFor}
                    onHide={(id) => setPosts((prev) => prev.filter((x) => x.id !== id))} />
                ) : (
                  <ReelAdSlide contextCreatorId={slide.afterPost.user_id}
                    active={i === activeIdx} onSkip={() => skipToNext(i)} />
                )}
              </div>
            ))}
            {loading && <Spinner />}
          </div>
        )}

      {/* TikTok comments sheet over the still-playing reel. */}
      {commentsFor && (
        <ReelCommentsSheet post={commentsFor} onClose={() => setCommentsFor(null)}
          onCountChange={(n) => setPosts((prev) => prev.map((p) => p.id === commentsFor.id ? { ...p, comment_count: n } : p))} />
      )}
    </div>
  )
}
