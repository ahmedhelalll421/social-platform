import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, displayName } from '../lib/api'
import type { PersonSuggestion, Post, Story, SuggestedGroupPost } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import PostCard from '../components/PostCard'
const ComposerModal = lazy(() => import('../components/ComposerModal'))
const VerifiedPromo = lazy(() => import('../components/VerifiedPromo'))
const StoryViewer = lazy(() => import('../components/StoryViewer'))
const PeopleYouMayKnow = lazy(() => import('../components/Suggestions').then((m) => ({ default: m.PeopleYouMayKnow })))
const SuggestedGroupPostCard = lazy(() => import('../components/Suggestions').then((m) => ({ default: m.SuggestedGroupPostCard })))
import { Avatar, EmptyState, ErrorState, Spinner, VerifiedBadge, normalizePage } from '../components/ui'
import { onSocket } from '../lib/socket'
import { LiveBadge, LiveStrip, useLives } from '../components/LiveBits'
import type { LiveSession } from '../lib/live'
import { IconHash, IconImage, IconPlus, IconSearch, IconSparkles, IconTrending } from '../components/icons'

const AdCard = lazy(() => import('../components/AdCard'))

function StoryTray({ liveByUser }: { liveByUser: Map<number, LiveSession> }) {
  const [groups, setGroups] = useState<{ user: Story['author']; stories: Story[] }[]>([])
  const [viewer, setViewer] = useState<{ group: number; index: number } | null>(null)
  const { toast } = useToast()
  const { user: me } = useAuth()
  const navigate = useNavigate()

  const viewerRef = useRef(viewer)
  viewerRef.current = viewer

  const loadTray = useCallback(() => {
    api.storiesFeed().then((data) => {
      // Server returns a page object {items, …}; older shapes (bare array /
      // grouped object) are still tolerated.
      let stories: Story[] = []
      if (Array.isArray(data)) stories = data
      else if (data && typeof data === 'object' && Array.isArray((data as { items?: unknown }).items)) {
        stories = (data as { items: Story[] }).items
      } else if (data && typeof data === 'object') {
        for (const val of Object.values(data as Record<string, unknown>)) {
          if (Array.isArray(val)) stories.push(...(val as Story[]))
        }
      }
      const byUser = new Map<number, { user: Story['author']; stories: Story[] }>()
      for (const s of stories) {
        const entry = byUser.get(s.user_id) ?? { user: s.author, stories: [] }
        entry.stories.push(s)
        byUser.set(s.user_id, entry)
      }
      // Instagram order at load: own story first, then unseen, then seen.
      // (Order is fixed at load so rings don't jump around while viewing.)
      const rank = (g: { user: Story['author']; stories: Story[] }) => {
        if (me && g.stories[0]?.user_id === me.id) return 0
        return g.stories.some((s) => s.author_has_unseen || !s.viewed) ? 1 : 2
      }
      const sorted = [...byUser.values()].sort((a, b) => rank(a) - rank(b))
      setGroups((prev) => {
        // Keep the open viewer's group/index stable across refetches: if a
        // viewer is open, merge fresh seen-state into the existing order
        // instead of replacing the list under it.
        if (!viewerRef.current) return sorted
        const freshByUser = new Map(sorted.map((g) => [g.stories[0]?.user_id, g]))
        const merged = prev.map((g) => freshByUser.get(g.stories[0]?.user_id) ?? g)
        for (const g of sorted) {
          if (!merged.some((m) => m.stories[0]?.user_id === g.stories[0]?.user_id)) merged.push(g)
        }
        return merged
      })
    }).catch(() => { /* keep last good tray on transient failures */ })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me?.id])

  useEffect(() => { loadTray() }, [loadTray])

  // A new story must flip its author's ring back to colorful on the home
  // tray — the tray used to load once on mount and never refresh, so a
  // seen author stayed gray until a full page reload. Refresh on:
  // socket story:new (live), window focus, and tab becoming visible.
  useEffect(() => {
    const off = onSocket('story:new', () => loadTray())
    const onFocus = () => loadTray()
    const onVisible = () => { if (document.visibilityState === 'visible') loadTray() }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      off()
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [loadTray])

  // Optimistic seen state: as the viewer opens each story, mark it viewed
  // locally so the author's ring turns gray the moment their last unseen
  // story is watched — no refresh needed.
  const markViewed = useCallback((storyId: number) => {
    setGroups((prev) => {
      const group = prev.find((g) => g.stories.some((s) => s.id === storyId))
      if (!group || group.stories.find((s) => s.id === storyId)?.viewed) return prev
      return prev.map((g) => {
        if (g !== group) return g
        const stories = g.stories.map((s) => (s.id === storyId ? { ...s, viewed: true } : s))
        const allViewed = stories.every((s) => s.viewed)
        return {
          ...g,
          stories: allViewed
            ? stories.map((s) => ({ ...s, author_has_unseen: false, author_all_viewed: true }))
            : stories,
        }
      })
    })
  }, [])

  const flat = groups.flatMap((g, gi) => g.stories.map((s, si) => ({ s, gi, si })))
  const openIndex = viewer ? flat.findIndex((f) => f.gi === viewer.group && f.si === viewer.index) : -1

  return (
    <>
      <div className="no-scrollbar flex gap-4 overflow-x-auto border-b border-line/80 px-4 py-3.5 dark:border-zinc-800/80">
        <button onClick={() => navigate('/create?story=1')} className="group press flex w-[64px] shrink-0 flex-col items-center gap-1.5">
          <span className="flex h-14 w-14 items-center justify-center rounded-full border-2 border-dashed border-zinc-300 bg-surface-2/60 text-ink-3 transition-all duration-150 group-hover:border-brand-500 group-hover:bg-brand-50 group-hover:text-brand-600 dark:border-zinc-600 dark:bg-white/5 dark:text-zinc-400 dark:group-hover:border-brand-400 dark:group-hover:bg-brand-500/10 dark:group-hover:text-brand-400">
            <IconPlus size={22} />
          </span>
          <span className="w-full truncate text-center text-[11px] font-medium text-ink-2 transition-colors group-hover:text-ink dark:text-zinc-400 dark:group-hover:text-zinc-100">Your story</span>
        </button>
        {groups.map((g, gi) => {
          const isOwn = !!me && g.stories[0]?.user_id === me.id
          // Gradient ring while anything is unseen; muted gray once fully
          // seen (own story is always muted — the + button covers adding).
          const hasUnseen = !isOwn && g.stories.some((s) => s.author_has_unseen || !s.viewed)
          // TikTok behavior: a live author's ring turns red/pulsing and
          // tapping it opens the live room instead of the story.
          const live = g.stories[0] ? liveByUser.get(g.stories[0].user_id) : undefined
          return (
          <button key={gi}
            onClick={() => { if (live) navigate(`/live/${live.id}`); else setViewer({ group: gi, index: 0 }) }}
            aria-label={live ? `Watch ${displayName(g.user)} live` : undefined}
            className="group flex w-[64px] shrink-0 flex-col items-center gap-1.5">
            <span className={`relative ${live ? 'animate-live-ring' : hasUnseen ? 'ring-story' : 'ring-story-seen'} rounded-full p-[2.5px] shadow-sm transition-transform duration-200 group-hover:scale-105 group-active:scale-95`}>
              <Avatar user={g.user} size={52} className="border-[3px] border-surface dark:border-zinc-950" />
              {live && (
                <span className="absolute -bottom-1.5 left-1/2 -translate-x-1/2"><LiveBadge /></span>
              )}
            </span>
            <span className={`w-full truncate text-center text-[11px] font-medium transition-colors group-hover:text-ink dark:group-hover:text-white ${live ? 'mt-1 font-bold text-rose-600 dark:text-rose-400' : hasUnseen ? 'text-ink-2 dark:text-zinc-300' : 'text-ink-3 dark:text-zinc-500'}`}>{isOwn ? 'Your story' : <span className="inline-flex max-w-full items-center justify-center gap-0.5"><span className="truncate">{displayName(g.user)}</span>{g.user?.is_verified ? <VerifiedBadge size={12} /> : null}</span>}</span>
          </button>
          )
        })}
        {groups.length === 0 && <p className="self-center pr-2 text-sm leading-snug muted">No stories yet — be the first to post one.</p>}
      </div>
      {viewer && openIndex >= 0 && (
        <Suspense fallback={null}>
          <StoryViewer
            stories={flat.map((f) => f.s)}
            index={openIndex}
            onViewed={markViewed}
            onClose={() => setViewer(null)}
            onNavigate={(i) => {
              const f = flat[i]
              if (f) setViewer({ group: f.gi, index: f.si })
            }}
          />
        </Suspense>
      )}
    </>
  )
}

/** Facebook-style trigger bar: tapping opens the full composer modal. */
function ComposerTrigger({ onOpen }: { onOpen: () => void }) {
  const { user } = useAuth()
  return (
    <div className="flex items-center gap-3 border-b border-line/80 px-4 py-3.5 dark:border-zinc-800/80">
      <Avatar user={user} size={40} link />
      <button onClick={onOpen}
        className="min-w-0 flex-1 truncate rounded-full bg-surface-2/80 px-4 py-2.5 text-left text-[15px] text-ink-3 ring-1 ring-inset ring-zinc-900/[0.04] transition-all duration-150 hover:bg-surface-2 hover:text-ink-2 active:scale-[0.99] dark:bg-white/[0.07] dark:text-zinc-400 dark:ring-white/[0.06] dark:hover:bg-white/10 dark:hover:text-zinc-200">
        What&apos;s happening?!
      </button>
      <button onClick={onOpen} aria-label="Add photo or video"
        className="press flex shrink-0 items-center justify-center rounded-full p-2 text-emerald-600 transition-colors hover:bg-emerald-500/10 dark:text-emerald-400">
        <IconImage size={20} />
      </button>
    </div>
  )
}

function RightRail() {
  const [trending, setTrending] = useState<{ tag: string; count: number }[]>([])
  const [query, setQuery] = useState('')
  const navigate = useNavigate()

  useEffect(() => {
    api.trending().then((t) => { if (t?.hashtags) setTrending(t.hashtags.slice(0, 6)) }).catch(() => {})
  }, [])

  const search = (e: React.FormEvent) => {
    e.preventDefault()
    if (query.trim()) navigate(`/search?q=${encodeURIComponent(query.trim())}`)
  }

  return (
    <aside className="sticky top-5 hidden w-[320px] shrink-0 flex-col gap-5 xl:flex">
      <form onSubmit={search} className="card p-1.5 transition-shadow duration-200 focus-within:shadow-lift focus-within:ring-4 focus-within:ring-brand-500/10">
        <div className="relative">
          <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-3 dark:text-zinc-500">
            <IconSearch size={17} />
          </span>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search Social"
            className="w-full rounded-full bg-transparent py-2.5 pl-10 pr-4 text-sm font-medium text-ink outline-none placeholder:font-normal placeholder:text-zinc-400 dark:text-zinc-100 dark:placeholder:text-zinc-500" />
        </div>
      </form>

      {trending.length > 0 && (
        <section className="card p-5">
          <h2 className="section-title flex items-center gap-2">
            <IconTrending size={18} className="text-brand-600 dark:text-brand-400" /> Trending
          </h2>
          <ul className="-mx-2 mt-3 space-y-0.5">
            {trending.map((t) => (
              <li key={t.tag}>
                <Link to={`/search?q=%23${encodeURIComponent(t.tag)}&type=hashtags`}
                  className="group flex items-center gap-3 rounded-2xl px-2.5 py-2.5 transition-all duration-150 hover:bg-zinc-900/[0.04] active:scale-[0.99] dark:hover:bg-white/[0.05]">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-600 ring-1 ring-inset ring-brand-100 transition-transform duration-150 group-hover:scale-105 dark:bg-brand-500/10 dark:text-brand-400 dark:ring-brand-500/20">
                    <IconHash size={17} />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold tracking-tight text-ink transition-colors group-hover:text-brand-600 dark:text-zinc-100 dark:group-hover:text-brand-400">#{t.tag}</span>
                    <span className="mt-0.5 block text-xs tabular-nums muted">{t.count} posts</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="overflow-hidden rounded-card bg-gradient-to-br from-brand-700 via-brand-600 to-accent-600 p-5 text-white shadow-lift ring-1 ring-brand-700/20 dark:ring-white/10">
        <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-white/15 shadow-[inset_0_1px_0_rgb(255_255_255/0.25)] ring-1 ring-white/25 backdrop-blur-sm">
          <IconSparkles size={20} />
        </span>
        <h2 className="mt-3 text-lg font-bold tracking-tight">Make it yours</h2>
        <p className="mt-1 text-sm leading-relaxed text-indigo-100">
          Share a moment, start a group, or find people to follow — your feed grows with you.
        </p>
        <div className="mt-4 flex gap-2">
          <Link to="/create" className="press rounded-full bg-white px-4 py-2 text-sm font-semibold text-brand-700 shadow-sm transition-all hover:bg-brand-50 hover:shadow">Create a post</Link>
          <Link to="/explore" className="press rounded-full bg-white/15 px-4 py-2 text-sm font-semibold text-white ring-1 ring-white/30 backdrop-blur-sm transition-colors hover:bg-white/25">Explore</Link>
        </div>
      </section>
    </aside>
  )
}

export default function Home() {
  // For You = algorithmic ranking (interests + friends + engagement);
  // Following = chronological from people you follow.
  const [tab, setTab] = useState<'foryou' | 'following'>('foryou')
  const feedSession = useRef(`feed-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`)
  const [posts, setPosts] = useState<Post[]>([])
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(true)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [composerOpen, setComposerOpen] = useState(false)
  // Facebook-style suggestions interleaved in the feed: People you may
  // know carousel + suggested public-group posts (dismissals persist
  // server-side).
  const [people, setPeople] = useState<PersonSuggestion[]>([])
  const [peopleHidden, setPeopleHidden] = useState(false)
  const [groupPosts, setGroupPosts] = useState<SuggestedGroupPost[]>([])
  useEffect(() => {
    api.peopleSuggestions(12)
      .then((d) => { setPeople(d.items || []); setPeopleHidden(!!d.section_dismissed) })
      .catch(() => {})
    api.suggestedGroupPosts(6)
      .then((d) => setGroupPosts(d.items || []))
      .catch(() => {})
  }, [])
  const peopleBlock = !peopleHidden && people.length > 0 ? (
    <Suspense fallback={null}>
      <PeopleYouMayKnow people={people} onDismissSection={() => {
        setPeopleHidden(true)
        api.dismissSuggestion('people_section').catch(() => {})
      }} />
    </Suspense>
  ) : null
  const groupPostBlock = (idx: number) => groupPosts[idx] ? (
    <Suspense fallback={null} key={`gp-${groupPosts[idx].post.id}`}>
      <SuggestedGroupPostCard item={groupPosts[idx]}
        onDismiss={(postId) => setGroupPosts((prev) => prev.filter((x) => x.post.id !== postId))} />
    </Suspense>
  ) : null
  const { toast } = useToast()
  const sentinel = useRef<HTMLDivElement>(null)
  const { lives } = useLives()
  const liveByUser = new Map(lives.map((l) => [l.host.id, l]))

  const load = useCallback(async (p: number, append: boolean) => {
    if (append) setLoadingMore(true); else setLoading(true)
    try {
      const data = await api.feed(p, 20, tab, feedSession.current)
      const { items, hasMore: more } = normalizePage<Post>(data)
      setPosts((prev) => {
        if (!append) return items
        const seen = new Set(prev.map((x) => x.id))
        return [...prev, ...items.filter((x) => !seen.has(x.id))]
      })
      setHasMore(more)
      setPage(p)
      setError('')
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Could not load feed'
      if (!append) setError(msg)
      else toast(msg, 'error')
    } finally { setLoading(false); setLoadingMore(false) }
  }, [toast, tab])

  useEffect(() => { setPosts([]); setPage(1); setHasMore(true); load(1, false) }, [load])

  useEffect(() => {
    const el = sentinel.current
    if (!el) return
    const obs = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting && hasMore && !loadingMore && !loading) load(page + 1, true)
    }, { rootMargin: '400px' })
    obs.observe(el)
    return () => obs.disconnect()
  }, [hasMore, loadingMore, loading, page, load])

  return (
    <div className="mx-auto flex max-w-[1220px] justify-center gap-6 px-0 sm:px-4">
      <div className="w-full min-w-0 max-w-[600px] flex-1 border-x border-line/80 bg-surface dark:border-zinc-800/80 dark:bg-zinc-950">
        <header className="glass sticky top-0 z-30 border-b border-line/70 px-4 pb-0 pt-3.5 dark:border-zinc-800/70">
          <h1 className="page-title">Home</h1>
          <div className="mt-2 flex" role="tablist" aria-label="Feed">
            {([['foryou', 'For You'], ['following', 'Following']] as const).map(([key, label]) => (
              <button key={key} role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
                className={`relative flex-1 pb-2.5 pt-1 text-[15px] transition-colors ${tab === key ? 'font-bold text-ink dark:text-white' : 'font-medium text-ink-3 hover:text-ink dark:text-zinc-500 dark:hover:text-zinc-200'}`}>
                {label}
                {tab === key && <span className="absolute inset-x-8 bottom-0 h-1 rounded-full bg-brand-600" />}
              </button>
            ))}
          </div>
        </header>
        <LiveStrip lives={lives} />
        <StoryTray liveByUser={liveByUser} />
        <ComposerTrigger onOpen={() => setComposerOpen(true)} />
        {composerOpen && (
          <Suspense fallback={null}>
            <ComposerModal onClose={() => setComposerOpen(false)} onPosted={(p) => setPosts((prev) => [p, ...prev])} />
          </Suspense>
        )}
        {loading ? (
          <div className="animate-fade-in">
            <span className="sr-only">Loading your feed…</span>
            {[0, 1, 2].map((i) => (
              <div key={i} className="border-b border-line/80 px-4 py-4 dark:border-zinc-800/80 sm:px-5">
                <div className="flex gap-3">
                  <div className="skeleton h-[42px] w-[42px] shrink-0 !rounded-full" />
                  <div className="min-w-0 flex-1">
                    <div className="skeleton h-3.5 w-40 max-w-full" />
                    <div className="skeleton mt-2.5 h-3.5 w-full" />
                    <div className="skeleton mt-2 h-3.5 w-2/3" />
                    <div className="skeleton mt-3.5 h-44 w-full !rounded-2xl" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )
          : error ? <div className="px-4 py-8"><ErrorState message={error} onRetry={() => load(1, false)} /></div>
          : posts.length === 0 ? (
            <>
              <div className="px-4 py-8">
                <EmptyState title="Your feed is empty" body="Follow people or create the first post to get things started."
                  action={<Link to="/explore" className="btn-primary">Explore posts</Link>} />
              </div>
              {peopleBlock}
              {groupPostBlock(0)}
            </>
          ) : (
            <>
              {posts.map((p, i) => (
                <div key={p.id}>
                  <PostCard post={p} queue={posts} onDeleted={(id) => setPosts((prev) => prev.filter((x) => x.id !== id))} onReposted={(p) => setPosts((prev) => [p, ...prev])} />
                  {i === 1 && <Suspense fallback={null}><VerifiedPromo /></Suspense>}
                  {/* People you may know after the 3rd post (or at the
                      end of a shorter feed), suggested group post every
                      ~6 posts — labeled, dismissible, not overwhelming. */}
                  {i === Math.min(2, posts.length - 1) && peopleBlock}
                  {i >= 5 && (i - 5) % 6 === 0 && groupPostBlock((i - 5) / 6)}
                  {/* Sponsored card every 6 posts (renders nothing when
                      the server has no ad for this slot). */}
                  {i % 6 === 5 && (
                    <Suspense fallback={null}>
                      <AdCard contextCreatorId={p.user_id} />
                    </Suspense>
                  )}
                  {posts.length < 6 && i === posts.length - 1 && groupPostBlock(0)}
                </div>
              ))}
              {/* Promo renders exactly once: after the 2nd post, or after
                  the only post when the feed has just one. */}
              {posts.length === 1 && <Suspense fallback={null}><VerifiedPromo /></Suspense>}
              <div ref={sentinel} />
              {loadingMore && <div className="py-1"><Spinner label="Loading more…" /></div>}
              {!hasMore && posts.length > 0 && (
                <div className="px-4 py-8">
                  <div className="divider-fade mx-auto mb-4 w-24" />
                  <p className="text-center text-sm font-medium muted">You’re all caught up 🎉</p>
                </div>
              )}
            </>
          )}
      </div>
      <RightRail />
    </div>
  )
}
