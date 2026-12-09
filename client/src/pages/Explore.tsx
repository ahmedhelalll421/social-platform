import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, mediaUrl } from '../lib/api'
import type { Post } from '../lib/types'
import { EmptyState, ErrorState, Spinner, fmtCount, normalizePage } from '../components/ui'
import { usePhotoViewer } from '../components/PhotoViewer'
import { useReelViewer } from '../components/ReelViewer'
import { IconComment, IconEye, IconFilm, IconHeart, IconTrending } from '../components/icons'
import { useToast } from '../context/ToastContext'

export default function Explore() {
  const [posts, setPosts] = useState<Post[]>([])
  const [trending, setTrending] = useState<{ tag: string; count: number }[]>([])
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const { toast } = useToast()
  const navigate = useNavigate()
  const openPhotoViewer = usePhotoViewer()
  const openReelViewer = useReelViewer()

  const load = async () => {
    setLoading(true)
    try {
      const [explore, trend] = await Promise.all([api.explore(1), api.trending().catch(() => null)])
      setPosts(normalizePage<Post>(explore).items)
      if (trend?.hashtags) setTrending(trend.hashtags)
      setError('')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load explore') }
    finally { setLoading(false) }
  }
  useEffect(() => { load() }, [])

  const search = (e: React.FormEvent) => {
    e.preventDefault()
    if (query.trim()) navigate(`/search?q=${encodeURIComponent(query.trim())}`)
  }

  return (
    <div className="mx-auto max-w-5xl animate-fade-in px-3 py-4 sm:px-4 sm:py-6">
      <form onSubmit={search} className="mb-4">
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search people, posts, groups, hashtags…"
          className="w-full rounded-full border border-line bg-surface px-5 py-3 text-[15px] shadow-card outline-none transition-all placeholder:text-zinc-400 hover:border-zinc-300 focus:border-brand-500 focus:ring-4 focus:ring-brand-500/15 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:hover:border-zinc-700" />
      </form>

      {trending.length > 0 && (
        <section className="card mb-6 p-4 sm:p-5">
          <h2 className="section-title flex items-center gap-2.5"><span className="flex h-8 w-8 items-center justify-center rounded-xl bg-brand-50 text-brand-600 ring-1 ring-inset ring-brand-100 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20"><IconTrending size={17} /></span> Trending hashtags</h2>
          <div className="mt-3 flex flex-wrap gap-2">
            {trending.map((t) => (
              <Link key={t.tag} to={`/search?q=%23${encodeURIComponent(t.tag)}&type=hashtags`}
                className="chip">
                #{t.tag} <span className="text-xs tabular-nums opacity-70">{t.count} posts</span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {loading ? <Spinner label="Loading explore…" />
        : error ? <ErrorState message={error} onRetry={load} />
        : posts.length === 0 ? <EmptyState title="Nothing to explore yet" body="Posts from the community will show up here." />
        : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3">
            {posts.map((p) => {
              const img = p.media?.find((m) => m.kind === 'image')
              const vid = p.media?.find((m) => m.kind === 'video')
              const src = img ? mediaUrl(img.url) : vid ? mediaUrl(vid.thumbnail_url) : undefined
              const postImages = (p.media ?? []).filter((m) => m.kind === 'image')
              // Real engagement behind the Explore ranking (server counts).
              const likeTotal = (p.like_count || 0) + Object.values(p.reactions ?? {}).reduce((n, c) => n + c, 0)
              const commentTotal = p.comment_count || 0
              const viewTotal = p.view_count || 0
              const countsRow = (
                <>
                  <span className="inline-flex items-center gap-1.5" title="Likes"><IconHeart size={16} /> {fmtCount(likeTotal)}</span>
                  <span className="inline-flex items-center gap-1.5" title="Comments"><IconComment size={16} /> {fmtCount(commentTotal)}</span>
                  <span className="inline-flex items-center gap-1.5" title="Views"><IconEye size={17} /> {fmtCount(viewTotal)}</span>
                </>
              )
              return (
                <Link key={p.id} to={`/post/${p.id}`}
                  onClick={vid ? (e) => {
                    // Video tile: open the full-screen reel player with the
                    // explore videos as the swipe queue.
                    e.preventDefault()
                    openReelViewer({ posts, index: posts.findIndex((x) => x.id === p.id) })
                  } : img ? (e) => {
                    // Photo tile: open the full-screen viewer (Facebook-style);
                    // comment/like actions inside lead to the post.
                    e.preventDefault()
                    openPhotoViewer({
                      photos: postImages.map((m) => ({ src: mediaUrl(m.url) ?? '' })).filter((x) => x.src),
                      index: Math.max(0, postImages.findIndex((m) => m.id === img.id)),
                      author: p.author,
                      caption: p.caption,
                      createdAt: p.created_at,
                      postId: p.id,
                      liked: !!p.is_liked || !!p.my_reaction,
                      likeCount: likeTotal,
                      commentCount: p.comment_count,
                      reactions: p.reactions,
                    })
                  } : undefined}
                  className="group press relative aspect-square overflow-hidden rounded-2xl bg-surface-2 shadow-card ring-1 ring-black/[0.04] dark:bg-zinc-800 dark:ring-white/[0.06]">
                  {src ? <img src={src} alt={p.caption ?? ''} loading="lazy" className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-105" />
                    : <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-brand-50 to-accent-500/10 p-4 dark:from-brand-500/10 dark:to-accent-500/5"><span className="line-clamp-4 text-sm font-medium leading-relaxed text-ink-2 dark:text-zinc-300">{p.caption}</span></div>}
                  {vid && <span className="absolute right-2 top-2 z-10 inline-flex items-center gap-1 rounded-full bg-black/55 px-2 py-1 text-[11px] font-semibold text-white ring-1 ring-inset ring-white/20 backdrop-blur-md"><IconFilm size={12} /> Video</span>}
                  {/* Instagram-Explore hover overlay: real likes/comments/views. */}
                  <span aria-label={`${likeTotal} likes, ${commentTotal} comments, ${viewTotal} views`}
                    className="absolute inset-0 flex items-center justify-center gap-4 bg-black/45 text-[15px] font-bold tabular-nums text-white opacity-0 backdrop-blur-[1px] transition-opacity duration-200 group-hover:opacity-100 group-focus-visible:opacity-100 sm:gap-5">
                    {countsRow}
                  </span>
                  {/* Touch devices have no hover: keep the counts visible. */}
                  <span aria-hidden="true"
                    className="absolute bottom-2 left-2 flex items-center gap-2.5 rounded-full bg-black/55 px-2.5 py-1 text-[11px] font-semibold tabular-nums text-white ring-1 ring-inset ring-white/20 backdrop-blur-md [@media(hover:hover)]:hidden">
                    {countsRow}
                  </span>
                </Link>
              )
            })}
          </div>
        )}
    </div>
  )
}
