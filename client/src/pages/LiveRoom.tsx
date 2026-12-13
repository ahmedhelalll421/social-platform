import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api, mediaUrl } from '../lib/api'
import { adsApi } from '../lib/ads'
import {
  LIVE_MESH_CAP, liveApi, liveHostAsUser, normalizeChatMessage, normalizeLiveUser,
  type LiveAnalytics, type LiveChatMessage, type LiveGifter, type LiveHost, type LiveSession,
} from '../lib/live'
import {
  emitLiveLike, emitLiveSignal, isSocketConnected, joinLiveRoom, leaveLiveRoom, onSocket,
} from '../lib/socket'
import { getRtcConfig } from '../lib/calls'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import GiftButton from '../components/GiftButton'
import { LiveBadge, ViewerPill, useElapsed } from '../components/LiveBits'
import { liveFilterCss } from './Live'
import { Avatar, ErrorState, Modal, Spinner, VerifiedBadge, fmtCount } from '../components/ui'
import {
  IconBan, IconChart, IconCheck, IconCoin, IconEye, IconFlag, IconFlipCamera,
  IconGift, IconHeartFilled, IconLive, IconMegaphone, IconMic, IconMicOff, IconPin,
  IconSend, IconShare, IconShield, IconTrophy, IconUserPlus, IconUsers, IconVideo,
  IconVideoOff, IconVolume, IconVolumeOff, IconX,
} from '../components/icons'
import type { GiftItem } from '../lib/monetization'

/**
 * LIVE room (viewer + host + guest) over a WebRTC mesh.
 *
 * Signaling model (publisher-initiated offers, relayed by live:signal):
 *  - Host publishes to every viewer: live:viewer-joined -> create PC,
 *    add local tracks, send offer. Viewer answers, renders remote.
 *  - Guest (after host accepts) publishes the same way: participants
 *    send a {type:'hello'} signal to the guest, guest offers back.
 *    The host fans a hello-request out to known viewers so guests reach
 *    people who joined before them; late joiners hello known guests.
 *  - Every signal carries purpose ('host'|'guest') + publisherId so a
 *    peer can route answers/candidates to the right PC among several.
 * Mesh cap: host uploads one stream per viewer — LIVE_MESH_CAP (50).
 * Beyond that an SFU would be needed; the server emits live:full.
 */

interface SignalData {
  type: 'offer' | 'answer' | 'candidate' | 'hello' | 'guest-ready' | 'guest-hello-request' | 'viewer-hello'
  sdp?: string
  candidate?: RTCIceCandidateInit
  purpose?: 'host' | 'guest'
  publisherId?: number
  guestId?: number
}

interface Heart { id: number; x: number; size: number; color: string; delay: number }
interface GiftBanner { id: number; emoji: string; name: string; sender: LiveHost; coins: number }

const HEART_COLORS = ['#f43f5e', '#ec4899', '#fb7185', '#e11d48', '#f472b6']

function StreamVideo({ stream, muted, mirror, filter, className }: {
  stream: MediaStream | null
  muted?: boolean
  mirror?: boolean
  filter?: string
  className?: string
}) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (el.srcObject !== stream) el.srcObject = stream
    if (stream) el.play().catch(() => { /* autoplay policy: user tap resumes */ })
  }, [stream])
  return (
    <video ref={ref} autoPlay playsInline muted={muted}
      className={`${className ?? 'h-full w-full object-cover'} ${mirror ? '-scale-x-100' : ''}`}
      style={filter ? { filter } : undefined} />
  )
}

