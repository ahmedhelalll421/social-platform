import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ApiError } from '../lib/api'
import { monetizationApi, type GiftItem } from '../lib/monetization'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { Modal, Spinner } from './ui'
import { IconCoin, IconGift } from './icons'

function idempotencyKey(): string {
  try {
    return crypto.randomUUID()
  } catch {
    return `gift-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
  }
}

/**
 * Send-a-gift button + bottom sheet. Used on profiles (pill), post cards
 * (action) and the reels right rail (rail). Fetches the gift catalog and
 * coin balance from GET /api/monetization when the sheet opens; a
 * successful send plays a big-emoji burst overlay.
 */
export default function GiftButton({ creatorId, postId, liveId, creatorName, variant = 'pill', onSent }: {
  creatorId: number
  postId?: number
  /** When set, the gift is sent into this LIVE room (live:gift fan-out). */
  liveId?: number
  creatorName?: string
  variant?: 'pill' | 'action' | 'rail' | 'live'
  onSent?: (gift: GiftItem) => void
}) {
  const { user } = useAuth()
  const { toast } = useToast()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [gifts, setGifts] = useState<GiftItem[]>([])
  const [coins, setCoins] = useState<number | null>(null)
  const [sendingId, setSendingId] = useState<number | null>(null)
  const [burst, setBurst] = useState<GiftItem | null>(null)
  const burstTimer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(burstTimer.current), [])

  // Never offer to gift yourself.
  if (!user || user.id === creatorId) return null

  const openSheet = async () => {
    setOpen(true)
    setLoading(true)
    try {
      const data = await monetizationApi.home()
      setGifts(data.gifts ?? [])
      setCoins(data.wallet?.coins ?? 0)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not load gifts', 'error')
      setOpen(false)
    } finally {
      setLoading(false)
    }
  }

  const send = async (gift: GiftItem) => {
    if (sendingId !== null) return
    setSendingId(gift.id)
    try {
      const res = await monetizationApi.sendGift({
        gift_id: gift.id,
        creator_id: creatorId,
        ...(postId ? { post_id: postId } : {}),
        ...(liveId ? { liveId } : {}),
        idempotency_key: idempotencyKey(),
      })
      onSent?.(gift)
      const nextCoins = res.wallet?.coins ?? res.coins
      setCoins(typeof nextCoins === 'number' ? nextCoins : (c) => (c === null ? c : Math.max(0, c - gift.coins)))
      setOpen(false)
      setBurst(gift)
      window.clearTimeout(burstTimer.current)
      burstTimer.current = window.setTimeout(() => setBurst(null), 2700)
      toast(`${gift.emoji} ${gift.name} sent${creatorName ? ` to ${creatorName}` : ''}`, 'success')
    } catch (e) {
      const insufficient =
        (e instanceof ApiError && /insufficient|not enough|balance/i.test(`${e.code} ${e.message}`)) ||
        (coins !== null && coins < gift.coins)
      if (insufficient) {
        toast('Not enough coins — top up your wallet first', 'error')
        setCoins((c) => c)
      } else {
        toast(e instanceof Error ? e.message : 'Could not send gift', 'error')
      }
    } finally {
      setSendingId(null)
    }
  }

  const trigger =
    variant === 'live' ? (
      <button type="button" onClick={(e) => { e.stopPropagation(); void openSheet() }}
        aria-label="Send a gift" title="Send a gift"
        className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-b from-amber-400 to-amber-500 px-3.5 text-sm font-extrabold text-white shadow-lg transition-all hover:from-amber-500 hover:to-amber-600 active:scale-95">
        <IconGift size={17} strokeWidth={2.2} /> Gift
      </button>
    ) : variant === 'rail' ? (
      <button type="button" onClick={(e) => { e.stopPropagation(); void openSheet() }}
        aria-label="Send a gift" title="Send a gift"
        className="group flex flex-col items-center gap-1 text-white">
        <span className="flex h-12 w-12 items-center justify-center rounded-full bg-black/35 shadow-lg backdrop-blur-md transition-all duration-150 group-hover:bg-black/50 group-active:scale-90">
          <IconGift size={26} />
        </span>
        <span className="text-xs font-semibold [text-shadow:0_1px_6px_rgb(0_0_0/0.6)]">Gift</span>
      </button>
    ) : variant === 'action' ? (
      <button type="button" onClick={(e) => { e.stopPropagation(); void openSheet() }}
        aria-label="Send a gift" title="Send a gift"
        className="group flex items-center gap-0.5 text-[13px] font-medium tabular-nums text-ink-3 transition-colors duration-150 hover:text-amber-500 dark:text-zinc-400 dark:hover:text-amber-400">
        <span className="flex h-9 w-9 items-center justify-center rounded-full transition-colors duration-150 group-hover:bg-amber-500/10 dark:group-hover:bg-amber-500/15">
          <IconGift size={18} />
        </span>
        <span className="hidden min-[430px]:inline">Gift</span>
      </button>
    ) : (
      <button type="button" onClick={() => void openSheet()}
        className="inline-flex h-9 items-center gap-1.5 rounded-full bg-gradient-to-b from-amber-400 to-amber-500 px-3.5 text-sm font-bold text-white shadow-sm transition-all hover:from-amber-500 hover:to-amber-600 active:scale-[0.97] sm:px-4">
        <IconGift size={16} strokeWidth={2} /> <span className="hidden min-[430px]:inline">Gift</span>
      </button>
    )

  const cheapest = gifts.length ? Math.min(...gifts.map((g) => g.coins)) : null
  const broke = coins !== null && cheapest !== null && coins < cheapest

  return (
    <>
      {trigger}
      {open && (
        <Modal title={`Send a gift${creatorName ? ` to ${creatorName}` : ''}`} onClose={() => setOpen(false)}>
          <div className="flex items-center justify-between gap-3">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-3 py-1.5 text-sm font-bold text-amber-700 ring-1 ring-inset ring-amber-100 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/20">
              <IconCoin size={16} /> {coins === null ? '…' : coins.toLocaleString()} coins
            </span>
            <Link to="/earn" onClick={() => setOpen(false)} className="link text-sm">Buy coins</Link>
          </div>
          {loading ? (
            <Spinner label="Loading gifts…" />
          ) : gifts.length === 0 ? (
            <p className="py-8 text-center text-sm muted">No gifts are available right now.</p>
          ) : (
            <div className="mt-4 grid grid-cols-3 gap-2.5 sm:grid-cols-4">
              {gifts.map((gift, i) => {
                const afford = coins === null || coins >= gift.coins
                return (
                  <button key={gift.id} type="button" disabled={!afford || sendingId !== null}
                    onClick={() => void send(gift)}
                    style={{ animationDelay: `${Math.min(i, 11) * 35}ms` }}
                    className="group flex animate-pop-in flex-col items-center gap-1 rounded-2xl border border-line/90 bg-surface-2/50 px-2 py-3.5 text-center transition-all duration-150 enabled:hover:-translate-y-0.5 enabled:hover:border-amber-300 enabled:hover:bg-amber-50 enabled:hover:shadow-lift enabled:active:scale-95 disabled:cursor-not-allowed disabled:opacity-45 dark:border-zinc-800 dark:bg-white/[0.03] dark:enabled:hover:border-amber-500/40 dark:enabled:hover:bg-amber-500/10">
                    <span className="text-4xl leading-none transition-transform duration-200 group-enabled:group-hover:-translate-y-1 group-enabled:group-hover:scale-125 group-enabled:group-hover:-rotate-6" aria-hidden>{gift.emoji}</span>
                    <span className="mt-1 w-full truncate text-[13px] font-bold tracking-tight">{gift.name}</span>
                    <span className="inline-flex items-center gap-1 text-xs font-semibold tabular-nums text-amber-600 dark:text-amber-400">
                      <IconCoin size={13} /> {sendingId === gift.id ? 'Sending…' : gift.coins.toLocaleString()}
                    </span>
                  </button>
                )
              })}
            </div>
          )}
          {broke && !loading && (
            <div className="mt-4 rounded-2xl bg-amber-50 px-4 py-3 text-center text-sm font-medium text-amber-800 ring-1 ring-inset ring-amber-100 dark:bg-amber-500/10 dark:text-amber-200 dark:ring-amber-500/20">
              You don’t have enough coins for a gift yet.{' '}
              <Link to="/earn" onClick={() => setOpen(false)} className="font-bold underline underline-offset-2">Top up your wallet</Link>
            </div>
          )}
          <p className="mt-4 text-center text-xs muted">Gifts support the creator directly — they earn from every gift you send.</p>
        </Modal>
      )}
      {burst && (
        <div className="pointer-events-none fixed inset-0 z-[120] flex items-center justify-center" aria-hidden>
          <span className="animate-heart-pop text-[9rem] leading-none drop-shadow-[0_18px_40px_rgb(0_0_0/0.35)]">{burst.emoji}</span>
          {[-90, -45, 0, 45, 90].map((x, i) => (
            <span key={x} className="absolute bottom-[22%] animate-float-up text-4xl leading-none"
              style={{ left: `calc(50% + ${x}px)`, animationDelay: `${i * 140}ms` }}>
              {burst.emoji}
            </span>
          ))}
        </div>
      )}
    </>
  )
}
