// Incoming-call banner — fixed toast with Accept / Reject.
// Shown by App whenever CallContext has an incoming invite.
import { useCall } from '../context/CallContext'
import { displayName } from '../lib/api'

export default function IncomingCallBanner() {
  const { incoming, acceptIncoming, rejectIncoming } = useCall()
  if (!incoming) return null
  const name = incoming.initiator ? displayName(incoming.initiator as never) : `User ${incoming.initiatorId}`
  return (
    <div className="fixed bottom-5 right-5 z-50 w-[calc(100vw-2.5rem)] max-w-80 rounded-3xl border border-white/10 bg-zinc-900/95 p-4 text-white shadow-pop ring-1 ring-white/5 backdrop-blur-xl animate-slide-up">
      <div className="flex items-center gap-3">
        <span className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-gradient-to-b from-brand-500 to-brand-600 shadow-brand" aria-hidden="true">
          <span className="absolute inset-0 animate-ring-pulse rounded-full bg-brand-500/40" />
          <span className="absolute inset-0 animate-ring-pulse rounded-full bg-brand-500/30 [animation-delay:0.5s]" />
          <span className="relative h-2.5 w-2.5 rounded-full bg-white" />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold">Incoming {incoming.kind === 'video' ? 'video' : 'voice'} call</p>
          <p className="mt-0.5 truncate text-sm text-zinc-300">{name} is calling…</p>
        </div>
      </div>
      <div className="mt-4 flex gap-2">
        <button onClick={acceptIncoming} className="flex-1 rounded-full bg-gradient-to-b from-emerald-500 to-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-emerald-950/40 transition-all hover:from-emerald-600 hover:to-emerald-700 active:scale-[0.97]">
          Accept
        </button>
        <button onClick={rejectIncoming} className="btn-danger flex-1 !py-2.5">
          Reject
        </button>
      </div>
    </div>
  )
}
