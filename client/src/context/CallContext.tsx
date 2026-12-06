// Call state shared across the app: incoming-call overlay + active call.
// Owns ringtone/ringback, heartbeats (so the server can expire dead
// calls), friendly error messages, and rejoin-after-refresh.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { connectSocket, getSocket, onSocket } from '../lib/socket'
import {
  emitCallAccept, emitCallEnd, emitCallHeartbeat, emitCallInvite, emitCallJoinGroup,
  emitCallReject, type CallInvite, type CallKind,
} from '../lib/calls'
import { primeRingtone, startRingtone, stopRingtone } from '../lib/ringtone'
import { api } from '../lib/api'
import { useToast } from './ToastContext'

export interface ActiveCall {
  callId: number
  conversationId: number | null
  kind: CallKind
  isInitiator: boolean
  peers: number[]
  peerName?: string
  peerAvatar?: string | null
  /** True once the other side answered (ringback stops, timer runs). */
  answered: boolean
  /** Callee had no live socket and no push subscription at invite time —
   *  show honest "may be offline" instead of fake ringing. */
  calleeOffline?: boolean
}

export interface OutgoingCall {
  kind: CallKind
  peerName?: string
  peerAvatar?: string | null
}

interface CallContextValue {
  incoming: CallInvite | null
  active: ActiveCall | null
  /** Set synchronously on tapping call, before the server ack — the
   *  outgoing-call screen shows immediately, never a silent tap. */
  outgoing: OutgoingCall | null
  /** True between tapping Accept and the server ack — instant feedback. */
  accepting: boolean
  /** True between tapping call and the server ack. */
  starting: boolean
  startCall: (opts: { conversationId?: number; userId?: number; kind: CallKind; peerName?: string; peerAvatar?: string | null }) => void
  /** Open the incoming-call overlay for a ringing call discovered outside
   *  the socket event (e.g. tapping its row in the Calls tab). */
  openIncomingCall: (invite: CallInvite) => void
  /** Return to an ongoing call's screen (Calls tab row tap / rejoin). */
  rejoinActiveCall: (opts: { callId: number; conversationId: number | null; kind: CallKind; peerName?: string; peerAvatar?: string | null; isInitiator?: boolean }) => void
  cancelOutgoing: () => void
  acceptIncoming: () => void
  rejectIncoming: () => void
  endActiveCall: () => void
  clearActive: () => void
  setActivePeers: (peers: number[]) => void
  markAnswered: () => void
}

const CallContext = createContext<CallContextValue | null>(null)
const STORAGE_KEY = 'social_active_call'

export function useCall(): CallContextValue {
  const ctx = useContext(CallContext)
  if (!ctx) throw new Error('useCall must be used inside <CallProvider>')
  return ctx
}

export function useCallOptional(): CallContextValue | null {
  return useContext(CallContext)
}

function friendlyCallError(raw?: string): string {
  const m = raw || ''
  if (/already has an active call|already an active call|call_busy/i.test(m)) {
    return 'There is already an active call in this conversation · فيه مكالمة شغالة في المحادثة دي'
  }
  if (/already (ended|missed|rejected)|call_ended/i.test(m)) {
    return 'This call has already ended · المكالمة دي انتهت خلاص'
  }
  if (/blocked/i.test(m)) return 'You cannot call this user · مش تقدر تتصل بالمستخدم ده'
  if (/not.*member|not invited/i.test(m)) return 'You are not part of this call · انت مش طرف في المكالمة دي'
  if (/not found/i.test(m)) return 'Call not found · المكالمة مش موجودة'
  return m || 'Call failed · فشلت المكالمة'
}

