// Outgoing-call overlay — shown the instant the call button is tapped,
// before the server ack, so a slow invite never looks like a dead tap.
// On ack, CallModal (Ringing…) takes over; on failure this closes with
// a toast from CallContext. Ringback tone is owned by CallContext.
import { useCall } from '../context/CallContext'
import { Avatar } from './ui'
import { IconPhone, IconVideo } from './icons'

export default function OutgoingCallBanner() {
  const { outgoing, cancelOutgoing } = useCall()
  if (!outgoing) return null
  const isVideo = outgoing.kind === 'video'
  const name = outgoing.peerName || '…'
  return (
    <div className="fixed inset-0 z-[90] flex flex-col items-center justify-between bg-zinc-950/95 px-6 py-14 text-white backdrop-blur-xl animate-fade-in" role="alertdialog" aria-label={`Calling ${name}`}>
      <div className="flex flex-col items-center gap-4 pt-10 text-center">
        <span className="relative">
          <span className="absolute inset-0 animate-ring-pulse rounded-full bg-brand-500/40" aria-hidden="true" />
          <span className="absolute inset-0 animate-ring-pulse rounded-full bg-brand-500/30 [animation-delay:0.5s]" aria-hidden="true" />
          <Avatar
            user={{ display_name: outgoing.peerName, avatar_url: outgoing.peerAvatar } as never}
            size={112}
          />
        </span>
        <div>
          <p className="text-2xl font-bold tracking-tight">{name}</p>
          <p className="mt-3 inline-flex items-center gap-2 text-sm font-medium text-zinc-300">
            {isVideo ? <IconVideo size={16} /> : <IconPhone size={16} />}
            {isVideo ? 'Calling… video · جارٍ الاتصال… فيديو' : 'Calling… · جارٍ الاتصال…'}
          </p>
        </div>
      </div>
      <div className="flex w-full max-w-sm items-end justify-center pb-6">
        <div className="flex flex-col items-center gap-2">
          <button
            onClick={cancelOutgoing}
            aria-label="Cancel call · إلغاء المكالمة"
            className="flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-b from-rose-500 to-rose-600 text-white shadow-lg shadow-rose-950/50 transition-transform hover:scale-105 active:scale-95"
          >
            <IconPhone size={28} className="rotate-[135deg]" />
          </button>
          <span className="text-xs font-medium text-zinc-300">Cancel · إلغاء</span>
        </div>
      </div>
    </div>
  )
}
