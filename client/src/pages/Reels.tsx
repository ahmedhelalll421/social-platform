import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api'
import type { Post } from '../lib/types'
import { EmptyState, ErrorState, Spinner, normalizePage } from '../components/ui'
import { ReelCard, ReelCommentsSheet } from '../components/ReelViewer'
import { flushWatchEvents, reelSessionId } from '../lib/watchEvents'
import { IconClapperboard } from '../components/icons'

type Tab = 'foryou' | 'following' | 'trending'

export default function Reels() {
  const [tab, setTab] = useState<Tab>('foryou')
  const [posts, setPosts] = useState<Post[]>([])
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(true)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const [muted, setMuted] = useState(true)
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

  // IntersectionObserver: autoplay the visible reel
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const obs = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          const idx = Number((entry.target as HTMLElement).dataset.index)
          setActiveIdx(idx)
          if (idx >= posts.length - 2 && hasMore && !loading) load(tab, page + 1, true)
        }
      }
    }, { root: container, threshold: 0.6 })
    container.querySelectorAll('[data-index]').forEach((el) => obs.observe(el))
    return () => obs.disconnect()
  }, [posts, hasMore, loading, tab, page, load])

  const tabs: { id: Tab; label: string }[] = [
    { id: 'foryou', label: 'For You' },
    { id: 'following', label: 'Following' },
    { id: 'trending', label: 'Trending' },
  ]

  return (
    <div className="mx-auto flex h-[calc(100dvh-57px-64px)] max-w-md flex-col lg:h-[calc(100dvh-57px)]">
      <div className="glass z-30 flex shrink-0 justify-center gap-1 border-b border-line/60 px-2 py-2 dark:border-zinc-800/60">
        <Link to="/studio" aria-label="Reels studio · استديو الريلز"
          className="mr-1 flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-rose-500 px-3 py-1.5 text-sm font-bold text-white shadow-lg transition-transform active:scale-95">
          <IconClapperboard size={17} /> Studio
        </Link>
        {tabs.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`min-h-9 whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-semibold transition-all active:scale-95 sm:px-4 ${tab === t.id ? 'bg-gradient-to-b from-brand-500 to-brand-600 text-white shadow-brand' : 'muted hover:bg-surface-2 hover:text-ink dark:hover:bg-zinc-800 dark:hover:text-zinc-100'}`}>
            {t.label}
          </button>
        ))}
      </div>
      {loading && posts.length === 0 ? <Spinner label="Loading reels…" />
        : error ? <div className="px-4 py-6"><ErrorState message={error} onRetry={() => load(tab, 1, false)} /></div>
        : posts.length === 0 ? (
          <div className="px-4 py-6"><EmptyState title="No videos here yet"
            body={tab === 'following' ? 'Follow people who post videos to see them here.' : 'Be the first to upload a video.'}
            action={<Link to="/studio" className="btn-primary">Open reels studio · افتح الاستديو</Link>} /></div>
        ) : (
          <div ref={containerRef} className="no-scrollbar min-h-0 flex-1 snap-y snap-mandatory overflow-y-auto overscroll-contain">
            {posts.map((p, i) => (
              <div key={p.id} data-index={i} className="h-full">
                <ReelCard post={p} active={i === activeIdx} muted={muted}
                  onToggleMute={() => setMuted((m) => !m)}
                  onOpenComments={setCommentsFor}
                  onHide={(id) => setPosts((prev) => prev.filter((x) => x.id !== id))} />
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
