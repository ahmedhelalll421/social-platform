import {
  createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode,
} from 'react'
import { Link } from 'react-router-dom'
import { api, mediaUrl, displayName } from '../lib/api'
import type { Post } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { Avatar, Spinner, VerifiedBadge, fmtCount, normalizePage } from './ui'
import {
  IconBookmark, IconBookmarkFilled, IconCheck, IconChevronLeft, IconComment, IconEyeOff, IconFlag,
  IconHeart, IconHeartFilled, IconLink, IconPlay, IconPlus, IconShare, IconVolume, IconVolumeOff, IconX,
} from './icons'
import ReportDialog from './ReportDialog'
import CommentThread from './CommentThread'
import ShareSheet from './ShareSheet'
import GiftButton from './GiftButton'
import { onSocket, joinPostComments, leavePostComments } from '../lib/socket'
import ReelOverlays from './ReelOverlays'
import { combinedFilter, coverPoster } from '../lib/reelEdit'
import { GeneratedSoundPlayer, isGeneratedSound } from '../lib/generatedSound'
import { recordWatchEvent } from '../lib/watchEvents'
import { getPostState, setPostState, subscribePostState } from '../lib/postState'


const SOUND_PREF_KEY = 'reels_sound_pref'
let autoplayBlocked = false
const blockedListeners = new Set<() => void>()
function setAutoplayBlocked(v: boolean) {
  if (autoplayBlocked === v) return
  autoplayBlocked = v
  blockedListeners.forEach((fn) => fn())
}
/** Called by ReelCard when the browser rejects unmuted autoplay. */
export function reportAutoplayBlocked() { setAutoplayBlocked(true) }

/**
 * Reels sound: ON by default and persisted. If the browser blocks unmuted
 * autoplay before any user gesture, reels play muted only until the first
 * tap/swipe/key anywhere, then sound turns on automatically.
 */
export function useReelSound(startMuted = false) {
  const [prefOff, setPrefOff] = useState(() => {
    try { return localStorage.getItem(SOUND_PREF_KEY) === 'off' } catch { return false }
  })
  const [blocked, setBlocked] = useState(autoplayBlocked)
  const [sessionMuted, setSessionMuted] = useState(startMuted)
  useEffect(() => {
    const fn = () => setBlocked(autoplayBlocked)
    blockedListeners.add(fn)
    return () => { blockedListeners.delete(fn) }
  }, [])
  useEffect(() => {
    if (!blocked) return
    const unblock = () => setAutoplayBlocked(false)
    window.addEventListener('pointerdown', unblock, { once: true })
    window.addEventListener('touchstart', unblock, { once: true, passive: true })
    window.addEventListener('keydown', unblock, { once: true })
    return () => {
      window.removeEventListener('pointerdown', unblock)
      window.removeEventListener('touchstart', unblock)
      window.removeEventListener('keydown', unblock)
    }
  }, [blocked])
  const muted = prefOff || sessionMuted || blocked
  const toggleMute = useCallback(() => {
    if (blocked && !prefOff && !sessionMuted) { setAutoplayBlocked(false); return }
    setSessionMuted(false)
    setPrefOff((off) => {
      const next = !off
      try { localStorage.setItem(SOUND_PREF_KEY, next ? 'off' : 'on') } catch { /* ignore */ }
      return next
    })
  }, [blocked, prefOff, sessionMuted])
  return { muted, toggleMute }
}

export const hasVideo = (p: Post) => !!p.media?.some((m) => m.kind === 'video')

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

