import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, mediaUrl, displayName } from '../lib/api'
import type { Post } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { Avatar, EmptyState, ErrorState, NameWithBadge, Spinner, VerifiedBadge, fmtCount, normalizePage, timeAgo } from '../components/ui'
import { IconBookmark, IconComment, IconFlag, IconHeart, IconHeartFilled, IconShare, IconVolume, IconVolumeOff, IconX } from '../components/icons'
import ReportDialog from '../components/ReportDialog'

type Tab = 'foryou' | 'following' | 'trending'

function ReelCard({ post, active, onOpenComments }: { post: Post; active: boolean; onOpenComments: (p: Post) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [muted, setMuted] = useState(true)
  const [liked, setLiked] = useState(!!post.is_liked)
  const [likeCount, setLikeCount] = useState(post.like_count || 0)
  const [heartBurst, setHeartBurst] = useState(false)
  const [progress, setProgress] = useState(0)
  const [showReport, setShowReport] = useState(false)
  const { user: me } = useAuth()
  const { toast } = useToast()

  const video = post.media?.find((m) => m.kind === 'video')

  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    v.muted = muted
    if (active) v.play().catch(() => {})
    else v.pause()
  }, [active, muted])

  const toggleLike = async () => {
    const next = !liked
    setLiked(next)
    setLikeCount((c) => c + (next ? 1 : -1))
    try {
      if (next) await api.likePost(post.id)
      else await api.unlikePost(post.id)
    } catch (e) { setLiked(!next); setLikeCount((c) => c + (next ? -1 : 1)); toast(e instanceof Error ? e.message : 'Like failed', 'error') }
  }

  const doubleTap = () => {
    if (!liked) toggleLike()
    setHeartBurst(true)
    setTimeout(() => setHeartBurst(false), 800)
  }

  if (!video) return null

  return (
    <div className="relative h-[calc(100dvh-57px)] w-full snap-start snap-always select-none overflow-hidden bg-black">
      <video ref={videoRef} src={mediaUrl(video.url)} poster={mediaUrl(video.thumbnail_url)} loop playsInline preload="metadata"
        className="h-full w-full object-contain"
        onDoubleClick={doubleTap}
        onClick={(e) => { const v = e.currentTarget; v.paused ? v.play() : v.pause() }}
        onTimeUpdate={(e) => {
          const v = e.currentTarget
          if (v.duration) setProgress(v.currentTime / v.duration)
          if (v.duration && v.currentTime > 0 && !v.dataset.viewed) {
            v.dataset.viewed = '1'
            api.viewPost(post.id, v.currentTime, false, false).catch(() => {})
          }
        }}
        onEnded={() => api.viewPost(post.id, 0, true, false).catch(() => {})} />
      {heartBurst && (
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-rose-500 drop-shadow-[0_8px_24px_rgb(244_63_94/0.45)] animate-heart-pop"><IconHeartFilled size={96} /></span>
      )}
      <button onClick={() => setMuted((m) => !m)} aria-label={muted ? 'Unmute' : 'Mute'}
        className="absolute right-4 top-4 z-10 flex items-center gap-1.5 rounded-full border border-white/15 bg-black/40 px-3 py-1.5 text-xs font-medium text-white shadow-lg backdrop-blur-md transition-all hover:bg-black/55 active:scale-95">
        {muted ? <><IconVolumeOff size={14} /> Muted</> : <><IconVolume size={14} /> Sound</>}
      </button>
      <div className="absolute bottom-0 left-0 right-0 z-10 bg-gradient-to-t from-black/85 via-black/35 to-transparent pb-7 pl-4 pr-20 pt-20 text-white">
        <Link to={`/profile/${post.author?.username}`} className="flex w-fit items-center gap-2">
          <Avatar user={post.author} size={36} className="ring-2 ring-white/70" />
          <span className="text-sm font-semibold [text-shadow:0_1px_6px_rgb(0_0_0/0.5)]">@{post.author?.username}</span>
          {post.author?.is_verified && <VerifiedBadge size={15} />}
          <span className="text-xs tabular-nums text-white/70">{timeAgo(post.created_at)}</span>
        </Link>
        {post.caption && <p className="mt-2.5 whitespace-pre-wrap break-words text-sm leading-relaxed [text-shadow:0_1px_6px_rgb(0_0_0/0.5)]">{post.caption}</p>}
      </div>
      <div className="absolute bottom-28 right-3 z-10 flex flex-col items-center gap-4 text-white">
        <button onClick={toggleLike} className="group flex flex-col items-center gap-1">
          <span className="flex h-12 w-12 items-center justify-center rounded-full border border-white/15 bg-black/35 shadow-lg backdrop-blur-md transition-all duration-150 group-hover:bg-black/50 group-active:scale-90">{liked ? <IconHeartFilled size={28} className="text-rose-500 drop-shadow-[0_2px_10px_rgb(244_63_94/0.55)]" /> : <IconHeart size={28} />}</span>
          <span className="text-xs font-semibold tabular-nums [text-shadow:0_1px_6px_rgb(0_0_0/0.6)]">{fmtCount(likeCount)}</span>
        </button>
        <button onClick={() => onOpenComments(post)} className="group flex flex-col items-center gap-1">
          <span className="flex h-12 w-12 items-center justify-center rounded-full border border-white/15 bg-black/35 shadow-lg backdrop-blur-md transition-all duration-150 group-hover:bg-black/50 group-active:scale-90"><IconComment size={26} /></span>
          <span className="text-xs font-semibold tabular-nums [text-shadow:0_1px_6px_rgb(0_0_0/0.6)]">{fmtCount(post.comment_count)}</span>
        </button>
        <button onClick={async () => {
          try {
            await api.sharePost(post.id)
            await navigator.clipboard.writeText(`${window.location.origin}/post/${post.id}`)
            toast('Link copied', 'success')
          } catch (e) { toast(e instanceof Error ? e.message : 'Share failed', 'error') }
        }} className="group flex flex-col items-center gap-1">
          <span className="flex h-12 w-12 items-center justify-center rounded-full border border-white/15 bg-black/35 shadow-lg backdrop-blur-md transition-all duration-150 group-hover:bg-black/50 group-active:scale-90"><IconShare size={26} /></span>
          <span className="text-xs font-semibold tabular-nums [text-shadow:0_1px_6px_rgb(0_0_0/0.6)]">{fmtCount(post.share_count)}</span>
        </button>
        {me?.id !== post.user_id && (
          <button onClick={() => setShowReport(true)} className="group flex flex-col items-center gap-1" aria-label="Report video · الإبلاغ عن الفيديو">
            <span className="flex h-12 w-12 items-center justify-center rounded-full border border-white/15 bg-black/35 shadow-lg backdrop-blur-md transition-all duration-150 group-hover:bg-black/50 group-active:scale-90"><IconFlag size={24} /></span>
            <span className="text-xs font-semibold tabular-nums [text-shadow:0_1px_6px_rgb(0_0_0/0.6)]">Report</span>
          </button>
        )}
        <button onClick={async () => {
          try { await api.savePost(post.id); toast('Saved', 'success') }
          catch (e) { toast(e instanceof Error ? e.message : 'Save failed', 'error') }
        }} className="group flex flex-col items-center gap-1">
          <span className="flex h-12 w-12 items-center justify-center rounded-full border border-white/15 bg-black/35 shadow-lg backdrop-blur-md transition-all duration-150 group-hover:bg-black/50 group-active:scale-90"><IconBookmark size={24} /></span>
          <span className="text-xs font-semibold tabular-nums [text-shadow:0_1px_6px_rgb(0_0_0/0.6)]">Save</span>
        </button>
      </div>
      {showReport && (
        <ReportDialog targetType="video" targetId={post.id} ownerId={post.user_id}
          ownerName={displayName(post.author)} onClose={() => setShowReport(false)} />
      )}
      <div className="absolute bottom-0 left-0 right-0 z-10 h-[3px] bg-white/25">
        <div className="h-full bg-gradient-to-r from-brand-500 to-accent-500 transition-[width] duration-150 ease-linear" style={{ width: `${progress * 100}%` }} />
      </div>
    </div>
  )
}

