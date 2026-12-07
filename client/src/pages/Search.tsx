import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api } from '../lib/api'
import type { Group, Post, User } from '../lib/types'
import { useToast } from '../context/ToastContext'
import PostCard from '../components/PostCard'
import GroupCard from '../components/GroupCard'
import { EmptyState, Spinner, UserChip, normalizePage } from '../components/ui'
import { IconSearch } from '../components/icons'

const TYPES = [
  { id: '', label: 'All' },
  { id: 'users', label: 'People' },
  { id: 'posts', label: 'Posts' },
  { id: 'videos', label: 'Videos' },
  { id: 'groups', label: 'Groups' },
  { id: 'hashtags', label: 'Hashtags' },
]

export default function Search() {
  const [params, setParams] = useSearchParams()
  const q = params.get('q') || ''
  const type = params.get('type') || ''
  const [input, setInput] = useState(q)
  const [results, setResults] = useState<unknown[]>([])
  const [loading, setLoading] = useState(false)
  const [hashtagPosts, setHashtagPosts] = useState<Post[] | null>(null)
  const { toast } = useToast()

  // Keep the input in sync when arriving from the navbar (which passes q).
  useEffect(() => { setInput(q) }, [q])

  // Typing in the input updates the URL (debounced) — the search below
  // runs off the URL param, so back/forward and shared links keep working.
  useEffect(() => {
    if (input === q) return
    const t = window.setTimeout(() => {
      setParams(input.trim() ? { q: input.trim(), ...(type ? { type } : {}) } : { ...(type ? { type } : {}) }, { replace: true })
    }, 300)
    return () => window.clearTimeout(t)
  }, [input])

  useEffect(() => {
    if (!q.trim()) { setResults([]); setHashtagPosts(null); return }
    setLoading(true)
    const run = async () => {
      try {
        if (type === 'hashtags' || q.startsWith('#')) {
          const tag = q.replace(/^#/, '')
          const data = await api.hashtag(tag)
          setHashtagPosts(normalizePage<Post>(data).items)
          setResults([])
        } else if (type) {
          const data = await api.search(q, type)
          setResults(normalizePage(data).items)
          setHashtagPosts(null)
        } else {
          // No type = "All": the API returns one section per kind
          // ({users, posts, videos, groups, hashtags, sounds}), not a
          // page — flatten the sections instead of dropping them (the old
          // code fed the sections object to normalizePage and always
          // showed "No results").
          const data = await api.search(q) as unknown as Record<string, { items?: unknown[] } | undefined>
          const flat: unknown[] = []
          for (const key of ['users', 'posts', 'videos', 'groups', 'hashtags', 'sounds']) {
            const section = data?.[key]
            if (section && Array.isArray(section.items)) flat.push(...section.items)
          }
          setResults(flat)
          setHashtagPosts(null)
        }
      } catch (e) { toast(e instanceof Error ? e.message : 'Search failed', 'error') }
      finally { setLoading(false) }
    }
    const t = window.setTimeout(run, 300)
    return () => window.clearTimeout(t)
  }, [q, type])

  const setType = (t: string) => setParams({ q, ...(t ? { type: t } : {}) })

  const isUser = (r: unknown): r is User => typeof r === 'object' && r !== null && 'username' in r && !('caption' in r)
  const isPost = (r: unknown): r is Post => typeof r === 'object' && r !== null && 'caption' in r
  const isGroup = (r: unknown): r is Group => typeof r === 'object' && r !== null && 'privacy' in r && 'owner_id' in r

  return (
    <div className="mx-auto max-w-3xl animate-fade-in px-3 py-4 sm:px-4 sm:py-6">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          setParams(input.trim() ? { q: input.trim(), ...(type ? { type } : {}) } : { ...(type ? { type } : {}) })
        }}>
        <div className="relative">
          <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-3 dark:text-zinc-500">
            <IconSearch size={17} />
          </span>
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Search people, posts, groups…"
            autoFocus
            aria-label="Search"
            className="w-full rounded-full border border-line bg-surface py-3 pl-10 pr-11 text-[15px] shadow-card outline-none transition-all placeholder:text-zinc-400 hover:border-zinc-300 focus:border-brand-500 focus:ring-4 focus:ring-brand-500/15 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:hover:border-zinc-700" />
          {input && (
            <button type="button" aria-label="Clear search" onClick={() => setInput('')}
              className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-lg leading-none text-ink-3 transition-all hover:bg-zinc-900/5 hover:text-ink active:scale-90 dark:text-zinc-500 dark:hover:bg-white/10 dark:hover:text-zinc-100">×</button>
          )}
        </div>
      </form>
      <h1 className="page-title mt-5">{q.trim() ? `Search results for “${q}”` : 'Search'}</h1>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {TYPES.map((t) => (
          <button key={t.id} onClick={() => setType(t.id)}
            className={`rounded-full px-4 py-2 text-sm font-semibold transition-all duration-150 active:scale-[0.97] ${type === t.id ? 'bg-gradient-to-b from-brand-500 to-brand-600 text-white shadow-brand' : 'bg-surface text-ink-2 ring-1 ring-inset ring-line hover:text-ink hover:ring-zinc-300 dark:bg-zinc-900 dark:text-zinc-400 dark:ring-zinc-800 dark:hover:text-zinc-100 dark:hover:ring-zinc-700'}`}>
            {t.label}
          </button>
        ))}
      </div>

      {loading ? <div className="mt-6"><Spinner label="Searching…" /></div>
        : hashtagPosts ? (
          hashtagPosts.length === 0
            ? <div className="mt-6"><EmptyState title={`No posts for #${q.replace(/^#/, '')}`} /></div>
            : <div className="mt-6 animate-fade-in space-y-4">{hashtagPosts.map((p) => <PostCard key={p.id} post={p} queue={hashtagPosts} />)}</div>
        ) : results.length === 0 ? (
          <div className="mt-6"><EmptyState title="No results" body="Try a different keyword or browse Explore." /></div>
        ) : (
          <div className="mt-6 animate-fade-in space-y-4">
            {results.map((r, i) => {
              if (isUser(r)) return (
                <div key={`u-${i}`} className="card p-4 transition-colors hover:border-brand-200 dark:hover:border-zinc-700">
                  <UserChip user={r} />
                </div>
              )
              if (isGroup(r)) return <GroupCard key={`g-${i}`} group={r} />
              if (isPost(r)) return <PostCard key={`p-${i}`} post={r} queue={results.filter(isPost)} />
              return (
                <Link key={i} to={`/search?q=${encodeURIComponent(String((r as { tag?: string }).tag ?? ''))}&type=hashtags`}
                  className="card-hover block p-4 font-semibold text-brand-700 active:scale-[0.99] dark:text-brand-300">
                  #{(r as { tag?: string }).tag ?? JSON.stringify(r)}
                </Link>
              )
            })}
          </div>
        )}
    </div>
  )
}