export function CallProvider({ children }: { children: ReactNode }) {
  const [incoming, setIncoming] = useState<CallInvite | null>(null)
  const [active, setActive] = useState<ActiveCall | null>(null)
  const [outgoing, setOutgoing] = useState<OutgoingCall | null>(null)
  const [accepting, setAccepting] = useState(false)
  const [starting, setStarting] = useState(false)
  const activeRef = useRef<ActiveCall | null>(null)
  activeRef.current = active
  const incomingRef = useRef<CallInvite | null>(null)
  incomingRef.current = incoming
  const { toast } = useToast()
  const acceptingRef = useRef(false)
  const outgoingRef = useRef<OutgoingCall | null>(null)
  outgoingRef.current = outgoing
  const outgoingCancelledRef = useRef(false)

  useEffect(() => { primeRingtone() }, [])

  // Incoming-call recovery poll: if the socket emit was missed (offline /
  // backgrounded / throttled tab), ask the server for ringing calls on
  // mount, window focus, tab visibility, and socket reconnect.
  useEffect(() => {
    let cancelled = false
    const check = async () => {
      if (activeRef.current || incomingRef.current) return
      try {
        const { items } = await api.pendingCalls()
        if (cancelled || !items?.length || activeRef.current || incomingRef.current) return
        setIncoming(items[0])
      } catch { /* not logged in / offline — socket path still works */ }
    }
    check()
    const onVis = () => { if (document.visibilityState === 'visible') check() }
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', onVis)
    const offConnect = onSocket('connect', check)
    return () => {
      cancelled = true
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', onVis)
      offConnect()
    }
  }, [])

  // Ringtone / ringback follow call state.
  useEffect(() => {
    if (incoming && !active && !accepting) startRingtone('incoming')
    else if (outgoing || (active && active.isInitiator && !active.answered)) startRingtone('ringback')
    else stopRingtone()
    return () => stopRingtone()
  }, [incoming, active, accepting, outgoing])

  // Heartbeat while ringing/active so the server knows we're alive.
  useEffect(() => {
    const callId = active?.callId ?? incoming?.callId
    if (!callId) return
    emitCallHeartbeat(callId)
    const t = window.setInterval(() => emitCallHeartbeat(callId), 15_000)
    return () => window.clearInterval(t)
  }, [active?.callId, incoming?.callId])

  // Persist active call for refresh-rejoin.
  useEffect(() => {
    try {
      if (active) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(active))
      else sessionStorage.removeItem(STORAGE_KEY)
    } catch { /* ignore */ }
  }, [active])

  // Rejoin after a page refresh mid-call.
  useEffect(() => {
    let saved: ActiveCall | null = null
    try { saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null') } catch { saved = null }
    if (!saved?.callId) return
    const t = window.setTimeout(() => {
      if (activeRef.current) return
      emitCallJoinGroup(saved.callId, (res) => {
        const r = res as { callId?: number; peers?: number[]; error?: unknown }
        if (r?.callId && !r.error) {
          setActive({ ...saved, peers: r.peers ?? [], answered: true })
        } else {
          try { sessionStorage.removeItem(STORAGE_KEY) } catch { /* ignore */ }
        }
      })
    }, 1500)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const offIncoming = onSocket('call:incoming', (raw) => {
      const inv = raw as CallInvite
      if (activeRef.current) {
        // Busy: auto-reject so the caller hears a proper decline.
        emitCallReject(inv.callId)
        return
      }
      setIncoming(inv)
    })
    const offAccepted = onSocket('call:accepted', (raw) => {
      const p = raw as { callId: number }
      setActive((cur) => (cur && cur.callId === p.callId ? { ...cur, answered: true } : cur))
    })
    const offEnded = onSocket('call:ended', (raw) => {
      const p = raw as { callId: number; reason?: string }
      if (incomingRef.current?.callId === p.callId) {
        toast('Missed call · مكالمة فائتة', 'info')
        acceptingRef.current = false
        setAccepting(false)
      }      setIncoming((cur) => (cur && cur.callId === p.callId ? null : cur))
      setActive((cur) => (cur && cur.callId === p.callId ? null : cur))
    })
    const offRejected = onSocket('call:rejected', (raw) => {
      const p = raw as { callId: number; userId: number }
      if (activeRef.current?.callId === p.callId && activeRef.current.isInitiator) {
        toast('Call declined · تم رفض المكالمة', 'info')
      }
      setActive((cur) => (cur && cur.callId === p.callId && cur.isInitiator ? null : cur))
      setIncoming((cur) => (cur && cur.callId === p.callId ? null : cur))
    })
    const offError = onSocket('call:error', (raw) => {
      const p = raw as { code: string; message: string }
      toast(friendlyCallError(p.message), 'error')
    })
    return () => { offIncoming(); offAccepted(); offEnded(); offRejected(); offError() }
  }, [toast])

  const startCall = useCallback((opts: { conversationId?: number; userId?: number; kind: CallKind; peerName?: string; peerAvatar?: string | null }) => {
    if (activeRef.current || incomingRef.current || outgoingRef.current) {
      toast('You are already in a call · انت في مكالمة أصلًا', 'error')
      return
    }
    // Show the outgoing-call screen IMMEDIATELY on tap. Previously the
    // only UI appeared after the invite ack, so a slow ack (server wake,
    // reconnecting socket) looked like the tap did nothing.
    outgoingCancelledRef.current = false
    setOutgoing({ kind: opts.kind, peerName: opts.peerName, peerAvatar: opts.peerAvatar })
    setStarting(true)
    connectSocket()
    emitCallInvite(opts, (res) => {
      setStarting(false)
      const r = res as { callId?: number; conversationId?: number; kind?: CallKind; calleeOnline?: boolean; pushReachable?: boolean; error?: { message: string } }
      if (outgoingCancelledRef.current) {
        // User cancelled while the invite was in flight — kill the call
        // server-side as soon as we learn its id.
        outgoingCancelledRef.current = false
        if (r?.callId) emitCallEnd(r.callId)
        return
      }
      setOutgoing(null)
      if (!r || r.error || !r.callId) {
        stopRingtone()
        toast(friendlyCallError(r?.error?.message), 'error')
        return
      }
      setActive({
        callId: r.callId, conversationId: r.conversationId ?? opts.conversationId ?? null,
        kind: r.kind ?? opts.kind, isInitiator: true, peers: [],
        peerName: opts.peerName, peerAvatar: opts.peerAvatar, answered: false,
        calleeOffline: r.calleeOnline === false && !r.pushReachable,
      })
    })
  }, [toast])

  const openIncomingCall = useCallback((invite: CallInvite) => {
    if (activeRef.current) {
      toast('You are already in a call · انت في مكالمة أصلًا', 'error')
      return
    }
    connectSocket()
    setIncoming(invite)
  }, [toast])

  const rejoinActiveCall = useCallback((opts: { callId: number; conversationId: number | null; kind: CallKind; peerName?: string; peerAvatar?: string | null; isInitiator?: boolean }) => {
    if (activeRef.current?.callId === opts.callId) return // already on screen
    if (activeRef.current) {
      toast('You are already in a call · انت في مكالمة أصلًا', 'error')
      return
    }
    connectSocket()
    emitCallJoinGroup(opts.callId, (res) => {
      const r = res as { callId?: number; peers?: number[]; error?: { message: string } }
      if (!r || r.error || !r.callId) {
        toast(friendlyCallError(r?.error?.message), 'error')
        return
      }
      setIncoming(null)
      setActive({
        callId: opts.callId, conversationId: opts.conversationId, kind: opts.kind,
        isInitiator: !!opts.isInitiator, peers: r.peers ?? [],
        peerName: opts.peerName, peerAvatar: opts.peerAvatar, answered: true,
      })
    })
  }, [toast])

  const cancelOutgoing = useCallback(() => {
    if (!outgoingRef.current) return
    outgoingCancelledRef.current = true
    stopRingtone()
    setOutgoing(null)
    setStarting(false)
  }, [])

  const acceptIncoming = useCallback(() => {
    const inv = incomingRef.current
    if (!inv || acceptingRef.current) return
    // Instant feedback + double-tap guard: the overlay switches to a
    // "Connecting…" state the moment Accept is tapped.
    stopRingtone()
    const s = connectSocket()
    if (!s?.connected) {
      toast('Not connected — reconnecting, tap Accept again · مفيش اتصال، بنعيد التوصيل، دوس قبول تاني', 'error')
      return
    }
    acceptingRef.current = true
    setAccepting(true)
    emitCallAccept(inv.callId, (res) => {
      acceptingRef.current = false
      setAccepting(false)
      const r = res as { callId?: number; conversationId?: number | null; kind?: CallKind; peers?: number[]; error?: { code?: string; message: string } }
      if (!r || r.error || !r.callId) {
        toast(friendlyCallError(r?.error?.message), 'error')
        // Keep the overlay for retryable failures (timeout / offline);
        // only dismiss when the call is truly gone.
        if (r?.error?.code === 'call_ended' || r?.error?.code === 'not_found') setIncoming(null)
        else if (incomingRef.current?.callId === inv.callId) startRingtone('incoming')
        return
      }
      setIncoming(null)
      setActive({
        callId: r.callId, conversationId: r.conversationId ?? inv.conversationId,
        kind: r.kind ?? inv.kind, isInitiator: false, peers: r.peers ?? [],
        peerName: inv.initiator?.display_name || inv.initiator?.username,
        peerAvatar: inv.initiator?.avatar_url, answered: true,
      })
    })
  }, [toast])

  const rejectIncoming = useCallback(() => {
    const inv = incomingRef.current
    if (!inv || acceptingRef.current) return
    stopRingtone()
    if (!getSocket()?.connected) {
      connectSocket()
      toast('Not connected — decline may not reach the caller · مفيش اتصال، الرفض ممكن ميوصلش للمتصل', 'error')
    }
    emitCallReject(inv.callId)
    setIncoming(null)
  }, [toast])

  const endActiveCall = useCallback(() => {
    const cur = activeRef.current
    if (!cur) return
    stopRingtone()
    if (!getSocket()?.connected) {
      connectSocket()
      toast('Not connected — the other side may not see you hang up · مفيش اتصال، الطرف التاني ممكن ميشوفش إنك قفلت', 'error')
    }
    emitCallEnd(cur.callId)
    setActive(null)
  }, [toast])

  const clearActive = useCallback(() => setActive(null), [])
  const setActivePeers = useCallback((peers: number[]) => {
    setActive((cur) => (cur ? { ...cur, peers } : cur))
  }, [])
  const markAnswered = useCallback(() => {
    setActive((cur) => (cur && !cur.answered ? { ...cur, answered: true } : cur))
  }, [])

  return (
    <CallContext.Provider value={{ incoming, active, outgoing, accepting, starting, startCall, openIncomingCall, rejoinActiveCall, cancelOutgoing, acceptIncoming, rejectIncoming, endActiveCall, clearActive, setActivePeers, markAnswered }}>
      {children}
    </CallContext.Provider>
  )
}
