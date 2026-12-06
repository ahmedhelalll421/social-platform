// CallModal — the active voice/video call view (WebRTC, mesh).
// Rendered by App whenever CallContext has an active call. Owns:
//   * getUserMedia (mic, + camera for video) with graceful denial UI
//   * one RTCPeerConnection per remote participant (mesh; ~2–6 people)
//   * SDP/ICE exchange via `call:signal` (server relays, never inspects)
//   * mute / camera on-off / speaker / end controls
// The joiner creates offers to existing peers (from the accept ack); an
// existing peer only answers — this avoids offer glare in the mesh.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useCall } from '../context/CallContext'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { getSocket } from '../lib/socket'
import { emitCallSignal, getRtcConfig, type CallSignalData } from '../lib/calls'
import { IconMic, IconMicOff, IconPhone, IconVideo, IconVideoOff, IconVolume, IconVolumeOff } from './icons'

export default function CallModal() {
  const { active, endActiveCall, clearActive, markAnswered } = useCall()
  const { user } = useAuth()
  const { toast } = useToast()
  const [localStream, setLocalStream] = useState<MediaStream | null>(null)
  const [remoteStreams, setRemoteStreams] = useState<Record<number, MediaStream>>({})
  const [error, setError] = useState<string | null>(null)
  const [mediaState, setMediaState] = useState<'acquiring' | 'ready' | 'denied'>('acquiring')
  const [mediaAttempt, setMediaAttempt] = useState(0)
  const [muted, setMuted] = useState(false)
  const [camOff, setCamOff] = useState(false)
  const [speakerOn, setSpeakerOn] = useState(true)
  const [seconds, setSeconds] = useState(0)
  const pcs = useRef(new Map<number, RTCPeerConnection>())
  const localStreamRef = useRef<MediaStream | null>(null)
  const localVideoRef = useRef<HTMLVideoElement | null>(null)
  const remoteVideoRefs = useRef(new Map<number, HTMLVideoElement>())
  const activeRef = useRef(active)
  activeRef.current = active
  const pendingCandidates = useRef(new Map<number, RTCIceCandidateInit[]>())
  const restartAttempts = useRef(new Map<number, number>())

  const closePeer = useCallback((userId: number) => {
    const pc = pcs.current.get(userId)
    if (pc) { try { pc.close() } catch { /* ignore */ } pcs.current.delete(userId) }
    setRemoteStreams((cur) => {
      if (!(userId in cur)) return cur
      const next = { ...cur }
      delete next[userId]
      return next
    })
  }, [])

  const createPeer = useCallback((userId: number): RTCPeerConnection => {
    const existing = pcs.current.get(userId)
    if (existing) return existing
    const call = activeRef.current
    if (!call) throw new Error('No active call')
    const pc = new RTCPeerConnection(getRtcConfig())
    pcs.current.set(userId, pc)
    const stream = localStreamRef.current
    if (stream) stream.getTracks().forEach((t) => pc.addTrack(t, stream))
    pc.onicecandidate = (e) => {
      if (e.candidate) emitCallSignal(call.callId, userId, { type: 'candidate', candidate: e.candidate.toJSON() })
    }
    pc.ontrack = (e) => {
      const [remote] = e.streams
      if (remote) setRemoteStreams((cur) => ({ ...cur, [userId]: remote }))
    }
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') { markAnswered(); restartAttempts.current.delete(userId) }
      if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        // Try an ICE restart (new offer) a couple of times before giving up.
        const tries = restartAttempts.current.get(userId) ?? 0
        if (tries < 2 && activeRef.current) {
          restartAttempts.current.set(userId, tries + 1)
          window.setTimeout(() => { void makeOffer(userId, true) }, 1000)
        } else if (pc.connectionState === 'failed') {
          toast('Call connection failed — network may need a TURN server · فشل اتصال المكالمة', 'error')
        }
      }
    }
    return pc
  }, [toast])

  const makeOffer = useCallback(async (userId: number, iceRestart = false) => {
    const call = activeRef.current
    if (!call) return
    try {
      const pc = createPeer(userId)
      const offer = await pc.createOffer(iceRestart ? { iceRestart: true } : undefined)
      await pc.setLocalDescription(offer)
      emitCallSignal(call.callId, userId, { type: 'offer', sdp: offer.sdp })
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not create call offer', 'error')
    }
  }, [createPeer, toast])

  const handleSignal = useCallback(async (from: number, data: CallSignalData) => {
    const call = activeRef.current
    if (!call || from === user?.id) return
    try {
      const pc = createPeer(from)
      if (data.type === 'offer' && data.sdp) {
        await pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: data.sdp }))
        const answer = await pc.createAnswer()
        await pc.setLocalDescription(answer)
        emitCallSignal(call.callId, from, { type: 'answer', sdp: answer.sdp })
        markAnswered()
      } else if (data.type === 'answer' && data.sdp) {
        await pc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: data.sdp }))
        markAnswered()
      } else if (data.type === 'candidate' && data.candidate) {
        if (pc.remoteDescription) {
          await pc.addIceCandidate(new RTCIceCandidate(data.candidate)).catch(() => {})
        } else {
          // ICE can arrive before the offer/answer — queue, don't drop.
          const q = pendingCandidates.current.get(from) ?? []
          q.push(data.candidate)
          pendingCandidates.current.set(from, q)
          return
        }
      }
      const queued = pendingCandidates.current.get(from)
      if (queued?.length && pc.remoteDescription) {
        pendingCandidates.current.delete(from)
        for (const c of queued) await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {})
      }
    } catch (e) {
      console.error('[call] signal handling failed:', e)
    }
  }, [createPeer, user?.id, markAnswered])

  // Acquire media (separate from signaling so Retry can re-run it
  // without dropping the call — the old Retry reloaded the page).
  useEffect(() => {
    if (!active) return
    let cancelled = false
    setError(null)
    setMediaState('acquiring')

    const acquire = async (withVideo: boolean): Promise<MediaStream | null> => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          setError('Microphone/camera is not available in this browser · الميكروفون/الكاميرا مش متاحين في المتصفح ده')
          return null
        }
        return await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: withVideo ? { width: { ideal: 1280 }, height: { ideal: 720 } } : false,
        })
      } catch (e) {
        if (withVideo && active.kind === 'video') {
          // Camera failed but mic may work: fall back to audio-only.
          try {
            const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
            setError('Camera unavailable — continuing with audio only · الكاميرا مش متاحة، مكملين صوت بس')
            return audioOnly
          } catch { /* fall through to the denial message */ }
        }
        const err = e as DOMException
        setError(
          err?.name === 'NotAllowedError'
            ? 'Microphone/camera access was denied. Allow access in your browser site settings, then tap Retry · تم رفض إذن الميكروفون/الكاميرا. اسمح بيه من إعدادات الموقع في المتصفح وبعدين دوس إعادة المحاولة'
            : err?.name === 'NotFoundError'
              ? 'No microphone or camera was found on this device · مفيش ميكروفون أو كاميرا على الجهاز ده'
              : `Could not access microphone/camera (${err?.name || 'unknown error'}) · مش قادرين نوصل للميكروفون/الكاميرا`
        )
        return null
      }
    }

    acquire(active.kind === 'video').then((stream) => {
      if (cancelled) { stream?.getTracks().forEach((t) => t.stop()); return }
      if (!stream) { setMediaState('denied'); return }
      localStreamRef.current = stream
      setLocalStream(stream)
      setMediaState('ready')
      // I joined: offer to every peer already in the call.
      for (const peerId of active.peers) void makeOffer(peerId)
      // Stream arrived late (permission granted after a peer connected
      // without our tracks): add tracks + renegotiate so they hear us.
      for (const [peerId, pc] of pcs.current) {
        if (active.peers.includes(peerId)) continue
        const senders = pc.getSenders()
        let added = false
        stream.getTracks().forEach((t) => {
          if (!senders.some((s) => s.track === t)) { pc.addTrack(t, stream); added = true }
        })
        if (added) void makeOffer(peerId)
      }
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.callId, mediaAttempt])

  // Wire signaling + timer for this call.
  useEffect(() => {
    if (!active) return
    setSeconds(0)
    const timer = window.setInterval(() => {
      if (activeRef.current?.answered) setSeconds((s) => s + 1)
    }, 1000)

    const socket = getSocket()
    const onSignal = (p: { callId: number; from: number; data: CallSignalData }) => {
      if (activeRef.current && p.callId === activeRef.current.callId) void handleSignal(p.from, p.data)
    }
    const onJoined = (p: { callId: number; userId: number }) => {
      // The joiner offers to us; nothing to do (avoids offer glare).
      if (activeRef.current && p.callId === activeRef.current.callId && p.userId !== user?.id) {
        toast(`Participant ${p.userId} joined the call`, 'success')
      }
    }
    const onLeft = (p: { callId: number; userId: number }) => {
      if (activeRef.current && p.callId === activeRef.current.callId) closePeer(p.userId)
    }
    socket?.on('call:signal', onSignal)
    socket?.on('call:participant-joined', onJoined)
    socket?.on('call:participant-left', onLeft)

    return () => {
      window.clearInterval(timer)
      socket?.off('call:signal', onSignal)
      socket?.off('call:participant-joined', onJoined)
      socket?.off('call:participant-left', onLeft)
      for (const pc of pcs.current.values()) { try { pc.close() } catch { /* ignore */ } }
      pcs.current.clear()
      localStreamRef.current?.getTracks().forEach((t) => t.stop())
      localStreamRef.current = null
      setLocalStream(null)
      setRemoteStreams({})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.callId])

  // Local preview.
  useEffect(() => {
    if (localVideoRef.current && localStream) localVideoRef.current.srcObject = localStream
  }, [localStream])

  // Speaker toggle: remote audio volume.
  useEffect(() => {
    for (const el of remoteVideoRefs.current.values()) el.volume = speakerOn ? 1 : 0
  }, [speakerOn, remoteStreams])

  // Apply mute / camera toggles to the live tracks.
  useEffect(() => {
    localStream?.getAudioTracks().forEach((t) => { t.enabled = !muted })
  }, [muted, localStream])
  useEffect(() => {
    localStream?.getVideoTracks().forEach((t) => { t.enabled = !camOff })
  }, [camOff, localStream])

  if (!active) return null

  const mm = String(Math.floor(seconds / 60)).padStart(2, '0')
  const ss = String(seconds % 60).padStart(2, '0')
  const peerIds = Object.keys(remoteStreams).map(Number)
  const isVideo = active.kind === 'video'

  const end = () => { endActiveCall() }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/80 p-4 backdrop-blur-sm animate-fade-in">
      <div className="w-full max-w-3xl overflow-hidden rounded-3xl border border-white/10 bg-zinc-900/95 text-white shadow-pop backdrop-blur-xl animate-slide-up">
        <div className="flex items-center justify-between px-5 py-4">
          <div>
            <p className="text-[15px] font-semibold tracking-tight">{active.peerName || (isVideo ? 'Video call · مكالمة فيديو' : 'Voice call · مكالمة صوتية')}</p>
            <p className="text-xs tabular-nums text-zinc-400">{active.answered ? `${mm}:${ss}` : (active.isInitiator ? (active.calleeOffline ? 'Calling… they may be offline · جارٍ الاتصال… قد يكون غير متصل' : 'Ringing… · بيرن…') : 'Connecting… · جارٍ التوصيل…')} · {peerIds.length + 1} in call</p>
          </div>
          <button onClick={end} className="rounded-full bg-white/10 px-3.5 py-1.5 text-xs font-semibold text-white ring-1 ring-inset ring-white/10 transition-all hover:bg-white/15 active:scale-95">End</button>
        </div>

        {mediaState === 'acquiring' && !error && (
          <div className="mx-5 mb-3 flex items-center gap-2.5 rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-zinc-300">
            <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-white/25 border-t-white" aria-hidden="true" />
            {isVideo
              ? 'Allow microphone & camera access when your browser asks · اسمح بإذن الميكروفون والكاميرا لما المتصفح يطلب'
              : 'Allow microphone access when your browser asks · اسمح بإذن الميكروفون لما المتصفح يطلب'}
          </div>
        )}

        {error && (
          <div className="mx-5 mb-3 rounded-2xl border border-amber-500/40 bg-amber-500/15 px-4 py-3 text-sm leading-relaxed text-amber-200">
            {error}
            <div className="mt-2 flex gap-2">
              <button onClick={() => setMediaAttempt((n) => n + 1)} className="rounded-full bg-amber-400 px-3 py-1.5 text-xs font-semibold text-zinc-950 shadow-sm transition-all hover:bg-amber-300 active:scale-95">Retry · إعادة المحاولة</button>
              <button onClick={end} className="rounded-full bg-white/10 px-3 py-1.5 text-xs font-semibold text-white ring-1 ring-inset ring-white/10 transition-all hover:bg-white/15 active:scale-95">End call</button>
            </div>
          </div>
        )}

        <div className={`grid gap-3 px-5 pb-3 ${peerIds.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {/* Local */}
          <div className="relative aspect-video overflow-hidden rounded-2xl bg-zinc-800/80 ring-1 ring-inset ring-white/5">
            {isVideo && localStream ? (
              <video ref={localVideoRef} autoPlay muted playsInline className="h-full w-full object-cover [transform:scaleX(-1)]" />
            ) : (
              <div className="flex h-full items-center justify-center px-4 text-center text-sm text-zinc-400">
                {isVideo ? 'Camera off / unavailable' : `${user?.display_name || user?.username || 'You'} (voice)`}
              </div>
            )}
            <span className="absolute bottom-2 left-2 rounded-full bg-black/55 px-2.5 py-1 text-[11px] font-medium backdrop-blur">You{muted ? ' · muted' : ''}</span>
          </div>
          {/* Remotes */}
          {peerIds.length === 0 && !error && (
            <div className="flex aspect-video flex-col items-center justify-center gap-4 rounded-2xl bg-zinc-800/80 px-4 text-center text-sm text-zinc-400 ring-1 ring-inset ring-white/5">
              <span className="relative flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-b from-brand-500 to-brand-600 shadow-brand" aria-hidden="true">
                <span className="absolute inset-0 animate-ring-pulse rounded-full bg-brand-500/40" />
                <span className="absolute inset-0 animate-ring-pulse rounded-full bg-brand-500/30 [animation-delay:0.5s]" />
                <IconPhone size={26} className="relative text-white" />
              </span>
              <span>{active.peerName ? `Calling ${active.peerName}… · بنتصل بـ ${active.peerName}…` : 'Calling… · جارٍ الاتصال…'}</span>
            </div>
          )}
          {peerIds.map((pid) => (
            <div key={pid} className="relative aspect-video overflow-hidden rounded-2xl bg-zinc-800/80 ring-1 ring-inset ring-white/5">
              {isVideo ? (
                <video
                  ref={(el) => { if (el) { el.srcObject = remoteStreams[pid]; remoteVideoRefs.current.set(pid, el) } else { remoteVideoRefs.current.delete(pid) } }}
                  autoPlay playsInline className="h-full w-full object-cover"
                />
              ) : (
                <audio
                  ref={(el) => { if (el) { el.srcObject = remoteStreams[pid]; remoteVideoRefs.current.set(pid, el as unknown as HTMLVideoElement) } }}
                  autoPlay
                />
              )}
              {!isVideo && <div className="flex h-full items-center justify-center px-4 text-center text-sm text-zinc-300">{active.peerName || 'Participant'} (voice)</div>}
              <span className="absolute bottom-2 left-2 rounded-full bg-black/55 px-2.5 py-1 text-[11px] font-medium backdrop-blur">{active.peerName || `Participant ${pid}`}</span>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2.5 px-5 pb-5 pt-2">
          <button
            onClick={() => {
              if (!localStreamRef.current?.getAudioTracks().length) {
                toast('Microphone not available yet — allow access first · الميكروفون مش متاح لسه، اسمح بالإذن الأول', 'error')
                return
              }
              setMuted((m) => !m)
            }}
            className={`rounded-full px-4 py-2.5 text-sm font-semibold ring-1 ring-inset transition-all active:scale-95 ${muted ? 'bg-amber-400 text-zinc-950 ring-amber-300/50 shadow-sm hover:bg-amber-300' : 'bg-white/10 ring-white/10 hover:bg-white/15'}`}
          ><span className="inline-flex items-center gap-2">{muted ? <><IconMicOff size={17} /> Unmute</> : <><IconMic size={17} /> Mute</>}</span></button>
          {isVideo && (
            <button
              onClick={() => {
                if (!localStreamRef.current?.getVideoTracks().length) {
                  toast('Camera not available — audio only · الكاميرا مش متاحة، صوت بس', 'error')
                  return
                }
                setCamOff((c) => !c)
              }}
              className={`rounded-full px-4 py-2.5 text-sm font-semibold ring-1 ring-inset transition-all active:scale-95 ${camOff ? 'bg-amber-400 text-zinc-950 ring-amber-300/50 shadow-sm hover:bg-amber-300' : 'bg-white/10 ring-white/10 hover:bg-white/15'}`}
            ><span className="inline-flex items-center gap-2">{camOff ? <><IconVideoOff size={17} /> Camera off</> : <><IconVideo size={17} /> Camera on</>}</span></button>
          )}
          <button
            onClick={() => setSpeakerOn((s) => !s)}
            className={`rounded-full px-4 py-2.5 text-sm font-semibold ring-1 ring-inset transition-all active:scale-95 ${speakerOn ? 'bg-white/10 ring-white/10 hover:bg-white/15' : 'bg-amber-400 text-zinc-950 ring-amber-300/50 shadow-sm hover:bg-amber-300'}`}
          ><span className="inline-flex items-center gap-2">{speakerOn ? <><IconVolume size={17} /> Speaker on</> : <><IconVolumeOff size={17} /> Speaker off</>}</span></button>
          <button onClick={end} className="btn-danger !px-5 !py-2.5 shadow-lg shadow-rose-950/40"><IconPhone size={17} className="rotate-[135deg]" /> End call</button>
        </div>
      </div>
    </div>
  )
}
