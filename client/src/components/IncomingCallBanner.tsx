// Incoming-call overlay — full-screen, Messenger-style, shown wherever
// the user is in the app. Ringtone/vibration are owned by CallContext.
import { useCall } from '../context/CallContext'
import { displayName } from '../lib/api'
import { Avatar } from './ui'
import { IconPhone, IconVideo } from './icons'

export default function IncomingCallBanner() {
  const { incoming, accepting, acceptIncoming, rejectIncoming } = useCall()
  if (!incoming) return null
  const initiator = incoming.initiator
  const name = initiator ? displayName(initiator as never) : 'Unknown · غير معروف'
  const isVideo = incoming.kind === 'video'
  return (
    <div className="fixed inset-0 z-[90] flex flex-col items-center justify-between bg-zinc-950/95 px-6 py-14 text-white backdrop-blur-xl animate-fade-in" role="alertdialog" aria-label={`Incoming ${incoming.kind} call from ${name}`}>
      <div className="flex flex-col items-center gap-4 pt-10 text-center">
        <span className="relative">
          <span className="absolute inset-0 animate-ring-pulse rounded-full bg-brand-500/40" aria-hidden="true" />
          <span className="absolute inset-0 animate-ring-pulse rounded-full bg-brand-500/30 [animation-delay:0.5s]" aria-hidden="true" />
          <Avatar
            user={initiator ? { id: initiator.id, username: initiator.username, display_name: initiator.display_name, avatar_url: initiator.avatar_url } : undefined}
            size={112}
          />
        </span>
        <div>
          <p className="text-2xl font-bold tracking-tight">{name}</p>
          {initiator?.username && <p className="mt-1 text-sm text-zinc-400">@{initiator.username}</p>}
          <p className="mt-3 inline-flex items-center gap-2 text-sm font-medium text-zinc-300">
            {isVideo ? <IconVideo size={16} /> : <IconPhone size={16} />}
            {accepting
              ? 'Connecting… · جارٍ التوصيل…'
              : isVideo ? 'Incoming video call · مكالمة فيديو واردة…' : 'Incoming voice call · مكالمة صوتية واردة…'}
          </p>
        </div>
      </div>
      <div className="flex w-full max-w-sm items-end justify-around pb-6">
        <div className="flex flex-col items-center gap-2">
          <button
            onClick={rejectIncoming}
            disabled={accepting}
            aria-label="Decline call · رفض المكالمة"
            className="flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-b from-rose-500 to-rose-600 text-white shadow-lg shadow-rose-950/50 transition-transform hover:scale-105 active:scale-95 disabled:opacity-40"
          >
            <IconPhone size={28} className="rotate-[135deg]" />
          </button>
          <span className="text-xs font-medium text-zinc-300">Decline · رفض</span>
        </div>
        <div className="flex flex-col items-center gap-2">
          <button
            onClick={acceptIncoming}
            disabled={accepting}
            aria-label="Accept call · قبول المكالمة"
            className={`flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-b from-emerald-500 to-emerald-600 text-white shadow-lg shadow-emerald-950/50 transition-transform hover:scale-105 active:scale-95 disabled:opacity-70 ${accepting ? '' : 'animate-bounce'}`}
          >
            {accepting
              ? <span className="h-7 w-7 animate-spin rounded-full border-[3px] border-white/30 border-t-white" aria-hidden="true" />
              : isVideo ? <IconVideo size={28} /> : <IconPhone size={28} />}
          </button>
          <span className="text-xs font-medium text-zinc-300">{accepting ? 'Connecting… · توصيل…' : 'Accept · قبول'}</span>
        </div>
      </div>
    </div>
  )
}
