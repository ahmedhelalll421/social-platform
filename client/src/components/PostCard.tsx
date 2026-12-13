import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, mediaUrl, displayName } from '../lib/api'
import type { MediaItem, Post } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { Avatar, VerifiedBadge, fmtCount, timeAgo } from './ui'
import { usePhotoViewer } from './PhotoViewer'
import { useReelViewer } from './ReelViewer'
import { FILTER_CSS, coverPoster } from '../lib/reelEdit'
import { getPostState, setPostState, subscribePostState } from '../lib/postState'
import { onSocket, joinPostComments, leavePostComments } from '../lib/socket'
import {
  IconBookmark, IconBookmarkFilled, IconComment, IconDots, IconEye, IconEyeOff,
  IconFlag, IconHeart, IconHeartFilled, IconPlay, IconRepeat, IconSparkles, IconTrash, IconUsers,
} from './icons'
const CommentThread = lazy(() => import('./CommentThread'))
const ReportDialog = lazy(() => import('./ReportDialog'))
const ShareSheet = lazy(() => import('./ShareSheet'))
const GiftButton = lazy(() => import('./GiftButton'))

const REACTIONS = ['like', 'love', 'haha', 'wow', 'sad', 'angry'] as const
const REACTION_EMOJI: Record<string, string> = { like: '👍', love: '❤️', haha: '😂', wow: '😮', sad: '😢', angry: '😡' }
const REACTION_LABEL: Record<string, string> = { like: 'Like', love: 'Love', haha: 'Haha', wow: 'Wow', sad: 'Sad', angry: 'Angry' }
/** Full emoji picker: the 6 quick reactions plus any emoji the user wants. */
const COMMON_EMOJIS = [
  '😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😊', '😍', '🥰', '😘', '😜',
  '🤪', '😎', '🥳', '😭', '😢', '😡', '🤔', '🤨', '😐', '😴', '🤯', '🥶',
  '😱', '👍', '👎', '👏', '🙌', '🙏', '💪', '👀', '🔥', '💯', '🎉', '❤️',
  '💔', '💖', '✨', '⭐', '🌟', '💡', '🎵', '⚽', '🍕', '☕', '🌹', '👑',
]
/** Resolve a reaction type to its emoji: named types map to an emoji, and a
 * custom emoji reaction IS its own emoji (never fall back to 👍). */
const reactionEmoji = (type: string) => REACTION_EMOJI[type] ?? type
/** Tint for the action button when a reaction is active. */
const REACTION_COLOR: Record<string, string> = {
  like: '!text-brand-600 dark:!text-brand-400',
  love: '!text-rose-500',
  haha: '!text-amber-500',
  wow: '!text-amber-500',
  sad: '!text-sky-500',
  angry: '!text-orange-500',
}

export { REACTIONS, REACTION_EMOJI, REACTION_LABEL }