export function ReelCard({ post, active, muted, onToggleMute, onOpenComments, onHide }: {
  post: Post
  active: boolean
  muted: boolean
  onToggleMute: () => void
  onOpenComments: (p: Post) => void
  onHide: (id: number) => void
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  const voiceRef = useRef<HTMLAudioElement>(null)
  const generatedRef = useRef<GeneratedSoundPlayer | null>(null)
  const meta = post.edit_meta
  const reusedSound = post.sound && !post.sound.is_original_for_post ? post.sound : null
  // Viewer state comes from the shared post-state store when known: the
  // queue snapshot may be stale (liked in the viewer, closed, reopened
  // from the same list). A reaction from the feed also shows a red heart.
  const knownState = getPostState(post.id)
  const [liked, setLiked] = useState(knownState?.is_liked ?? !!post.is_liked)
  const [myReaction, setMyReaction] = useState<string | null>(knownState?.my_reaction ?? post.my_reaction ?? null)
  const [likeCount, setLikeCount] = useState(knownState?.like_count ?? post.like_count ?? 0)
  const [reactionCount, setReactionCount] = useState(
    knownState?.reaction_count ?? post.reaction_count
    ?? Object.values(post.reactions ?? {}).reduce((n, c) => n + c, 0),
  )
  const [commentCount, setCommentCount] = useState(knownState?.comment_count ?? post.comment_count ?? 0)
  const [shareCount, setShareCount] = useState(knownState?.share_count ?? post.share_count ?? 0)
  const [saved, setSaved] = useState(knownState?.is_saved ?? !!post.is_saved)
  const [saveCount, setSaveCount] = useState(knownState?.save_count ?? post.save_count ?? 0)
  const [following, setFollowing] = useState(knownState?.is_following ?? !!post.is_following)
  const [followRequested, setFollowRequested] = useState(false)
  const [paused, setPaused] = useState(false)
  const [pauseFlash, setPauseFlash] = useState<'play' | 'pause' | null>(null)
  const [heartBurst, setHeartBurst] = useState<{ x: number; y: number; n: number } | null>(null)
  const [progress, setProgress] = useState(0)
  const [captionOpen, setCaptionOpen] = useState(false)
  const [showReport, setShowReport] = useState(false)
  const [showShare, setShowShare] = useState(false)
  const [showMenu, setShowMenu] = useState(false)
  const [showWhy, setShowWhy] = useState(false)
  const [clipIndex, setClipIndex] = useState(0)
  const [currentTime, setCurrentTime] = useState(0)
  const watchRef = useRef({ accumulated: 0, lastTick: 0, replays: 0, recorded: true, duration: 0 })
  const tapTimer = useRef<number | null>(null)
  const longPressTimer = useRef<number | null>(null)
  const { user: me } = useAuth()
  const { toast } = useToast()
  const isOwn = me?.id === post.user_id

  const videos = (post.media || []).filter((m) => m.kind === 'video')
  const clips = meta?.clips?.length
    ? meta.clips
    : videos.map((_, i) => ({
      media_index: i,
      trim_start: i === 0 ? meta?.trim_start || 0 : 0,
      trim_end: i === 0 ? meta?.trim_end ?? null : null,
      speed: meta?.speed || 1,
      transition: 'none',
      filter: meta?.filter || 'none',
    }))
  const clip = clips[Math.min(clipIndex, Math.max(0, clips.length - 1))]
  const video = videos[clip?.media_index ?? 0] || videos[0]
  const generatedSound = reusedSound && isGeneratedSound(reusedSound.audio_url) ? reusedSound : null

  // Play only the active reel; comments sheet opening does NOT pause it.
  // Multi-clip timelines advance through edit_meta.clips; reused/generated
  // sound and voiceover are synced tracks mixed by edit_meta volumes.
  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    v.playbackRate = clip?.speed || meta?.speed || 1
    if (reusedSound || meta?.voiceover_url) {
      v.muted = muted || (meta?.original_volume ?? 0) === 0
      v.volume = meta?.original_volume ?? 0
    } else {
      v.muted = muted
      v.volume = 1
    }
    const a = audioRef.current
    const voice = voiceRef.current
    if (active && !paused) {
      const startAt = clip?.trim_start || 0
      if (v.currentTime < startAt || (clip?.trim_end && v.currentTime >= clip.trim_end)) {
        v.currentTime = startAt
      }
      v.play().catch(() => {
        // Browser blocked unmuted autoplay: play muted now, sound auto-on at first gesture.
        if (!v.muted) { reportAutoplayBlocked(); v.muted = true; v.play().catch(() => {}) }
      })
      if (a && reusedSound && !generatedSound) {
        a.volume = meta?.sound_volume ?? 1
        a.muted = muted
        a.play().catch(() => { if (!a.muted) { reportAutoplayBlocked(); a.muted = true; a.play().catch(() => {}) } })
      }
      if (generatedSound) {
        if (!generatedRef.current) generatedRef.current = new GeneratedSoundPlayer(generatedSound.audio_url)
        if (!muted) generatedRef.current.start(meta?.sound_volume ?? 1)
        else generatedRef.current.stop()
      }
      if (voice && meta?.voiceover_url) {
        voice.volume = meta.voiceover_volume ?? 1
        voice.muted = muted
        voice.playbackRate = meta.voice_effect === 'deep' ? 0.75
          : meta.voice_effect === 'chipmunk' ? 1.45
            : meta.voice_effect === 'robot' ? 0.9 : 1
        ;(voice as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = false
        voice.play().catch(() => { if (!voice.muted) { reportAutoplayBlocked(); voice.muted = true; voice.play().catch(() => {}) } })
      }
    } else {
      v.pause()
      a?.pause()
      voice?.pause()
      generatedRef.current?.stop()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, muted, paused, clipIndex])

  // Watch-time signal for recommendations: accumulated active play time,
  // completion, replays and fast skips, batched by lib/watchEvents.
  useEffect(() => {
    if (active) {
      watchRef.current = { accumulated: 0, lastTick: performance.now(), replays: 0, recorded: false, duration: 0 }
      return
    }
    const w = watchRef.current
    if (!w.recorded && w.accumulated >= 0.25) {
      w.recorded = true
      const duration = w.duration || video?.duration || 0
      recordWatchEvent({
        post_id: post.id,
        watch_seconds: Number(w.accumulated.toFixed(2)),
        duration_seconds: duration,
        completion_rate: duration ? Math.min(3, w.accumulated / duration) : 0,
        replay_count: w.replays,
        skipped: w.accumulated < 2 && (!duration || w.accumulated / duration < 0.15),
        completed: !!duration && w.accumulated / duration >= 0.92,
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, post.id])

  useEffect(() => () => {
    generatedRef.current?.stop()
    const w = watchRef.current
    if (!w.recorded && w.accumulated >= 0.25) {
      const duration = w.duration || video?.duration || 0
      recordWatchEvent({
        post_id: post.id,
        watch_seconds: Number(w.accumulated.toFixed(2)),
        duration_seconds: duration,
        completion_rate: duration ? Math.min(3, w.accumulated / duration) : 0,
        replay_count: w.replays,
        skipped: w.accumulated < 2 && (!duration || w.accumulated / duration < 0.15),
        completed: !!duration && w.accumulated / duration >= 0.92,
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Live counts: join the post room while this reel is on screen.
  useEffect(() => {
    if (!active) return
    joinPostComments(post.id)
    return () => leavePostComments(post.id)
  }, [active, post.id])

  const countsAtRef = useRef(0)
  useEffect(() => onSocket('post:counts', (p) => {
    if (p.postId !== post.id) return
    // Absolute counts, applied idempotently; drop out-of-order older
    // events so a stale emit can't rewind a newer optimistic/response count.
    if (p.at && p.at < countsAtRef.current) return
    if (p.at) countsAtRef.current = p.at
    setLikeCount(p.like_count)
    setCommentCount(p.comment_count)
    setShareCount(p.share_count)
    setSaveCount(p.save_count)
    if (typeof p.reaction_count === 'number') setReactionCount(p.reaction_count)
    setPostState(post.id, {
      like_count: p.like_count, comment_count: p.comment_count,
      share_count: p.share_count, save_count: p.save_count,
      ...(typeof p.reaction_count === 'number' ? { reaction_count: p.reaction_count } : {}),
      ...(p.reactions ? { reactions: p.reactions } : {}),
    })
  }), [post.id])

  // Comment count also arrives via the sheet's onCountChange (parent post).
  useEffect(() => { setCommentCount(post.comment_count || 0) }, [post.comment_count])

  // Stay in sync with the shared store: toggles on other surfaces (feed
  // card, another viewer session) and fresh fetches (tab switch reuses
  // this component by key, so useState initializers do not re-run).
  useEffect(() => subscribePostState((id, st) => {
    if (id !== post.id) return
    if (st.is_liked !== undefined) setLiked(st.is_liked)
    if (st.my_reaction !== undefined) setMyReaction(st.my_reaction)
    if (st.is_saved !== undefined) setSaved(st.is_saved)
    if (st.is_following !== undefined) setFollowing(st.is_following)
    if (st.like_count !== undefined) setLikeCount(st.like_count)
    if (st.reaction_count !== undefined) setReactionCount(st.reaction_count)
    if (st.save_count !== undefined) setSaveCount(st.save_count)
    if (st.share_count !== undefined) setShareCount(st.share_count)
    if (st.comment_count !== undefined) setCommentCount(st.comment_count)
  }), [post.id])

  useEffect(() => onSocket('user:follow', (p) => {
    if (p.followerId !== me?.id || p.followingId !== post.user_id) return
    setFollowing(p.status === 'following')
    setFollowRequested(p.status === 'requested')
    setPostState(post.id, { is_following: p.status === 'following' })
  }), [me?.id, post.user_id, post.id])

  const heartRed = liked || !!myReaction
  const toggleLike = useCallback(async (forceLike = false) => {
    if (forceLike && (liked || myReaction)) return
    // Reacted from the feed but never plain-liked: tapping the red heart
    // removes the reaction (same as the feed card), it does not add a like.
    if (!forceLike && !liked && myReaction) {
      const prevReaction = myReaction
      const prevReactionCount = reactionCount
      const nextReactionCount = Math.max(0, reactionCount - 1)
      setMyReaction(null)
      setReactionCount(nextReactionCount)
      setPostState(post.id, { my_reaction: null, reaction_count: nextReactionCount })
      try {
        const res = await api.unreactPost(post.id)
        if (typeof res.reaction_count === 'number') {
          setReactionCount(res.reaction_count)
          setPostState(post.id, { reaction_count: res.reaction_count, reactions: res.reactions })
        }
        if (typeof res.like_count === 'number') setLikeCount(res.like_count)
      } catch (e) {
        setMyReaction(prevReaction)
        setReactionCount(prevReactionCount)
        setPostState(post.id, { my_reaction: prevReaction, reaction_count: prevReactionCount })
        toast(e instanceof Error ? e.message : 'Like failed', 'error')
      }
      return
    }
    const next = forceLike ? true : !liked
    const nextCount = Math.max(0, likeCount + (next ? 1 : -1))
    setLiked(next)
    setLikeCount(nextCount)
    setPostState(post.id, { is_liked: next, like_count: nextCount })
    try {
      const res = (next ? await api.likePost(post.id) : await api.unlikePost(post.id)) as { like_count?: number }
      if (typeof res?.like_count === 'number') {
        setLikeCount(res.like_count)
        setPostState(post.id, { like_count: res.like_count })
      }
    } catch (e) {
      setLiked(!next)
      setLikeCount(likeCount)
      setPostState(post.id, { is_liked: !next, like_count: likeCount })
      toast(e instanceof Error ? e.message : 'Like failed', 'error')
    }
  }, [liked, myReaction, likeCount, reactionCount, post.id, toast])

  const toggleSave = async () => {
    const next = !saved
    const nextCount = Math.max(0, saveCount + (next ? 1 : -1))
    setSaved(next)
    setSaveCount(nextCount)
    setPostState(post.id, { is_saved: next, save_count: nextCount })
    try {
      const res = (next ? await api.savePost(post.id) : await api.unsavePost(post.id)) as { save_count?: number }
      if (typeof res?.save_count === 'number') {
        setSaveCount(res.save_count)
        setPostState(post.id, { save_count: res.save_count })
      }
      toast(next ? 'Saved' : 'Removed from saved', 'success')
    } catch (e) {
      setSaved(!next)
      setSaveCount(saveCount)
      setPostState(post.id, { is_saved: !next, save_count: saveCount })
      toast(e instanceof Error ? e.message : 'Save failed', 'error')
    }
  }

  const toggleFollow = async () => {
    if (isOwn) return
    const wasFollowing = following
    setFollowing(!wasFollowing)
    setPostState(post.id, { is_following: !wasFollowing })
    try {
      if (wasFollowing) await api.unfollow(post.user_id)
      else {
        const res = (await api.follow(post.user_id)) as { status?: string }
        if (res?.status === 'requested') {
          setFollowing(false); setFollowRequested(true)
          setPostState(post.id, { is_following: false })
        }
      }
    } catch (e) {
      setFollowing(wasFollowing)
      setPostState(post.id, { is_following: wasFollowing })
      toast(e instanceof Error ? e.message : 'Follow failed', 'error')
    }
  }

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/reel/${post.id}`)
      toast('Link copied', 'success')
    } catch { toast('Could not copy link', 'error') }
  }

  const notInterested = async () => {
    setShowMenu(false)
    onHide(post.id)
    try { await api.hidePost(post.id) } catch { /* already hidden locally */ }
    toast('We will show you less like this', 'success')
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
    const start = clip?.trim_start || 0
    const end = clip?.trim_end ?? v.duration
    v.currentTime = start + ratio * Math.max(0.1, end - start)
    if (audioRef.current?.duration) {
      audioRef.current.currentTime = (v.currentTime - start) % audioRef.current.duration
    }
    setProgress(ratio)
  }

  if (!video) return null

  return (
    <div className="relative h-full w-full snap-start snap-always select-none overflow-hidden bg-black">
      <video key={`${video.id}-${clipIndex}`} ref={videoRef} src={mediaUrl(video.url)}
        poster={mediaUrl(coverPoster(video.url, meta?.cover_time, video.thumbnail_url))} playsInline preload="metadata"
        className={`h-full w-full object-contain ${clip?.transition === 'fade' ? 'animate-fade-in' : clip?.transition === 'slide' ? 'animate-[reel-slide_.45s_ease-out]' : clip?.transition === 'zoom' ? 'animate-[reel-zoom_.45s_ease-out]' : clip?.transition === 'blur' ? 'animate-[reel-blur_.45s_ease-out]' : ''}`}
        style={{
          filter: combinedFilter(clip?.filter || meta?.filter, meta?.beauty || 0),
          transform: `scale(${meta?.zoom || 1})`,
        }}
        onClick={onVideoTap}
        onPointerDown={startLongPress}
        onPointerUp={cancelLongPress}
        onPointerLeave={cancelLongPress}
        onPointerMove={cancelLongPress}
        onContextMenu={(e) => { e.preventDefault(); setShowMenu(true) }}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget
          const span = Math.max(0.1, (clip?.trim_end ?? v.duration) - (clip?.trim_start || 0))
          watchRef.current.duration = clips.reduce((sum, c, i) => {
            const item = videos[c.media_index]
            if (i === clipIndex) return sum + span
            return sum + Math.max(0, (c.trim_end ?? item?.duration ?? 0) - c.trim_start)
          }, 0) || span
          if (v.currentTime < (clip?.trim_start || 0)) v.currentTime = clip?.trim_start || 0
          if (active && !paused) v.play().catch(() => {})
        }}
        onTimeUpdate={(e) => {
          const v = e.currentTarget
          const now = performance.now()
          if (active && !paused && !v.paused) {
            const delta = Math.min(1, Math.max(0, (now - watchRef.current.lastTick) / 1000))
            watchRef.current.accumulated += delta
          }
          watchRef.current.lastTick = now
          setCurrentTime(v.currentTime)
          const start = clip?.trim_start || 0
          const end = clip?.trim_end ?? v.duration
          const span = Math.max(0.1, (end || v.duration || 0) - start)
          if (meta?.speed_ramp && span) {
            const ratio = Math.min(1, Math.max(0, (v.currentTime - start) / span))
            v.playbackRate = meta.speed_ramp.from + (meta.speed_ramp.to - meta.speed_ramp.from) * ratio
          }
          if (end && v.currentTime >= end - 0.04) {
            if (clipIndex < clips.length - 1) {
              setClipIndex(clipIndex + 1)
            } else {
              watchRef.current.replays += 1
              setClipIndex(0)
              v.currentTime = clips[0]?.trim_start || 0
              if (audioRef.current) audioRef.current.currentTime = 0
              if (voiceRef.current) voiceRef.current.currentTime = 0
              v.play().catch(() => {})
            }
          }
          if (v.duration) {
            const within = Math.min(1, Math.max(0, (v.currentTime - start) / span))
            setProgress((clipIndex + within) / Math.max(1, clips.length))
          }
        }}
        onEnded={() => {
          if (clipIndex < clips.length - 1) setClipIndex(clipIndex + 1)
          else {
            watchRef.current.replays += 1
            setClipIndex(0)
            const v = videoRef.current
            if (v) { v.currentTime = clips[0]?.trim_start || 0; v.play().catch(() => {}) }
          }
        }} />
      <style>{`
        @keyframes reel-slide { from { transform: translateX(60px); opacity: .35 } to { transform: translateX(0); opacity: 1 } }
        @keyframes reel-zoom { from { transform: scale(1.16); opacity: .45 } to { transform: scale(1); opacity: 1 } }
        @keyframes reel-blur { from { filter: blur(14px); opacity: .4 } to { filter: blur(0); opacity: 1 } }
      `}</style>
      {reusedSound && !generatedSound && <audio ref={audioRef} src={mediaUrl(reusedSound.audio_url)} loop preload="auto" />}
      {meta?.voiceover_url && <audio ref={voiceRef} src={mediaUrl(meta.voiceover_url)} loop preload="auto" />}
      <ReelOverlays overlays={meta?.overlays} drawing={meta?.drawing} effect={meta?.effect} coverText={meta?.cover_text} currentTime={currentTime} />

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

      <button onClick={onToggleMute} aria-label={muted ? 'Unmute' : 'Mute'}
        className="absolute right-3 top-3 z-10 flex items-center gap-1.5 rounded-full bg-black/40 px-3 py-1.5 text-xs font-medium text-white shadow-lg backdrop-blur-md transition-all hover:bg-black/55 active:scale-95">
        {muted ? <><IconVolumeOff size={14} /> Muted</> : <><IconVolume size={14} /> Sound</>}
      </button>

      {/* Bottom-left: author, caption, sound row (TikTok) */}
      <div className="absolute bottom-0 left-0 right-0 z-10 bg-gradient-to-t from-black/85 via-black/35 to-transparent pb-6 pl-4 pr-24 pt-20 text-white">
        <div className="flex items-center gap-2">
          <Link to={post.author?.username ? `/profile/${post.author.username}` : '.'} className="text-[15px] font-bold [text-shadow:0_1px_6px_rgb(0_0_0/0.5)]">
            @{post.author?.username ?? 'deleted'}
          </Link>
          {post.author?.is_verified && <VerifiedBadge size={15} />}
          {!isOwn && !following && (
            <button onClick={toggleFollow}
              className="rounded-md border border-white/70 px-2.5 py-0.5 text-xs font-semibold transition-all active:scale-95">
              {followRequested ? 'Requested' : 'Follow'}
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
            <span aria-hidden>♪</span> Original sound — @{post.author?.username ?? 'deleted'}
          </p>
        )}
      </div>

      {/* Right rail (TikTok): avatar+follow, like, comment, save, share, disc */}
      <div className="absolute bottom-16 right-3 z-10 flex flex-col items-center gap-4">
        <span className="relative mb-1">
          <Link to={post.author?.username ? `/profile/${post.author.username}` : '.'} aria-label={post.author?.username ? `@${post.author.username}` : 'Deleted user'}>
            <Avatar user={post.author} size={48} className="ring-2 ring-white" />
          </Link>
          {!isOwn && !following && (
            <button onClick={toggleFollow} aria-label="Follow"
              className="absolute -bottom-2.5 left-1/2 flex h-5 w-5 -translate-x-1/2 items-center justify-center rounded-full bg-rose-500 text-white shadow transition-transform active:scale-90">
              {followRequested ? <IconCheck size={12} /> : <IconPlus size={14} />}
            </button>
          )}
        </span>
        <RailButton ariaLabel="Like" count={likeCount + reactionCount} onClick={() => toggleLike()}>
          <span key={String(heartRed)} className="animate-reaction-pop">
            {heartRed
              ? <IconHeartFilled size={30} className="text-rose-500 drop-shadow-[0_2px_10px_rgb(244_63_94/0.55)]" />
              : <IconHeart size={30} />}
          </span>
        </RailButton>
        <RailButton ariaLabel="Comments" count={commentCount} onClick={() => {
          if (post.allow_comments === false && !isOwn) { toast('Comments are off', 'error'); return }
          onOpenComments({ ...post, comment_count: commentCount })
        }}>
          <IconComment size={28} />
        </RailButton>
        <RailButton ariaLabel="Save" count={saveCount} onClick={toggleSave}>
          <span key={String(saved)} className="animate-reaction-pop">
            {saved ? <IconBookmarkFilled size={26} className="text-amber-400" /> : <IconBookmark size={26} />}
          </span>
        </RailButton>
        <RailButton ariaLabel="Share" count={shareCount} onClick={() => setShowShare(true)}>
          <IconShare size={28} />
        </RailButton>
        {!isOwn && (
          <GiftButton creatorId={post.user_id} postId={post.id} creatorName={displayName(post.author)} variant="rail" />
        )}
        {post.sound ? (
          <Link to={`/sound/${post.sound.id}`} aria-label="Sound page"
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

      {showWhy && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 animate-fade-in" onClick={() => setShowWhy(false)}>
          <div className="w-full max-w-md rounded-t-3xl bg-surface p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-pop animate-slide-up dark:bg-zinc-900"
            onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-black text-ink dark:text-zinc-50">Why this video</h3>
            <p className="mt-1 text-sm muted">Based only on your activity inside the app. Reset it any time in Settings.</p>
            <ul className="mt-4 space-y-2">
              {(post.recommendation_reasons?.length ? post.recommendation_reasons : [{ code: 'popular', label: 'Popular with viewers' }]).map((r) => (
                <li key={r.code} className="rounded-2xl bg-surface-2 px-4 py-3 text-sm font-semibold text-ink dark:bg-zinc-800 dark:text-zinc-100">{r.label}</li>
              ))}
            </ul>
            <button onClick={() => setShowWhy(false)} className="btn-primary mt-4 w-full">Got it</button>
          </div>
        </div>
      )}

      {/* Long-press menu (TikTok) */}
      {showMenu && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 animate-fade-in" onClick={() => setShowMenu(false)}>
          <div className="w-full max-w-md rounded-t-3xl bg-surface p-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-pop animate-slide-up dark:bg-zinc-900"
            onClick={(e) => e.stopPropagation()}>
            <div className="mx-auto mb-2 h-1.5 w-10 rounded-full bg-zinc-300 dark:bg-zinc-700" />
            {[
              { icon: <IconEyeOff size={20} />, label: 'Not interested', fn: notInterested },
              { icon: <span className="flex h-5 w-5 items-center justify-center rounded-full bg-brand-600 text-xs font-black text-white">?</span>, label: 'Why this video', fn: () => { setShowMenu(false); setShowWhy(true) } },
              { icon: saved ? <IconBookmarkFilled size={20} /> : <IconBookmark size={20} />, label: saved ? 'Remove from saved' : 'Save', fn: () => { setShowMenu(false); toggleSave() } },
              { icon: <IconShare size={20} />, label: 'Share', fn: () => { setShowMenu(false); setShowShare(true) } },
              { icon: <IconLink size={20} />, label: 'Copy link', fn: () => { setShowMenu(false); copyLink() } },
              ...(!isOwn ? [{ icon: <IconFlag size={20} />, label: 'Report', fn: () => { setShowMenu(false); setShowReport(true) } }] : []),
            ].map((item) => (
              <button key={item.label} onClick={item.fn}
                className="flex w-full items-center gap-3 rounded-2xl px-4 py-3.5 text-left text-[15px] font-medium text-ink transition-colors hover:bg-surface-2 active:bg-surface-2 dark:text-zinc-100 dark:hover:bg-zinc-800">
                {item.icon} {item.label}
              </button>
            ))}
            <button onClick={() => setShowMenu(false)}
              className="mt-1 w-full rounded-2xl px-4 py-3.5 text-center text-[15px] font-semibold muted">
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/** TikTok comments sheet: ~70% height over the still-playing reel. */
export function ReelCommentsSheet({ post, onClose, onCountChange }: {
  post: Post
  onClose: () => void
  onCountChange: (n: number) => void
}) {
  const [count, setCount] = useState(post.comment_count || 0)
  const [dragY, setDragY] = useState(0)
  const [closing, setClosing] = useState(false)
  const dragStartY = useRef<number | null>(null)
  const close = useCallback(() => {
    setClosing(true)
    window.setTimeout(onClose, 200)
  }, [onClose])
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center animate-fade-in">
      <button aria-label="Close comments" className="absolute inset-x-0 top-0 h-[30dvh] cursor-default" onClick={close} />
      <section role="dialog" aria-label="Comments"
        className={`relative flex h-[70dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl bg-surface shadow-pop dark:bg-zinc-900 ${closing ? 'animate-sheet-down' : 'animate-sheet-up'}`}
        style={dragY > 0 && !closing ? { transform: `translateY(${dragY}px)`, animation: 'none' } : undefined}>
        <div className="shrink-0 touch-none select-none px-4 pb-2 pt-2"
          onPointerDown={(e) => { dragStartY.current = e.clientY }}
          onPointerMove={(e) => {
            if (dragStartY.current == null) return
            setDragY(Math.max(0, e.clientY - dragStartY.current))
          }}
          onPointerUp={() => {
            if (dragY > 90) close()
            else setDragY(0)
            dragStartY.current = null
          }}
          onPointerCancel={() => { setDragY(0); dragStartY.current = null }}>
          <div className="mx-auto mb-2 h-1.5 w-11 rounded-full bg-zinc-300 dark:bg-zinc-700" />
          <div className="flex items-center gap-2">
            <h2 className="flex-1 text-center text-[15px] font-bold tracking-tight text-ink dark:text-zinc-50">
              {fmtCount(count)} comments
            </h2>
            <button onClick={close} aria-label="Close comments"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-900/5 text-ink-2 transition-all hover:bg-zinc-900/10 active:scale-90 dark:bg-white/10 dark:text-zinc-300 dark:hover:bg-white/15">
              <IconX size={18} />
            </button>
          </div>
        </div>
        <CommentThread postId={post.id} layout="sheet" autoFocus
          onCountChange={(n) => { setCount(n); onCountChange(n) }} />
      </section>
    </div>
  )
}

/**
 * Full-screen vertical reel queue (TikTok player): swipe up/down through
 * the context queue, TikTok controls + comments sheet on every reel.
 * Used by the global overlay viewer and the /reel/:id page.
 */
export function ReelQueueView({ initialPosts, initialIndex = 0, onClose, appendForYou = false, startMuted = false }: {
  initialPosts: Post[]
  initialIndex?: number
  onClose?: () => void
  /** Single-video entry (post page / deep link): keep swiping into For You. */
  appendForYou?: boolean
  startMuted?: boolean
}) {
  const [posts, setPosts] = useState<Post[]>(() => initialPosts.filter(hasVideo))
  const [activeIdx, setActiveIdx] = useState(initialIndex)
  const { muted, toggleMute } = useReelSound(startMuted)
  const [commentsFor, setCommentsFor] = useState<Post | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const appendedRef = useRef(false)

  // Start exactly at the tapped video.
  useEffect(() => {
    const c = containerRef.current
    if (c && initialIndex > 0) c.scrollTop = initialIndex * c.clientHeight
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Deep-link / single entry: append the For You queue for endless swipe.
  useEffect(() => {
    if (!appendForYou || appendedRef.current) return
    appendedRef.current = true
    api.videosForYou(1)
      .then((data) => {
        const { items } = normalizePage<Post>(data)
        setPosts((prev) => {
          const seen = new Set(prev.map((p) => p.id))
          return [...prev, ...items.filter((p) => hasVideo(p) && !seen.has(p.id))]
        })
      })
      .catch(() => {})
  }, [appendForYou])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const obs = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) setActiveIdx(Number((entry.target as HTMLElement).dataset.index))
      }
    }, { root: container, threshold: 0.6 })
    container.querySelectorAll('[data-index]').forEach((el) => obs.observe(el))
    return () => obs.disconnect()
  }, [posts])

  if (posts.length === 0) return <div className="flex h-full items-center justify-center bg-black"><Spinner /></div>

  return (
    <div className="relative h-full w-full bg-black">
      <div ref={containerRef} className="no-scrollbar h-full snap-y snap-mandatory overflow-y-auto overscroll-contain">
        {posts.map((p, i) => (
          <div key={p.id} data-index={i} className="h-full">
            <ReelCard post={p} active={i === activeIdx} muted={muted}
              onToggleMute={toggleMute}
              onOpenComments={setCommentsFor}
              onHide={(id) => setPosts((prev) => prev.filter((x) => x.id !== id))} />
          </div>
        ))}
      </div>
      {onClose && (
        <button onClick={onClose} aria-label="Close"
          className="absolute left-3 top-3 z-30 flex h-10 w-10 items-center justify-center rounded-full bg-black/40 text-white shadow-lg backdrop-blur-md transition-all hover:bg-black/55 active:scale-90">
          <IconChevronLeft size={22} />
        </button>
      )}
      {commentsFor && (
        <ReelCommentsSheet post={commentsFor} onClose={() => setCommentsFor(null)}
          onCountChange={(n) => setPosts((prev) => prev.map((p) => p.id === commentsFor.id ? { ...p, comment_count: n } : p))} />
      )}
    </div>
  )
}

export interface ReelViewerOptions {
  /** Context queue (feed/profile/group/search/saved/liked videos). */
  posts: Post[]
  /** Index of the tapped video inside posts. */
  index: number
}

type OpenFn = (opts: ReelViewerOptions) => void
const ReelViewerContext = createContext<OpenFn>(() => {})

/** Returns the global `openReelViewer` function. */
export function useReelViewer(): OpenFn {
  return useContext(ReelViewerContext)
}

interface Session { id: number; posts: Post[]; index: number }

/**
 * Global full-screen reel viewer: tapping any video anywhere opens it
 * here (TikTok-style) instead of playing inline. Back closes it and the
 * page underneath keeps its exact scroll position (overlay, no nav).
 */
export function ReelViewerProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const sessionRef = useRef<Session | null>(null)
  const suppressPopRef = useRef(false)
  const nextIdRef = useRef(1)

  const open = useCallback<OpenFn>(({ posts, index }) => {
    const videos = posts.filter(hasVideo)
    if (videos.length === 0) return
    const tapped = posts[index]
    const start = Math.max(0, videos.findIndex((p) => p.id === tapped?.id))
    const s = { id: nextIdRef.current++, posts: videos, index: start }
    sessionRef.current = s
    setSession(s)
    try { window.history.pushState({ __reelViewer: s.id }, '') } catch { /* ignore */ }
  }, [])

  const close = useCallback((viaBackButton = false) => {
    const s = sessionRef.current
    if (!s) return
    sessionRef.current = null
    setSession(null)
    if (!viaBackButton) {
      const st = window.history.state as { __reelViewer?: number } | null
      if (st?.__reelViewer === s.id) {
        suppressPopRef.current = true
        window.history.back()
      }
    }
  }, [])

  useEffect(() => {
    const onPop = () => {
      if (suppressPopRef.current) { suppressPopRef.current = false; return }
      if (sessionRef.current) close(true)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [close])

  // Lock body scroll while the viewer is open.
  useEffect(() => {
    if (!session) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [session])

  return (
    <ReelViewerContext.Provider value={open}>
      {children}
      {session && (
        <div className="fixed inset-0 z-[60] bg-black animate-fade-in" role="dialog" aria-label="Reel">
          <div className="mx-auto h-full w-full max-w-md">
            <ReelQueueView key={session.id} initialPosts={session.posts} initialIndex={session.index}
              appendForYou={session.posts.length <= 1}
              onClose={() => close(false)} />
          </div>
        </div>
      )}
    </ReelViewerContext.Provider>
  )
}
