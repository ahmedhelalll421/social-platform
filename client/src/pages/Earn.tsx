import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import {
  formatEGP, monetizationApi, perkLines, supporterTotal, supporterUser, tierPricePiastres,
  type CoinPackage, type GiftItem, type MonetizationAdmin, type MonetizationHome,
  type SubscriberRow, type SubscriptionTier,
} from '../lib/monetization'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import EarnExtras from '../components/EarnExtras'
import { Avatar, ErrorState, Modal, NameWithBadge, Spinner, fmtCount, timeAgo } from '../components/ui'
import {
  IconCheck, IconCoin, IconCrown, IconEdit, IconEye, IconGift, IconPlus, IconShield,
  IconSparkles, IconTrash, IconTrending, IconUsers, IconWallet, IconX,
} from '../components/icons'

/* ---------------- shared bits ---------------- */

const STATUS_STYLES: Record<string, string> = {
  pending: 'bg-amber-50 text-amber-700 ring-amber-100 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/20',
  approved: 'bg-emerald-50 text-emerald-700 ring-emerald-100 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-500/20',
  active: 'bg-emerald-50 text-emerald-700 ring-emerald-100 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-500/20',
  paid: 'bg-emerald-50 text-emerald-700 ring-emerald-100 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-500/20',
  completed: 'bg-emerald-50 text-emerald-700 ring-emerald-100 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-500/20',
  rejected: 'bg-rose-50 text-rose-700 ring-rose-100 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-500/20',
  cancelled: 'bg-zinc-100 text-zinc-600 ring-zinc-200 dark:bg-white/[0.07] dark:text-zinc-300 dark:ring-white/10',
  canceled: 'bg-zinc-100 text-zinc-600 ring-zinc-200 dark:bg-white/[0.07] dark:text-zinc-300 dark:ring-white/10',
  inactive: 'bg-zinc-100 text-zinc-600 ring-zinc-200 dark:bg-white/[0.07] dark:text-zinc-300 dark:ring-white/10',
  expired: 'bg-zinc-100 text-zinc-600 ring-zinc-200 dark:bg-white/[0.07] dark:text-zinc-300 dark:ring-white/10',
}

