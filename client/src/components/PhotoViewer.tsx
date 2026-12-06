import {
  createContext, useCallback, useContext, useEffect, useRef, useState,
  type PointerEvent as ReactPointerEvent, type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { Link, useNavigate } from 'react-router-dom'
import { api, displayName } from '../lib/api'
import type { User } from '../lib/types'
import { useToast } from '../context/ToastContext'
import { Avatar, NameWithBadge, VerifiedBadge, fmtCount, timeAgo } from './ui'
import CommentThread from './CommentThread'
import {
  IconChevronLeft, IconChevronRight, IconComment, IconDownload,
  IconHeart, IconHeartFilled, IconShare, IconX,
} from './icons'

/**
 * Facebook-style full-screen photo viewer.
 *
 * One global viewer (provider mounted in App): any surface calls
 * `openPhotoViewer({ photos, index, author, caption, postId, … })` and gets
 * the full image fitted to the screen, swipe/arrows + counter + thumbnails
 * for multi-photo posts, pinch / double-tap zoom with pan, drag-down or
 * backdrop tap or Esc or the browser Back button to close, and (for posts)
 * like / comment / share / download actions.
 */

export interface PhotoViewerPhoto { src: string; alt?: string }

export interface PhotoViewerOptions {
  photos: PhotoViewerPhoto[]
  /** Photo to start on (the one that was tapped). */
  index?: number
  author?: User | null
  caption?: string | null
  createdAt?: string
  /** When set, like/comment/share actions are shown for this post. */
  postId?: number
  liked?: boolean
  likeCount?: number
  commentCount?: number
  /**
   * Custom like toggle (e.g. PostCard, which must also handle reactions).
   * The viewer flips its own heart/count optimistically; when this is not
   * provided the viewer calls the like API itself.
   */
  onToggleLike?: () => void
  /** Reaction breakdown for the comments-panel summary (type -> count). */
  reactions?: Record<string, number>
  /** Called with the live comment count so the underlying card stays in sync. */
  onCommentCountChange?: (n: number) => void
}

const REACTION_EMOJI: Record<string, string> = {
  like: '👍', love: '❤️', haha: '😂', wow: '😮', sad: '😢', angry: '😡',
}

type OpenFn = (opts: PhotoViewerOptions) => void
const PhotoViewerContext = createContext<OpenFn>(() => {})

/** Returns the global `openPhotoViewer` function. */
export function usePhotoViewer(): OpenFn {
  return useContext(PhotoViewerContext)
}

interface Session { id: number; opts: PhotoViewerOptions }

export function PhotoViewerProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const sessionRef = useRef<Session | null>(null)
  const suppressPopRef = useRef(false)
  const backHandlerRef = useRef<(() => boolean) | null>(null)
  const nextIdRef = useRef(1)

  const open = useCallback<OpenFn>((opts) => {
    if (!opts.photos.length) return
    const s = { id: nextIdRef.current++, opts }
    sessionRef.current = s
    setSession(s)
    // Push a history entry so the phone/browser Back button closes the
    // viewer instead of leaving the page (Facebook behaviour).
    try { window.history.pushState({ __photoViewer: s.id }, '') } catch { /* ignore */ }
  }, [])

  const close = useCallback((viaBackButton = false) => {
    const s = sessionRef.current
    if (!s) return
    sessionRef.current = null
    setSession(null)
    if (!viaBackButton) {
      const st = window.history.state as { __photoViewer?: number } | null
      if (st?.__photoViewer === s.id) {
        suppressPopRef.current = true
        window.history.back()
      }
    }
  }, [])

  /** Close and immediately navigate (comment / profile): drop our history
   * entry in place so Back from the destination returns to the feed. */
  const closeForNavigation = useCallback(() => {
    const s = sessionRef.current
    sessionRef.current = null
    setSession(null)
    const st = window.history.state as { __photoViewer?: number } | null
    if (s && st?.__photoViewer === s.id) {
      try { window.history.replaceState(null, '') } catch { /* ignore */ }
    }
  }, [])

  useEffect(() => {
    const onPop = () => {
      if (suppressPopRef.current) { suppressPopRef.current = false; return }
      const sess = sessionRef.current
      if (!sess) return
      // Comments panel open: Back closes the panel first (Facebook-style),
      // then re-arm the history entry so the next Back closes the viewer.
      if (backHandlerRef.current?.()) {
        try { window.history.pushState({ __photoViewer: sess.id }, '') } catch { /* ignore */ }
        return
      }
      close(true)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [close])

  return (
    <PhotoViewerContext.Provider value={open}>
      {children}
      {session && (
        <PhotoViewer
          key={session.id}
          opts={session.opts}
          onClose={() => close(false)}
          onCloseForNavigation={closeForNavigation}
          registerBackHandler={(fn) => { backHandlerRef.current = fn }}
        />
      )}
    </PhotoViewerContext.Provider>
  )
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))

interface Transform { scale: number; x: number; y: number }
const IDENTITY: Transform = { scale: 1, x: 0, y: 0 }

function PhotoViewer({ opts, onClose, onCloseForNavigation, registerBackHandler }: {
  opts: PhotoViewerOptions
  onClose: () => void
  onCloseForNavigation: () => void
  registerBackHandler: (fn: (() => boolean) | null) => void
}) {
  const { photos } = opts
  const [index, setIndex] = useState(() => clamp(opts.index ?? 0, 0, photos.length - 1))
  const [direction, setDirection] = useState<0 | 1 | -1>(0)
  const [closing, setClosing] = useState(false)
  const [chrome, setChrome] = useState(true)
  const [transform, setTransform] = useState<Transform>(IDENTITY)
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null)
  const [gesturing, setGesturing] = useState(false)
  const [liked, setLiked] = useState(!!opts.liked)
  const [likeCount, setLikeCount] = useState(opts.likeCount ?? 0)
  const [commentCount, setCommentCount] = useState(opts.commentCount ?? 0)
  const [commentsOpen, setCommentsOpen] = useState(false)
  const [commentsClosing, setCommentsClosing] = useState(false)
  const [sheetDragY, setSheetDragY] = useState(0)
  const commentsOpenRef = useRef(false)
  const sheetCloseTimer = useRef<number | null>(null)
  const sheetDrag = useRef<{ startY: number; pointerId: number } | null>(null)
  // Visual viewport tracking so the mobile sheet + composer stay above the
  // on-screen keyboard instead of sliding underneath it.
  const [viewport, setViewport] = useState<{ h: number; bottom: number; mobile: boolean } | null>(null)
  const navigate = useNavigate()
  const { toast } = useToast()
  const stageRef = useRef<HTMLDivElement | null>(null)
  const closeTimer = useRef<number | null>(null)

  const photo = photos[index]
  const multi = photos.length > 1

  const requestClose = useCallback(() => {
    if (closing) return
    setClosing(true)
    closeTimer.current = window.setTimeout(onClose, 180)
  }, [closing, onClose])

  const closeComments = useCallback(() => {
    if (!commentsOpenRef.current) return
    commentsOpenRef.current = false
    setCommentsClosing(true)
    if (sheetCloseTimer.current) window.clearTimeout(sheetCloseTimer.current)
    sheetCloseTimer.current = window.setTimeout(() => {
      setCommentsOpen(false)
      setCommentsClosing(false)
      setSheetDragY(0)
    }, 220)
  }, [])

  const goTo = useCallback((next: number) => {
    setIndex((cur) => {
      const clamped = clamp(next, 0, photos.length - 1)
      if (clamped !== cur) setDirection(clamped > cur ? 1 : -1)
      return clamped
    })
    setTransform(IDENTITY)
    setDrag(null)
  }, [photos.length])

  // Body scroll lock while open.
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])

  // Keyboard: Esc closes the comments panel first, then the viewer; arrows
  // navigate only while the panel is closed and the user is not typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)
      if (e.key === 'Escape') {
        if (typing) return // Esc in the composer only closes the mention list
        if (commentsOpenRef.current) closeComments()
        else requestClose()
      } else if (!typing && !commentsOpenRef.current) {
        if (e.key === 'ArrowRight') goTo(index + 1)
        else if (e.key === 'ArrowLeft') goTo(index - 1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // Back button: close the comments panel before the viewer.
  useEffect(() => {
    registerBackHandler(() => {
      if (!commentsOpenRef.current) return false
      closeComments()
      return true
    })
    return () => registerBackHandler(null)
  })

  // Track the visual viewport while the panel is open (mobile keyboard).
  useEffect(() => {
    if (!commentsOpen) { setViewport(null); return }
    const update = () => {
      const vv = window.visualViewport
      setViewport({
        h: vv?.height ?? window.innerHeight,
        bottom: vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0,
        mobile: window.innerWidth < 640,
      })
    }
    update()
    window.visualViewport?.addEventListener('resize', update)
    window.visualViewport?.addEventListener('scroll', update)
    window.addEventListener('resize', update)
    return () => {
      window.visualViewport?.removeEventListener('resize', update)
      window.visualViewport?.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [commentsOpen])

  // Preload neighbours so swiping feels instant.
  useEffect(() => {
    for (const i of [index - 1, index + 1]) {
      if (photos[i]) { const img = new Image(); img.src = photos[i].src }
    }
  }, [index, photos])

  useEffect(() => () => {
    if (closeTimer.current) window.clearTimeout(closeTimer.current)
    if (sheetCloseTimer.current) window.clearTimeout(sheetCloseTimer.current)
  }, [])

  /* ---------------- gestures (pointer events) ---------------- */
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const gesture = useRef<{
    startX: number; startY: number; startT: number
    startTransform: Transform
    pinchDist: number; pinchMid: { x: number; y: number }
    moved: boolean
  } | null>(null)
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null)
  const tapTimer = useRef<number | null>(null)

  const clampPan = useCallback((t: Transform): Transform => {
    const stage = stageRef.current
    if (!stage || t.scale <= 1) return { scale: Math.max(1, t.scale), x: 0, y: 0 }
    const maxX = ((t.scale - 1) * stage.clientWidth) / 2
    const maxY = ((t.scale - 1) * stage.clientHeight) / 2
    return { scale: t.scale, x: clamp(t.x, -maxX, maxX), y: clamp(t.y, -maxY, maxY) }
  }, [])

  const onPointerDown = (e: ReactPointerEvent) => {
    if (commentsOpenRef.current) return // no photo swipe/zoom behind the panel
    ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const pts = [...pointers.current.values()]
    if (pts.length === 2) {
      const [a, b] = pts
      gesture.current = {
        startX: (a.x + b.x) / 2, startY: (a.y + b.y) / 2, startT: Date.now(),
        startTransform: transform,
        pinchDist: Math.hypot(a.x - b.x, a.y - b.y),
        pinchMid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        moved: true,
      }
    } else if (pts.length === 1) {
      gesture.current = {
        startX: e.clientX, startY: e.clientY, startT: Date.now(),
        startTransform: transform, pinchDist: 0, pinchMid: { x: e.clientX, y: e.clientY },
        moved: false,
      }
    }
    setGesturing(true)
  }

  const onPointerMove = (e: ReactPointerEvent) => {
    if (!pointers.current.has(e.pointerId) || !gesture.current) return
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const g = gesture.current
    const pts = [...pointers.current.values()]
    if (pts.length === 2 && g.pinchDist > 0) {
      const [a, b] = pts
      const dist = Math.hypot(a.x - b.x, a.y - b.y)
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      const scale = clamp(g.startTransform.scale * (dist / g.pinchDist), 1, 4)
      setTransform(clampPan({
        scale,
        x: g.startTransform.x + (mid.x - g.pinchMid.x),
        y: g.startTransform.y + (mid.y - g.pinchMid.y),
      }))
      return
    }
    if (pts.length !== 1) return
    const dx = e.clientX - g.startX
    const dy = e.clientY - g.startY
    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) g.moved = true
    if (!g.moved) return
    if (g.startTransform.scale > 1) {
      // Pan the zoomed image.
      setTransform(clampPan({ ...g.startTransform, x: g.startTransform.x + dx, y: g.startTransform.y + dy }))
    } else if (Math.abs(dx) >= Math.abs(dy)) {
      // Horizontal swipe between photos (resist at the ends).
      const atEdge = (index === 0 && dx > 0) || (index === photos.length - 1 && dx < 0)
      setDrag({ x: atEdge ? dx / 3 : dx, y: 0 })
    } else {
      // Vertical drag: pull down (or up) to dismiss, Facebook-style.
      setDrag({ x: 0, y: dy })
    }
  }

  const endPointer = (e: ReactPointerEvent, cancelled = false) => {
    const wasTracked = pointers.current.delete(e.pointerId)
    if (pointers.current.size > 0) return
    setGesturing(false)
    const g = gesture.current
    gesture.current = null
    if (!wasTracked || !g || cancelled) { setDrag(null); return }

    const dx = e.clientX - g.startX
    const dy = e.clientY - g.startY
    const dt = Date.now() - g.startT

    if (!g.moved && dt < 350) {
      // Tap: double-tap toggles zoom, single tap toggles the chrome.
      const now = Date.now()
      const prev = lastTap.current
      if (prev && now - prev.t < 300 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 40) {
        lastTap.current = null
        if (tapTimer.current) { window.clearTimeout(tapTimer.current); tapTimer.current = null }
        if (transform.scale > 1) {
          setTransform(IDENTITY)
        } else {
          const stage = stageRef.current
          const scale = 2.5
          if (stage) {
            const r = stage.getBoundingClientRect()
            const ddx = e.clientX - (r.left + r.width / 2)
            const ddy = e.clientY - (r.top + r.height / 2)
            setTransform(clampPan({ scale, x: ddx * (1 - scale), y: ddy * (1 - scale) }))
          } else setTransform({ scale, x: 0, y: 0 })
        }
      } else {
        lastTap.current = { t: now, x: e.clientX, y: e.clientY }
        if (tapTimer.current) window.clearTimeout(tapTimer.current)
        tapTimer.current = window.setTimeout(() => setChrome((c) => !c), 280)
      }
      setDrag(null)
      return
    }

    if (g.startTransform.scale > 1) {
      // Snap back if pinch/pan ended near 1×.
      setTransform((t) => (t.scale < 1.05 ? IDENTITY : clampPan(t)))
      setDrag(null)
      return
    }

    const velocity = dt > 0 ? Math.abs(dx) / dt : 0
    if (Math.abs(dx) >= Math.abs(dy) && (Math.abs(dx) > 60 || velocity > 0.45)) {
      goTo(index + (dx < 0 ? 1 : -1))
    } else if (Math.abs(dy) > 110) {
      requestClose()
    }
    setDrag(null)
  }

  /* ---------------- actions ---------------- */
  const toggleLike = async () => {
    if (!opts.postId) return
    const next = !liked
    setLiked(next)
    setLikeCount((c) => Math.max(0, c + (next ? 1 : -1)))
    if (opts.onToggleLike) { opts.onToggleLike(); return }
    try {
      if (next) await api.likePost(opts.postId)
      else await api.unlikePost(opts.postId)
    } catch (err) {
      setLiked(!next)
      setLikeCount((c) => Math.max(0, c + (next ? -1 : 1)))
      toast(err instanceof Error ? err.message : 'Could not update like', 'error')
    }
  }

  // Facebook-style: comments open as a panel over/beside the photo — the
  // viewer stays open underneath (mobile bottom sheet, desktop side panel).
  const openComments = () => {
    if (!opts.postId || commentsOpen) return
    if (sheetCloseTimer.current) window.clearTimeout(sheetCloseTimer.current)
    setCommentsClosing(false)
    setSheetDragY(0)
    setChrome(true)
    setTransform(IDENTITY)
    setDrag(null)
    commentsOpenRef.current = true
    setCommentsOpen(true)
  }

  // Swipe the mobile sheet down by its header/handle to close it.
  const onSheetHeaderPointerDown = (e: ReactPointerEvent) => {
    if (window.innerWidth >= 640) return
    if ((e.target as HTMLElement).closest('button, a')) return
    sheetDrag.current = { startY: e.clientY, pointerId: e.pointerId }
    ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
  }
  const onSheetHeaderPointerMove = (e: ReactPointerEvent) => {
    const d = sheetDrag.current
    if (!d || d.pointerId !== e.pointerId) return
    setSheetDragY(Math.max(0, e.clientY - d.startY))
  }
  const onSheetHeaderPointerUp = (e: ReactPointerEvent) => {
    const d = sheetDrag.current
    if (!d || d.pointerId !== e.pointerId) return
    sheetDrag.current = null
    if (sheetDragY > 90) closeComments()
    else setSheetDragY(0)
  }

  const openAuthor = () => {
    if (!opts.author?.username) return
    onCloseForNavigation()
    navigate(`/profile/${opts.author.username}`)
  }

  const share = async () => {
    const url = opts.postId ? `${window.location.origin}/post/${opts.postId}` : photo.src
    try {
      if (navigator.share) { await navigator.share({ url }); return }
      throw new Error('no-share')
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return
      try {
        await navigator.clipboard.writeText(url)
        toast('Link copied · تم نسخ الرابط', 'success')
      } catch { toast('Could not copy link', 'error') }
    }
  }

  const download = async () => {
    try {
      const res = await fetch(photo.src)
      if (!res.ok) throw new Error('fetch failed')
      const blob = await res.blob()
      const ext = (blob.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg')
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `photo-${index + 1}.${ext}`
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.setTimeout(() => URL.revokeObjectURL(a.href), 4000)
    } catch {
      window.open(photo.src, '_blank', 'noopener')
    }
  }

  const dragY = drag?.y ?? 0
  const backdropOpacity = closing ? 0 : clamp(1 - Math.abs(dragY) / 420, 0.35, 1)
  const imgTransform = drag && transform.scale <= 1
    ? `translate(${drag.x}px, ${drag.y}px) scale(${clamp(1 - Math.abs(dragY) / 1400, 0.85, 1)})`
    : `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})`

  const reactionEntries = Object.entries(opts.reactions ?? {})
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])

  const chromeCls = `transition-opacity duration-200 ${chrome && !closing ? 'opacity-100' : 'pointer-events-none opacity-0'}`
  const roundBtn = 'flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/10 text-white ring-1 ring-inset ring-white/15 backdrop-blur-md transition-all duration-150 hover:bg-white/20 active:scale-90'

  return createPortal(
    <div
      role="dialog" aria-modal="true" aria-label="Photo viewer · عارض الصور"
      className="fixed inset-0 z-[80] select-none"
      style={{ backgroundColor: `rgba(0,0,0,${0.96 * backdropOpacity})`, transition: gesturing ? 'none' : 'background-color 0.18s ease-out' }}
    >
      {/* Stage: full image, fitted (never cropped) */}
      <div
        ref={stageRef}
        className={`absolute left-0 top-0 touch-none overflow-hidden transition-[width,height] duration-300 ease-out ${
          commentsOpen
            ? 'h-[28dvh] w-full sm:h-full sm:w-[calc(100%-420px)]'
            : 'h-full w-full'
        }`}
        style={{ cursor: transform.scale > 1 ? 'grab' : 'zoom-in' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => endPointer(e)}
        onPointerCancel={(e) => endPointer(e, true)}
        onWheel={(e) => {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault()
            const scale = clamp(transform.scale * (e.deltaY < 0 ? 1.12 : 0.89), 1, 4)
            setTransform(scale <= 1.01 ? IDENTITY : clampPan({ ...transform, scale }))
          }
        }}
      >
        <div key={index} className={`flex h-full w-full items-center justify-center ${direction === 1 ? 'animate-photo-next' : direction === -1 ? 'animate-photo-prev' : 'animate-photo-in'}`}>
          <img
            src={photo.src}
            alt={photo.alt ?? opts.caption ?? ''}
            draggable={false}
            className="max-h-full max-w-full object-contain"
            style={{
              transform: imgTransform,
              transition: gesturing ? 'none' : 'transform 0.22s cubic-bezier(0.22, 1, 0.36, 1)',
              opacity: closing ? 0 : 1,
            }}
          />
        </div>
      </div>

      {/* Top bar: author · counter · download · close */}
      <div className={`absolute left-0 top-0 w-full bg-gradient-to-b from-black/70 via-black/30 to-transparent px-3 pb-8 pt-[max(0.75rem,env(safe-area-inset-top))] transition-[width] duration-300 ease-out sm:px-5 ${commentsOpen ? 'sm:w-[calc(100%-420px)]' : ''} ${chromeCls}`}>
        <div className="flex items-center gap-2">
          {opts.author ? (
            <button onClick={openAuthor} className="flex min-w-0 items-center gap-2.5 rounded-full py-1 pl-1 pr-3 text-left transition-colors hover:bg-white/10 active:scale-[0.98]">
              <Avatar user={opts.author} size={38} />
              <span className="min-w-0">
                <span className="flex items-center gap-1 text-[15px] font-bold leading-tight text-white">
                  <span className="max-w-[46vw] truncate">{displayName(opts.author)}</span>
                  {opts.author.is_verified ? <VerifiedBadge size={15} /> : null}
                </span>
                {opts.createdAt && <span className="block text-xs tabular-nums text-white/70">{timeAgo(opts.createdAt)}</span>}
              </span>
            </button>
          ) : <span className="w-10" />}
          <span className="flex-1 text-center text-sm font-semibold tabular-nums text-white/85">
            {multi ? `${index + 1} / ${photos.length}` : ''}
          </span>
          <button onClick={download} aria-label="Download photo · تنزيل الصورة" title="Download · تنزيل" className={roundBtn}>
            <IconDownload size={19} />
          </button>
          <button onClick={requestClose} aria-label="Close · إغلاق" title="Close · إغلاق" className={roundBtn}>
            <IconX size={20} />
          </button>
        </div>
      </div>

      {/* Prev / next arrows */}
      {multi && !commentsOpen && index > 0 && (
        <button onClick={() => goTo(index - 1)} aria-label="Previous photo · الصورة السابقة"
          className={`absolute left-2 top-1/2 z-10 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 text-white ring-1 ring-inset ring-white/15 backdrop-blur-md transition-all hover:bg-white/20 active:scale-90 sm:flex ${chromeCls}`}>
          <IconChevronLeft size={22} />
        </button>
      )}
      {multi && !commentsOpen && index < photos.length - 1 && (
        <button onClick={() => goTo(index + 1)} aria-label="Next photo · الصورة التالية"
          className={`absolute right-2 top-1/2 z-10 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 text-white ring-1 ring-inset ring-white/15 backdrop-blur-md transition-all hover:bg-white/20 active:scale-90 sm:flex ${chromeCls}`}>
          <IconChevronRight size={22} />
        </button>
      )}

      {/* Bottom: caption, thumbnails, actions (hidden while comments panel is open) */}
      {!commentsOpen && (
      <div className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/35 to-transparent px-4 pb-[max(0.9rem,env(safe-area-inset-bottom))] pt-10 sm:px-6 ${chromeCls}`}>
        {opts.caption && (
          <p className="mx-auto mb-3 line-clamp-3 max-w-2xl whitespace-pre-wrap break-words text-center text-[15px] leading-relaxed text-white/95">
            {opts.caption}
          </p>
        )}
        {multi && (
          <div className="no-scrollbar mb-3 flex justify-start gap-1.5 overflow-x-auto px-1 py-0.5 sm:justify-center">
            {photos.map((p, i) => (
              <button key={i} onClick={() => goTo(i)} aria-label={`Photo ${i + 1} · صورة ${i + 1}`}
                className={`h-11 w-11 shrink-0 overflow-hidden rounded-lg transition-all duration-150 active:scale-95 ${i === index ? 'ring-2 ring-white' : 'opacity-55 ring-1 ring-white/25 hover:opacity-90'}`}>
                <img src={p.src} alt="" loading="lazy" className="h-full w-full object-cover" draggable={false} />
              </button>
            ))}
          </div>
        )}
        {opts.postId && (
          <div className="mx-auto flex max-w-md items-center justify-around">
            <button onClick={toggleLike} aria-label="Like · إعجاب"
              className={`flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold tabular-nums transition-all duration-150 hover:bg-white/10 active:scale-90 ${liked ? 'text-rose-500' : 'text-white'}`}>
              {liked ? <IconHeartFilled size={21} /> : <IconHeart size={21} />}
              {likeCount > 0 ? fmtCount(likeCount) : 'Like'}
            </button>
            <button onClick={openComments} aria-label="Comments · التعليقات"
              className="flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold tabular-nums text-white transition-all duration-150 hover:bg-white/10 active:scale-90">
              <IconComment size={21} />
              {commentCount > 0 ? fmtCount(commentCount) : 'Comment'}
            </button>
            <button onClick={share} aria-label="Share · مشاركة"
              className="flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold text-white transition-all duration-150 hover:bg-white/10 active:scale-90">
              <IconShare size={20} /> Share
            </button>
          </div>
        )}
      </div>
      )}

      {/* Comments panel: mobile bottom sheet (photo visible above), desktop
          right-side panel — Facebook-style, viewer stays open underneath. */}
      {commentsOpen && opts.postId && (
        <section
          role="dialog" aria-label="Comments · التعليقات"
          onClickCapture={(e) => {
            // Profile/mention links inside the panel navigate away — drop the
            // viewer instead of leaving it floating over the destination.
            if ((e.target as HTMLElement).closest('a')) onCloseForNavigation()
          }}
          className={`absolute bottom-0 left-0 z-20 flex h-[72dvh] w-full flex-col overflow-hidden rounded-t-3xl bg-surface shadow-pop dark:bg-zinc-900 sm:left-auto sm:right-0 sm:top-0 sm:h-full sm:w-[420px] sm:rounded-none sm:border-l sm:border-line/80 sm:dark:border-zinc-800 ${
            commentsClosing ? 'animate-sheet-down sm:animate-panel-out' : 'animate-sheet-up sm:animate-panel-right'
          }`}
          style={{
            ...(viewport?.mobile
              ? { height: `min(72dvh, ${viewport.h}px)`, bottom: viewport.bottom }
              : { height: undefined }),
            ...(sheetDragY > 0 && !commentsClosing
              ? { transform: `translateY(${sheetDragY}px)`, animation: 'none' }
              : {}),
          }}
        >
          {/* Header (drag down on mobile to close) */}
          <div
            className="shrink-0 touch-none select-none px-4 pb-2 pt-2 sm:pt-4"
            onPointerDown={onSheetHeaderPointerDown}
            onPointerMove={onSheetHeaderPointerMove}
            onPointerUp={onSheetHeaderPointerUp}
            onPointerCancel={onSheetHeaderPointerUp}
          >
            <div className="mx-auto mb-2 h-1.5 w-11 rounded-full bg-zinc-300 dark:bg-zinc-700 sm:hidden" />
            <div className="flex items-center gap-2">
              <h2 className="flex-1 text-[17px] font-bold tracking-tight text-ink dark:text-zinc-50">
                Comments · التعليقات
                {commentCount > 0 && (
                  <span className="ml-2 text-sm font-semibold tabular-nums text-ink-3 dark:text-zinc-500">{fmtCount(commentCount)}</span>
                )}
              </h2>
              <button onClick={closeComments} aria-label="Close comments · إغلاق التعليقات"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-900/5 text-ink-2 transition-all hover:bg-zinc-900/10 active:scale-90 dark:bg-white/10 dark:text-zinc-300 dark:hover:bg-white/15">
                <IconX size={18} />
              </button>
            </div>
          </div>

          <CommentThread
            sheetHeader={(
          <div className="border-b border-line/80 px-4 pb-3 pt-1 dark:border-zinc-800">
            {opts.author && (
              <div className="flex items-center gap-2.5">
                <Avatar user={opts.author} size={38} link />
                <div className="min-w-0">
                  <Link to={`/profile/${opts.author.username}`}
                    className="flex items-center gap-1 text-[15px] font-bold leading-tight text-ink hover:underline dark:text-zinc-50">
                    <span className="truncate"><NameWithBadge user={opts.author} /></span>
                  </Link>
                  {opts.createdAt && (
                    <span className="block text-xs tabular-nums text-ink-3 dark:text-zinc-500">{timeAgo(opts.createdAt)}</span>
                  )}
                </div>
              </div>
            )}
            {opts.caption && (
              <p className="mt-2 line-clamp-3 whitespace-pre-wrap break-words text-[15px] leading-relaxed text-ink/90 dark:text-zinc-100">
                {opts.caption}
              </p>
            )}
            {(likeCount > 0 || commentCount > 0) && (
              <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] font-medium tabular-nums text-ink-3 dark:text-zinc-500">
                {likeCount > 0 && (
                  <span className="inline-flex items-center gap-1">
                    {reactionEntries.slice(0, 3).map(([type]) => (
                      <span key={type} className="text-sm leading-none">{REACTION_EMOJI[type] ?? type}</span>
                    ))}
                    {reactionEntries.length === 0 && <IconHeartFilled size={13} className="text-rose-500" />}
                    {fmtCount(likeCount)}
                  </span>
                )}
                {commentCount > 0 && <span>{fmtCount(commentCount)} comment{commentCount === 1 ? '' : 's'}</span>}
              </div>
            )}
            <div className="mt-2 flex items-center gap-1 border-t border-line/60 pt-2 dark:border-zinc-800/70">
              <button onClick={toggleLike} aria-label="Like · إعجاب"
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl py-2 text-sm font-semibold tabular-nums transition-all hover:bg-zinc-900/5 active:scale-95 dark:hover:bg-white/5 ${liked ? 'text-rose-500' : 'text-ink-2 dark:text-zinc-300'}`}>
                {liked ? <IconHeartFilled size={19} /> : <IconHeart size={19} />}
                {likeCount > 0 ? fmtCount(likeCount) : 'Like'}
              </button>
              <span className="flex flex-1 items-center justify-center gap-1.5 rounded-xl py-2 text-sm font-semibold tabular-nums text-brand-600 dark:text-brand-400">
                <IconComment size={19} />
                {commentCount > 0 ? fmtCount(commentCount) : 'Comment'}
              </span>
              <button onClick={share} aria-label="Share · مشاركة"
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl py-2 text-sm font-semibold text-ink-2 transition-all hover:bg-zinc-900/5 active:scale-95 dark:text-zinc-300 dark:hover:bg-white/5">
                <IconShare size={18} /> Share
              </button>
            </div>
          </div>
            )}
            postId={opts.postId}
            layout="sheet"
            autoFocus
            onCountChange={(n) => { setCommentCount(n); opts.onCommentCountChange?.(n) }}
          />
        </section>
      )}
    </div>,
    document.body,
  )
}