export default function PostCard({ post: initial, onDeleted, onReposted, trackView = true, groupAdmin, disableRepost = false, queue }: {
  post: Post
  /** Sibling posts of the current list — the reel viewer's swipe queue. */
  queue?: Post[]
  onDeleted?: (id: number) => void
  onReposted?: (p: Post) => void
  trackView?: boolean
  /** Group admin tools (only rendered inside a group feed): pin/unpin and
   * remove the post. The parent owns the API calls and toasts. */
  groupAdmin?: { isPinned: boolean; onPinToggle: () => void; onRemove: () => void }
  /** Hide the repost action — group posts from private/hidden groups must
   * never leak onto the public feed (the server also rejects them). */
  disableRepost?: boolean
}) {
  const [post, setPost] = useState(() => {
    const known = getPostState(initial.id)
    return known ? { ...initial, ...known } : initial
  })
  // Reflect toggles made on other surfaces (reel viewer heart/save) so
  // closing the viewer shows the same state the user just set.
  useEffect(() => subscribePostState((id, st) => {
    if (id !== initial.id) return
    setPost((p) => ({ ...p, ...st }))
  }), [initial.id])
  const articleRef = useRef<HTMLElement | null>(null)
  const [showComments, setShowComments] = useState(false)
  // Live authoritative counts: join the post room while the card is on
  // screen (refcounted; the comments thread joins the same room).
  const countsAtRef = useRef(0)
  useEffect(() => onSocket('post:counts', (p) => {
    if (p.postId !== initial.id) return
    if (p.at && p.at < countsAtRef.current) return
    if (p.at) countsAtRef.current = p.at
    setPost((prev) => ({
      ...prev,
      like_count: p.like_count,
      comment_count: p.comment_count,
      share_count: p.share_count,
      save_count: p.save_count,
      ...(typeof p.reaction_count === 'number' ? { reaction_count: p.reaction_count } : {}),
      ...(p.reactions ? { reactions: p.reactions } : {}),
    }))
    setPostState(initial.id, {
      like_count: p.like_count, comment_count: p.comment_count,
      share_count: p.share_count, save_count: p.save_count,
      ...(typeof p.reaction_count === 'number' ? { reaction_count: p.reaction_count } : {}),
      ...(p.reactions ? { reactions: p.reactions } : {}),
    })
  }), [initial.id])
  useEffect(() => {
    const el = articleRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    let joined = false
    const io = new IntersectionObserver((entries) => {
      const visible = entries.some((e) => e.isIntersecting)
      if (visible && !joined) { joined = true; joinPostComments(initial.id) }
      else if (!visible && joined) { joined = false; leavePostComments(initial.id) }
    }, { threshold: 0.1 })
    io.observe(el)
    return () => { io.disconnect(); if (joined) leavePostComments(initial.id) }
  }, [initial.id])
  const [showReact, setShowReact] = useState(false)
  const [showAllEmojis, setShowAllEmojis] = useState(false)
  const [showShare, setShowShare] = useState(false)
  const [menu, setMenu] = useState(false)
  const [showReport, setShowReport] = useState(false)
  const [busy, setBusy] = useState(false)
  const { user } = useAuth()
  const { toast } = useToast()
  const navigate = useNavigate()
  const openPhotoViewer = usePhotoViewer()
  const openReelViewer = useReelViewer()
  const longPressTimer = useRef<number | null>(null)
  const reactBarRef = useRef<HTMLDivElement | null>(null)
  const [reactShift, setReactShift] = useState(0)
  // Facebook-style bar: centered above the reaction button, clamped so
  // it never overflows the viewport on mobile.
  useEffect(() => {
    if (!showReact) { setReactShift(0); return }
    const el = reactBarRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const margin = 8
    let shift = 0
    if (rect.left < margin) shift = margin - rect.left
    else if (rect.right > window.innerWidth - margin) shift = window.innerWidth - margin - rect.right
    setReactShift(shift)
  }, [showReact, showAllEmojis])
  const viewedRef = useRef(false)
  const isOwner = user?.id === post.user_id

  // Views: record ONE view when the card scrolls into view (the server
  // dedupes per user, so re-renders and re-opens never inflate the eye
  // count). Nested repost cards don't track — the outer card does.
  useEffect(() => {
    if (!trackView || viewedRef.current) return
    const el = articleRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !viewedRef.current) {
        viewedRef.current = true
        api.viewPost(post.id)
          .then((r) => {
            const vc = (r as { view_count?: number } | undefined)?.view_count
            if (typeof vc === 'number') setPost((p) => ({ ...p, view_count: vc }))
          })
          .catch(() => {})
        io.disconnect()
      }
    }, { threshold: 0.5 })
    io.observe(el)
    return () => io.disconnect()
  }, [post.id, trackView])

  const toggleLike = async () => {
    // If a reaction is active, the main button removes it instead of toggling the legacy like.
    if (post.my_reaction) { await unreact(); return }
    const liked = !post.is_liked
    const nextCount = Math.max(0, (post.like_count || 0) + (liked ? 1 : -1))
    setPost((p) => ({ ...p, is_liked: liked, like_count: nextCount }))
    setPostState(post.id, { is_liked: liked, like_count: nextCount })
    try {
      const res = (liked ? await api.likePost(post.id) : await api.unlikePost(post.id)) as { like_count?: number }
      if (typeof res?.like_count === 'number') {
        setPost((p) => ({ ...p, like_count: res.like_count }))
        setPostState(post.id, { like_count: res.like_count })
      }
    } catch (e) {
      setPost((p) => ({ ...p, is_liked: !liked, like_count: post.like_count || 0 }))
      setPostState(post.id, { is_liked: !liked, like_count: post.like_count || 0 })
      toast(e instanceof Error ? e.message : 'Could not update like', 'error')
    }
  }

  const react = async (type: string) => {
    setShowReact(false)
    setShowAllEmojis(false)
    const prev = { my_reaction: post.my_reaction, reactions: post.reactions }
    // Optimistic: show the chosen reaction immediately. Changing a reaction
    // REPLACES the old one: decrement the old type, increment the new one —
    // the old code only incremented, so Love → Haha briefly (and on a lost
    // response, permanently) counted as if a second person reacted.
    setPost((p) => {
      const next = { ...(p.reactions ?? {}) }
      if (prev.my_reaction && prev.my_reaction !== type) {
        next[prev.my_reaction] = Math.max(0, (next[prev.my_reaction] ?? 0) - 1)
      }
      if (prev.my_reaction !== type) next[type] = (next[type] ?? 0) + 1
      return { ...p, my_reaction: type, reactions: next }
    })
    setPostState(post.id, { my_reaction: type })
    try {
      const res = await api.reactPost(post.id, type)
      const reactionCount = res.reaction_count
        ?? Object.values(res.reactions ?? {}).reduce((n, c) => n + c, 0)
      setPost((p) => ({
        ...p, my_reaction: res.my_reaction, reactions: res.reactions ?? {},
        reaction_count: reactionCount,
        ...(typeof res.like_count === 'number' ? { like_count: res.like_count } : {}),
      }))
      setPostState(post.id, {
        my_reaction: res.my_reaction, reactions: res.reactions ?? {}, reaction_count: reactionCount,
        ...(typeof res.like_count === 'number' ? { like_count: res.like_count } : {}),
      })
    } catch (e) {
      setPost((p) => ({ ...p, my_reaction: prev.my_reaction, reactions: prev.reactions }))
      toast(e instanceof Error ? e.message : 'Reaction failed', 'error')
    }
  }

  const unreact = async () => {
    const prev = { my_reaction: post.my_reaction, reactions: post.reactions }
    setPost((p) => {
      const next = { ...(p.reactions ?? {}) }
      if (prev.my_reaction) next[prev.my_reaction] = Math.max(0, (next[prev.my_reaction] ?? 0) - 1)
      return { ...p, my_reaction: null, reactions: next }
    })
    try {
      const res = await api.unreactPost(post.id)
      const reactionCount = res.reaction_count
        ?? Object.values(res.reactions ?? {}).reduce((n, c) => n + c, 0)
      setPost((p) => ({
        ...p, my_reaction: res.my_reaction, reactions: res.reactions ?? {},
        reaction_count: reactionCount,
        ...(typeof res.like_count === 'number' ? { like_count: res.like_count } : {}),
      }))
      setPostState(post.id, {
        my_reaction: res.my_reaction, reactions: res.reactions ?? {}, reaction_count: reactionCount,
        ...(typeof res.like_count === 'number' ? { like_count: res.like_count } : {}),
      })
    } catch (e) {
      setPost((p) => ({ ...p, my_reaction: prev.my_reaction, reactions: prev.reactions }))
      toast(e instanceof Error ? e.message : 'Could not remove reaction', 'error')
    }
  }

  const toggleSave = async () => {
    const saved = !post.is_saved
    setPost((p) => ({ ...p, is_saved: saved }))
    setPostState(post.id, { is_saved: saved })
    try {
      if (saved) await api.savePost(post.id)
      else await api.unsavePost(post.id)
      toast(saved ? 'Saved' : 'Removed from saved', 'success')
    } catch (e) {
      setPost((p) => ({ ...p, is_saved: !saved }))
      setPostState(post.id, { is_saved: !saved })
      toast(e instanceof Error ? e.message : 'Save failed', 'error')
    }
  }

  /** Repost button: opens the share sheet; if already reposted, one tap removes it. */
  const share = async () => {
    if (post.my_repost) {
      try {
        const res = await api.unrepostPost(post.id) as { share_count?: number }
        setPost((p) => ({ ...p, my_repost: false, share_count: res.share_count ?? Math.max(0, (p.share_count || 1) - 1) }))
        toast('Repost removed', 'success')
      } catch (e) { toast(e instanceof Error ? e.message : 'Could not remove repost', 'error') }
      return
    }
    setShowShare(true)
  }

  const doMenu = async (action: 'hide' | 'report' | 'delete') => {
    setMenu(false)
    setBusy(true)
    try {
      if (action === 'hide') { await api.hidePost(post.id); toast('Post hidden', 'success'); onDeleted?.(post.id) }
      if (action === 'report') { setShowReport(true) }
      if (action === 'delete') { await api.deletePost(post.id); toast('Post deleted', 'success'); onDeleted?.(post.id) }
    } catch (e) { toast(e instanceof Error ? e.message : 'Action failed', 'error') }
    finally { setBusy(false) }
  }

  const openPost = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement
    if (t.closest('a, button, input, textarea, video, img')) return
    navigate(`/post/${post.id}`)
  }

  const startLongPress = () => {
    longPressTimer.current = window.setTimeout(() => setShowReact(true), 450)
  }
  const cancelLongPress = () => {
    if (longPressTimer.current) { window.clearTimeout(longPressTimer.current); longPressTimer.current = null }
  }

  const video = post.media?.find((m) => m.kind === 'video')
  const images = post.media?.filter((m) => m.kind === 'image') ?? []

  const reactionEntries = Object.entries(post.reactions ?? {})
    .filter(([, c]) => c > 0)
    .sort((a, b) => b[1] - a[1])
  const totalReactions = reactionEntries.reduce((n, [, c]) => n + c, 0)
  const myReaction = post.my_reaction

  const actionCls = 'group flex items-center gap-0.5 text-[13px] font-medium tabular-nums text-ink-3 transition-colors duration-150 dark:text-zinc-400'
  const iconWrap = 'flex h-9 w-9 items-center justify-center rounded-full transition-all duration-150 group-active:scale-90'

  return (
    <article ref={articleRef} onClick={openPost} className="animate-fade-in cursor-pointer border-b border-line/80 px-4 py-3.5 transition-colors duration-150 hover:bg-zinc-900/[0.02] dark:border-zinc-800/80 dark:hover:bg-white/[0.025] sm:px-5">
      <div className="flex gap-3">
        <Link to={post.author?.username ? `/profile/${post.author.username}` : '.'} onClick={(e) => e.stopPropagation()} className="shrink-0 rounded-full transition-transform duration-150 hover:scale-[1.04] active:scale-95">
          <Avatar user={post.author} size={42} />
        </Link>
        <div className="min-w-0 flex-1">
          {post.reposted && (
            <p className="mb-1.5 flex items-center gap-1.5 text-[13px] font-semibold text-ink-3 dark:text-zinc-500">
              <IconRepeat size={15} className="shrink-0 text-emerald-600 dark:text-emerald-400" /> {displayName(post.author)} reposted
            </p>
          )}
          <div className="flex items-start justify-between gap-2">
            <Link to={post.author?.username ? `/profile/${post.author.username}` : '.'} onClick={(e) => e.stopPropagation()} className="min-w-0 flex-1 pr-1">
              <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[15px] leading-tight">
                <span className="max-w-full truncate font-bold tracking-tight text-ink hover:underline dark:text-zinc-50">{displayName(post.author)}</span>
                {post.author?.is_verified ? <VerifiedBadge size={16} /> : null}
                <span className="min-w-0 truncate text-sm font-normal tabular-nums text-ink-3 dark:text-zinc-500">@{post.author?.username ?? 'deleted'} · {timeAgo(post.created_at)}{post.location ? ` · ${post.location}` : ''}</span>
              </span>
            </Link>
            <div className="relative shrink-0">
              <button onClick={(e) => { e.stopPropagation(); setMenu((m) => !m) }} aria-label="Post options" className="icon-btn -mr-1.5 -mt-1 !p-1.5 text-ink-3 hover:!text-brand-600 dark:text-zinc-500 dark:hover:!text-brand-400"><IconDots size={18} /></button>
              {menu && (
                <div className="menu right-0 mt-1.5 w-52" onClick={(e) => e.stopPropagation()}>
                  {post.recommendation?.reasons?.length ? (
                    <button onClick={() => {
                      setMenu(false)
                      toast(post.recommendation!.reasons.map((r) => r.label).join(' · '), 'success')
                    }} className="menu-item"><IconSparkles size={17} /> Why this post?</button>
                  ) : null}
                  <button disabled={busy} onClick={() => doMenu('hide')} className="menu-item"><IconEyeOff size={17} /> Hide post</button>
                  <button disabled={busy} onClick={() => doMenu('report')} className="menu-item"><IconFlag size={17} /> Report post</button>
                  {isOwner && <button disabled={busy} onClick={() => doMenu('delete')} className="menu-item !text-rose-600 hover:!bg-rose-50 hover:!text-rose-700 dark:!text-rose-400 dark:hover:!bg-rose-500/10 dark:hover:!text-rose-300"><IconTrash size={17} /> Delete post</button>}
                  {groupAdmin && (
                    <>
                      <button disabled={busy} onClick={() => { setMenu(false); groupAdmin.onPinToggle() }} className="menu-item">
                        {groupAdmin.isPinned ? 'Unpin from top' : 'Pin to top'}
                      </button>
                      <button disabled={busy} onClick={() => { setMenu(false); groupAdmin.onRemove() }} className="menu-item !text-rose-600 hover:!bg-rose-50 hover:!text-rose-700 dark:!text-rose-400 dark:hover:!bg-rose-500/10 dark:hover:!text-rose-300"><IconTrash size={17} /> Remove from group</button>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          {post.group && (
            <Link to={`/groups/${post.group.id}`} onClick={(e) => e.stopPropagation()} className="mt-0.5 inline-flex items-center gap-1 text-[13px] font-semibold text-brand-600 hover:underline dark:text-brand-400">
              <IconUsers size={14} /> {post.group.name}
            </Link>
          )}
          {post.caption && <p className="mt-1 text-[15px] leading-relaxed whitespace-pre-wrap break-words text-ink/90 dark:text-zinc-100">{post.caption}</p>}

          {post.reposted && (
            <div className="mt-3 overflow-hidden rounded-2xl border border-line/90 bg-zinc-900/[0.015] transition-colors duration-150 hover:bg-zinc-900/[0.03] dark:border-zinc-800 dark:bg-white/[0.02] dark:hover:bg-white/[0.04] [&>article]:border-b-0" onClick={(e) => e.stopPropagation()}>
              <PostCard post={post.reposted} onReposted={onReposted} trackView={false} queue={queue} />
            </div>
          )}

          {video && (
            <VideoPreview post={post} video={video}
              onOpen={() => openReelViewer({
                posts: queue && queue.length > 0 ? queue : [post],
                index: Math.max(0, (queue ?? [post]).findIndex((p) => p.id === post.id)),
              })} />
          )}
          {images.length > 0 && (
            <div className={`mt-3 grid gap-[3px] overflow-hidden rounded-2xl border border-line/80 bg-surface-2 shadow-sm ring-1 ring-black/5 dark:border-zinc-800 dark:bg-zinc-800 dark:ring-white/10 ${images.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
              {images.map((m, i) => (
                <button key={m.id} type="button" aria-label="View photo full screen"
                  onClick={(e) => {
                    e.stopPropagation()
                    openPhotoViewer({
                      photos: images.map((x) => ({ src: mediaUrl(x.url) ?? '' })).filter((p) => p.src),
                      index: i,
                      author: post.author,
                      caption: post.caption,
                      createdAt: post.created_at,
                      postId: post.id,
                      liked: !!post.is_liked || !!post.my_reaction,
                      likeCount: (post.like_count || 0) + totalReactions,
                      commentCount: post.comment_count,
                      reactions: post.reactions,
                      onToggleLike: () => { void toggleLike() },
                      onCommentCountChange: (n) => setPost((p) => ({ ...p, comment_count: n })),
                    })
                  }}
                  className="block w-full cursor-zoom-in overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500">
                  <img src={mediaUrl(m.url)} alt="" loading="lazy" draggable={false}
                    className="w-full max-h-[540px] select-none object-cover bg-zinc-100 transition-transform duration-300 ease-out hover:scale-[1.015] dark:bg-zinc-800" />
                </button>
              ))}
            </div>
          )}

          {totalReactions > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
              {reactionEntries.slice(0, 3).map(([type, count]) => (
                <span key={type} className="inline-flex items-center gap-1 rounded-full bg-surface-2/80 px-2 py-1 text-xs font-semibold tabular-nums text-ink-2 ring-1 ring-inset ring-zinc-900/[0.04] dark:bg-white/[0.07] dark:text-zinc-300 dark:ring-white/[0.06]">
                  <span className="text-sm leading-none">{reactionEmoji(type)}</span> {fmtCount(count)}
                </span>
              ))}
              <span className="text-xs font-medium tabular-nums muted">{fmtCount(totalReactions)} reaction{totalReactions === 1 ? '' : 's'}</span>
            </div>
          )}

          <div className="-ml-2 mt-2 flex max-w-[440px] items-center justify-between" onClick={(e) => e.stopPropagation()}>
            <button onClick={() => setShowComments((s) => !s)} className={`${actionCls} hover:text-brand-600 dark:hover:text-brand-400`} aria-label="Reply">
              <span className={`${iconWrap} group-hover:bg-brand-500/10 dark:group-hover:bg-brand-500/15`}><IconComment size={18} /></span>
              <span>{post.comment_count ? fmtCount(post.comment_count) : ''}</span>
            </button>
            {!disableRepost && (
              <button onClick={share} className={`${actionCls} hover:text-emerald-600 dark:hover:text-emerald-400 ${post.my_repost ? '!text-emerald-600 dark:!text-emerald-400' : ''}`} aria-label={post.my_repost ? 'Remove repost' : 'Repost'}>
                <span className={`${iconWrap} group-hover:bg-emerald-500/10 dark:group-hover:bg-emerald-500/15`}><IconRepeat size={18} /></span>
                <span>{post.share_count ? fmtCount(post.share_count) : ''}</span>
              </button>
            )}
            <div className="relative">
              <button
                onClick={toggleLike}
                onMouseEnter={() => setShowReact(true)}
                onTouchStart={startLongPress}
                onTouchEnd={cancelLongPress}
                onTouchMove={cancelLongPress}
                onContextMenu={(e) => { e.preventDefault(); setShowReact(true) }}
                aria-label={myReaction ? `Your reaction: ${REACTION_LABEL[myReaction] ?? myReaction}` : 'Like or react'}
                className={`${actionCls} hover:text-rose-500 dark:hover:text-rose-400 ${myReaction ? REACTION_COLOR[myReaction] ?? '' : post.is_liked ? '!text-rose-500' : ''}`}>
                <span className={`${iconWrap} group-hover:bg-rose-500/10 dark:group-hover:bg-rose-500/15`}>
                  <span key={`${myReaction ?? ''}-${post.is_liked ? 'liked' : 'unliked'}`}
                    className="relative inline-flex animate-reaction-pop">
                    {post.is_liked && !myReaction && (
                      <span aria-hidden className="pointer-events-none absolute inset-0 rounded-full border-2 border-rose-400 animate-like-burst" />
                    )}
                    {myReaction ? (
                      <span className="text-[19px] leading-none">{reactionEmoji(myReaction)}</span>
                    ) : post.is_liked ? (
                      <IconHeartFilled size={18} />
                    ) : (
                      <IconHeart size={18} />
                    )}
                  </span>
                </span>
                <span>{myReaction ? (REACTION_LABEL[myReaction] ?? 'Reacted') : post.like_count ? fmtCount(post.like_count) : ''}</span>
              </button>
              {showReact && (
                <div
                  ref={reactBarRef}
                  style={{ transform: `translateX(calc(-50% + ${reactShift}px))` }}
                  className="absolute bottom-full left-1/2 z-20 mb-2 max-w-[calc(100vw-1rem)] rounded-[1.75rem] border border-line/80 bg-surface/95 px-2.5 py-2 shadow-pop backdrop-blur-xl animate-pop-in dark:border-zinc-700/80 dark:bg-zinc-800/95"
                  onMouseLeave={() => { setShowReact(false); setShowAllEmojis(false) }}>
                  <div className="flex items-center gap-0.5">
                    {REACTIONS.map((r, i) => (
                      <button key={r} onClick={() => react(r)} title={REACTION_LABEL[r]} aria-label={REACTION_LABEL[r]}
                        style={{ animationDelay: `${i * 35}ms` }}
                        className={`press group/emoji relative animate-reaction-pop rounded-full p-1 text-[22px] leading-none transition-all duration-150 hover:-translate-y-1 hover:scale-150 focus-visible:-translate-y-1 focus-visible:scale-150 ${myReaction === r ? 'scale-125 bg-brand-50 drop-shadow dark:bg-brand-500/15' : ''}`}>
                        {REACTION_EMOJI[r]}
                        <span className="pointer-events-none absolute -top-7 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-zinc-900/90 px-2 py-0.5 text-[10px] font-semibold text-white opacity-0 shadow-sm transition-all duration-150 group-hover/emoji:-translate-y-0.5 group-hover/emoji:opacity-100 dark:bg-white/90 dark:text-zinc-900">
                          {REACTION_LABEL[r]}
                        </span>
                      </button>
                    ))}
                    <button onClick={() => setShowAllEmojis((s) => !s)} title="More reactions" aria-label="More reactions"
                      className="ml-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-zinc-900/5 text-sm font-bold text-ink-2 transition-all duration-150 hover:bg-brand-500/10 hover:text-brand-600 active:scale-90 dark:bg-white/10 dark:text-zinc-300 dark:hover:bg-brand-500/15 dark:hover:text-brand-400">
                      {showAllEmojis ? '–' : '+'}
                    </button>
                  </div>
                  {showAllEmojis && (
                    <div className="no-scrollbar mt-2.5 grid max-h-44 w-64 grid-cols-8 gap-0.5 overflow-y-auto border-t border-line/70 px-0.5 pt-2.5 dark:border-zinc-700/70">
                      {COMMON_EMOJIS.map((e) => (
                        <button key={e} onClick={() => react(e)} title={e} aria-label={`React ${e}`}
                          className={`press rounded-xl p-1 text-[20px] leading-none transition-all duration-150 hover:scale-110 hover:bg-brand-50 dark:hover:bg-brand-500/10 ${myReaction === e ? 'scale-110 bg-brand-50 dark:bg-brand-500/15' : ''}`}>
                          {e}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
            <span className={`${actionCls} cursor-default`} aria-label="Views">
              <span className={iconWrap}><IconEye size={18} /></span>
              <span>{post.view_count ? fmtCount(post.view_count) : ''}</span>
            </span>
            {user && user.id !== post.user_id && (
              <Suspense fallback={null}>
                <GiftButton creatorId={post.user_id} postId={post.id} creatorName={displayName(post.author)} variant="action" />
              </Suspense>
            )}
            <button onClick={toggleSave} aria-label="Bookmark" className={`${actionCls} hover:text-brand-600 dark:hover:text-brand-400 ${post.is_saved ? '!text-brand-600 dark:!text-brand-400' : ''}`}>
              <span className={`${iconWrap} group-hover:bg-brand-500/10 dark:group-hover:bg-brand-500/15`}>{post.is_saved ? <IconBookmarkFilled size={18} /> : <IconBookmark size={18} />}</span>
            </button>
          </div>

          {showComments && (
            <div className="mt-3 animate-comments-expand border-t border-line/70 pt-3.5 dark:border-zinc-800/70" onClick={(e) => e.stopPropagation()}>
              <Suspense fallback={null}>
                <CommentThread postId={post.id} onCountChange={(n) => setPost((p) => ({ ...p, comment_count: n }))} />
              </Suspense>
            </div>
          )}
        </div>
      </div>
      {showReport && (
        <Suspense fallback={null}>
          <ReportDialog
            targetType={video ? 'video' : 'post'}
            targetId={post.id}
            ownerId={post.user_id}
            ownerName={displayName(post.author)}
            onClose={() => setShowReport(false)}
          />
        </Suspense>
      )}
      {showShare && (
        <Suspense fallback={null}>
          <ShareSheet
            post={post}
            onClose={() => setShowShare(false)}
            onChanged={(p) => setPost(p)}
            onReposted={(p) => { onReposted?.(p); setShowShare(false) }}
          />
        </Suspense>
      )}
    </article>
  )
}

/**
 * Inline video = muted autoplay preview only. Tapping anywhere on it
 * opens the full-screen reel player (TikTok-style) — never plays with
 * controls in place.
 */
function VideoPreview({ post, video, onOpen }: {
  post: Post
  video: MediaItem
  onOpen: () => void
}) {
  const ref = useRef<HTMLVideoElement>(null)
  const meta = post.edit_meta

  useEffect(() => {
    const v = ref.current
    if (!v || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting && e.intersectionRatio >= 0.6) v.play().catch(() => {})
        else v.pause()
      }
    }, { threshold: [0, 0.6] })
    io.observe(v)
    return () => io.disconnect()
  }, [])

  return (
    <button type="button" aria-label="Watch as reel"
      onClick={(e) => { e.stopPropagation(); onOpen() }}
      className="group relative mt-3 block w-full overflow-hidden rounded-2xl border border-line/80 bg-black shadow-sm ring-1 ring-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 dark:border-zinc-800 dark:ring-white/10">
      <video ref={ref} src={mediaUrl(video.url)}
        poster={mediaUrl(coverPoster(video.url, meta?.cover_time, video.thumbnail_url))}
        muted loop playsInline preload="metadata"
        className="max-h-[540px] w-full bg-black object-contain"
        style={{ filter: FILTER_CSS[meta?.filter || 'none'] || 'none' }} />
      <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <span className="flex h-[68px] w-[68px] items-center justify-center rounded-full border border-white/20 bg-black/45 shadow-pop backdrop-blur-md transition-all duration-200 group-hover:scale-105 group-hover:bg-brand-600/80 group-active:scale-95">
          <IconPlay size={30} className="ml-1 text-white" />
        </span>
      </span>
      <span className="pointer-events-none absolute bottom-3 left-3 rounded-full bg-black/55 px-2.5 py-1 text-[11px] font-semibold text-white ring-1 ring-inset ring-white/20 backdrop-blur-md">
        Reel
      </span>
    </button>
  )
}