function StatusPill({ status }: { status?: string | null }) {
  const key = (status || 'pending').toLowerCase()
  return (
    <span className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[11px] font-bold capitalize ring-1 ring-inset ${STATUS_STYLES[key] ?? STATUS_STYLES.pending}`}>
      {key.replace(/_/g, ' ')}
    </span>
  )
}

function Section({ id, icon, title, sub, action, children }: {
  id: string; icon: ReactNode; title: string; sub?: string; action?: ReactNode; children: ReactNode
}) {
  return (
    <section id={id} className="card scroll-mt-24 p-5 sm:p-6">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-brand-500/10 text-brand-600 dark:bg-brand-500/15 dark:text-brand-300">{icon}</span>
          <span className="min-w-0">
            <h2 className="section-title !text-[17px] leading-tight">{title}</h2>
            {sub && <span className="block text-xs muted">{sub}</span>}
          </span>
        </div>
        {action}
      </div>
      <div className="mt-4">{children}</div>
    </section>
  )
}

function EmptyLine({ children }: { children: ReactNode }) {
  return <p className="rounded-2xl bg-surface-2/60 px-4 py-5 text-center text-sm muted dark:bg-white/[0.04]">{children}</p>
}

function Bar({ label, value, max, display, gradient }: {
  label: string; value: number; max: number; display: string; gradient: string
}) {
  const pct = max > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-semibold">{label}</span>
        <span className="font-bold tabular-nums">{display}</span>
      </div>
      <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-surface-2 ring-1 ring-inset ring-zinc-900/[0.04] dark:bg-zinc-800 dark:ring-white/[0.06]">
        <div className={`h-full rounded-full bg-gradient-to-r ${gradient} transition-all duration-500`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

function ProgressLine({ label, current, target }: { label: string; current: number; target: number }) {
  const done = target <= 0 || current >= target
  const pct = target > 0 ? Math.min(100, Math.round((current / target) * 100)) : 100
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="inline-flex items-center gap-1.5 font-semibold">
          {done
            ? <span className="flex h-4.5 w-4.5 items-center justify-center rounded-full bg-emerald-500 text-white"><IconCheck size={11} strokeWidth={3} /></span>
            : <span className="h-4.5 w-4.5 rounded-full border-2 border-zinc-300 dark:border-zinc-600" />}
          {label}
        </span>
        <span className="tabular-nums muted">
          <strong className="text-ink dark:text-zinc-100">{current.toLocaleString()}</strong> / {target.toLocaleString()}
        </span>
      </div>
      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-surface-2 dark:bg-zinc-800">
        <div className={`h-full rounded-full transition-all duration-500 ${done ? 'bg-emerald-500' : 'bg-gradient-to-r from-brand-500 to-accent-500'}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

const METHOD_LABELS: Record<string, string> = {
  vodafone_cash: 'Vodafone Cash',
  instapay: 'InstaPay',
}

/* ---------------- page ---------------- */

export default function Earn() {
  const { user } = useAuth()
  const { toast } = useToast()
  const [data, setData] = useState<MonetizationHome | null>(null)
  const [subscribers, setSubscribers] = useState<SubscriberRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const isAdmin = !!user && ['admin', 'super_admin'].includes(user.role ?? '')

  // Buy coins
  const [selectedPackage, setSelectedPackage] = useState<CoinPackage | null>(null)
  const [topupTxn, setTopupTxn] = useState('')
  const [topupBusy, setTopupBusy] = useState(false)

  // Program / tiers
  const [enrollBusy, setEnrollBusy] = useState(false)
  const [tierModal, setTierModal] = useState<{ tier: SubscriptionTier | null } | null>(null)
  const [tierName, setTierName] = useState('')
  const [tierPrice, setTierPrice] = useState('')
  const [tierPerks, setTierPerks] = useState('')
  const [tierBusy, setTierBusy] = useState(false)
  const [tierDelete, setTierDelete] = useState<SubscriptionTier | null>(null)

  // Subscriptions / withdraw
  const [cancelBusyId, setCancelBusyId] = useState<number | null>(null)
  const [payoutAmount, setPayoutAmount] = useState('')
  const [payoutMethod, setPayoutMethod] = useState('vodafone_cash')
  const [payoutNumber, setPayoutNumber] = useState('')
  const [payoutName, setPayoutName] = useState('')
  const [payoutBusy, setPayoutBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const home = await monetizationApi.home()
      setData(home)
      setError('')
      monetizationApi.subscribers()
        .then(setSubscribers)
        .catch(() => setSubscribers([]))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your wallet')
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { void load() }, [load])

  if (loading) return <div className="mx-auto max-w-3xl px-4 py-6"><Spinner label="Loading your wallet…" /></div>
  if (error || !data) {
    return <div className="mx-auto max-w-3xl px-4 py-6"><ErrorState message={error || 'Could not load your wallet'} onRetry={() => { setLoading(true); void load() }} /></div>
  }

  const { settings, wallet, program, stats } = data
  const minPayoutEgp = settings.min_payout_piastres / 100
  const earningsEgp = wallet.earnings_piastres / 100
  const statsMax = Math.max(stats.gifts_piastres, stats.views_piastres, stats.subs_piastres, 1)

  const submitTopup = async () => {
    if (!selectedPackage) { toast('Choose a coin package first', 'error'); return }
    if (!topupTxn.trim()) { toast('Enter the payment transaction number', 'error'); return }
    setTopupBusy(true)
    try {
      await monetizationApi.createTopup(selectedPackage.id, topupTxn.trim())
      toast('Top-up submitted — coins arrive once your payment is confirmed', 'success')
      setTopupTxn('')
      setSelectedPackage(null)
      await load()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not submit top-up', 'error')
    } finally {
      setTopupBusy(false)
    }
  }

  const enroll = async () => {
    setEnrollBusy(true)
    try {
      await monetizationApi.enrollProgram()
      toast('Welcome to the Creator Rewards program', 'success')
      await load()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not enroll', 'error')
    } finally {
      setEnrollBusy(false)
    }
  }

  const openTierModal = (tier: SubscriptionTier | null) => {
    setTierModal({ tier })
    setTierName(tier?.name ?? '')
    setTierPrice(tier ? String(tierPricePiastres(tier) / 100) : '')
    setTierPerks(tier ? perkLines(tier.perks).join('\n') : '')
  }

  const saveTier = async () => {
    const price = Number(tierPrice)
    if (!tierName.trim()) { toast('Give your tier a name', 'error'); return }
    if (!Number.isFinite(price) || price <= 0) { toast('Enter a monthly price in EGP', 'error'); return }
    setTierBusy(true)
    try {
      const body = { name: tierName.trim(), price_egp: price, perks: tierPerks.trim() }
      if (tierModal?.tier) await monetizationApi.updateTier(tierModal.tier.id, body)
      else await monetizationApi.createTier(body)
      toast(tierModal?.tier ? 'Tier updated' : 'Tier created — fans can subscribe from your profile', 'success')
      setTierModal(null)
      await load()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save tier', 'error')
    } finally {
      setTierBusy(false)
    }
  }

  const removeTier = async () => {
    if (!tierDelete) return
    setTierBusy(true)
    try {
      await monetizationApi.deleteTier(tierDelete.id)
      toast('Tier deleted', 'success')
      setTierDelete(null)
      await load()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not delete tier', 'error')
    } finally {
      setTierBusy(false)
    }
  }

  const cancelSubscription = async (id: number) => {
    setCancelBusyId(id)
    try {
      await monetizationApi.cancelSubscription(id)
      toast('Subscription cancelled', 'success')
      await load()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not cancel subscription', 'error')
    } finally {
      setCancelBusyId(null)
    }
  }

  const submitPayout = async () => {
    const amount = Number(payoutAmount)
    if (!Number.isFinite(amount) || amount <= 0) { toast('Enter an amount in EGP', 'error'); return }
    if (amount < minPayoutEgp) { toast(`Minimum withdrawal is ${formatEGP(settings.min_payout_piastres)}`, 'error'); return }
    if (amount > earningsEgp) { toast('Amount is more than your available earnings', 'error'); return }
    if (!payoutNumber.trim()) { toast('Enter your account / wallet number', 'error'); return }
    if (!payoutName.trim()) { toast('Enter the account name', 'error'); return }
    setPayoutBusy(true)
    try {
      await monetizationApi.createPayout({
        amount_egp: amount,
        method: payoutMethod,
        account_number: payoutNumber.trim(),
        account_name: payoutName.trim(),
      })
      toast('Withdrawal requested — we will send it after review', 'success')
      setPayoutAmount('')
      await load()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not request withdrawal', 'error')
    } finally {
      setPayoutBusy(false)
    }
  }

  const navChips: [string, string][] = [
    ['#buy-coins', 'Buy coins'],
    ['#creator', 'Creator dashboard'],
    ['#tiers', 'My tiers'],
    ['#withdraw', 'Withdraw'],
    ['#activity', 'Activity'],
    ...(isAdmin ? [['#admin-finance', 'Admin finance'] as [string, string]] : []),
  ]

  return (
    <div className="mx-auto max-w-3xl space-y-4 px-3 py-4 animate-fade-in sm:px-4 sm:py-6">
      {/* Hero wallet */}
      <div className="relative overflow-hidden rounded-card bg-gradient-to-br from-brand-700 via-brand-600 to-accent-600 p-6 text-white shadow-brand sm:p-7">
        <span aria-hidden className="pointer-events-none absolute -right-10 -top-14 h-52 w-52 rounded-full bg-white/10 blur-2xl" />
        <span aria-hidden className="pointer-events-none absolute -bottom-20 left-1/3 h-44 w-44 rounded-full bg-accent-400/30 blur-2xl" />
        <div className="relative">
          <p className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-white/80">
            <IconWallet size={17} /> Earn &amp; Wallet
          </p>
          <div className="mt-4 grid grid-cols-3 gap-3 sm:gap-5">
            <div>
              <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-white/75">
                <IconCoin size={14} /> Coins
              </p>
              <p className="mt-1 break-words text-[21px] font-extrabold tabular-nums tracking-tight sm:text-3xl">{wallet.coins.toLocaleString()}</p>
              <p className="mt-0.5 text-xs text-white/70">for sending gifts</p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-white/75">Earnings</p>
              <p className="mt-1 break-words text-[21px] font-extrabold tabular-nums tracking-tight sm:text-3xl">{formatEGP(wallet.earnings_piastres)}</p>
              <p className="mt-0.5 text-xs text-white/70">available to withdraw</p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-white/75">On hold</p>
              <p className="mt-1 break-words text-[21px] font-extrabold tabular-nums tracking-tight sm:text-3xl">{formatEGP(wallet.held_piastres)}</p>
              <p className="mt-0.5 text-xs text-white/70">pending payouts</p>
            </div>
          </div>
          <div className="no-scrollbar mt-5 flex gap-2 overflow-x-auto pb-0.5">
            {navChips.map(([href, label]) => (
              <a key={href} href={href}
                className="shrink-0 rounded-full bg-white/15 px-3.5 py-1.5 text-[13px] font-bold ring-1 ring-inset ring-white/25 backdrop-blur-sm transition-all hover:bg-white/25 active:scale-95">
                {label}
              </a>
            ))}
            <Link to="/live"
              className="shrink-0 rounded-full bg-rose-500 px-3.5 py-1.5 text-[13px] font-bold ring-1 ring-inset ring-white/25 transition-all hover:bg-rose-600 active:scale-95">
              Go live
            </Link>
            <Link to="/ads"
              className="shrink-0 rounded-full bg-white/15 px-3.5 py-1.5 text-[13px] font-bold ring-1 ring-inset ring-white/25 backdrop-blur-sm transition-all hover:bg-white/25 active:scale-95">
              Ads manager
            </Link>
          </div>
        </div>
      </div>

      {/* Buy coins */}
      <Section id="buy-coins" icon={<IconCoin size={20} />} title="Buy coins"
        sub="Coins let you send gifts to creators you love">
        {data.packages.length === 0 ? (
          <EmptyLine>No coin packages are available right now.</EmptyLine>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {data.packages.map((pkg) => {
              const selected = selectedPackage?.id === pkg.id
              return (
                <button key={pkg.id} type="button" onClick={() => setSelectedPackage(pkg)} aria-pressed={selected}
                  className={`relative rounded-2xl border p-4 text-left transition-all duration-150 active:scale-[0.98] ${
                    selected
                      ? 'border-amber-400 bg-amber-50 shadow-lift ring-2 ring-amber-400/40 dark:bg-amber-500/10'
                      : 'border-line/90 bg-surface-2/40 hover:-translate-y-0.5 hover:border-amber-300 hover:shadow-lift dark:border-zinc-800 dark:bg-white/[0.03] dark:hover:border-amber-500/40'}`}>
                  {selected && (
                    <span className="absolute right-2.5 top-2.5 flex h-5 w-5 items-center justify-center rounded-full bg-amber-500 text-white">
                      <IconCheck size={12} strokeWidth={3} />
                    </span>
                  )}
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-b from-amber-300 to-amber-500 text-white shadow-sm">
                    <IconCoin size={20} />
                  </span>
                  <span className="mt-2.5 block text-lg font-extrabold tabular-nums tracking-tight">{pkg.coins.toLocaleString()} coins</span>
                  <span className="block truncate text-[13px] muted">{pkg.name}</span>
                  <span className="mt-1 block text-sm font-bold text-amber-600 dark:text-amber-400">{formatEGP(pkg.price_piastres)}</span>
                </button>
              )
            })}
          </div>
        )}

        {data.payment_instructions && (
          <div className="mt-4 rounded-2xl bg-surface-2/70 px-4 py-3 ring-1 ring-inset ring-zinc-900/[0.04] dark:bg-white/[0.05] dark:ring-white/[0.06]">
            <p className="text-xs font-bold uppercase tracking-wide muted">How to pay</p>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed">{data.payment_instructions}</p>
          </div>
        )}

        <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
          <input value={topupTxn} onChange={(e) => setTopupTxn(e.target.value)}
            placeholder="Payment transaction number" autoComplete="off"
            aria-label="Payment transaction number" className="input flex-1" />
          <button type="button" onClick={() => void submitTopup()}
            disabled={topupBusy || !selectedPackage || !topupTxn.trim()}
            className="btn-primary shrink-0 px-6 !py-2.5 disabled:opacity-50">
            {topupBusy ? 'Submitting…' : selectedPackage ? `Buy ${selectedPackage.coins.toLocaleString()} coins` : 'Choose a package'}
          </button>
        </div>
        <p className="mt-2 text-xs muted">Pay first, then submit the transaction number — coins are added once we confirm your payment.</p>

        {data.topups.length > 0 && (
          <div className="mt-5 border-t border-line/70 pt-4 dark:border-zinc-800">
            <h3 className="text-sm font-extrabold tracking-tight">My top-ups</h3>
            <ul className="mt-2.5 divide-y divide-line/60 dark:divide-zinc-800">
              {data.topups.map((t) => (
                <li key={t.id} className="flex items-center gap-3 py-2.5 text-sm">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-50 text-amber-600 ring-1 ring-inset ring-amber-100 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/20">
                    <IconCoin size={17} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">
                      {(t.coins ?? t.package?.coins)?.toLocaleString() ?? '—'} coins
                      <span className="font-normal muted"> · {formatEGP(t.price_piastres ?? t.amount_piastres ?? t.package?.price_piastres)}</span>
                    </span>
                    <span className="block truncate text-xs faint">
                      {t.txn_ref ? `Txn ${t.txn_ref} · ` : ''}{t.created_at ? timeAgo(t.created_at) : ''}
                    </span>
                  </span>
                  <StatusPill status={t.status} />
                </li>
              ))}
            </ul>
          </div>
        )}
      </Section>

      {/* Creator dashboard */}
      <Section id="creator" icon={<IconTrending size={20} />} title="Creator dashboard"
        sub="Gifts, view rewards and subscriptions you have earned">
        <div className="space-y-4">
          <Bar label="🎁 Gifts" value={stats.gifts_piastres} max={statsMax}
            display={formatEGP(stats.gifts_piastres)} gradient="from-amber-400 to-amber-500" />
          <Bar label="👀 View rewards" value={stats.views_piastres} max={statsMax}
            display={formatEGP(stats.views_piastres)} gradient="from-brand-500 to-accent-500" />
          <Bar label="👑 Subscriptions" value={stats.subs_piastres} max={statsMax}
            display={formatEGP(stats.subs_piastres)} gradient="from-emerald-400 to-emerald-600" />
          <div className="flex items-baseline justify-between border-t border-line/70 pt-3 dark:border-zinc-800">
            <span className="text-sm font-bold">Total earned</span>
            <span className="text-lg font-extrabold tabular-nums tracking-tight">{formatEGP(stats.total_piastres)}</span>
          </div>
        </div>

        <div className="mt-5 rounded-2xl border border-line/90 bg-surface-2/40 p-4 dark:border-zinc-800 dark:bg-white/[0.03] sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-2 font-extrabold tracking-tight">
                <IconSparkles size={18} className="text-brand-600 dark:text-brand-400" /> Creator Rewards program
              </h3>
              <p className="mt-1 max-w-md text-sm leading-relaxed muted">
                Earn {formatEGP(settings.view_rate_piastres_per_1000)} for every 1,000 qualified views
                {settings.pool_monthly_piastres > 0 ? `, paid from a monthly pool of ${formatEGP(settings.pool_monthly_piastres)}` : ''}.
              </p>
            </div>
            {program.enrolled ? (
              <StatusPill status={program.status || 'active'} />
            ) : settings.program_enabled ? (
              <button type="button" onClick={() => void enroll()} disabled={enrollBusy || !program.eligible}
                className="btn-primary shrink-0 px-5 !py-2.5 disabled:opacity-50">
                {enrollBusy ? 'Enrolling…' : program.eligible ? 'Enroll now' : 'Not eligible yet'}
              </button>
            ) : (
              <StatusPill status="cancelled" />
            )}
          </div>
          {!settings.program_enabled && !program.enrolled && (
            <p className="mt-3 text-sm font-medium text-amber-700 dark:text-amber-300">The program is currently closed to new creators.</p>
          )}
          <div className="mt-4 space-y-3.5">
            <ProgressLine label="Followers" current={program.followers} target={settings.min_followers} />
            <ProgressLine label="Total views" current={program.total_views} target={settings.min_views} />
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <div className="rounded-xl bg-surface px-3.5 py-3 ring-1 ring-inset ring-zinc-900/[0.04] dark:bg-zinc-900 dark:ring-white/[0.06]">
              <p className="flex items-center gap-1 text-xs font-semibold uppercase tracking-wide muted"><IconEye size={13} /> Qualified views</p>
              <p className="mt-0.5 text-lg font-extrabold tabular-nums tracking-tight">{program.qualified_views.toLocaleString()}</p>
            </div>
            <div className="rounded-xl bg-surface px-3.5 py-3 ring-1 ring-inset ring-zinc-900/[0.04] dark:bg-zinc-900 dark:ring-white/[0.06]">
              <p className="text-xs font-semibold uppercase tracking-wide muted">Program earnings</p>
              <p className="mt-0.5 text-lg font-extrabold tabular-nums tracking-tight">{formatEGP(program.total_earned_piastres)}</p>
            </div>
          </div>
        </div>

        {data.top_supporters.length > 0 && (
          <div className="mt-5">
            <h3 className="flex items-center gap-1.5 text-sm font-extrabold tracking-tight">
              <IconGift size={16} className="text-amber-500" /> Your top supporters
            </h3>
            <ul className="mt-3 space-y-2.5">
              {data.top_supporters.slice(0, 5).map((s, i) => {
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
      </Section>

      {/* Levels, leaderboards, earnings chart, gift catalog, payouts */}
      <EarnExtras data={data} />

      {/* Tiers manager */}
      <Section id="tiers" icon={<IconCrown size={20} />} title="My subscription tiers"
        sub="Fans subscribe monthly for subscribers-only posts"
        action={
          <button type="button" onClick={() => openTierModal(null)} className="btn-primary shrink-0 !py-2">
            <IconPlus size={15} strokeWidth={2.4} /> New tier
          </button>
        }>
        {data.my_tiers.length === 0 ? (
          <EmptyLine>No tiers yet. Create your first tier and share it from your profile — subscribers unlock your “Subscribers only” posts.</EmptyLine>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {data.my_tiers.map((tier) => {
              const perks = perkLines(tier.perks)
              const subs = tier.subscriber_count ?? tier.subscribers_count
              return (
                <div key={tier.id} className="flex flex-col rounded-2xl border border-line/90 bg-surface-2/40 p-4 dark:border-zinc-800 dark:bg-white/[0.03]">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-extrabold tracking-tight">{tier.name}</h3>
                    <span className="flex shrink-0 gap-1">
                      <button type="button" onClick={() => openTierModal(tier)} aria-label={`Edit ${tier.name}`} className="icon-btn !p-1.5"><IconEdit size={16} /></button>
                      <button type="button" onClick={() => setTierDelete(tier)} aria-label={`Delete ${tier.name}`} className="icon-btn !p-1.5 hover:!bg-rose-500/10 hover:!text-rose-600 dark:hover:!text-rose-400"><IconTrash size={16} /></button>
                    </span>
                  </div>
                  <p className="mt-0.5 text-xl font-extrabold tabular-nums tracking-tight">
                    {formatEGP(tierPricePiastres(tier))}<span className="text-sm font-semibold muted"> / month</span>
                  </p>
                  {typeof subs === 'number' && (
                    <p className="mt-1 flex items-center gap-1.5 text-[13px] muted"><IconUsers size={14} /> {fmtCount(subs)} subscriber{subs === 1 ? '' : 's'}</p>
                  )}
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
                </div>
              )
            })}
          </div>
        )}

        <div className="mt-5 border-t border-line/70 pt-4 dark:border-zinc-800">
          <h3 className="flex items-center gap-1.5 text-sm font-extrabold tracking-tight">
            <IconUsers size={16} className="text-brand-600 dark:text-brand-400" /> My subscribers
            {subscribers.length > 0 && <span className="rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-bold text-brand-700 ring-1 ring-inset ring-brand-100 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20">{subscribers.length}</span>}
          </h3>
          {subscribers.length === 0 ? (
            <p className="mt-2 text-sm muted">No subscribers yet — your fans will appear here when they subscribe.</p>
          ) : (
            <ul className="mt-3 space-y-2.5">
              {subscribers.map((row) => {
                const expires = row.expires_at ?? row.ends_at
                return (
                  <li key={row.id} className="flex items-center gap-3">
                    <Avatar user={row.user} size={36} link />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold"><NameWithBadge user={row.user} /></span>
                      <span className="block truncate text-xs faint">
                        {row.tier?.name ?? 'Subscription'}
                        {expires ? ` · renews ${new Date(expires).toLocaleDateString()}` : ''}
                      </span>
                    </span>
                    <StatusPill status={row.status} />
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </Section>

      {/* My subscriptions */}
      <Section id="subscriptions" icon={<IconSparkles size={20} />} title="My subscriptions"
        sub="Creators you support every month">
        {data.my_subscriptions.length === 0 ? (
          <EmptyLine>You are not subscribed to any creator yet. Visit a creator’s profile to subscribe.</EmptyLine>
        ) : (
          <ul className="divide-y divide-line/60 dark:divide-zinc-800">
            {data.my_subscriptions.map((sub) => {
              const expires = sub.expires_at ?? sub.ends_at ?? sub.current_period_end
              const active = ['active', 'approved', 'pending'].includes(sub.status.toLowerCase())
              return (
                <li key={sub.id} className="flex items-center gap-3 py-3">
                  <Avatar user={sub.creator} size={40} link />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">
                      {sub.creator ? <NameWithBadge user={sub.creator} /> : (sub.tier?.name ?? 'Subscription')}
                    </span>
                    <span className="block truncate text-xs faint">
                      {sub.tier?.name ?? 'Tier'} · {formatEGP(sub.price_piastres ?? (sub.tier ? tierPricePiastres(sub.tier) : 0))} / month
                      {expires ? ` · until ${new Date(expires).toLocaleDateString()}` : ''}
                    </span>
                  </span>
                  <StatusPill status={sub.status} />
                  {active && (
                    <button type="button" onClick={() => void cancelSubscription(sub.id)}
                      disabled={cancelBusyId === sub.id}
                      className="btn-danger-soft shrink-0 !px-3 !py-1.5 !text-[13px] disabled:opacity-50">
                      {cancelBusyId === sub.id ? 'Cancelling…' : 'Cancel'}
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </Section>

      {/* Withdraw */}
      <Section id="withdraw" icon={<IconWallet size={20} />} title="Withdraw earnings"
        sub={`Minimum ${formatEGP(settings.min_payout_piastres)} · available ${formatEGP(wallet.earnings_piastres)}`}>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="payout-amount">Amount (EGP)</label>
            <input id="payout-amount" type="number" inputMode="decimal" min={minPayoutEgp} max={earningsEgp} step="0.01"
              value={payoutAmount} onChange={(e) => setPayoutAmount(e.target.value)}
              placeholder={String(Math.max(minPayoutEgp, 0))} className="input mt-1.5" />
          </div>
          <div>
            <label className="label" htmlFor="payout-method">Method</label>
            <select id="payout-method" value={payoutMethod} onChange={(e) => setPayoutMethod(e.target.value)} className="input mt-1.5 cursor-pointer">
              <option value="vodafone_cash">Vodafone Cash</option>
              <option value="instapay">InstaPay</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="payout-number">{payoutMethod === 'instapay' ? 'InstaPay address / number' : 'Vodafone Cash number'}</label>
            <input id="payout-number" value={payoutNumber} onChange={(e) => setPayoutNumber(e.target.value)}
              placeholder="01xxxxxxxxx" autoComplete="off" className="input mt-1.5" />
          </div>
          <div>
            <label className="label" htmlFor="payout-name">Account name</label>
            <input id="payout-name" value={payoutName} onChange={(e) => setPayoutName(e.target.value)}
              placeholder="Name on the account" autoComplete="off" className="input mt-1.5" />
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button type="button" onClick={() => void submitPayout()} disabled={payoutBusy}
            className="btn-primary px-6 !py-2.5 disabled:opacity-50">
            {payoutBusy ? 'Requesting…' : 'Request withdrawal'}
          </button>
          {earningsEgp > 0 && (
            <button type="button" onClick={() => setPayoutAmount(String(earningsEgp))} className="link text-sm">
              Withdraw all ({formatEGP(wallet.earnings_piastres)})
            </button>
          )}
        </div>
        <p className="mt-2 text-xs muted">Double-check the number — payouts are sent to exactly what you enter here.</p>

        {data.payouts.length > 0 && (
          <div className="mt-5 border-t border-line/70 pt-4 dark:border-zinc-800">
            <h3 className="text-sm font-extrabold tracking-tight">Payout history</h3>
            <ul className="mt-2.5 divide-y divide-line/60 dark:divide-zinc-800">
              {data.payouts.map((p) => (
                <li key={p.id} className="flex items-center gap-3 py-2.5 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold tabular-nums">{formatEGP(p.amount_piastres)}</span>
                    <span className="block truncate text-xs faint">
                      {METHOD_LABELS[p.method] ?? p.method}
                      {p.account_number ? ` · ${p.account_number}` : ''}
                      {p.created_at ? ` · ${timeAgo(p.created_at)}` : ''}
                    </span>
                  </span>
                  <StatusPill status={p.status} />
                </li>
              ))}
            </ul>
          </div>
        )}
      </Section>

      {/* Activity ledger */}
      <Section id="activity" icon={<IconEye size={20} />} title="Activity"
        sub="Every coin and earning movement on your account">
        {data.transactions.length === 0 ? (
          <EmptyLine>No activity yet. Buy coins, receive a gift, or earn from views to see it here.</EmptyLine>
        ) : (
          <ul className="divide-y divide-line/60 dark:divide-zinc-800">
            {data.transactions.map((tx) => {
              const amount = tx.amount_piastres
              const coinDelta = tx.coin_delta ?? tx.coins
              const label = tx.label ?? tx.description ?? (tx.type ?? tx.kind ?? 'Transaction').replace(/_/g, ' ')
              return (
                <li key={tx.id} className="flex items-center gap-3 py-2.5 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold capitalize">{label}</span>
                    {tx.created_at && <span className="block text-xs faint">{new Date(tx.created_at).toLocaleString()}</span>}
                  </span>
                  {typeof coinDelta === 'number' && coinDelta !== 0 && (
                    <span className={`inline-flex shrink-0 items-center gap-1 font-bold tabular-nums ${coinDelta > 0 ? 'text-amber-600 dark:text-amber-400' : 'muted'}`}>
                      <IconCoin size={14} /> {coinDelta > 0 ? '+' : ''}{coinDelta.toLocaleString()}
                    </span>
                  )}
                  {typeof amount === 'number' && amount !== 0 && (
                    <span className={`shrink-0 font-bold tabular-nums ${amount > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'muted'}`}>
                      {amount > 0 ? '+' : '−'}{formatEGP(Math.abs(amount))}
                    </span>
                  )}
                  {tx.status && <StatusPill status={tx.status} />}
                </li>
              )
            })}
          </ul>
        )}
      </Section>

      {isAdmin && <AdminFinance onChanged={() => void load()} />}

      <p className="pb-2 text-center text-xs muted">
        Creators keep {100 - settings.platform_cut_percent}% of gifts and subscriptions — the platform
        keeps {settings.platform_cut_percent}% to run the service.{' '}
        <Link to={`/profile/${user?.username ?? ''}`} className="link">View your profile</Link>
      </p>

      {/* Tier create / edit */}
      {tierModal && (
        <Modal title={tierModal.tier ? 'Edit tier' : 'Create a subscription tier'} onClose={() => setTierModal(null)}>
          <label className="label" htmlFor="tier-name">Tier name</label>
          <input id="tier-name" value={tierName} onChange={(e) => setTierName(e.target.value)}
            placeholder="e.g. Supporter, VIP, Inner circle" maxLength={60} className="input mt-1.5" />
          <label className="label mt-4" htmlFor="tier-price">Monthly price (EGP)</label>
          <input id="tier-price" type="number" inputMode="decimal" min="1" step="0.01"
            value={tierPrice} onChange={(e) => setTierPrice(e.target.value)} placeholder="50" className="input mt-1.5" />
          <label className="label mt-4" htmlFor="tier-perks">Perks <span className="font-normal muted">(one per line)</span></label>
          <textarea id="tier-perks" value={tierPerks} onChange={(e) => setTierPerks(e.target.value)} rows={4}
            placeholder={'Subscribers-only posts\nEarly access to new reels\nMonthly shout-out'}
            className="input mt-1.5 resize-none" />
          <button type="button" onClick={() => void saveTier()} disabled={tierBusy}
            className="btn-primary mt-5 w-full !py-2.5 disabled:opacity-50">
            {tierBusy ? 'Saving…' : tierModal.tier ? 'Save changes' : 'Create tier'}
          </button>
        </Modal>
      )}

      {/* Tier delete confirm */}
      {tierDelete && (
        <Modal title="Delete this tier?" onClose={() => setTierDelete(null)}>
          <p className="text-sm leading-relaxed muted">
            “{tierDelete.name}” will no longer be offered to new subscribers. Existing subscribers
            keep their access until their current period ends.
          </p>
          <div className="mt-5 flex gap-2.5">
            <button type="button" onClick={() => setTierDelete(null)} disabled={tierBusy} className="btn-secondary flex-1 !py-2.5">Keep tier</button>
            <button type="button" onClick={() => void removeTier()} disabled={tierBusy} className="btn-danger flex-1 !py-2.5 disabled:opacity-50">
              {tierBusy ? 'Deleting…' : 'Delete tier'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}

/* ---------------- admin finance panel ---------------- */

function summaryValue(key: string, value: number): string {
  if (key.includes('piastres')) return formatEGP(value)
  if (key.includes('percent')) return `${value}%`
  return value.toLocaleString()
}

function AdminFinance({ onChanged }: { onChanged: () => void }) {
  const { user } = useAuth()
  const { toast } = useToast()
  const [revealed, setRevealed] = useState<Record<number, string>>({})
  const [admin, setAdmin] = useState<MonetizationAdmin | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busyKey, setBusyKey] = useState('')

  // Settings form (strings; converted on save)
  const [form, setForm] = useState<Record<string, string>>({})
  const [programEnabled, setProgramEnabled] = useState(true)
  const [settingsBusy, setSettingsBusy] = useState(false)

  // Package / gift CRUD modal
  const [editModal, setEditModal] = useState<{ kind: 'package' | 'gift'; item: CoinPackage | GiftItem | null } | null>(null)
  const [editName, setEditName] = useState('')
  const [editCoins, setEditCoins] = useState('')
  const [editPrice, setEditPrice] = useState('')
  const [editEmoji, setEditEmoji] = useState('')
  const [editBusy, setEditBusy] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<{ kind: 'package' | 'gift'; item: CoinPackage | GiftItem } | null>(null)

  const loadAdmin = useCallback(async () => {
    try {
      const d = await monetizationApi.admin()
      setAdmin(d)
      setError('')
      const s = d.settings
      setForm({
        platform_cut_percent: String(s.platform_cut_percent ?? ''),
        coin_value_piastres: String(s.coin_value_piastres ?? ''),
        view_rate_piastres_per_1000: String(s.view_rate_piastres_per_1000 ?? ''),
        pool_monthly_egp: String((s.pool_monthly_piastres ?? 0) / 100),
        min_followers: String(s.min_followers ?? ''),
        min_views: String(s.min_views ?? ''),
        min_payout_egp: String((s.min_payout_piastres ?? 0) / 100),
      })
      setProgramEnabled(!!s.program_enabled)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load admin finance')
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { void loadAdmin() }, [loadAdmin])

  const refresh = async () => { await loadAdmin(); onChanged() }

  const act = async (key: string, run: () => Promise<unknown>, success: string) => {
    setBusyKey(key)
    try {
      await run()
      toast(success, 'success')
      await refresh()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Action failed', 'error')
    } finally {
      setBusyKey('')
    }
  }

  const saveSettings = async () => {
    const num = (k: string) => Number(form[k])
    const fields = ['platform_cut_percent', 'coin_value_piastres', 'view_rate_piastres_per_1000', 'pool_monthly_egp', 'min_followers', 'min_views', 'min_payout_egp']
    if (fields.some((k) => !Number.isFinite(num(k)) || num(k) < 0)) {
      toast('All settings must be numbers of 0 or more', 'error')
      return
    }
    if (num('platform_cut_percent') > 100) { toast('Platform cut cannot exceed 100%', 'error'); return }
    setSettingsBusy(true)
    try {
      await monetizationApi.adminUpdateSettings({
        platform_cut_percent: num('platform_cut_percent'),
        coin_value_piastres: Math.round(num('coin_value_piastres')),
        view_rate_piastres_per_1000: Math.round(num('view_rate_piastres_per_1000')),
        pool_monthly_piastres: Math.round(num('pool_monthly_egp') * 100),
        min_followers: Math.round(num('min_followers')),
        min_views: Math.round(num('min_views')),
        min_payout_piastres: Math.round(num('min_payout_egp') * 100),
        program_enabled: programEnabled,
      })
      toast('Monetization settings saved', 'success')
      await refresh()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save settings', 'error')
    } finally {
      setSettingsBusy(false)
    }
  }

  const openEdit = (kind: 'package' | 'gift', item: CoinPackage | GiftItem | null) => {
    setEditModal({ kind, item })
    setEditName(item?.name ?? '')
    setEditCoins(item ? String(item.coins) : '')
    setEditPrice(item && kind === 'package' ? String((item as CoinPackage).price_piastres / 100) : '')
    setEditEmoji(item && kind === 'gift' ? (item as GiftItem).emoji : '')
  }

  const saveEdit = async () => {
    if (!editModal) return
    const coins = Number(editCoins)
    if (!editName.trim()) { toast('Enter a name', 'error'); return }
    if (!Number.isFinite(coins) || coins <= 0) { toast('Enter a coin amount above 0', 'error'); return }
    setEditBusy(true)
    try {
      if (editModal.kind === 'package') {
        const price = Number(editPrice)
        if (!Number.isFinite(price) || price <= 0) { toast('Enter a price in EGP', 'error'); setEditBusy(false); return }
        const body = { name: editName.trim(), coins: Math.round(coins), price_piastres: Math.round(price * 100) }
        if (editModal.item) await monetizationApi.adminUpdatePackage(editModal.item.id, body)
        else await monetizationApi.adminCreatePackage(body)
      } else {
        if (!editEmoji.trim()) { toast('Enter an emoji for the gift', 'error'); setEditBusy(false); return }
        const body = { name: editName.trim(), emoji: editEmoji.trim(), coins: Math.round(coins) }
        if (editModal.item) await monetizationApi.adminUpdateGift(editModal.item.id, body)
        else await monetizationApi.adminCreateGift(body)
      }
      toast(editModal.item ? 'Saved' : 'Created', 'success')
      setEditModal(null)
      await refresh()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save', 'error')
    } finally {
      setEditBusy(false)
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setEditBusy(true)
    try {
      if (deleteTarget.kind === 'package') await monetizationApi.adminDeletePackage(deleteTarget.item.id)
      else await monetizationApi.adminDeleteGift(deleteTarget.item.id)
      toast('Deleted', 'success')
      setDeleteTarget(null)
      await refresh()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not delete', 'error')
    } finally {
      setEditBusy(false)
    }
  }

  if (loading) {
    return (
      <Section id="admin-finance" icon={<IconShield size={20} />} title="Admin finance" sub="Platform monetization controls">
        <Spinner label="Loading finance…" />
      </Section>
    )
  }
  if (error || !admin) {
    return (
      <Section id="admin-finance" icon={<IconShield size={20} />} title="Admin finance" sub="Platform monetization controls">
        <ErrorState message={error || 'Could not load admin finance'} onRetry={() => { setLoading(true); void loadAdmin() }} />
      </Section>
    )
  }

  const summaryEntries = Object.entries(admin.summary ?? {}).filter(([k, v]) => typeof v === 'number' && !k.endsWith('_egp'))
  const chart = admin.chart ?? []
  const chartKeys = chart.length
    ? Object.keys(chart[0]).filter((k) => k !== 'date' && chart.some((p) => typeof p[k] === 'number'))
    : []
  const chartKey = chartKeys.find((k) => /total|revenue|amount|earned|piastres/i.test(k)) ?? chartKeys[0]
  const chartMax = chartKey ? Math.max(...chart.map((p) => Number(p[chartKey]) || 0), 1) : 1
  const pendingTotal = admin.pending.topups.length + admin.pending.subscriptions.length + admin.pending.payouts.length

  const queueRow = (
    key: string,
    user: Parameters<typeof Avatar>[0]['user'],
    title: ReactNode,
    detail: string,
    actions: { label: string; danger?: boolean; primary?: boolean; run: () => Promise<unknown>; success: string }[],
  ) => (
    <li key={key} className="flex flex-wrap items-center gap-3 py-3">
      <Avatar user={user} size={38} link />
      <span className="min-w-0 flex-1 basis-40">
        <span className="block truncate text-sm font-semibold">{title}</span>
        <span className="block truncate text-xs faint">{detail}</span>
      </span>
      <span className="flex shrink-0 gap-2">
        {actions.map((a) => (
          <button key={a.label} type="button" disabled={busyKey !== ''}
            onClick={() => void act(`${key}-${a.label}`, a.run, a.success)}
            className={`${a.primary ? 'btn-primary' : a.danger ? 'btn-danger-soft' : 'btn-secondary'} !px-3.5 !py-1.5 !text-[13px] disabled:opacity-50`}>
            {busyKey === `${key}-${a.label}` ? 'Working…' : a.label}
          </button>
        ))}
      </span>
    </li>
  )

  const settingField = (key: string, label: string, hint?: string) => (
    <div>
      <label className="label" htmlFor={`admin-${key}`}>{label}</label>
      <input id={`admin-${key}`} type="number" inputMode="decimal" min="0" step="any"
        value={form[key] ?? ''} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
        className="input mt-1.5" />
      {hint && <p className="mt-1 text-xs muted">{hint}</p>}
    </div>
  )

  return (
    <Section id="admin-finance" icon={<IconShield size={20} />} title="Admin finance"
      sub="Revenue, pending payments and monetization settings"
      action={pendingTotal > 0
        ? <span className="badge-count shrink-0" title="Pending items">{pendingTotal > 99 ? '99+' : pendingTotal}</span>
        : undefined}>
      {/* Summary */}
      {summaryEntries.length > 0 && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {summaryEntries.map(([key, value]) => (
            <div key={key} className="rounded-2xl border border-line/90 bg-surface-2/40 px-4 py-3.5 dark:border-zinc-800 dark:bg-white/[0.03]">
              <p className="truncate text-xs font-semibold uppercase tracking-wide muted">{key.replace(/_/g, ' ').replace(/ piastres$/, '')}</p>
              <p className="mt-0.5 truncate text-lg font-extrabold tabular-nums tracking-tight">{summaryValue(key, value)}</p>
            </div>
          ))}
        </div>
      )}

      {/* 14-day chart */}
      {chart.length > 0 && chartKey && (
        <div className="mt-5">
          <h3 className="text-sm font-extrabold tracking-tight">
            Last {chart.length} days · {chartKey.replace(/_/g, ' ').replace(/ piastres$/, '')}
          </h3>
          <div className="mt-3 flex h-32 items-end gap-1.5" role="img"
            aria-label={`Bar chart of ${chartKey.replace(/_/g, ' ')} over the last ${chart.length} days`}>
            {chart.map((point, i) => {
              const value = Number(point[chartKey]) || 0
              const pct = Math.max(3, Math.round((value / chartMax) * 100))
              return (
                <div key={point.date ?? i} className="group flex min-w-0 flex-1 flex-col items-center gap-1.5 self-stretch justify-end"
                  title={`${point.date}: ${summaryValue(chartKey, value)}`}>
                  <span className="text-[10px] font-bold tabular-nums muted opacity-0 transition-opacity group-hover:opacity-100">
                    {summaryValue(chartKey, value)}
                  </span>
                  <div className="w-full origin-bottom animate-bar-grow rounded-t-lg bg-gradient-to-t from-brand-600 to-accent-500 transition-all group-hover:from-brand-500 group-hover:to-accent-400"
                    style={{ height: `${pct}%`, animationDelay: `${i * 40}ms` }} />
                  <span className="w-full truncate text-center text-[10px] font-medium tabular-nums faint">
                    {String(point.date ?? '').slice(5)}
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Pending queues */}
      <div className="mt-6 space-y-5">
        <div>
          <h3 className="text-sm font-extrabold tracking-tight">Pending coin top-ups ({admin.pending.topups.length})</h3>
          {admin.pending.topups.length === 0 ? <p className="mt-1.5 text-sm muted">Nothing waiting.</p> : (
            <ul className="divide-y divide-line/60 dark:divide-zinc-800">
              {admin.pending.topups.map((t) => queueRow(
                `topup-${t.id}`, t.user,
                <>{t.user ? <NameWithBadge user={t.user} /> : 'User'} · {(t.coins ?? t.package?.coins)?.toLocaleString() ?? '—'} coins</>,
                `${formatEGP(t.price_piastres ?? t.amount_piastres ?? t.package?.price_piastres)}${t.txn_ref ? ` · Txn ${t.txn_ref}` : ''}${t.created_at ? ` · ${timeAgo(t.created_at)}` : ''}`,
                [
                  { label: 'Approve', primary: true, run: () => monetizationApi.adminTopupAction(t.id, 'approve'), success: 'Top-up approved — coins credited' },
                  { label: 'Reject', danger: true, run: () => monetizationApi.adminTopupAction(t.id, 'reject'), success: 'Top-up rejected' },
                ],
              ))}
            </ul>
          )}
        </div>

        <div>
          <h3 className="text-sm font-extrabold tracking-tight">Pending subscriptions ({admin.pending.subscriptions.length})</h3>
          {admin.pending.subscriptions.length === 0 ? <p className="mt-1.5 text-sm muted">Nothing waiting.</p> : (
            <ul className="divide-y divide-line/60 dark:divide-zinc-800">
              {admin.pending.subscriptions.map((s) => queueRow(
                `sub-${s.id}`, s.user,
                <>{s.user ? <NameWithBadge user={s.user} /> : 'User'} → {s.creator?.username ? `@${s.creator.username}` : 'creator'} · {s.tier?.name ?? 'Tier'}</>,
                `${formatEGP(s.price_piastres ?? (s.tier ? tierPricePiastres(s.tier) : 0))}${s.txn_ref ? ` · Txn ${s.txn_ref}` : ''}${s.created_at ? ` · ${timeAgo(s.created_at)}` : ''}`,
                [
                  { label: 'Approve', primary: true, run: () => monetizationApi.adminSubscriptionAction(s.id, 'approve'), success: 'Subscription approved' },
                  { label: 'Reject', danger: true, run: () => monetizationApi.adminSubscriptionAction(s.id, 'reject'), success: 'Subscription rejected' },
                ],
              ))}
            </ul>
          )}
        </div>

        <div>
          <h3 className="text-sm font-extrabold tracking-tight">Pending payouts ({admin.pending.payouts.length})</h3>
          {admin.pending.payouts.length === 0 ? <p className="mt-1.5 text-sm muted">Nothing waiting.</p> : (
            <ul className="divide-y divide-line/60 dark:divide-zinc-800">
              {admin.pending.payouts.map((p) => queueRow(
                `payout-${p.id}`, p.user,
                <>{p.user ? <NameWithBadge user={p.user} /> : 'Creator'} · {formatEGP(p.amount_piastres)} <StatusPill status={p.status} /></>,
                `${METHOD_LABELS[p.method] ?? p.method} · ${revealed[p.id] ?? p.account_number ?? ''}${p.account_name ? ` · ${p.account_name}` : ''}${p.created_at ? ` · ${timeAgo(p.created_at)}` : ''}`,
                [
                  ...(user?.role === 'super_admin' && !revealed[p.id]
                    ? [{
                        label: 'Reveal number',
                        run: async () => {
                          const full = await monetizationApi.adminRevealPayout(p.id)
                          if (full.account_number) setRevealed((r) => ({ ...r, [p.id]: full.account_number as string }))
                        },
                        success: 'Account number revealed (audited)',
                      }]
                    : []),
                  ...(p.status === 'approved'
                    ? [{ label: 'Mark paid', primary: true, run: () => monetizationApi.adminPayoutAction(p.id, 'paid' as const), success: 'Payout marked as paid' }]
                    : [{ label: 'Approve', primary: true, run: () => monetizationApi.adminPayoutAction(p.id, 'approve' as const), success: 'Payout approved — send the money, then mark it paid' }]),
                  { label: 'Reject', danger: true, run: () => monetizationApi.adminPayoutAction(p.id, 'reject' as const), success: 'Payout rejected — funds returned' },
                ],
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Settings */}
      <div className="mt-6 border-t border-line/70 pt-5 dark:border-zinc-800">
        <h3 className="text-sm font-extrabold tracking-tight">Monetization settings</h3>
        <div className="mt-3 grid gap-3.5 sm:grid-cols-2">
          {settingField('platform_cut_percent', 'Platform cut (%)', 'Share the platform keeps from gifts & subscriptions')}
          {settingField('coin_value_piastres', 'Coin value (piastres)', 'What 1 coin is worth to a creator (100 = EGP 1)')}
          {settingField('view_rate_piastres_per_1000', 'View rate (piastres / 1,000 views)')}
          {settingField('pool_monthly_egp', 'Monthly rewards pool (EGP)')}
          {settingField('min_followers', 'Program minimum followers')}
          {settingField('min_views', 'Program minimum total views')}
          {settingField('min_payout_egp', 'Minimum payout (EGP)')}
          <label className="flex cursor-pointer items-center justify-between gap-3 self-end pb-1 text-sm">
            <span className="font-semibold">Creator monetization enabled</span>
            <input type="checkbox" checked={programEnabled} onChange={(e) => setProgramEnabled(e.target.checked)}
              className="relative h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-zinc-300 transition-colors duration-200 checked:bg-brand-600 dark:bg-zinc-700 dark:checked:bg-brand-500 after:absolute after:left-0.5 after:top-0.5 after:h-5 after:w-5 after:rounded-full after:bg-white after:shadow after:transition-transform after:duration-200 checked:after:translate-x-5" />
          </label>
        </div>
        <p className="mt-4 rounded-2xl bg-surface-2/70 px-4 py-3 text-[13px] leading-relaxed muted ring-1 ring-inset ring-zinc-900/[0.04] dark:bg-white/[0.05] dark:ring-white/[0.06]">
          Payment instructions shown to buyers are shared with verification — edit them in
          Admin → Verification settings.
        </p>
        <button type="button" onClick={() => void saveSettings()} disabled={settingsBusy}
          className="btn-primary mt-4 px-6 !py-2.5 disabled:opacity-50">
          {settingsBusy ? 'Saving…' : 'Save settings'}
        </button>
      </div>

      {/* Packages & gifts CRUD */}
      <div className="mt-6 grid gap-5 border-t border-line/70 pt-5 dark:border-zinc-800 sm:grid-cols-2">
        <div>
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-extrabold tracking-tight">Coin packages</h3>
            <button type="button" onClick={() => openEdit('package', null)} className="btn-secondary !px-3 !py-1.5 !text-[13px]">
              <IconPlus size={14} strokeWidth={2.4} /> Add
            </button>
          </div>
          {admin.packages.length === 0 ? <p className="mt-2 text-sm muted">No packages yet.</p> : (
            <ul className="mt-2 divide-y divide-line/60 dark:divide-zinc-800">
              {admin.packages.map((pkg) => (
                <li key={pkg.id} className="flex items-center gap-2 py-2.5 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 truncate font-semibold">{pkg.name}{pkg.active === false && <StatusPill status="inactive" />}</span>
                    <span className="block text-xs faint">{pkg.coins.toLocaleString()} coins · {formatEGP(pkg.price_piastres)}</span>
                  </span>
                  <button type="button" onClick={() => openEdit('package', pkg)} aria-label={`Edit ${pkg.name}`} className="icon-btn !p-1.5"><IconEdit size={15} /></button>
                  <button type="button" onClick={() => setDeleteTarget({ kind: 'package', item: pkg })} aria-label={`Delete ${pkg.name}`} className="icon-btn !p-1.5 hover:!bg-rose-500/10 hover:!text-rose-600 dark:hover:!text-rose-400"><IconTrash size={15} /></button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-extrabold tracking-tight">Gifts catalog</h3>
            <button type="button" onClick={() => openEdit('gift', null)} className="btn-secondary !px-3 !py-1.5 !text-[13px]">
              <IconPlus size={14} strokeWidth={2.4} /> Add
            </button>
          </div>
          {admin.gifts.length === 0 ? <p className="mt-2 text-sm muted">No gifts yet.</p> : (
            <ul className="mt-2 divide-y divide-line/60 dark:divide-zinc-800">
              {admin.gifts.map((gift) => (
                <li key={gift.id} className="flex items-center gap-2 py-2.5 text-sm">
                  <span className="text-2xl leading-none" aria-hidden>{gift.emoji}</span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 truncate font-semibold">{gift.name}{gift.active === false && <StatusPill status="inactive" />}</span>
                    <span className="block text-xs faint">{gift.coins.toLocaleString()} coins</span>
                  </span>
                  <button type="button" onClick={() => openEdit('gift', gift)} aria-label={`Edit ${gift.name}`} className="icon-btn !p-1.5"><IconEdit size={15} /></button>
                  <button type="button" onClick={() => setDeleteTarget({ kind: 'gift', item: gift })} aria-label={`Delete ${gift.name}`} className="icon-btn !p-1.5 hover:!bg-rose-500/10 hover:!text-rose-600 dark:hover:!text-rose-400"><IconTrash size={15} /></button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Package / gift edit modal */}
      {editModal && (
        <Modal title={`${editModal.item ? 'Edit' : 'Add'} ${editModal.kind === 'package' ? 'coin package' : 'gift'}`}
          onClose={() => setEditModal(null)}>
          {editModal.kind === 'gift' && (
            <>
              <label className="label" htmlFor="edit-emoji">Emoji</label>
              <input id="edit-emoji" value={editEmoji} onChange={(e) => setEditEmoji(e.target.value)}
                placeholder="🎁" maxLength={8} className="input mt-1.5 text-center text-2xl" />
            </>
          )}
          <label className="label mt-4" htmlFor="edit-name">Name</label>
          <input id="edit-name" value={editName} onChange={(e) => setEditName(e.target.value)}
            placeholder={editModal.kind === 'package' ? 'e.g. Starter pack' : 'e.g. Rose'} maxLength={60} className="input mt-1.5" />
          <label className="label mt-4" htmlFor="edit-coins">{editModal.kind === 'package' ? 'Coins in package' : 'Cost (coins)'}</label>
          <input id="edit-coins" type="number" inputMode="numeric" min="1" step="1"
            value={editCoins} onChange={(e) => setEditCoins(e.target.value)} placeholder="100" className="input mt-1.5" />
          {editModal.kind === 'package' && (
            <>
              <label className="label mt-4" htmlFor="edit-price">Price (EGP)</label>
              <input id="edit-price" type="number" inputMode="decimal" min="0.01" step="0.01"
                value={editPrice} onChange={(e) => setEditPrice(e.target.value)} placeholder="50" className="input mt-1.5" />
            </>
          )}
          <button type="button" onClick={() => void saveEdit()} disabled={editBusy}
            className="btn-primary mt-5 w-full !py-2.5 disabled:opacity-50">
            {editBusy ? 'Saving…' : editModal.item ? 'Save changes' : 'Create'}
          </button>
        </Modal>
      )}

      {deleteTarget && (
        <Modal title={`Delete “${deleteTarget.item.name}”?`} onClose={() => setDeleteTarget(null)}>
          <p className="text-sm leading-relaxed muted">
            This {deleteTarget.kind} will no longer be available to users. Past purchases and gifts are unaffected.
          </p>
          <div className="mt-5 flex gap-2.5">
            <button type="button" onClick={() => setDeleteTarget(null)} disabled={editBusy} className="btn-secondary flex-1 !py-2.5">
              <IconX size={15} /> Keep
            </button>
            <button type="button" onClick={() => void confirmDelete()} disabled={editBusy} className="btn-danger flex-1 !py-2.5 disabled:opacity-50">
              {editBusy ? 'Deleting…' : 'Delete'}
            </button>
          </div>
        </Modal>
      )}
    </Section>
  )
}
