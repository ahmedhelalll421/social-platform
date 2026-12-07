import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, mediaUrl, displayName } from '../lib/api'
import type { Post } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { Avatar, EmptyState, ErrorState, Spinner, VerifiedBadge, fmtCount, normalizePage } from '../components/ui'
import {
  IconBookmark, IconBookmarkFilled, IconCheck, IconComment, IconEyeOff, IconFlag,
  IconHeart, IconHeartFilled, IconLink, IconPlay, IconPlus, IconShare, IconVolume, IconVolumeOff, IconX,
} from '../components/icons'
import ReportDialog from '../components/ReportDialog'
import CommentThread from '../components/CommentThread'
import ShareSheet from '../components/ShareSheet'
import { onSocket, joinPostComments, leavePostComments } from '../lib/socket'
import ReelOverlays from '../components/ReelOverlays'
import { FILTER_CSS, coverPoster } from '../lib/reelEdit'

type Tab = 'foryou' | 'following' | 'trending'

/** Count label that pops whenever the number changes (live updates). */
function AnimatedCount({ value }: { value: number }) {
  return (
    <span key={value} className="inline-block animate-reaction-pop text-xs font-semibold tabular-nums [text-shadow:0_1px_6px_rgb(0_0_0/0.6)]">
      {fmtCount(value)}
    </span>
  )
}

function RailButton({ label, count, onClick, children, ariaLabel }: {
  label?: string; count?: number; onClick: () => void; children: React.ReactNode; ariaLabel: string
}) {
  return (
    <button onClick={onClick} aria-label={ariaLabel} className="group flex flex-col items-center gap-1 text-white">
      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-black/35 shadow-lg backdrop-blur-md transition-all duration-150 group-hover:bg-black/50 group-active:scale-90">
        {children}
      </span>
      {count !== undefined ? <AnimatedCount value={count} /> : label
        ? <span className="text-xs font-semibold [text-shadow:0_1px_6px_rgb(0_0_0/0.6)]">{label}</span> : null}
    </button>
  )
}

