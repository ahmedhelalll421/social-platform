import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  formatEGP, monetizationApi, perkLines, supporterTotal, supporterUser, tierPricePiastres,
  type CreatorMonetization, type SubscriptionTier,
} from '../lib/monetization'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { Avatar, Modal, NameWithBadge } from './ui'
import { IconCheck, IconCrown, IconGift } from './icons'

/**
 * Profile "Support this creator" card: subscription tiers with a
 * subscribe modal (manual payment + transaction number), the viewer's
 * subscriber badge, and top supporters. Renders nothing when the creator
 * has no tiers and no supporters, so plain profiles stay unchanged.
 */
export default function CreatorSupport({ creatorId, creatorName, onSubscribedChange }: {
  creatorId: number
  creatorName: string
  onSubscribedChange?: (subscribed: boolean) => void
}) {
  const { user } = useAuth()
  const { toast } = useToast()
  const [data, setData] = useState<CreatorMonetization | null>(null)
  const [subscribing, setSubscribing] = useState<SubscriptionTier | null>(null)
  const [instructions, setInstructions] = useState('')
  const [txnRef, setTxnRef] = useState('')
  const [busy, setBusy] = useState(false)
  const isOwn = user?.id === creatorId

  useEffect(() => {
    let cancelled = false
    monetizationApi.creator(creatorId)
      .then((d) => {
        if (cancelled) return
        setData(d)
        onSubscribedChange?.(!!d.is_subscribed)
      })
      .catch(() => { /* monetization not set up for this creator — hide */ })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [creatorId])

  if (!data) return null
  const tiers = data.tiers ?? []
  const supporters = data.top_supporters ?? []
  if (tiers.length === 0 && supporters.length === 0 && !data.is_subscribed) return null

  const openSubscribe = async (tier: SubscriptionTier) => {
    setSubscribing(tier)
    setTxnRef('')
    if (data.payment_instructions) { setInstructions(data.payment_instructions); return }
    try {
      const home = await monetizationApi.home()
      setInstructions(home.payment_instructions || '')
    } catch { setInstructions('') }
  }

  const submitSubscribe = async () => {
    if (!subscribing || !txnRef.trim()) { toast('Enter the payment transaction number', 'error'); return }
    setBusy(true)
    try {
      await monetizationApi.subscribe(subscribing.id, txnRef.trim())
      toast('Subscription submitted — it activates once your payment is confirmed', 'success')
      setSubscribing(null)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not submit subscription', 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card mt-4 overflow-hidden">
      <div className="bg-gradient-to-r from-brand-600 via-brand-500 to-accent-500 px-5 py-4 text-white sm:px-6">
        <h2 className="flex items-center gap-2 text-lg font-extrabold tracking-tight">
          <IconCrown size={20} /> {isOwn ? 'Your subscription tiers' : `Support ${creatorName}`}
        </h2>
        <p className="mt-0.5 text-sm text-white/85">
          {isOwn
            ? 'Fans subscribe to unlock your subscribers-only posts.'
            : 'Subscribe for exclusive subscribers-only posts and perks.'}
        </p>
        {data.is_subscribed && !isOwn && (
          <span className="mt-2.5 inline-flex items-center gap-1.5 rounded-full bg-white/20 px-3 py-1 text-xs font-bold ring-1 ring-inset ring-white/30 backdrop-blur-sm">
            <IconCheck size={13} strokeWidth={2.6} /> You’re a subscriber
            {data.subscription?.tier?.name ? ` · ${data.subscription.tier.name}` : ''}
          </span>
        )}
      </div>

      <div className="p-5 sm:p-6">
        {tiers.length > 0 ? (
          <div className={`grid gap-3 ${tiers.length > 1 ? 'sm:grid-cols-2' : ''}`}>
            {tiers.map((tier) => {
              const perks = perkLines(tier.perks)
              const mine = data.subscription?.tier_id === tier.id || data.subscription?.tier?.id === tier.id
              return (
                <div key={tier.id} className="flex flex-col rounded-2xl border border-line/90 bg-surface-2/40 p-4 dark:border-zinc-800 dark:bg-white/[0.03]">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-extrabold tracking-tight">{tier.name}</h3>
                    {mine && data.is_subscribed && (
                      <span className="shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700 ring-1 ring-inset ring-emerald-100 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-500/20">Current</span>
                    )}
                  </div>
                  <p className="mt-1 text-xl font-extrabold tracking-tight">
                    {formatEGP(tierPricePiastres(tier))}
                    <span className="text-sm font-semibold muted"> / month</span>
                  </p>
                  {perks.length > 0 && (
                    <ul className="mt-2.5 flex-1 space-y-1.5 text-sm">
                      {perks.map((perk) => (
                        <li key={perk} className="flex items-start gap-2">
                          <IconCheck size={15} strokeWidth={2.4} className="mt-0.5 shrink-0 text-brand-600 dark:text-brand-400" />
                          <span>{perk}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {!isOwn && (
                    <button type="button" onClick={() => void openSubscribe(tier)}
                      disabled={data.is_subscribed}
                      className="btn-primary mt-4 w-full !py-2.5 disabled:opacity-60">
                      {data.is_subscribed ? (mine ? 'Your current tier' : 'Already subscribed') : 'Subscribe'}
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        ) : (
          <p className="text-sm muted">No subscription tiers yet — send a gift to show your support.</p>
        )}

        {isOwn && (
          <Link to="/earn" className="btn-secondary mt-4 w-full !py-2.5">Manage tiers & earnings</Link>
        )}

        {supporters.length > 0 && (
          <div className="mt-5 border-t border-line/70 pt-4 dark:border-zinc-800">
            <h3 className="flex items-center gap-1.5 text-sm font-extrabold tracking-tight">
              <IconGift size={16} className="text-amber-500" /> Top supporters
            </h3>
            <ul className="mt-3 space-y-2.5">
              {supporters.slice(0, 5).map((s, i) => {
                const u = supporterUser(s)
                return (
                  <li key={u.id || i} className="flex items-center gap-3">
                    <span className="w-5 text-center text-sm font-extrabold tabular-nums text-ink-3 dark:text-zinc-500">{i + 1}</span>
                    <Avatar user={u} size={34} link />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold"><NameWithBadge user={u} /></span>
                      {u.username && <span className="block truncate text-xs faint">@{u.username}</span>}
                    </span>
                    <span className="shrink-0 text-sm font-bold tabular-nums">{supporterTotal(s)}</span>
                  </li>
                )
              })}
            </ul>
          </div>
        )}
      </div>

      {subscribing && (
        <Modal title={`Subscribe — ${subscribing.name}`} onClose={() => setSubscribing(null)}>
          <p className="text-sm leading-relaxed muted">
            Pay <strong className="text-ink dark:text-zinc-100">{formatEGP(tierPricePiastres(subscribing))}</strong> using
            the instructions below, then enter your payment transaction number. Your subscription
            activates once the payment is confirmed.
          </p>
          {instructions ? (
            <div className="mt-3 whitespace-pre-wrap break-words rounded-2xl bg-surface-2/70 px-4 py-3 text-sm leading-relaxed ring-1 ring-inset ring-zinc-900/[0.04] dark:bg-white/[0.05] dark:ring-white/[0.06]">
              {instructions}
            </div>
          ) : (
            <p className="mt-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-800 ring-1 ring-inset ring-amber-100 dark:bg-amber-500/10 dark:text-amber-200 dark:ring-amber-500/20">
              Payment instructions are not available right now — please check back later.
            </p>
          )}
          <label className="label mt-4" htmlFor="subscribe-txn">Transaction number</label>
          <input id="subscribe-txn" value={txnRef} onChange={(e) => setTxnRef(e.target.value)}
            placeholder="e.g. 0123456789" autoComplete="off" className="input mt-1.5" />
          <button type="button" onClick={() => void submitSubscribe()} disabled={busy || !txnRef.trim()}
            className="btn-primary mt-4 w-full !py-2.5 disabled:opacity-50">
            {busy ? 'Submitting…' : 'Submit subscription'}
          </button>
        </Modal>
      )}
    </section>
  )
}
