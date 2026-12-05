// Call state shared across the app: incoming-call banner + active call modal.
// The provider listens for `call:incoming` / `call:ended` / `call:rejected`
// on the socket; CallModal (components/CallModal.tsx) owns the actual
// RTCPeerConnections and media once a call becomes active.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { getSocket, onSocket } from '../lib/socket'
import { emitCallAccept, emitCallEnd, emitCallInvite, emitCallReject, type CallInvite, type CallKind } from '../lib/calls'
import { useToast } from './ToastContext'

export interface ActiveCall {
  callId: number
  conversationId: number | null
  kind: CallKind
  isInitiator: boolean
  /** Peer user ids already in the call (from the accept/join ack). */
  peers: number[]
}

interface CallContextValue {
  incoming: CallInvite | null
  active: ActiveCall | null
  startCall: (opts: { conversationId?: number; userId?: number; kind: CallKind }) => void
  acceptIncoming: () => void
  rejectIncoming: () => void
  endActiveCall: () => void
  clearActive: () => void
  setActivePeers: (peers: number[]) => void
}

const CallContext = createContext<CallContextValue | null>(null)

export function useCall(): CallContextValue {
  const ctx = useContext(CallContext)
  if (!ctx) throw new Error('useCall must be used inside <CallProvider>')
  return ctx
}

/** Like useCall but returns null outside the provider (for optional wiring). */
export function useCallOptional(): CallContextValue | null {
  return useContext(CallContext)
}

export function CallProvider({ children }: { children: ReactNode }) {
  const [incoming, setIncoming] = useState<CallInvite | null>(null)
  const [active, setActive] = useState<ActiveCall | null>(null)
  const activeRef = useRef<ActiveCall | null>(null)
  activeRef.current = active
  const { toast } = useToast()

  useEffect(() => {
    const offIncoming = onSocket('call:incoming', (raw) => {
      const inv = raw as CallInvite
      // Don't interrupt an active call with a second incoming banner.
      if (activeRef.current) return
      setIncoming(inv)
    })
    const offEnded = onSocket('call:ended', (raw) => {
      const p = raw as { callId: number }
      setIncoming((cur) => (cur && cur.callId === p.callId ? null : cur))
      setActive((cur) => (cur && cur.callId === p.callId ? null : cur))
    })
    const offRejected = onSocket('call:rejected', (raw) => {
      const p = raw as { callId: number; userId: number }
      // If the callee rejected our outgoing call, close our active view.
      setActive((cur) => (cur && cur.callId === p.callId && cur.isInitiator ? null : cur))
      setIncoming((cur) => (cur && cur.callId === p.callId ? null : cur))
    })
    const offError = onSocket('call:error', (raw) => {
      const p = raw as { code: string; message: string }
      toast(p.message || 'Call failed', 'error')
    })
    return () => { offIncoming(); offEnded(); offRejected(); offError() }
  }, [toast])

  const startCall = useCallback((opts: { conversationId?: number; userId?: number; kind: CallKind }) => {
    const s = getSocket()
    if (!s?.connected) { toast('Not connected — check your connection and try again', 'error'); return }
    emitCallInvite(opts, (res) => {
      const r = res as { callId?: number; conversationId?: number; kind?: CallKind; error?: { message: string } }
      if (!r || r.error || !r.callId) {
        toast(r?.error?.message || 'Could not start the call', 'error')
        return
      }
      setActive({ callId: r.callId, conversationId: r.conversationId ?? opts.conversationId ?? null, kind: r.kind ?? opts.kind, isInitiator: true, peers: [] })
    })
  }, [toast])

  const acceptIncoming = useCallback(() => {
    if (!incoming) return
    const inv = incoming
    emitCallAccept(inv.callId, (res) => {
      const r = res as { callId?: number; conversationId?: number | null; kind?: CallKind; peers?: number[]; error?: { message: string } }
      if (!r || r.error || !r.callId) {
        toast(r?.error?.message || 'Could not join the call', 'error')
        setIncoming(null)
        return
      }
      setIncoming(null)
      setActive({ callId: r.callId, conversationId: r.conversationId ?? inv.conversationId, kind: r.kind ?? inv.kind, isInitiator: false, peers: r.peers ?? [] })
    })
  }, [incoming, toast])

  const rejectIncoming = useCallback(() => {
    if (!incoming) return
    emitCallReject(incoming.callId)
    setIncoming(null)
  }, [incoming])

  const endActiveCall = useCallback(() => {
    if (!active) return
    emitCallEnd(active.callId)
    setActive(null)
  }, [active])

  const clearActive = useCallback(() => setActive(null), [])

  const setActivePeers = useCallback((peers: number[]) => {
    setActive((cur) => (cur ? { ...cur, peers } : cur))
  }, [])

  return (
    <CallContext.Provider value={{ incoming, active, startCall, acceptIncoming, rejectIncoming, endActiveCall, clearActive, setActivePeers }}>
      {children}
    </CallContext.Provider>
  )
}