function ReelCard({ post, active, muted, onToggleMute, onOpenComments, onHide }: {
  post: Post
  active: boolean
  muted: boolean
  onToggleMute: () => void
  onOpenComments: (p: Post) => void
  onHide: (id: number) => void
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  const meta = post.edit_meta
  const reusedSound = post.sound && !post.sound.is_original_for_post ? post.sound : null
  const [liked, setLiked] = useState(!!post.is_liked)
  const [likeCount, setLikeCount] = useState(post.like_count || 0)
  const [commentCount, setCommentCount] = useState(post.comment_count || 0)
  const [shareCount, setShareCount] = useState(post.share_count || 0)
  const [saved, setSaved] = useState(!!post.is_saved)
  const [saveCount, setSaveCount] = useState(post.save_count || 0)
  const [following, setFollowing] = useState(!!post.is_following)
  const [followRequested, setFollowRequested] = useState(false)
  const [paused, setPaused] = useState(false)
  const [pauseFlash, setPauseFlash] = useState<'play' | 'pause' | null>(null)
  const [heartBurst, setHeartBurst] = useState<{ x: number; y: number; n: number } | null>(null)
  const [progress, setProgress] = useState(0)
  const [captionOpen, setCaptionOpen] = useState(false)
  const [showReport, setShowReport] = useState(false)
  const [showShare, setShowShare] = useState(false)
  const [showMenu, setShowMenu] = useState(false)
  const tapTimer = useRef<number | null>(null)
  const longPressTimer = useRef<number | null>(null)
  const { user: me } = useAuth()
  const { toast } = useToast()
  const isOwn = me?.id === post.user_id

  const video = post.media?.find((m) => m.kind === 'video')

  // Play only the active reel; comments sheet opening does NOT pause it.
  // Reused sound: synced <audio> track + original-volume mix (edit_meta).
  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    v.playbackRate = meta?.speed || 1
    if (reusedSound) {
      v.muted = muted || (meta?.original_volume ?? 0) === 0
      v.volume = meta?.original_volume ?? 0
    } else {
      v.muted = muted
      v.volume = 1
    }
    const a = audioRef.current
    if (active && !paused) {
      if (meta?.trim_start && v.currentTime < meta.trim_start) v.currentTime = meta.trim_start
      v.play().catch(() => {})
      if (a && reusedSound) {
        a.volume = meta?.sound_volume ?? 1
        a.muted = muted
        const pos = Math.max(0, v.currentTime - (meta?.trim_start || 0))
        if (a.duration && Math.abs(a.currentTime - (pos % a.duration)) > 0.6) a.currentTime = pos % a.duration
        a.play().catch(() => {})
      }
    } else {
      v.pause()
      a?.pause()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, muted, paused])

  // Live counts: join the post room while this reel is on screen.
  useEffect(() => {
    if (!active) return
    joinPostComments(post.id)
    return () => leavePostComments(post.id)
  }, [active, post.id])

  useEffect(() => onSocket('post:counts', (p) => {
    if (p.postId !== post.id) return
    setLikeCount(p.like_count)
    setCommentCount(p.comment_count)
    setShareCount(p.share_count)
    setSaveCount(p.save_count)
  }), [post.id])

  // Comment count also arrives via the sheet's onCountChange (parent post).
  useEffect(() => { setCommentCount(post.comment_count || 0) }, [post.comment_count])

  useEffect(() => onSocket('user:follow', (p) => {
    if (p.followerId !== me?.id || p.followingId !== post.user_id) return
    setFollowing(p.status === 'following')
    setFollowRequested(p.status === 'requested')
  }), [me?.id, post.user_id])

  const toggleLike = useCallback(async (forceLike = false) => {
    if (forceLike && liked) return
    const next = forceLike ? true : !liked
    setLiked(next)
    setLikeCount((c) => Math.max(0, c + (next ? 1 : -1)))
    try {
      const res = (next ? await api.likePost(post.id) : await api.unlikePost(post.id)) as { like_count?: number }
      if (typeof res?.like_count === 'number') setLikeCount(res.like_count)
    } catch (e) {
      setLiked(!next)
      setLikeCount((c) => Math.max(0, c + (next ? -1 : 1)))
      toast(e instanceof Error ? e.message : 'Like failed', 'error')
    }
  }, [liked, post.id, toast])

  const toggleSave = async () => {
    const next = !saved
    setSaved(next)
    setSaveCount((c) => Math.max(0, c + (next ? 1 : -1)))
    try {
      const res = (next ? await api.savePost(post.id) : await api.unsavePost(post.id)) as { save_count?: number }
      if (typeof res?.save_count === 'number') setSaveCount(res.save_count)
      toast(next ? 'Saved · تم الحفظ' : 'Removed from saved · اتشال من المحفوظة', 'success')
    } catch (e) {
      setSaved(!next)
      setSaveCount((c) => Math.max(0, c + (next ? -1 : 1)))
      toast(e instanceof Error ? e.message : 'Save failed', 'error')
    }
  }

  const toggleFollow = async () => {
    if (isOwn) return
    const wasFollowing = following
    setFollowing(!wasFollowing)
    try {
      if (wasFollowing) await api.unfollow(post.user_id)
      else {
        const res = (await api.follow(post.user_id)) as { status?: string }
        if (res?.status === 'requested') { setFollowing(false); setFollowRequested(true) }
      }
    } catch (e) {
      setFollowing(wasFollowing)
      toast(e instanceof Error ? e.message : 'Follow failed', 'error')
    }
  }

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/post/${post.id}`)
      toast('Link copied · اتنسخ الرابط', 'success')
    } catch { toast('Could not copy link', 'error') }
  }

  const notInterested = async () => {
    setShowMenu(false)
    onHide(post.id)
    try { await api.hidePost(post.id) } catch { /* already hidden locally */ }
    toast('We will show you less like this · هنقلل النوع ده', 'success')
  }

  // TikTok gestures: single tap pause/play (icon flash), double tap like
  // (heart burst at the tap point), long press menu.
  const onVideoTap = (e: React.MouseEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const x = e.clientX - rect.left
    const y = e.clientY - rect.top
    if (tapTimer.current) {
      window.clearTimeout(tapTimer.current)
      tapTimer.current = null
      setHeartBurst((b) => ({ x, y, n: (b?.n ?? 0) + 1 }))
      toggleLike(true)
      return
    }
    tapTimer.current = window.setTimeout(() => {
      tapTimer.current = null
      setPaused((p) => {
        setPauseFlash(p ? 'play' : 'pause')
        window.setTimeout(() => setPauseFlash(null), 550)
        return !p
      })
    }, 260)
  }

  const startLongPress = () => {
    longPressTimer.current = window.setTimeout(() => setShowMenu(true), 550)
  }
  const cancelLongPress = () => {
    if (longPressTimer.current) window.clearTimeout(longPressTimer.current)
    longPressTimer.current = null
  }

  const seek = (e: React.PointerEvent<HTMLDivElement>) => {
    const v = videoRef.current
    if (!v || !v.duration) return
    const rect = e.currentTarget.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    const start = meta?.trim_start || 0
    const end = meta?.trim_end ?? v.duration
    v.currentTime = start + ratio * Math.max(0.1, end - start)
    if (audioRef.current?.duration) {
      audioRef.current.currentTime = (v.currentTime - start) % audioRef.current.duration
    }
    setProgress(ratio)
  }

  if (!video) return null

  return (
    <div className="relative h-full w-full snap-start snap-always select-none overflow-hidden bg-black">
      <video ref={videoRef} src={mediaUrl(video.url)}
        poster={mediaUrl(coverPoster(video.url, meta?.cover_time, video.thumbnail_url))} loop playsInline preload="metadata"
        className="h-full w-full object-contain"
        style={{ filter: FILTER_CSS[meta?.filter || 'none'] || 'none' }}
        onClick={onVideoTap}
        onPointerDown={startLongPress}
        onPointerUp={cancelLongPress}
        onPointerLeave={cancelLongPress}
        onPointerMove={cancelLongPress}
        onContextMenu={(e) => { e.preventDefault(); setShowMenu(true) }}
        onTimeUpdate={(e) => {
          const v = e.currentTarget
          const start = meta?.trim_start || 0
          const end = meta?.trim_end ?? v.duration
          if (end && v.currentTime >= end) {
            v.currentTime = start
            if (audioRef.current) audioRef.current.currentTime = 0
          }
          if (v.duration) {
            const span = Math.max(0.1, (end || v.duration) - start)
            setProgress(Math.min(1, Math.max(0, (v.currentTime - start) / span)))
          }
          if (v.duration && v.currentTime > 0 && !v.dataset.viewed) {
            v.dataset.viewed = '1'
            api.viewPost(post.id, v.currentTime, false, false).catch(() => {})
          }
        }}
        onEnded={() => api.viewPost(post.id, 0, true, false).catch(() => {})} />
      {reusedSound && <audio ref={audioRef} src={mediaUrl(reusedSound.audio_url)} loop preload="auto" />}
      <ReelOverlays overlays={meta?.overlays} />

      {heartBurst && (
        <span key={heartBurst.n} className="pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-1/2 text-rose-500 drop-shadow-[0_8px_24px_rgb(244_63_94/0.45)] animate-heart-pop"
          style={{ left: heartBurst.x, top: heartBurst.y }}>
          <IconHeartFilled size={96} />
        </span>
      )}
      {pauseFlash && (
        <span className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center text-white/90 animate-pop-in">
          {pauseFlash === 'pause'
            ? <span className="flex gap-2"><span className="h-16 w-4 rounded bg-white/90" /><span className="h-16 w-4 rounded bg-white/90" /></span>
            : <IconPlay size={72} />}
        </span>
      )}

      <button onClick={onToggleMute} aria-label={muted ? 'Unmute · شغّل الصوت' : 'Mute · اكتم الصوت'}
        className="absolute right-3 top-3 z-10 flex items-center gap-1.5 rounded-full bg-black/40 px-3 py-1.5 text-xs font-medium text-white shadow-lg backdrop-blur-md transition-all hover:bg-black/55 active:scale-95">
        {muted ? <><IconVolumeOff size={14} /> Muted</> : <><IconVolume size={14} /> Sound</>}
      </button>

      {/* Bottom-left: author, caption, sound row (TikTok) */}
      <div className="absolute bottom-0 left-0 right-0 z-10 bg-gradient-to-t from-black/85 via-black/35 to-transparent pb-6 pl-4 pr-24 pt-20 text-white">
        <div className="flex items-center gap-2">
          <Link to={`/profile/${post.author?.username}`} className="text-[15px] font-bold [text-shadow:0_1px_6px_rgb(0_0_0/0.5)]">
            @{post.author?.username}
          </Link>
          {post.author?.is_verified && <VerifiedBadge size={15} />}
          {!isOwn && !following && (
            <button onClick={toggleFollow}
              className="rounded-md border border-white/70 px-2.5 py-0.5 text-xs font-semibold transition-all active:scale-95">
              {followRequested ? 'Requested · تم الطلب' : 'Follow · متابعة'}
            </button>
          )}
        </div>
        {post.caption && (
          <p onClick={() => setCaptionOpen((o) => !o)}
            className={`mt-2 cursor-pointer whitespace-pre-wrap break-words text-sm leading-relaxed [text-shadow:0_1px_6px_rgb(0_0_0/0.5)] ${captionOpen ? '' : 'line-clamp-2'}`}>
            {post.caption}
          </p>
        )}
        {post.sound ? (
          <Link to={`/sound/${post.sound.id}`}
            className="mt-2 flex max-w-full items-center gap-1.5 text-xs font-medium text-white/95 [text-shadow:0_1px_6px_rgb(0_0_0/0.5)]">
            <span aria-hidden className="shrink-0">♪</span>
            <span className="truncate">{post.sound.title}</span>
          </Link>
        ) : (
          <p className="mt-2 flex items-center gap-1.5 text-xs text-white/90 [text-shadow:0_1px_6px_rgb(0_0_0/0.5)]">
            <span aria-hidden>♪</span> Original sound · الصوت الأصلي — @{post.author?.username}
          </p>
        )}
      </div>

      {/* Right rail (TikTok): avatar+follow, like, comment, save, share, disc */}
      <div className="absolute bottom-16 right-3 z-10 flex flex-col items-center gap-4">
        <span className="relative mb-1">
          <Link to={`/profile/${post.author?.username}`} aria-label={`@${post.author?.username}`}>
            <Avatar user={post.author} size={48} className="ring-2 ring-white" />
          </Link>
          {!isOwn && !following && (
            <button onClick={toggleFollow} aria-label="Follow · متابعة"
              className="absolute -bottom-2.5 left-1/2 flex h-5 w-5 -translate-x-1/2 items-center justify-center rounded-full bg-rose-500 text-white shadow transition-transform active:scale-90">
              {followRequested ? <IconCheck size={12} /> : <IconPlus size={14} />}
            </button>
          )}
        </span>
        <RailButton ariaLabel="Like · إعجاب" count={likeCount} onClick={() => toggleLike()}>
          <span key={String(liked)} className="animate-reaction-pop">
            {liked
              ? <IconHeartFilled size={30} className="text-rose-500 drop-shadow-[0_2px_10px_rgb(244_63_94/0.55)]" />
              : <IconHeart size={30} />}
          </span>
        </RailButton>
        <RailButton ariaLabel="Comments · التعليقات" count={commentCount} onClick={() => {
          if (post.allow_comments === false && !isOwn) { toast('Comments are off · التعليقات مقفولة', 'error'); return }
          onOpenComments({ ...post, comment_count: commentCount })
        }}>
          <IconComment size={28} />
        </RailButton>
        <RailButton ariaLabel="Save · حفظ" count={saveCount} onClick={toggleSave}>
          <span key={String(saved)} className="animate-reaction-pop">
            {saved ? <IconBookmarkFilled size={26} className="text-amber-400" /> : <IconBookmark size={26} />}
          </span>
        </RailButton>
        <RailButton ariaLabel="Share · مشاركة" count={shareCount} onClick={() => setShowShare(true)}>
          <IconShare size={28} />
        </RailButton>
        {post.sound ? (
          <Link to={`/sound/${post.sound.id}`} aria-label="Sound page · صفحة الصوت"
            className="mt-1 block animate-spin overflow-hidden rounded-full ring-2 ring-white/40" style={{ animationDuration: '6s' }}>
            <Avatar user={post.sound.creator || post.author} size={36} />
          </Link>
        ) : (
          <span className="mt-1 block animate-spin overflow-hidden rounded-full ring-2 ring-white/40" style={{ animationDuration: '6s' }}>
            <Avatar user={post.author} size={36} />
          </span>
        )}
      </div>

      {/* Scrubbable progress bar */}
      <div className="absolute bottom-0 left-0 right-0 z-20 h-4 cursor-pointer" role="slider" aria-label="Seek"
        onPointerDown={(e) => { e.stopPropagation(); seek(e) }}>
        <div className="absolute bottom-0 left-0 right-0 h-[3px] bg-white/25">
          <div className="h-full bg-rose-500" style={{ width: `${progress * 100}%` }} />
        </div>
      </div>

      {showShare && (
        <ShareSheet post={{ ...post, share_count: shareCount }} onClose={() => setShowShare(false)}
          onChanged={(p) => setShareCount(p.share_count || 0)} />
      )}
      {showReport && (
        <ReportDialog targetType="video" targetId={post.id} ownerId={post.user_id}
          ownerName={displayName(post.author)} onClose={() => setShowReport(false)} />
      )}

      {/* Long-press menu (TikTok) */}
      {showMenu && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 animate-fade-in" onClick={() => setShowMenu(false)}>
          <div className="w-full max-w-md rounded-t-3xl bg-surface p-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-pop animate-slide-up dark:bg-zinc-900"
            onClick={(e) => e.stopPropagation()}>
            <div className="mx-auto mb-2 h-1.5 w-10 rounded-full bg-zinc-300 dark:bg-zinc-700" />
            {[
              { icon: <IconEyeOff size={20} />, label: 'Not interested · مش مهتم', fn: notInterested },
              { icon: saved ? <IconBookmarkFilled size={20} /> : <IconBookmark size={20} />, label: saved ? 'Remove from saved · إزالة من المحفوظة' : 'Save · حفظ', fn: () => { setShowMenu(false); toggleSave() } },
              { icon: <IconShare size={20} />, label: 'Share · مشاركة', fn: () => { setShowMenu(false); setShowShare(true) } },
              { icon: <IconLink size={20} />, label: 'Copy link · نسخ الرابط', fn: () => { setShowMenu(false); copyLink() } },
              ...(!isOwn ? [{ icon: <IconFlag size={20} />, label: 'Report · إبلاغ', fn: () => { setShowMenu(false); setShowReport(true) } }] : []),
            ].map((item) => (
              <button key={item.label} onClick={item.fn}
                className="flex w-full items-center gap-3 rounded-2xl px-4 py-3.5 text-left text-[15px] font-medium text-ink transition-colors hover:bg-surface-2 active:bg-surface-2 dark:text-zinc-100 dark:hover:bg-zinc-800">
                {item.icon} {item.label}
              </button>
            ))}
            <button onClick={() => setShowMenu(false)}
              className="mt-1 w-full rounded-2xl px-4 py-3.5 text-center text-[15px] font-semibold muted">
              Cancel · إلغاء
            </button>
          </div>
        </div>
      )}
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
  const [muted, setMuted] = useState(true)
  const [commentsFor, setCommentsFor] = useState<Post | null>(null)
  const [sheetDragY, setSheetDragY] = useState(0)
  const [sheetClosing, setSheetClosing] = useState(false)
  const dragStartY = useRef<number | null>(null)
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

  const closeComments = useCallback(() => {
    setSheetClosing(true)
    window.setTimeout(() => {
      setCommentsFor(null)
      setSheetClosing(false)
      setSheetDragY(0)
    }, 200)
  }, [])

  const tabs: { id: Tab; label: string }[] = [
    { id: 'foryou', label: 'For You' },
    { id: 'following', label: 'Following' },
    { id: 'trending', label: 'Trending' },
  ]

  return (
    <div className="mx-auto flex h-[calc(100dvh-57px-64px)] max-w-md flex-col lg:h-[calc(100dvh-57px)]">
      <div className="glass z-30 flex shrink-0 justify-center gap-1 border-b border-line/60 px-2 py-2 dark:border-zinc-800/60">
        <Link to="/studio" aria-label="Reels studio · استديو الريلز"
          className="mr-1 flex items-center gap-1 rounded-full bg-rose-500 px-3 py-1.5 text-sm font-bold text-white shadow-lg transition-transform active:scale-95">
          🎬 Studio
        </Link>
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

      {/* TikTok comments sheet: ~70% height over the still-playing reel,
          swipe down (or tap the video area above) to close. The reel is
          NOT paused or muted while comments are open. */}
      {commentsFor && (
        <div className="fixed inset-0 z-50 flex items-end justify-center animate-fade-in">
          <button aria-label="Close comments" className="absolute inset-x-0 top-0 h-[30dvh] cursor-default" onClick={closeComments} />
          <section role="dialog" aria-label="Comments · التعليقات"
            className={`relative flex h-[70dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl bg-surface shadow-pop dark:bg-zinc-900 ${sheetClosing ? 'animate-sheet-down' : 'animate-sheet-up'}`}
            style={sheetDragY > 0 && !sheetClosing ? { transform: `translateY(${sheetDragY}px)`, animation: 'none' } : undefined}>
            <div className="shrink-0 touch-none select-none px-4 pb-2 pt-2"
              onPointerDown={(e) => { dragStartY.current = e.clientY }}
              onPointerMove={(e) => {
                if (dragStartY.current == null) return
                setSheetDragY(Math.max(0, e.clientY - dragStartY.current))
              }}
              onPointerUp={() => {
                if (sheetDragY > 90) closeComments()
                else setSheetDragY(0)
                dragStartY.current = null
              }}
              onPointerCancel={() => { setSheetDragY(0); dragStartY.current = null }}>
              <div className="mx-auto mb-2 h-1.5 w-11 rounded-full bg-zinc-300 dark:bg-zinc-700" />
              <div className="flex items-center gap-2">
                <h2 className="flex-1 text-center text-[15px] font-bold tracking-tight text-ink dark:text-zinc-50">
                  {fmtCount(commentsFor.comment_count)} comments · تعليق
                </h2>
                <button onClick={closeComments} aria-label="Close comments · إغلاق التعليقات"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-900/5 text-ink-2 transition-all hover:bg-zinc-900/10 active:scale-90 dark:bg-white/10 dark:text-zinc-300 dark:hover:bg-white/15">
                  <IconX size={18} />
                </button>
              </div>
            </div>
            <CommentThread postId={commentsFor.id} layout="sheet" autoFocus
              onCountChange={(n) => {
                setCommentsFor((c) => (c ? { ...c, comment_count: n } : c))
                setPosts((prev) => prev.map((p) => p.id === commentsFor.id ? { ...p, comment_count: n } : p))
              }} />
          </section>
        </div>
      )}
    </div>
  )
}