export default function Reels() {
  const [tab, setTab] = useState<Tab>('foryou')
  const [posts, setPosts] = useState<Post[]>([])
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(true)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const [commentsFor, setCommentsFor] = useState<Post | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const { toast } = useToast()
  const { user } = useAuth()

  const fetchPage = useCallback(async (t: Tab, p: number) => {
    if (t === 'foryou') return api.videosForYou(p)
    if (t === 'following') return api.videosFollowing(p)
    return api.videosTrending(p)
  }, [])

  const load = useCallback(async (t: Tab, p: number, append: boolean) => {
    setLoading(true)
    try {
      const data = await fetchPage(t, p)
      const { items, hasMore: more } = normalizePage<Post>(data)
      setPosts((prev) => append ? [...prev, ...items] : items)
      setHasMore(more)
      setPage(p)
      setError('')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load videos') }
    finally { setLoading(false) }
  }, [fetchPage])

  useEffect(() => { load(tab, 1, false); setActiveIdx(0) }, [tab, load])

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
    <div className="mx-auto max-w-md">
      <div className="glass sticky top-[57px] z-30 flex justify-center gap-1 border-b border-line/60 px-2 py-2 dark:border-zinc-800/60">
        {tabs.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`rounded-full px-4 py-1.5 text-sm font-semibold transition-all active:scale-95 ${tab === t.id ? 'bg-gradient-to-b from-brand-500 to-brand-600 text-white shadow-brand' : 'muted hover:bg-surface-2 hover:text-ink dark:hover:bg-zinc-800 dark:hover:text-zinc-100'}`}>
            {t.label}
          </button>
        ))}
      </div>
      {loading && posts.length === 0 ? <Spinner label="Loading reels…" />
        : error ? <div className="px-4 py-6"><ErrorState message={error} onRetry={() => load(tab, 1, false)} /></div>
        : posts.length === 0 ? (
          <div className="px-4 py-6"><EmptyState title="No videos here yet"
            body={tab === 'following' ? 'Follow people who post videos to see them here.' : 'Be the first to upload a video.'}
            action={<Link to="/create" className="btn-primary">Upload a video</Link>} /></div>
        ) : (
          <div ref={containerRef} className="no-scrollbar h-[calc(100dvh-57px)] snap-y snap-mandatory overflow-y-auto overscroll-contain">
            {posts.map((p, i) => (
              <div key={p.id} data-index={i}>
                <ReelCard post={p} active={i === activeIdx} onOpenComments={setCommentsFor} />
              </div>
            ))}
            {loading && <Spinner />}
          </div>
        )}

      {commentsFor && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-[2px] animate-fade-in" onClick={() => setCommentsFor(null)}>
          <div className="max-h-[70vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-surface p-5 shadow-pop animate-slide-up dark:bg-zinc-900" onClick={(e) => e.stopPropagation()}>
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-zinc-300 dark:bg-zinc-700" />
            <div className="flex items-center justify-between">
              <h3 className="section-title">Comments · {displayName(commentsFor.author)}</h3>
              <button onClick={() => setCommentsFor(null)} aria-label="Close comments" className="icon-btn !p-1.5"><IconX size={20} /></button>
            </div>
            <div className="mt-3">
              <CommentPanel postId={commentsFor.id} />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function CommentPanel({ postId }: { postId: number }) {
  const [body, setBody] = useState('')
  const [comments, setComments] = useState<{ id: number; body: string; author?: { username?: string; display_name?: string } }[]>([])
  const { toast } = useToast()
  useEffect(() => {
    api.comments(postId).then((d) => setComments(normalizePage(d).items as never)).catch(() => {})
  }, [postId])
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!body.trim()) return
    try {
      const c = await api.addComment(postId, body.trim())
      setComments((cs) => [c as never, ...cs])
      setBody('')
    } catch (err) { toast(err instanceof Error ? err.message : 'Could not post comment', 'error') }
  }
  return (
    <div>
      <form onSubmit={submit} className="flex gap-2">
        <input value={body} onChange={(e) => setBody(e.target.value)} placeholder="Add a comment…"
          className="min-w-0 flex-1 rounded-full border border-transparent bg-surface-2 px-4 py-2.5 text-sm text-ink placeholder:text-ink-3 outline-none transition-all duration-150 focus:border-brand-500 focus:bg-surface focus:ring-4 focus:ring-brand-500/15 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:bg-zinc-900" />
        <button className="btn-primary">Post</button>
      </form>
      <ul className="mt-3 space-y-2">
        {comments.map((c) => (
          <li key={c.id} className="rounded-2xl bg-surface-2/70 px-3.5 py-2.5 text-sm leading-relaxed dark:bg-zinc-800/60"><span className="font-semibold"><NameWithBadge user={c.author} /></span> {c.body}</li>
        ))}
        {comments.length === 0 && <li className="text-sm muted">No comments yet.</li>}
      </ul>
    </div>
  )
}