export default function LiveRoom() {
  const { id } = useParams()
  const liveId = Number(id)
  const navigate = useNavigate()
  const { user } = useAuth()
  const { toast } = useToast()

  const [live, setLive] = useState<LiveSession | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [ended, setEnded] = useState(false)
  const [kicked, setKicked] = useState(false)
  const [full, setFull] = useState(false)
  const [viewerCount, setViewerCount] = useState(0)
  const [likesCount, setLikesCount] = useState(0)
  const [chat, setChat] = useState<LiveChatMessage[]>([])
  const [pinned, setPinned] = useState<LiveChatMessage | null>(null)
  const [chatInput, setChatInput] = useState('')
  const [chatCooldown, setChatCooldown] = useState(0)
  const [slowmodeSec, setSlowmodeSec] = useState(0)
  const [hearts, setHearts] = useState<Heart[]>([])
  const [giftBanners, setGiftBanners] = useState<GiftBanner[]>([])
  const [gifters, setGifters] = useState<Map<number, LiveGifter>>(new Map())
  const [giftCoins, setGiftCoins] = useState<number | null>(null)
  const [guestRequests, setGuestRequests] = useState<LiveHost[]>([])
  const [guests, setGuests] = useState<LiveHost[]>([])
  const [isGuest, setIsGuest] = useState(false)
  const [guestRequested, setGuestRequested] = useState(false)
  const [following, setFollowing] = useState(false)
  const [reconnecting, setReconnecting] = useState(false)
  const [hasRemote, setHasRemote] = useState(false)
  const [guestStreamVersion, setGuestStreamVersion] = useState(0)
  const [swapGuest, setSwapGuest] = useState(false)
  const [micOn, setMicOn] = useState(true)
  const [camOn, setCamOn] = useState(true)
  const [audioOnly, setAudioOnly] = useState(false)
  const [soundOn, setSoundOn] = useState(true)
  const [facing, setFacing] = useState<'user' | 'environment'>('user')
  const [saveReplay, setSaveReplay] = useState(false)
  const [analytics, setAnalytics] = useState<LiveAnalytics | null>(null)
  const [panel, setPanel] = useState<'guests' | 'mod' | 'analytics' | null>(null)
  const [modTarget, setModTarget] = useState<{ user: LiveHost; message?: LiveChatMessage } | null>(null)
  const [reportOpen, setReportOpen] = useState(false)
  const [boostOpen, setBoostOpen] = useState(false)
  const [endConfirm, setEndConfirm] = useState(false)
  const [ending, setEnding] = useState(false)
  const [summary, setSummary] = useState<LiveAnalytics | null>(null)
  const [replayNote, setReplayNote] = useState('')

  const isHost = !!live && !!user && live.host.id === user.id
  const elapsed = useElapsed(live?.startedAt ?? null)
  const filterCss = useMemo(() => {
    try { return liveFilterCss(sessionStorage.getItem(`live-filter-${liveId}`)) } catch { return 'none' }
  }, [liveId])

  const localStreamRef = useRef<MediaStream | null>(null)
  const [localStream, setLocalStream] = useState<MediaStream | null>(null)
  const remoteHostStreamRef = useRef<MediaStream | null>(null)
  const guestStreamsRef = useRef(new Map<number, MediaStream>())
  const pcsRef = useRef(new Map<string, RTCPeerConnection>())
  const pendingCandidatesRef = useRef(new Map<string, RTCIceCandidateInit[]>())
  const knownViewersRef = useRef(new Set<number>())
  const chatScrollRef = useRef<HTMLDivElement>(null)
  const longPressRef = useRef<number | undefined>(undefined)
  const likeBatchRef = useRef(0)
  const likeTimerRef = useRef<number | undefined>(undefined)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const recordChunksRef = useRef<Blob[]>([])
  const recordStreamRef = useRef<MediaStream | null>(null)
  const stateRef = useRef({ isHost: false, isGuest: false, ended: false })
  stateRef.current = { isHost, isGuest, ended }
  const liveRef = useRef<LiveSession | null>(null)
  liveRef.current = live
  const guestsRef = useRef<LiveHost[]>([])
  guestsRef.current = guests

  /* ---------------- WebRTC mesh ---------------- */

  const closePc = useCallback((key: string) => {
    const pc = pcsRef.current.get(key)
    if (pc) { try { pc.close() } catch { /* already closed */ } pcsRef.current.delete(key) }
    pendingCandidatesRef.current.delete(key)
  }, [])

  const wirePc = useCallback((key: string, pc: RTCPeerConnection, remoteUserId: number, purpose: 'host' | 'guest', publisherId: number) => {
    pc.onicecandidate = (e) => {
      if (e.candidate) {
        emitLiveSignal(liveId, remoteUserId, {
          type: 'candidate', candidate: e.candidate.toJSON(), purpose, publisherId,
        } satisfies SignalData)
      }
    }
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') setReconnecting(false)
      if (pc.connectionState === 'disconnected') setReconnecting(true)
      if (pc.connectionState === 'failed') {
        setReconnecting(true)
        // Publisher side can restart ICE; viewer side re-hellos so the
        // publisher rebuilds the PC from scratch.
        if (publisherId === user?.id) {
          try { pc.restartIce() } catch { /* older browser */ }
        } else if (purpose === 'host' && liveRef.current) {
          emitLiveSignal(liveId, liveRef.current.host.id, { type: 'viewer-hello' } satisfies SignalData)
        } else if (purpose === 'guest') {
          emitLiveSignal(liveId, publisherId, { type: 'hello', guestId: publisherId } satisfies SignalData)
        }
      }
    }
    pc.ontrack = (e) => {
      const stream = e.streams[0] ?? new MediaStream([e.track])
      if (purpose === 'host') {
        remoteHostStreamRef.current = stream
        setHasRemote(true)
      } else {
        guestStreamsRef.current.set(publisherId, stream)
        setGuestStreamVersion((v) => v + 1)
      }
      e.track.onended = () => {
        if (purpose === 'guest') {
          guestStreamsRef.current.delete(publisherId)
          setGuestStreamVersion((v) => v + 1)
        }
      }
    }
    pcsRef.current.set(key, pc)
    return pc
  }, [liveId, user?.id])

  /** Publisher side: offer my local stream to one participant. */
  const publishTo = useCallback(async (toUserId: number) => {
    if (!user || toUserId === user.id || stateRef.current.ended) return
    const key = `pub:${toUserId}`
    const existing = pcsRef.current.get(key)
    if (existing && !['failed', 'closed'].includes(existing.connectionState)) return
    if (existing) closePc(key)
    const stream = localStreamRef.current
    if (!stream) return
    const publishCount = [...pcsRef.current.keys()].filter((k) => k.startsWith('pub:')).length
    if (publishCount >= LIVE_MESH_CAP) {
      toast(`Video is full (${LIVE_MESH_CAP} viewers) — new viewers can still chat`, 'info')
      return
    }
    const purpose = stateRef.current.isHost ? 'host' : 'guest'
    const pc = wirePc(key, new RTCPeerConnection(getRtcConfig()), toUserId, purpose, user.id)
    for (const track of stream.getTracks()) pc.addTrack(track, stream)
    try {
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      emitLiveSignal(liveId, toUserId, {
        type: 'offer', sdp: offer.sdp, purpose, publisherId: user.id,
      } satisfies SignalData)
    } catch {
      closePc(key)
    }
  }, [closePc, liveId, toast, user, wirePc])

  const flushCandidates = useCallback(async (key: string, pc: RTCPeerConnection) => {
    const queued = pendingCandidatesRef.current.get(key) ?? []
    pendingCandidatesRef.current.delete(key)
    for (const c of queued) {
      try { await pc.addIceCandidate(c) } catch { /* stale candidate */ }
    }
  }, [])

  const handleSignal = useCallback(async (fromUserId: number, rawData: unknown) => {
    if (!user || fromUserId === user.id) return
    const data = (rawData ?? {}) as SignalData
    const { isHost: host, isGuest: guest } = stateRef.current

    if (data.type === 'hello') {
      // A participant wants my guest stream.
      if (guest) void publishTo(fromUserId)
      return
    }
    if (data.type === 'viewer-hello') {
      if (host) void publishTo(fromUserId)
      return
    }
    if (data.type === 'guest-ready') {
      // Guest is publishing: I want their stream, and (as host) I fan
      // the hello-request out to every viewer I know about.
      emitLiveSignal(liveId, fromUserId, { type: 'hello', guestId: fromUserId } satisfies SignalData)
      if (host) {
        for (const viewerId of knownViewersRef.current) {
          if (viewerId !== fromUserId) {
            emitLiveSignal(liveId, viewerId, { type: 'guest-hello-request', guestId: fromUserId } satisfies SignalData)
          }
        }
      }
      return
    }
    if (data.type === 'guest-hello-request' && data.guestId && data.guestId !== user.id) {
      emitLiveSignal(liveId, data.guestId, { type: 'hello', guestId: data.guestId } satisfies SignalData)
      return
    }

    const purpose = data.purpose ?? 'host'
    const publisherId = data.publisherId ?? fromUserId

    if (data.type === 'offer' && data.sdp) {
      const key = `${purpose}:${publisherId}`
      let pc = pcsRef.current.get(key)
      if (!pc || pc.connectionState === 'closed') {
        pc = wirePc(key, new RTCPeerConnection(getRtcConfig()), fromUserId, purpose, publisherId)
      }
      try {
        await pc.setRemoteDescription({ type: 'offer', sdp: data.sdp })
        await flushCandidates(key, pc)
        const answer = await pc.createAnswer()
        await pc.setLocalDescription(answer)
        emitLiveSignal(liveId, fromUserId, {
          type: 'answer', sdp: answer.sdp, purpose, publisherId,
        } satisfies SignalData)
      } catch { /* renegotiation race — publisher will retry */ }
      return
    }
    if (data.type === 'answer' && data.sdp) {
      const pc = pcsRef.current.get(`pub:${fromUserId}`)
      if (pc && pc.signalingState === 'have-local-offer') {
        try {
          await pc.setRemoteDescription({ type: 'answer', sdp: data.sdp })
          await flushCandidates(`pub:${fromUserId}`, pc)
        } catch { /* stale answer */ }
      }
      return
    }
    if (data.type === 'candidate' && data.candidate) {
      const key = publisherId === user.id ? `pub:${fromUserId}` : `${purpose}:${publisherId}`
      const pc = pcsRef.current.get(key)
      if (pc && pc.remoteDescription) {
        try { await pc.addIceCandidate(data.candidate) } catch { /* stale */ }
      } else {
        const queued = pendingCandidatesRef.current.get(key) ?? []
        queued.push(data.candidate)
        pendingCandidatesRef.current.set(key, queued)
      }
    }
  }, [flushCandidates, liveId, publishTo, user, wirePc])

  /* ---------------- local media + replay recording ---------------- */

  const acquireMedia = useCallback(async (mode: 'user' | 'environment', audioOnlyMode = false) => {
    try {
      return await navigator.mediaDevices.getUserMedia({
        video: audioOnlyMode ? false : { facingMode: mode, width: { ideal: 720 }, height: { ideal: 1280 } },
        audio: true,
      })
    } catch {
      // Audio-only fallback keeps the live alive when the camera is
      // denied/busy instead of failing the whole room.
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      setAudioOnly(true)
      setCamOn(false)
      toast('Camera unavailable — continuing with audio only', 'info')
      return stream
    }
  }, [toast])

  const startRecording = useCallback(() => {
    const stream = localStreamRef.current
    if (!stream || recorderRef.current || typeof MediaRecorder === 'undefined') return
    const mime = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm']
      .find((m) => { try { return MediaRecorder.isTypeSupported(m) } catch { return false } })
    try {
      // Record a clone so camera flips can swap tracks underneath.
      const recordStream = new MediaStream(stream.getTracks())
      recordStreamRef.current = recordStream
      recordChunksRef.current = []
      const recorder = new MediaRecorder(recordStream, {
        ...(mime ? { mimeType: mime } : {}),
        videoBitsPerSecond: 1_500_000,
        audioBitsPerSecond: 96_000,
      })
      recorder.ondataavailable = (e) => { if (e.data.size > 0) recordChunksRef.current.push(e.data) }
      recorder.start(5000)
      recorderRef.current = recorder
    } catch {
      recorderRef.current = null
    }
  }, [])

  const stopRecording = useCallback(async (): Promise<Blob | null> => {
    const recorder = recorderRef.current
    recorderRef.current = null
    if (!recorder) return null
    const done = new Promise<void>((resolve) => { recorder.onstop = () => resolve() })
    try { recorder.stop() } catch { /* already stopped */ }
    await done
    const chunks = recordChunksRef.current
    recordChunksRef.current = []
    if (chunks.length === 0) return null
    return new Blob(chunks, { type: recorder.mimeType || 'video/webm' })
  }, [])

  /* ---------------- load + join ---------------- */

  const spawnHearts = useCallback((n = 1) => {
    const fresh: Heart[] = Array.from({ length: n }, (_, i) => ({
      id: Date.now() + Math.random() + i,
      x: Math.round(Math.random() * 44 - 22),
      size: 22 + Math.round(Math.random() * 18),
      color: HEART_COLORS[Math.floor(Math.random() * HEART_COLORS.length)],
      delay: i * 90,
    }))
    setHearts((prev) => [...prev.slice(-24), ...fresh])
    window.setTimeout(() => {
      setHearts((prev) => prev.filter((h) => !fresh.some((f) => f.id === h.id)))
    }, 2800)
  }, [])

  const lastGiftRef = useRef<{ key: string; at: number }>({ key: '', at: 0 })
  const addGiftEvent = useCallback((giftRaw: unknown, senderRaw: unknown, coinsRaw?: number) => {
    const gift = (giftRaw ?? {}) as Record<string, any>
    const sender = normalizeLiveUser((senderRaw ?? gift.sender ?? gift.user) as any)
    const coins = typeof coinsRaw === 'number' ? coinsRaw
      : typeof gift.coins === 'number' ? gift.coins : 0
    // The sender adds the banner optimistically; if the server also
    // echoes live:gift back to them, don't double-count coins/gifters.
    const dedupeKey = `${sender.id}:${gift.id ?? gift.name ?? ''}:${coins}`
    const now = Date.now()
    if (lastGiftRef.current.key === dedupeKey && now - lastGiftRef.current.at < 2500) return
    lastGiftRef.current = { key: dedupeKey, at: now }
    const banner: GiftBanner = {
      id: Date.now() + Math.random(),
      emoji: typeof gift.emoji === 'string' ? gift.emoji : '🎁',
      name: typeof gift.name === 'string' ? gift.name : 'Gift',
      sender,
      coins,
    }
    setGiftBanners((prev) => [...prev.slice(-2), banner])
    window.setTimeout(() => setGiftBanners((prev) => prev.filter((b) => b.id !== banner.id)), 4500)
    if (sender.id > 0 && coins > 0) {
      setGifters((prev) => {
        const next = new Map(prev)
        const existing = next.get(sender.id)
        next.set(sender.id, { user: sender, coins: (existing?.coins ?? 0) + coins })
        return next
      })
    }
    if (coins > 0) setGiftCoins((prev) => (prev ?? 0) + coins)
  }, [])

  useEffect(() => {
    if (!Number.isFinite(liveId) || liveId <= 0) { setError('Invalid live room'); setLoading(false); return }
    let alive = true
    ;(async () => {
      try {
        const session = await liveApi.get(liveId)
        if (!alive) return
        setLive(session)
        setViewerCount(session.viewerCount)
        setLikesCount(session.likesCount)
        setPinned(session.pinnedMessage)
        setGuests(session.guests)
        setGuestRequests(session.guestRequests)
        setFollowing(!!session.host.isFollowing)
        setSaveReplay(!!session.saveReplay)
        setSlowmodeSec(session.slowmodeSeconds)
        if (session.guestRequestStatus === 'pending') setGuestRequested(true)
        if (session.recentChat.length) setChat(session.recentChat.slice(-80))
        if (session.giftCoins !== null) setGiftCoins(session.giftCoins)
        if (session.topGifters.length) {
          setGifters(new Map(session.topGifters.map((g) => [g.user.id, g])))
        }
        if (['ended', 'finished', 'closed'].includes(session.status.toLowerCase())) setEnded(true)
        liveApi.chatHistory(liveId).then((rows) => { if (alive) setChat(rows.slice(-80)) }).catch(() => {})
        const host = !!user && session.host.id === user.id
        if (host) {
          let mode: 'user' | 'environment' = 'user'
          try { mode = sessionStorage.getItem(`live-facing-${liveId}`) === 'environment' ? 'environment' : 'user' } catch { /* ignore */ }
          setFacing(mode)
          const stream = await acquireMedia(mode)
          if (!alive) { stream.getTracks().forEach((t) => t.stop()); return }
          localStreamRef.current = stream
          setLocalStream(stream)
          setCamOn(stream.getVideoTracks().length > 0)
          if (session.saveReplay) startRecording()
        }
        // Join after host media is ready so viewer-joined offers carry tracks.
        joinLiveRoom(liveId)
        liveApi.join(liveId).catch(() => {})
        if (host) {
          // Resuming a room: offer to viewers who joined before us
          // (when the detail payload lists them).
          for (const viewer of session.viewers) {
            if (viewer.id > 0 && viewer.id !== user?.id) {
              knownViewersRef.current.add(viewer.id)
              void publishTo(viewer.id)
            }
          }
        }
        if (!host && user && session.myRole === 'guest') {
          // Resuming an accepted guest spot after a reload/reconnect.
          void becomeGuest()
        }
        if (!host && user) {
          // Fallbacks in case viewer-joined was missed / guests predate us.
          window.setTimeout(() => {
            emitLiveSignal(liveId, session.host.id, { type: 'viewer-hello' } satisfies SignalData)
            for (const g of session.guests) {
              if (g.id !== user.id) emitLiveSignal(liveId, g.id, { type: 'hello', guestId: g.id } satisfies SignalData)
            }
          }, 600)
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : 'Could not open this live room')
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => {
      alive = false
      leaveLiveRoom(liveId)
      if (!liveRef.current || liveRef.current.host.id !== user?.id) {
        liveApi.leave(liveId).catch(() => {})
      }
      for (const key of [...pcsRef.current.keys()]) closePc(key)
      localStreamRef.current?.getTracks().forEach((t) => t.stop())
      localStreamRef.current = null
      if (recorderRef.current) { try { recorderRef.current.stop() } catch { /* ignore */ } recorderRef.current = null }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveId])

  /* ---------------- socket events ---------------- */

  useEffect(() => {
    const offs = [
      onSocket('live:viewer-count', (p) => {
        const count = p.count ?? p.viewerCount
        if (typeof count === 'number') setViewerCount(count)
      }),
      onSocket('live:viewer-joined', (p) => {
        if (p.userId) knownViewersRef.current.add(p.userId)
        if (stateRef.current.isHost && p.userId) void publishTo(p.userId)
      }),
      onSocket('live:viewer-left', (p) => {
        if (!p.userId) return
        knownViewersRef.current.delete(p.userId)
        closePc(`pub:${p.userId}`)
        closePc(`guest:${p.userId}`)
        if (guestStreamsRef.current.delete(p.userId)) setGuestStreamVersion((v) => v + 1)
        setGuests((prev) => prev.filter((g) => g.id !== p.userId))
      }),
      onSocket('live:signal', (p) => { void handleSignal(p.fromUserId, p.data) }),
      onSocket('live:chat', (p) => {
        const msg = normalizeChatMessage((p.message ?? p) as any)
        if (!msg.body) return
        setChat((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev.slice(-79), msg]))
      }),
      onSocket('live:like', (p) => {
        const count = p.count ?? p.likesCount
        if (typeof count === 'number') setLikesCount(count)
        else setLikesCount((n) => n + 1)
        if (p.userId !== user?.id) spawnHearts(2)
      }),
      onSocket('live:gift', (p) => {
        const g = (p.gift ?? {}) as Record<string, unknown>
        addGiftEvent(
          { ...g, name: g.name ?? g.gift_name ?? (p as any).gift_name, emoji: g.emoji ?? g.gift_emoji ?? (p as any).gift_emoji },
          p.sender, p.coins,
        )
      }),
      onSocket('live:ended', () => {
        if (!stateRef.current.isHost) setEnded(true)
      }),
      onSocket('live:kicked', () => setKicked(true)),
      onSocket('live:full', () => setFull(true)),
      onSocket('live:guest-request', (p) => {
        const requester = normalizeLiveUser(p.user as any)
        if (requester.id > 0) {
          setGuestRequests((prev) => (prev.some((r) => r.id === requester.id) ? prev : [...prev, requester]))
          if (stateRef.current.isHost) toast(`${requester.displayName} wants to join as a guest`, 'info')
        }
      }),
      onSocket('live:guest-accepted', (p) => {
        const guestUser = normalizeLiveUser((p.user ?? { id: p.userId }) as any)
        const guestId = guestUser.id || p.userId || 0
        if (!guestId) return
        if (guestUser.username || guestUser.displayName !== 'Creator') {
          setGuests((prev) => (prev.some((g) => g.id === guestId) ? prev : [...prev, guestUser]))
        }
        setGuestRequests((prev) => prev.filter((r) => r.id !== guestId))
        if (guestId === user?.id) {
          void becomeGuest()
        } else {
          // Ask the new guest to publish to me.
          window.setTimeout(() => {
            emitLiveSignal(liveId, guestId, { type: 'hello', guestId } satisfies SignalData)
          }, 800)
        }
      }),
      onSocket('live:guest-ended', (p) => {
        const guestId = p.userId
        if (!guestId) return
        closePc(`guest:${guestId}`)
        if (guestStreamsRef.current.delete(guestId)) setGuestStreamVersion((v) => v + 1)
        setGuests((prev) => prev.filter((g) => g.id !== guestId))
        if (guestId === user?.id && stateRef.current.isGuest) {
          setIsGuest(false)
          setGuestRequested(false)
          localStreamRef.current?.getTracks().forEach((t) => t.stop())
          localStreamRef.current = null
          setLocalStream(null)
          toast('The host ended your guest spot', 'info')
        }
      }),
      onSocket('live:pinned', (p) => {
        if (typeof p.pinnedMessage === 'string' && p.pinnedMessage.trim()) {
          const session = liveRef.current
          setPinned({
            id: 'pinned', body: p.pinnedMessage, createdAt: null, pinned: true,
            user: session?.host ?? { id: 0, username: '', displayName: 'Host', avatarUrl: null, verified: false },
          })
          return
        }
        const msg = p.message ? normalizeChatMessage(p.message as any) : null
        setPinned(msg && msg.body ? msg : null)
      }),
      onSocket('live:slow-mode', (p) => {
        const sec = p.slowModeSec ?? p.slowmodeSeconds
        if (typeof sec === 'number') setSlowmodeSec(sec)
      }),
      onSocket('live:guest-rejected', () => {
        setGuestRequested(false)
        toast('The host declined your guest request', 'info')
      }),
      onSocket('live:moderation', (p) => {
        if (p.userId === user?.id && p.type === 'mute') toast('The host muted you in chat', 'info')
        if (p.userId === user?.id && p.type === 'unmute') toast('You can chat again', 'success')
      }),
      onSocket('live:joined', (p) => {
        if (typeof p.viewerCount === 'number') setViewerCount(p.viewerCount)
        if (p.role === 'guest' && !stateRef.current.isHost && !stateRef.current.isGuest) void becomeGuest()
      }),
      onSocket('disconnect', () => setReconnecting(true)),
      onSocket('connect', () => {
        setReconnecting(false)
        // Room rejoin is automatic (socket.ts); re-hello the host and
        // known guests so any dead PCs get rebuilt.
        const session = liveRef.current
        if (session && user && session.host.id !== user.id && !stateRef.current.ended) {
          window.setTimeout(() => {
            emitLiveSignal(liveId, session.host.id, { type: 'viewer-hello' } satisfies SignalData)
            for (const g of guestsRef.current) {
              if (g.id !== user.id) emitLiveSignal(liveId, g.id, { type: 'hello', guestId: g.id } satisfies SignalData)
            }
          }, 500)
        }
        if (stateRef.current.isGuest && session) {
          emitLiveSignal(liveId, session.host.id, { type: 'guest-ready' } satisfies SignalData)
        }
      }),
    ]
    return () => offs.forEach((off) => off())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveId, user?.id])

  // Chat autoscroll (only when already near the bottom).
  useEffect(() => {
    const el = chatScrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [chat.length])

  // Host analytics refresh (real server numbers only).
  const refreshAnalytics = useCallback(async () => {
    try {
      const data = await liveApi.analytics(liveId)
      setAnalytics(data)
      if (data.giftCoins !== null) setGiftCoins((prev) => Math.max(prev ?? 0, data.giftCoins ?? 0))
      if (data.topGifters.length) {
        setGifters((prev) => {
          const next = new Map(prev)
          for (const g of data.topGifters) {
            const existing = next.get(g.user.id)
            next.set(g.user.id, { user: g.user, coins: Math.max(existing?.coins ?? 0, g.coins) })
          }
          return next
        })
      }
      return data
    } catch {
      return null
    }
  }, [liveId])

  useEffect(() => {
    if (!isHost) return
    void refreshAnalytics()
    const t = window.setInterval(() => void refreshAnalytics(), 30_000)
    return () => window.clearInterval(t)
  }, [isHost, refreshAnalytics])

  useEffect(() => {
    if (!isHost || ended) return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault() }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [isHost, ended])

  /* ---------------- actions ---------------- */

  async function becomeGuest() {
    if (stateRef.current.isGuest || stateRef.current.isHost) return
    try {
      const stream = await acquireMedia(facing)
      localStreamRef.current = stream
      setLocalStream(stream)
      setCamOn(stream.getVideoTracks().length > 0)
      setMicOn(true)
      setIsGuest(true)
      stateRef.current.isGuest = true
      toast('You are live as a guest', 'success')
      const session = liveRef.current
      if (session) {
        emitLiveSignal(liveId, session.host.id, { type: 'guest-ready' } satisfies SignalData)
      }
    } catch {
      toast('Could not access camera/microphone to join as guest', 'error')
    }
  }

  const sendChat = async () => {
    const body = chatInput.trim()
    if (!body || chatCooldown > 0) return
    setChatInput('')
    const slow = slowmodeSec
    if (slow > 0 && !isHost) {
      setChatCooldown(slow)
      const t = window.setInterval(() => {
        setChatCooldown((n) => {
          if (n <= 1) { window.clearInterval(t); return 0 }
          return n - 1
        })
      }, 1000)
    }
    try {
      const msg = await liveApi.sendChat(liveId, body)
      if (msg) setChat((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev.slice(-79), msg]))
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not send message', 'error')
      setChatInput(body)
    }
  }

  const tapLike = useCallback(() => {
    spawnHearts(1)
    setLikesCount((n) => n + 1)
    likeBatchRef.current += 1
    window.clearTimeout(likeTimerRef.current)
    likeTimerRef.current = window.setTimeout(() => {
      const count = likeBatchRef.current
      likeBatchRef.current = 0
      if (isSocketConnected()) emitLiveLike(liveId, count)
      else liveApi.like(liveId, count).catch(() => {})
    }, 700)
  }, [liveId, spawnHearts])

  const toggleFollow = async () => {
    if (!live || isHost) return
    const next = !following
    setFollowing(next)
    try {
      if (next) await api.follow(live.host.id)
      else await api.unfollow(live.host.id)
    } catch (e) {
      setFollowing(!next)
      toast(e instanceof Error ? e.message : 'Could not update follow', 'error')
    }
  }

  const share = async () => {
    const url = `${window.location.origin}/live/${liveId}`
    try {
      if (navigator.share) await navigator.share({ title: live?.title ?? 'Live', url })
      else {
        await navigator.clipboard.writeText(url)
        toast('Live link copied', 'success')
      }
    } catch { /* user dismissed share sheet */ }
  }

  const requestGuest = async () => {
    try {
      await liveApi.guestRequest(liveId)
      setGuestRequested(true)
      toast('Guest request sent to the host', 'success')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not request to join', 'error')
    }
  }

  const guestAction = async (action: 'accept' | 'reject' | 'end', guestUser: LiveHost) => {
    try {
      if (action === 'accept') {
        await liveApi.guestAccept(liveId, guestUser.id)
        setGuests((prev) => (prev.some((g) => g.id === guestUser.id) ? prev : [...prev, guestUser]))
        setGuestRequests((prev) => prev.filter((r) => r.id !== guestUser.id))
        toast(`${guestUser.displayName} is joining as a guest`, 'success')
      } else if (action === 'reject') {
        await liveApi.guestReject(liveId, guestUser.id)
        setGuestRequests((prev) => prev.filter((r) => r.id !== guestUser.id))
      } else {
        await liveApi.guestEnd(liveId, guestUser.id)
        setGuests((prev) => prev.filter((g) => g.id !== guestUser.id))
        closePc(`guest:${guestUser.id}`)
        if (guestStreamsRef.current.delete(guestUser.id)) setGuestStreamVersion((v) => v + 1)
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Guest action failed', 'error')
    }
  }

  const moderate = async (action: 'mute' | 'unmute' | 'block' | 'kick' | 'pin' | 'slowmode', seconds?: number) => {
    try {
      await liveApi.moderate(liveId, {
        action,
        userId: modTarget?.user.id,
        messageId: action === 'pin' ? modTarget?.message?.id : undefined,
        message: action === 'pin' ? modTarget?.message?.body : undefined,
        seconds,
      })
      if (action === 'pin' && modTarget?.message) setPinned(modTarget.message)
      toast(
        action === 'slowmode' ? (seconds ? `Slow mode on (${seconds}s)` : 'Slow mode off')
          : action === 'pin' ? 'Comment pinned'
            : `${modTarget?.user.displayName ?? 'Viewer'} ${action === 'kick' ? 'removed' : `${action}d`}`,
        'success',
      )
      setModTarget(null)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Moderation failed', 'error')
    }
  }

  const toggleMic = () => {
    const track = localStreamRef.current?.getAudioTracks()[0]
    if (track) { track.enabled = !track.enabled; setMicOn(track.enabled) }
  }

  const toggleCam = () => {
    const track = localStreamRef.current?.getVideoTracks()[0]
    if (track) {
      track.enabled = !track.enabled
      setCamOn(track.enabled)
      setAudioOnly(!track.enabled)
    }
  }

  const toggleAudioOnly = () => {
    if (isHost || isGuest) {
      const track = localStreamRef.current?.getVideoTracks()[0]
      if (track) {
        track.enabled = audioOnly
        setCamOn(audioOnly)
      }
      setAudioOnly(!audioOnly)
    } else {
      // Viewer: stop rendering/decoding host video, keep audio.
      const next = !audioOnly
      setAudioOnly(next)
      remoteHostStreamRef.current?.getVideoTracks().forEach((t) => { t.enabled = !next })
    }
  }

  const flipCamera = async () => {
    const next = facing === 'user' ? 'environment' : 'user'
    try {
      const fresh = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: next, width: { ideal: 720 }, height: { ideal: 1280 } },
        audio: false,
      })
      const newTrack = fresh.getVideoTracks()[0]
      const stream = localStreamRef.current
      if (!newTrack || !stream) return
      const oldTrack = stream.getVideoTracks()[0]
      if (oldTrack) { stream.removeTrack(oldTrack); oldTrack.stop() }
      stream.addTrack(newTrack)
      newTrack.enabled = camOn
      // Swap the track on every publishing PC + the replay recorder.
      for (const [key, pc] of pcsRef.current) {
        if (!key.startsWith('pub:')) continue
        const sender = pc.getSenders().find((s) => s.track?.kind === 'video')
        if (sender) await sender.replaceTrack(newTrack).catch(() => {})
      }
      const recordStream = recordStreamRef.current
      if (recordStream) {
        recordStream.getVideoTracks().forEach((t) => recordStream.removeTrack(t))
        recordStream.addTrack(newTrack)
      }
      setFacing(next)
      setLocalStream(new MediaStream(stream.getTracks()))
    } catch {
      toast('Could not flip camera', 'error')
    }
  }

  const toggleSaveReplay = () => {
    const next = !saveReplay
    setSaveReplay(next)
    if (next) { startRecording(); toast('Replay recording on', 'info') }
    else {
      void stopRecording()
      toast('Replay recording off — recording discarded', 'info')
    }
  }

  const endLive = async () => {
    if (!live || ending) return
    setEnding(true)
    setEndConfirm(false)
    try {
      const blob = saveReplay ? await stopRecording() : null
      await liveApi.end(liveId)
      setEnded(true)
      stateRef.current.ended = true
      for (const key of [...pcsRef.current.keys()]) closePc(key)
      localStreamRef.current?.getTracks().forEach((t) => t.stop())
      const data = await refreshAnalytics()
      setSummary(data)
      if (blob && blob.size > 0) {
        if (blob.size > 200 * 1024 * 1024) {
          setReplayNote('Replay was too large to upload (over 200 MB).')
        } else {
          setReplayNote('Uploading replay as a reel…')
          try {
            const ext = blob.type.includes('mp4') ? 'mp4' : 'webm'
            const fd = new FormData()
            fd.append('media', new File([blob], `live-replay-${liveId}.${ext}`, { type: blob.type }))
            fd.append('caption', `Live replay: ${live.title}`)
            fd.append('visibility', 'public')
            await api.createPost(fd, undefined)
            setReplayNote('Replay posted as a reel on your profile.')
          } catch {
            setReplayNote('Replay upload failed — the live has still ended.')
          }
        }
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not end the live', 'error')
    } finally {
      setEnding(false)
    }
  }

  const topGifters = useMemo(
    () => [...gifters.values()].sort((a, b) => b.coins - a.coins).slice(0, 3),
    [gifters],
  )
  const guestStream = useMemo(() => {
    void guestStreamVersion
    const first = [...guestStreamsRef.current.entries()][0]
    return first ? { userId: first[0], stream: first[1] } : null
  }, [guestStreamVersion])

  /* ---------------- render ---------------- */

  if (loading) {
    return (
      <div className="mx-auto flex h-[calc(100dvh-57px-64px)] max-w-[520px] items-center justify-center bg-zinc-950 lg:h-[calc(100dvh-57px)]">
        <Spinner label="Joining live…" />
      </div>
    )
  }
  if (error || !live) {
    return (
      <div className="mx-auto max-w-md px-4 py-10">
        <ErrorState message={error || 'This live room could not be found'} onRetry={() => window.location.reload()} />
        <Link to="/live" className="btn-primary mt-4 w-full !py-2.5">Browse live rooms</Link>
      </div>
    )
  }

  if (kicked || full) {
    return (
      <div className="mx-auto flex max-w-md flex-col items-center px-4 py-16 text-center animate-fade-in">
        <span className="flex h-16 w-16 items-center justify-center rounded-full bg-rose-50 text-rose-500 dark:bg-rose-500/10">
          <IconBan size={30} />
        </span>
        <h1 className="mt-4 text-xl font-extrabold tracking-tight">{kicked ? 'You were removed from this live' : 'This live is full'}</h1>
        <p className="mt-1.5 text-sm muted">
          {kicked ? 'The host removed you from the room.' : `Video is limited to ${LIVE_MESH_CAP} viewers right now. Try again in a moment.`}
        </p>
        <Link to="/live" className="btn-primary mt-5 px-6 !py-2.5">Browse live rooms</Link>
      </div>
    )
  }

  if (ended) {
    const stats = summary ?? analytics
    return (
      <div className="mx-auto max-w-md px-4 py-10 animate-fade-in">
        <div className="card overflow-hidden text-center">
          <div className="bg-gradient-to-br from-zinc-900 via-zinc-800 to-rose-900 px-6 py-8 text-white">
            <Avatar user={liveHostAsUser(live.host)} size={72} className="mx-auto ring-4 ring-white/20" />
            <h1 className="mt-3 text-xl font-extrabold tracking-tight">Live ended</h1>
            <p className="mt-0.5 truncate text-sm text-white/75">{live.title}</p>
            <p className="mt-1 text-xs font-semibold uppercase tracking-wider text-white/55">
              {live.host.displayName}{elapsed ? ` · ${elapsed}` : ''}
            </p>
          </div>
          <div className="grid grid-cols-3 divide-x divide-line/70 py-4 dark:divide-zinc-800">
            <div>
              <p className="text-lg font-extrabold tabular-nums">{fmtCount(stats?.totalViewers ?? stats?.peakViewers ?? viewerCount)}</p>
              <p className="text-[11px] font-semibold uppercase tracking-wide muted">{stats?.totalViewers != null ? 'Viewers' : 'Peak viewers'}</p>
            </div>
            <div>
              <p className="text-lg font-extrabold tabular-nums">{fmtCount(stats?.likesCount ?? likesCount)}</p>
              <p className="text-[11px] font-semibold uppercase tracking-wide muted">Likes</p>
            </div>
            <div>
              <p className="flex items-center justify-center gap-1 text-lg font-extrabold tabular-nums text-amber-500">
                <IconCoin size={17} /> {fmtCount(stats?.giftCoins ?? giftCoins ?? 0)}
              </p>
              <p className="text-[11px] font-semibold uppercase tracking-wide muted">Gift coins</p>
            </div>
          </div>
          {topGifters.length > 0 && (
            <div className="border-t border-line/70 px-5 py-4 text-left dark:border-zinc-800">
              <h2 className="flex items-center gap-1.5 text-sm font-extrabold"><IconTrophy size={16} className="text-amber-500" /> Top gifters</h2>
              <ul className="mt-2.5 space-y-2">
                {topGifters.map((g, i) => (
                  <li key={g.user.id} className="flex items-center gap-2.5 text-sm">
                    <span className="w-4 text-center font-extrabold text-ink-3">{i + 1}</span>
                    <Avatar user={liveHostAsUser(g.user)} size={30} />
                    <span className="min-w-0 flex-1 truncate font-semibold">{g.user.displayName}</span>
                    <span className="flex items-center gap-1 font-bold tabular-nums text-amber-600 dark:text-amber-400">
                      <IconCoin size={14} /> {g.coins.toLocaleString()}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {replayNote && <p className="px-5 pb-2 text-sm font-medium muted">{replayNote}</p>}
          <div className="flex gap-2.5 p-5 pt-3">
            {!isHost && (
              <button type="button" onClick={() => void toggleFollow()} className={following ? 'btn-secondary flex-1 !py-2.5' : 'btn-primary flex-1 !py-2.5'}>
                {following ? 'Following' : `Follow ${live.host.displayName}`}
              </button>
            )}
            <Link to="/live" className="btn-danger flex-1 !py-2.5"><IconLive size={17} /> More live</Link>
          </div>
        </div>
      </div>
    )
  }

  const cover = mediaUrl(live.coverUrl)
  const hostStream = isHost ? localStream : remoteHostStreamRef.current
  const guestTileStream = isGuest ? localStream : guestStream?.stream ?? null
  const mainStream = swapGuest && guestTileStream ? guestTileStream : hostStream
  const pipStream = guestTileStream ? (swapGuest ? hostStream : guestTileStream) : null
  const mainIsLocal = mainStream !== null && mainStream === localStream
  const pipIsLocal = pipStream !== null && pipStream === localStream
  const showWaiting = !isHost && !isGuest && !hasRemote
  const stageAudioOnly = audioOnly || (mainIsLocal && !camOn)

  const railBtn = 'group flex flex-col items-center gap-1 text-white'
  const railIcon = 'flex h-11 w-11 items-center justify-center rounded-full bg-black/40 shadow-lg backdrop-blur-md transition-all group-hover:bg-black/60 group-active:scale-90'

  return (
    <div className="relative mx-auto h-[calc(100dvh-57px-64px)] max-w-[520px] overflow-hidden bg-zinc-950 lg:h-[calc(100dvh-57px)] lg:rounded-b-[1.75rem]">
      {/* Stage */}
      <div className="absolute inset-0" onDoubleClick={tapLike} role="presentation">
        {mainStream && !stageAudioOnly ? (
          <StreamVideo stream={mainStream} muted={mainIsLocal ? true : !soundOn}
            mirror={mainIsLocal && facing === 'user'}
            filter={mainIsLocal ? filterCss : undefined} />
        ) : (
          <div className="relative flex h-full w-full items-center justify-center bg-gradient-to-br from-brand-800 via-zinc-900 to-rose-950">
            {cover && <img src={cover} alt="" className="absolute inset-0 h-full w-full object-cover opacity-50" />}
            {/* Keep audio flowing in audio-only / waiting states. */}
            {mainStream && (
              <StreamVideo stream={mainStream} muted={mainIsLocal ? true : !soundOn} className="hidden" />
            )}
            <div className="relative flex flex-col items-center px-8 text-center text-white">
              <span className="animate-live-ring rounded-full">
                <Avatar user={liveHostAsUser(live.host)} size={96} className="ring-4 ring-white/25" />
              </span>
              <p className="mt-4 text-lg font-extrabold tracking-tight">{live.host.displayName}</p>
              <p className="mt-1 flex items-center gap-1.5 text-sm text-white/80">
                {stageAudioOnly
                  ? <><IconVolume size={16} /> Audio only</>
                  : showWaiting
                    ? reconnecting ? 'Reconnecting…' : 'Connecting to the live…'
                    : 'Camera is off'}
              </p>
              {showWaiting && !reconnecting && <Spinner label="" />}
            </div>
          </div>
        )}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-black/45" aria-hidden />
      </div>

      {/* Guest picture-in-picture */}
      {pipStream && (
        <button type="button" onClick={() => setSwapGuest((v) => !v)} aria-label="Swap guest and host video"
          className="absolute right-3 top-[76px] z-20 h-36 w-24 overflow-hidden rounded-2xl shadow-pop ring-2 ring-white/70 transition-transform active:scale-95">
          <StreamVideo stream={pipStream} muted={pipIsLocal ? true : !soundOn}
            mirror={pipIsLocal && facing === 'user'} />
          <span className="absolute bottom-1 left-1 rounded bg-black/55 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-white">
            {pipIsLocal ? 'You' : swapGuest ? 'Host' : 'Guest'}
          </span>
        </button>
      )}

      {/* Header */}
      <header className="absolute inset-x-0 top-0 z-30 flex items-start gap-2 p-3">
        <div className="flex min-w-0 items-center gap-2 rounded-full bg-black/40 py-1 pl-1 pr-2 backdrop-blur-md">
          <Link to={`/profile/${live.host.username}`} aria-label={`${live.host.displayName} profile`}>
            <Avatar user={liveHostAsUser(live.host)} size={34} className="ring-2 ring-rose-500" />
          </Link>
          <span className="min-w-0 leading-tight text-white">
            <span className="flex items-center gap-1 text-[13px] font-extrabold">
              <span className="max-w-[110px] truncate">{live.host.displayName}</span>
              {live.host.verified && <VerifiedBadge size={13} />}
            </span>
            <span className="block max-w-[130px] truncate text-[11px] text-white/75">{live.title}</span>
          </span>
          {!isHost && (
            <button type="button" onClick={() => void toggleFollow()}
              className={`ml-1 shrink-0 rounded-full px-3 py-1.5 text-xs font-extrabold transition-all active:scale-95 ${
                following ? 'bg-white/20 text-white' : 'bg-rose-500 text-white hover:bg-rose-600'}`}>
              {following ? 'Following' : 'Follow'}
            </button>
          )}
        </div>
        <div className="ml-auto flex shrink-0 flex-col items-end gap-1.5">
          <div className="flex items-center gap-1.5">
            <LiveBadge />
            <ViewerPill count={viewerCount} />
            <button type="button" onClick={() => navigate('/live')} aria-label="Leave live"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur-md transition-all hover:bg-black/60 active:scale-90">
              <IconX size={17} />
            </button>
          </div>
          {elapsed && <span className="rounded-full bg-black/40 px-2 py-0.5 text-[11px] font-bold tabular-nums text-white/90 backdrop-blur-md">{elapsed}</span>}
          {isHost && (
            <span className="flex items-center gap-1 rounded-full bg-amber-500/90 px-2.5 py-1 text-[12px] font-extrabold tabular-nums text-white shadow-sm" title="Gift coins earned">
              <IconCoin size={14} /> {(giftCoins ?? 0).toLocaleString()}
            </span>
          )}
        </div>
      </header>

      {reconnecting && (
        <div className="absolute left-1/2 top-[76px] z-30 -translate-x-1/2 rounded-full bg-black/60 px-3.5 py-1.5 text-xs font-bold text-white backdrop-blur-md animate-fade-in" role="status">
          Reconnecting…
        </div>
      )}

      {/* Gift banners */}
      <div className="pointer-events-none absolute left-3 top-[132px] z-30 space-y-2">
        {giftBanners.map((b) => (
          <div key={b.id} className="flex animate-gift-banner items-center gap-2.5 rounded-full bg-gradient-to-r from-amber-500/95 to-rose-500/95 py-1.5 pl-1.5 pr-4 text-white shadow-pop">
            <Avatar user={liveHostAsUser(b.sender)} size={32} className="ring-2 ring-white/60" />
            <span className="leading-tight">
              <span className="block max-w-[150px] truncate text-[13px] font-extrabold">{b.sender.displayName}</span>
              <span className="block text-[11px] font-semibold text-white/85">sent {b.name}{b.coins ? ` · ${b.coins} coins` : ''}</span>
            </span>
            <span className="animate-reaction-pop text-3xl leading-none" aria-hidden>{b.emoji}</span>
          </div>
        ))}
      </div>

      {/* Top gifters */}
      {topGifters.length > 0 && (
        <div className="absolute right-3 top-[228px] z-20 rounded-2xl bg-black/40 px-2.5 py-2 backdrop-blur-md">
          <p className="flex items-center gap-1 text-[10px] font-extrabold uppercase tracking-wider text-amber-300">
            <IconTrophy size={11} /> Top gifters
          </p>
          <ul className="mt-1.5 space-y-1">
            {topGifters.map((g, i) => (
              <li key={g.user.id} className="flex items-center gap-1.5 text-white">
                <span className={`w-3 text-center text-[11px] font-extrabold ${i === 0 ? 'text-amber-300' : 'text-white/60'}`}>{i + 1}</span>
                <Avatar user={liveHostAsUser(g.user)} size={18} />
                <span className="max-w-[72px] truncate text-[11px] font-bold">{g.user.displayName}</span>
                <span className="ml-auto flex items-center gap-0.5 text-[11px] font-extrabold tabular-nums text-amber-300">
                  <IconCoin size={11} /> {fmtCount(g.coins)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Floating hearts */}
      <div className="pointer-events-none absolute bottom-40 right-4 z-20" aria-hidden>
        {hearts.map((h) => (
          <span key={h.id} className="absolute bottom-0 animate-heart-float"
            style={{ right: h.x, animationDelay: `${h.delay}ms`, color: h.color }}>
            <IconHeartFilled size={h.size} className="drop-shadow-[0_2px_8px_rgb(0_0_0/0.45)]" />
          </span>
        ))}
      </div>

      {/* Right rail */}
      <div className="absolute bottom-[168px] right-3 z-30 flex flex-col items-center gap-4">
        <button type="button" onClick={tapLike} className={railBtn} aria-label="Like this live">
          <span className={railIcon}><IconHeartFilled size={22} className="text-rose-500" /></span>
          <span className="text-xs font-bold tabular-nums [text-shadow:0_1px_6px_rgb(0_0_0/0.6)]">{fmtCount(likesCount)}</span>
        </button>
        {!isHost && !isGuest && (
          <button type="button" onClick={() => void requestGuest()} disabled={guestRequested} className={railBtn}
            aria-label={guestRequested ? 'Guest request sent' : 'Request to join as guest'}>
            <span className={`${railIcon} ${guestRequested ? 'opacity-60' : ''}`}><IconUserPlus size={21} /></span>
            <span className="text-xs font-bold [text-shadow:0_1px_6px_rgb(0_0_0/0.6)]">{guestRequested ? 'Requested' : 'Join'}</span>
          </button>
        )}
        <button type="button" onClick={() => void share()} className={railBtn} aria-label="Share this live">
          <span className={railIcon}><IconShare size={21} /></span>
          <span className="text-xs font-bold [text-shadow:0_1px_6px_rgb(0_0_0/0.6)]">Share</span>
        </button>
        <button type="button" onClick={() => setSoundOn((v) => !v)} className={railBtn}
          aria-label={soundOn ? 'Mute live sound' : 'Unmute live sound'}>
          <span className={railIcon}>{soundOn ? <IconVolume size={21} /> : <IconVolumeOff size={21} />}</span>
          <span className="text-xs font-bold [text-shadow:0_1px_6px_rgb(0_0_0/0.6)]">{soundOn ? 'Sound' : 'Muted'}</span>
        </button>
        {!isHost && (
          <button type="button" onClick={() => setReportOpen(true)} className={railBtn} aria-label="Report this live">
            <span className={railIcon}><IconFlag size={20} /></span>
            <span className="text-xs font-bold [text-shadow:0_1px_6px_rgb(0_0_0/0.6)]">Report</span>
          </button>
        )}
      </div>

      {/* Chat + controls */}
      <div className="absolute inset-x-0 bottom-0 z-30 px-3 pb-3">
        {pinned && (
          <div className="mb-2 flex max-w-[78%] items-start gap-2 rounded-2xl bg-black/50 px-3 py-2 text-white backdrop-blur-md animate-fade-in">
            <IconPin size={14} className="mt-0.5 shrink-0 text-amber-300" />
            <p className="min-w-0 text-[13px] leading-snug">
              <strong className="font-extrabold">{pinned.user.displayName}</strong>{' '}
              <span className="break-words text-white/90">{pinned.body}</span>
            </p>
            {isHost && (
              <button type="button" aria-label="Unpin comment" className="shrink-0 text-white/70 hover:text-white"
                onClick={() => { setPinned(null); liveApi.moderate(liveId, { action: 'unpin' }).catch(() => {}) }}>
                <IconX size={14} />
              </button>
            )}
          </div>
        )}

        <div ref={chatScrollRef}
          className="no-scrollbar max-h-[30dvh] w-[76%] space-y-1.5 overflow-y-auto pb-1 [mask-image:linear-gradient(to_bottom,transparent,black_18%)]"
          aria-live="polite" aria-label="Live chat">
          {chat.length === 0 && (
            <p className="rounded-2xl bg-black/35 px-3 py-2 text-[13px] font-medium text-white/85 backdrop-blur-sm">
              Welcome to the live — say hello 👋
            </p>
          )}
          {chat.map((msg) => (
            <div key={msg.id}
              className="flex animate-chat-in items-start gap-2 rounded-2xl bg-black/35 px-2.5 py-1.5 text-white backdrop-blur-sm"
              onContextMenu={(e) => { if (isHost && msg.user.id !== user?.id) { e.preventDefault(); setModTarget({ user: msg.user, message: msg }) } }}
              onTouchStart={() => {
                if (!isHost || msg.user.id === user?.id) return
                window.clearTimeout(longPressRef.current)
                longPressRef.current = window.setTimeout(() => setModTarget({ user: msg.user, message: msg }), 550)
              }}
              onTouchEnd={() => window.clearTimeout(longPressRef.current)}
              onTouchMove={() => window.clearTimeout(longPressRef.current)}>
              <button type="button" className="shrink-0"
                aria-label={isHost ? `Moderate ${msg.user.displayName}` : msg.user.displayName}
                onClick={() => { if (isHost && msg.user.id !== user?.id) setModTarget({ user: msg.user, message: msg }) }}>
                <Avatar user={liveHostAsUser(msg.user)} size={24} />
              </button>
              <p className="min-w-0 text-[13px] leading-snug">
                <strong className="font-extrabold">{msg.user.displayName}</strong>
                {msg.user.verified && <VerifiedBadge size={12} />}{' '}
                <span className="break-words text-white/92">{msg.body}</span>
              </p>
            </div>
          ))}
        </div>

        {isHost && guestRequests.length > 0 && (
          <button type="button" onClick={() => setPanel('guests')}
            className="mt-2 flex items-center gap-2 rounded-full bg-rose-500 px-3.5 py-2 text-[13px] font-extrabold text-white shadow-lg animate-pop-in active:scale-95">
            <IconUserPlus size={16} /> {guestRequests.length} guest {guestRequests.length === 1 ? 'request' : 'requests'}
          </button>
        )}

        {/* Host control bar */}
        {isHost && (
          <div className="mt-2.5 flex items-center gap-2 overflow-x-auto no-scrollbar">
            <HostControl label={micOn ? 'Mute' : 'Unmute'} onClick={toggleMic} danger={!micOn}>
              {micOn ? <IconMic size={19} /> : <IconMicOff size={19} />}
            </HostControl>
            <HostControl label={camOn ? 'Camera off' : 'Camera on'} onClick={toggleCam} danger={!camOn}>
              {camOn ? <IconVideo size={19} /> : <IconVideoOff size={19} />}
            </HostControl>
            <HostControl label="Flip camera" onClick={() => void flipCamera()}><IconFlipCamera size={19} /></HostControl>
            <HostControl label="Guests" onClick={() => setPanel('guests')} badge={guestRequests.length}>
              <IconUsers size={19} />
            </HostControl>
            <HostControl label="Moderation" onClick={() => setPanel('mod')}><IconShield size={19} /></HostControl>
            <HostControl label="Analytics" onClick={() => { setPanel('analytics'); void refreshAnalytics() }}>
              <IconChart size={19} />
            </HostControl>
            <button type="button" onClick={() => setBoostOpen(true)}
              className="flex shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-b from-brand-500 to-accent-600 px-3.5 py-2.5 text-[13px] font-extrabold text-white shadow-lg transition-all active:scale-95">
              <IconMegaphone size={16} /> Boost
            </button>
            <button type="button" onClick={() => setEndConfirm(true)}
              className="ml-auto shrink-0 rounded-full bg-rose-600 px-4 py-2.5 text-[13px] font-extrabold text-white shadow-lg transition-all hover:bg-rose-700 active:scale-95">
              End live
            </button>
          </div>
        )}

        {/* Input row */}
        <div className="mt-2.5 flex items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center rounded-full bg-black/45 ring-1 ring-white/15 backdrop-blur-md focus-within:ring-white/40">
            <input value={chatInput} onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void sendChat() }}
              placeholder={chatCooldown > 0 ? `Slow mode — wait ${chatCooldown}s` : 'Add a comment…'}
              aria-label="Live chat message" maxLength={300}
              className="min-w-0 flex-1 bg-transparent px-4 py-2.5 text-sm font-medium text-white outline-none placeholder:text-white/60" />
            <button type="button" onClick={() => void sendChat()} disabled={!chatInput.trim() || chatCooldown > 0}
              aria-label="Send message"
              className="mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white transition-all hover:bg-white/15 active:scale-90 disabled:opacity-40">
              <IconSend size={17} />
            </button>
          </div>
          {!isHost && (
            <GiftButton creatorId={live.host.id} liveId={liveId} creatorName={live.host.displayName} variant="live"
              onSent={(gift: GiftItem) => { if (user) addGiftEvent(gift, { id: user.id, username: user.username, displayName: user.display_name || user.username, avatarUrl: user.avatar_url, verified: !!user.is_verified }, gift.coins) }} />
          )}
          <button type="button" onClick={tapLike} aria-label="Send a heart"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-black/45 text-rose-500 backdrop-blur-md transition-all hover:bg-black/60 active:scale-90">
            <IconHeartFilled size={20} />
          </button>
        </div>

        {/* Audio-only + replay toggles */}
        <div className="mt-2 flex items-center gap-2 text-[11px] font-bold text-white/85">
          <button type="button" onClick={toggleAudioOnly} aria-pressed={audioOnly}
            className={`rounded-full px-2.5 py-1 backdrop-blur-md transition-all active:scale-95 ${audioOnly ? 'bg-white text-zinc-900' : 'bg-black/40 hover:bg-black/55'}`}>
            Audio only {audioOnly ? 'on' : 'off'}
          </button>
          {isHost && (
            <button type="button" onClick={toggleSaveReplay} aria-pressed={saveReplay}
              className={`rounded-full px-2.5 py-1 backdrop-blur-md transition-all active:scale-95 ${saveReplay ? 'bg-white text-zinc-900' : 'bg-black/40 hover:bg-black/55'}`}>
              Save replay {saveReplay ? 'on' : 'off'}
            </button>
          )}
          {isGuest && <span className="rounded-full bg-rose-500 px-2.5 py-1 text-white">You are a guest</span>}
          <span className="ml-auto flex items-center gap-1 tabular-nums"><IconEye size={12} /> {fmtCount(viewerCount)}</span>
        </div>
      </div>

      {/* Host panels */}
      {panel && isHost && (
        <div className="absolute inset-x-0 bottom-0 z-40 max-h-[62dvh] overflow-y-auto rounded-t-[1.75rem] bg-surface p-5 shadow-pop animate-sheet-up dark:bg-zinc-900"
          role="dialog" aria-label={panel === 'guests' ? 'Guests' : panel === 'mod' ? 'Moderation' : 'Live analytics'}>
          <div className="flex items-center justify-between">
            <h2 className="text-base font-extrabold tracking-tight">
              {panel === 'guests' ? 'Guests' : panel === 'mod' ? 'Moderation' : 'Live analytics'}
            </h2>
            <button type="button" onClick={() => setPanel(null)} aria-label="Close panel" className="icon-btn !p-1.5">
              <IconX size={19} />
            </button>
          </div>

          {panel === 'guests' && (
            <div className="mt-3 space-y-4">
              <div>
                <h3 className="text-sm font-extrabold">Requests</h3>
                {guestRequests.length === 0
                  ? <p className="mt-1.5 text-sm muted">No guest requests yet. Viewers can tap Join to ask.</p>
                  : (
                    <ul className="mt-2 space-y-2">
                      {guestRequests.map((g) => (
                        <li key={g.id} className="flex items-center gap-2.5 rounded-2xl bg-surface-2/70 p-2.5 dark:bg-white/[0.05]">
                          <Avatar user={liveHostAsUser(g)} size={38} />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1 truncate text-sm font-bold">{g.displayName}{g.verified && <VerifiedBadge size={13} />}</span>
                            <span className="block truncate text-xs muted">@{g.username}</span>
                          </span>
                          <button type="button" onClick={() => void guestAction('accept', g)} className="btn-primary px-4 !py-2 text-[13px]">Accept</button>
                          <button type="button" onClick={() => void guestAction('reject', g)} className="btn-secondary px-3.5 !py-2 text-[13px]">Decline</button>
                        </li>
                      ))}
                    </ul>
                  )}
              </div>
              <div>
                <h3 className="text-sm font-extrabold">On stage</h3>
                {guests.length === 0
                  ? <p className="mt-1.5 text-sm muted">Nobody is on stage with you yet.</p>
                  : (
                    <ul className="mt-2 space-y-2">
                      {guests.map((g) => (
                        <li key={g.id} className="flex items-center gap-2.5 rounded-2xl bg-surface-2/70 p-2.5 dark:bg-white/[0.05]">
                          <Avatar user={liveHostAsUser(g)} size={38} className="ring-2 ring-rose-500" />
                          <span className="min-w-0 flex-1 truncate text-sm font-bold">{g.displayName}</span>
                          <button type="button" onClick={() => void guestAction('end', g)} className="btn-danger-soft px-3.5 !py-2 text-[13px]">Remove</button>
                        </li>
                      ))}
                    </ul>
                  )}
              </div>
            </div>
          )}

          {panel === 'mod' && (
            <div className="mt-3 space-y-4">
              <p className="text-sm leading-relaxed muted">
                Tap a viewer's avatar in chat to mute, remove, block or pin their comment.
              </p>
              <div>
                <h3 className="text-sm font-extrabold">Slow mode</h3>
                <p className="mt-0.5 text-[13px] muted">Limit how often each viewer can comment.</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {[0, 5, 15, 30, 60].map((s) => (
                    <button key={s} type="button" onClick={() => void moderate('slowmode', s)}
                      className="rounded-full bg-surface-2 px-3.5 py-1.5 text-[13px] font-bold ring-1 ring-inset ring-line transition-all hover:bg-brand-50 active:scale-95 dark:bg-white/[0.06] dark:ring-zinc-700">
                      {s === 0 ? 'Off' : `${s}s`}
                    </button>
                  ))}
                </div>
              </div>
              {pinned && (
                <button type="button" className="btn-secondary w-full !py-2.5"
                  onClick={() => { setPinned(null); liveApi.moderate(liveId, { action: 'unpin' }).catch(() => {}) }}>
                  Unpin comment
                </button>
              )}
            </div>
          )}

          {panel === 'analytics' && (
            <div className="mt-3">
              <div className="grid grid-cols-2 gap-2.5">
                {[
                  ['Watching now', fmtCount(analytics?.viewerCount ?? viewerCount)],
                  ['Peak viewers', analytics?.peakViewers != null ? fmtCount(analytics.peakViewers) : '—'],
                  ['Total viewers', analytics?.totalViewers != null ? fmtCount(analytics.totalViewers) : '—'],
                  ['Likes', fmtCount(analytics?.likesCount ?? likesCount)],
                  ['Gift coins', fmtCount(analytics?.giftCoins ?? giftCoins ?? 0)],
                  ['Duration', elapsed || '—'],
                ].map(([label, value]) => (
                  <div key={label} className="rounded-2xl bg-surface-2/70 px-3.5 py-3 dark:bg-white/[0.05]">
                    <p className="text-lg font-extrabold tabular-nums tracking-tight">{value}</p>
                    <p className="text-[11px] font-semibold uppercase tracking-wide muted">{label}</p>
                  </div>
                ))}
              </div>
              <p className="mt-3 flex items-center gap-1.5 text-xs muted">
                <IconGift size={14} className="text-amber-500" />
                Gift earnings land in your wallet — check the Earn page for payouts.
              </p>
              <button type="button" onClick={() => void refreshAnalytics()} className="btn-secondary mt-3 w-full !py-2.5">
                Refresh analytics
              </button>
            </div>
          )}
        </div>
      )}

      {/* Moderation menu for one viewer */}
      {modTarget && isHost && (
        <Modal title={modTarget.user.displayName} onClose={() => setModTarget(null)}>
          <div className="flex items-center gap-3">
            <Avatar user={liveHostAsUser(modTarget.user)} size={44} />
            <span className="min-w-0">
              <span className="block truncate font-extrabold">{modTarget.user.displayName}</span>
              <span className="block truncate text-sm muted">@{modTarget.user.username}</span>
            </span>
          </div>
          {modTarget.message && (
            <p className="mt-3 rounded-2xl bg-surface-2/70 px-3.5 py-2.5 text-sm dark:bg-white/[0.05]">{modTarget.message.body}</p>
          )}
          <div className="mt-4 grid grid-cols-2 gap-2.5">
            {modTarget.message && (
              <button type="button" onClick={() => void moderate('pin')} className="btn-secondary !py-2.5">
                <IconPin size={16} /> Pin comment
              </button>
            )}
            <button type="button" onClick={() => void moderate('mute')} className="btn-secondary !py-2.5">
              <IconMicOff size={16} /> Mute in chat
            </button>
            <button type="button" onClick={() => void moderate('unmute')} className="btn-secondary !py-2.5">
              <IconMic size={16} /> Unmute
            </button>
            <button type="button" onClick={() => void moderate('kick')} className="btn-danger-soft !py-2.5">
              <IconX size={16} /> Remove from live
            </button>
            <button type="button" onClick={() => void moderate('block')} className="btn-danger !py-2.5">
              <IconBan size={16} /> Block
            </button>
          </div>
        </Modal>
      )}

      {reportOpen && (
        <ReportLiveModal
          onClose={() => setReportOpen(false)}
          onSubmit={async (reason) => {
            await liveApi.report(liveId, reason)
            setReportOpen(false)
            toast('Report sent — our team will review this live', 'success')
          }} />
      )}

      {boostOpen && isHost && (
        <BoostLiveModal liveId={liveId} title={live.title} onClose={() => setBoostOpen(false)} />
      )}

      {endConfirm && (
        <Modal title="End this live?" onClose={() => setEndConfirm(false)}>
          <p className="text-sm leading-relaxed muted">
            {fmtCount(viewerCount)} {viewerCount === 1 ? 'viewer is' : 'viewers are'} watching.
            {saveReplay ? ' Your replay will be posted as a reel.' : ' No replay will be saved.'}
          </p>
          <div className="mt-4 flex gap-2.5">
            <button type="button" onClick={() => setEndConfirm(false)} className="btn-secondary flex-1 !py-2.5">Keep streaming</button>
            <button type="button" onClick={() => void endLive()} disabled={ending} className="btn-danger flex-1 !py-2.5">
              {ending ? 'Ending…' : 'End live'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}

function HostControl({ label, onClick, danger, badge, children }: {
  label: string
  onClick: () => void
  danger?: boolean
  badge?: number
  children: React.ReactNode
}) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label}
      className={`relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full backdrop-blur-md transition-all active:scale-90 ${
        danger ? 'bg-rose-500 text-white' : 'bg-black/45 text-white hover:bg-black/60'}`}>
      {children}
      {!!badge && (
        <span className="badge-count absolute -right-1 -top-1 !h-4.5 !min-w-4.5 px-1 !text-[10px]">{badge}</span>
      )}
    </button>
  )
}

function ReportLiveModal({ onClose, onSubmit }: {
  onClose: () => void
  onSubmit: (reason: string) => Promise<void>
}) {
  const { toast } = useToast()
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const reasons = ['Harassment or hate', 'Dangerous acts', 'Sexual content', 'Spam or scam', 'Copyright', 'Other']
  return (
    <Modal title="Report this live" onClose={onClose}>
      <div className="flex flex-wrap gap-2">
        {reasons.map((r) => (
          <button key={r} type="button" onClick={() => setReason(r)} aria-pressed={reason === r}
            className={`rounded-full px-3.5 py-1.5 text-[13px] font-bold transition-all active:scale-95 ${
              reason === r ? 'bg-rose-500 text-white' : 'bg-surface-2 text-ink-2 ring-1 ring-inset ring-line dark:bg-white/[0.06] dark:text-zinc-300 dark:ring-zinc-700'}`}>
            {r}
          </button>
        ))}
      </div>
      <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500}
        placeholder="Tell us what happened (optional detail)" aria-label="Report detail" className="input mt-3 resize-none" />
      <button type="button" disabled={busy || !reason.trim()} className="btn-danger mt-4 w-full !py-2.5 disabled:opacity-50"
        onClick={async () => {
          setBusy(true)
          try { await onSubmit(reason.trim()) }
          catch (e) { toast(e instanceof Error ? e.message : 'Could not send report', 'error') }
          finally { setBusy(false) }
        }}>
        {busy ? 'Sending…' : 'Send report'}
      </button>
    </Modal>
  )
}

function BoostLiveModal({ liveId, title, onClose }: { liveId: number; title: string; onClose: () => void }) {
  const { toast } = useToast()
  const [coins, setCoins] = useState('100')
  const [placement, setPlacement] = useState<'home' | 'reels'>('reels')
  const [busy, setBusy] = useState(false)
  const amount = Number(coins)
  return (
    <Modal title="Boost this live" onClose={onClose}>
      <p className="text-sm leading-relaxed muted">
        Spend coins to promote <strong className="text-ink dark:text-zinc-100">{title}</strong> as a sponsored
        card while you are live. More viewers, more gifts.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        {[50, 100, 250, 500, 1000].map((n) => (
          <button key={n} type="button" onClick={() => setCoins(String(n))} aria-pressed={amount === n}
            className={`flex items-center gap-1 rounded-full px-3.5 py-2 text-sm font-extrabold tabular-nums transition-all active:scale-95 ${
              amount === n ? 'bg-amber-500 text-white shadow-sm' : 'bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-100 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/20'}`}>
            <IconCoin size={15} /> {n}
          </button>
        ))}
      </div>
      <label className="label mt-4" htmlFor="boost-coins">Coins budget</label>
      <input id="boost-coins" type="number" min={1} value={coins} onChange={(e) => setCoins(e.target.value)} className="input mt-1.5" />
      <span className="label mt-4 block">Show my live in</span>
      <div className="mt-2 grid grid-cols-2 gap-2">
        {([['reels', 'Reels feed'], ['home', 'Home feed']] as const).map(([value, label]) => (
          <button key={value} type="button" onClick={() => setPlacement(value)} aria-pressed={placement === value}
            className={`rounded-2xl px-3 py-2.5 text-sm font-bold transition-all active:scale-[0.98] ${
              placement === value ? 'bg-brand-600 text-white shadow-brand' : 'bg-surface-2 text-ink-2 ring-1 ring-inset ring-line dark:bg-white/[0.06] dark:text-zinc-300 dark:ring-zinc-700'}`}>
            {label}
          </button>
        ))}
      </div>
      <button type="button" disabled={busy || !Number.isFinite(amount) || amount <= 0}
        className="btn-primary mt-5 w-full !py-3 disabled:opacity-50"
        onClick={async () => {
          setBusy(true)
          try {
            await adsApi.createCampaign({
              type: 'boost_live', title, placement, liveId, coins: Math.round(amount),
              ctaLabel: 'Watch live',
            })
            toast('Boost is live — your room is now being promoted', 'success')
            onClose()
          } catch (e) {
            toast(e instanceof Error ? e.message : 'Could not start the boost', 'error')
          } finally {
            setBusy(false)
          }
        }}>
        {busy ? 'Starting boost…' : <><IconCheck size={17} /> Boost for {Number.isFinite(amount) ? Math.round(amount).toLocaleString() : 0} coins</>}
      </button>
      <p className="mt-2.5 text-center text-xs muted">
        Need coins? <Link to="/earn" className="link">Top up your wallet</Link>
      </p>
    </Modal>
  )
}
