import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import {
  formatEGP, monetizationApi,
  type Leaderboard, type LeaderboardEntry, type LevelInfo, type MonetizationHome, type MyLevels,
} from '../lib/monetization'
import { Avatar, NameWithBadge, fmtCount, timeAgo } from './ui'
import { IconChart, IconCheck, IconCoin, IconCrown, IconGift, IconTrophy, IconWallet } from './icons'

/**
 * Earn polish: creator/gifter levels with progress, creator +
 * supporter leaderboards, a 14-day earnings chart built from the real
 * ledger transactions, the gift catalog, and payout status timeline.
 * Everything renders only data the server returned — sections with no
 * data stay hidden instead of showing invented numbers.
 */

function Card({ icon, title, sub, children }: { icon: ReactNode; title: string; sub?: string; children: ReactNode }) {
  return (
    <section className="card scroll-mt-24 p-5 sm:p-6">
      <div className="flex items-center gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-brand-500/10 text-brand-600 dark:bg-brand-500/15 dark:text-brand-300">{icon}</span>
        <span className="min-w-0">
          <h2 className="section-title !text-[17px] leading-tight">{title}</h2>
          {sub && <span className="block text-xs muted">{sub}</span>}
        </span>
      </div>
      <div className="mt-4">{children}</div>
    </section>
  )
}

function LevelCard({ kind, info, gradient }: { kind: string; info: LevelInfo; gradient: string }) {
  const pct = info.progressPercent ?? 0
  return (
    <div className={`relative overflow-hidden rounded-2xl bg-gradient-to-br ${gradient} p-4 text-white shadow-sm`}>
      <span aria-hidden className="pointer-events-none absolute -right-8 -top-10 h-32 w-32 rounded-full bg-white/15 blur-xl" />
      <div className="relative">
        <p className="text-[11px] font-extrabold uppercase tracking-wider text-white/75">{kind} level</p>
        <p className="mt-1 flex items-baseline gap-2">
          <span className="text-3xl font-extrabold tabular-nums tracking-tight">{info.level}</span>
          <span className="truncate text-sm font-bold text-white/90">{info.name}</span>
        </p>
        {info.progressPercent !== null ? (
          <>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-black/25" role="progressbar"
              aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${kind} level progress`}>
              <div className="h-full rounded-full bg-white transition-all duration-700" style={{ width: `${pct}%` }} />
            </div>
            <p className="mt-1.5 text-xs font-semibold text-white/85">
              {info.pointsToNext !== null && info.pointsToNext > 0
                ? `${info.pointsToNext.toLocaleString()} points to ${info.nextLevelName ?? `level ${info.level + 1}`}`
                : info.nextLevelName
                  ? `Next: ${info.nextLevelName}`
                  : 'Top level reached'}
              {info.points !== null ? ` · ${info.points.toLocaleString()} points` : ''}
            </p>
          </>
        ) : info.points !== null ? (
          <p className="mt-2 text-xs font-semibold text-white/85">{info.points.toLocaleString()} points</p>
        ) : null}
      </div>
    </div>
  )
}

function LeaderboardList({ title, entries, empty }: { title: string; entries: LeaderboardEntry[]; empty: string }) {
  return (
    <div className="min-w-0">
      <h3 className="text-sm font-extrabold tracking-tight">{title}</h3>
      {entries.length === 0 ? (
        <p className="mt-2 rounded-2xl bg-surface-2/60 px-4 py-4 text-center text-sm muted dark:bg-white/[0.04]">{empty}</p>
      ) : (
        <ol className="mt-2 space-y-1">
          {entries.slice(0, 10).map((entry, i) => (
            <li key={`${entry.user.id}-${entry.user.username}-${i}`}>
              <Link to={entry.user.username ? `/profile/${entry.user.username}` : '#'}
                className="flex items-center gap-2.5 rounded-2xl px-2 py-2 transition-colors hover:bg-zinc-900/[0.04] dark:hover:bg-white/[0.05]">
                <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-extrabold tabular-nums ${
                  i === 0 ? 'bg-amber-400 text-white' : i === 1 ? 'bg-zinc-300 text-zinc-700' : i === 2 ? 'bg-amber-700/80 text-white' : 'text-ink-3 dark:text-zinc-500'}`}>
                  {i + 1}
                </span>
                <Avatar user={entry.user} size={34} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 truncate text-sm font-bold">
                    <NameWithBadge user={entry.user} badgeSize={13} />
                    {entry.level !== null && (
                      <span className="shrink-0 rounded-full bg-brand-50 px-1.5 py-px text-[10px] font-extrabold text-brand-700 ring-1 ring-inset ring-brand-100 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20">
                        Lv {entry.level}
                      </span>
                    )}
                  </span>
                  {entry.user.username && <span className="block truncate text-xs faint">@{entry.user.username}</span>}
                </span>
                <span className="shrink-0 text-right text-sm font-extrabold tabular-nums">
                  {entry.coins !== null && entry.coins > 0 ? (
                    <span className="flex items-center gap-1 text-amber-600 dark:text-amber-400">
                      <IconCoin size={14} /> {fmtCount(entry.coins)}
                    </span>
                  ) : entry.earningsPiastres !== null ? formatEGP(entry.earningsPiastres)
                    : entry.giftsCount !== null ? `${fmtCount(entry.giftsCount)} gifts` : ''}
                </span>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

/** Last-14-days positive ledger earnings, bucketed by local day. */
function EarningsChart({ data }: { data: MonetizationHome }) {
  const [serverDays, setServerDays] = useState<{ day: string; totalPiastres: number }[] | null>(null)
  useEffect(() => {
    let alive = true
    monetizationApi.earningsChart(14)
      .then((rows) => { if (alive && rows.length) setServerDays(rows) })
      .catch(() => { /* fall back to ledger transactions below */ })
    return () => { alive = false }
  }, [])
  const days = useMemo(() => {
    if (serverDays) {
      return serverDays.map((r) => ({
        key: r.day,
        label: new Date(`${r.day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'narrow' }),
        value: r.totalPiastres,
      }))
    }
    const buckets = new Map<string, number>()
    const labels: { key: string; label: string; value: number }[] = []
    for (let i = 13; i >= 0; i--) {
      const d = new Date()
      d.setHours(0, 0, 0, 0)
      d.setDate(d.getDate() - i)
      const key = d.toDateString()
      buckets.set(key, 0)
      labels.push({ key, label: d.toLocaleDateString('en-US', { weekday: 'narrow' }), value: 0 })
    }
    for (const tx of data.transactions) {
      if (!tx.created_at) continue
      const amount = tx.amount_piastres ?? 0
      if (amount <= 0) continue
      const key = new Date(tx.created_at).toDateString()
      if (buckets.has(key)) buckets.set(key, (buckets.get(key) ?? 0) + amount)
    }
    return labels.map((l) => ({ ...l, value: buckets.get(l.key) ?? 0 }))
  }, [data.transactions, serverDays])
  const max = Math.max(...days.map((d) => d.value), 1)
  const total = days.reduce((n, d) => n + d.value, 0)
  if (total <= 0) return null
  return (
    <Card icon={<IconChart size={20} />} title="Earnings — last 14 days"
      sub={`${formatEGP(total)} earned in this period`}>
      <div className="flex h-36 items-end gap-1.5 sm:gap-2" role="img"
        aria-label={`Earnings chart, ${formatEGP(total)} over the last 14 days`}>
        {days.map((d, i) => (
          <div key={d.key} className="group flex min-w-0 flex-1 flex-col items-center gap-1.5">
            <span className="text-[10px] font-bold tabular-nums text-ink-3 opacity-0 transition-opacity group-hover:opacity-100 dark:text-zinc-400">
              {d.value > 0 ? formatEGP(d.value).replace('EGP ', '') : ''}
            </span>
            <div className="flex w-full items-end" style={{ height: '96px' }}>
              <div
                className={`w-full origin-bottom animate-bar-grow rounded-t-lg transition-all group-hover:brightness-110 ${
                  i === days.length - 1 ? 'bg-gradient-to-t from-rose-500 to-amber-400' : 'bg-gradient-to-t from-brand-600 to-accent-500'}`}
                style={{ height: `${Math.max(3, Math.round((d.value / max) * 100))}%`, animationDelay: `${i * 40}ms` }}
                title={`${d.key}: ${formatEGP(d.value)}`} />
            </div>
            <span className={`text-[10px] font-bold ${i === days.length - 1 ? 'text-rose-500' : 'text-ink-3 dark:text-zinc-500'}`}>{d.label}</span>
          </div>
        ))}
      </div>
    </Card>
  )
}

const PAYOUT_STEPS = ['Requested', 'In review', 'Paid'] as const

function PayoutTimeline({ data }: { data: MonetizationHome }) {
  if (data.payouts.length === 0) return null
  return (
    <Card icon={<IconWallet size={20} />} title="Payout timeline" sub="Where each withdrawal stands">
      <ul className="space-y-4">
        {data.payouts.slice(0, 5).map((p) => {
          const status = p.status.toLowerCase()
          const rejected = ['rejected', 'cancelled', 'canceled', 'failed'].includes(status)
          const step = rejected ? -1
            : ['paid', 'completed', 'sent'].includes(status) ? 2
              : ['approved', 'processing', 'in_review', 'review'].includes(status) ? 1 : 0
          return (
            <li key={p.id} className="rounded-2xl bg-surface-2/60 p-4 dark:bg-white/[0.04]">
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-extrabold tabular-nums">{formatEGP(p.amount_piastres)}</span>
                <span className="text-xs muted">
                  {p.method.replace(/_/g, ' ')}{p.created_at ? ` · ${timeAgo(p.created_at)} ago` : ''}
                </span>
              </div>
              {rejected ? (
                <p className="mt-2 text-sm font-semibold text-rose-600 dark:text-rose-400">
                  {status.replace(/_/g, ' ')} — the amount was returned to your earnings.
                </p>
              ) : (
                <ol className="mt-3 flex items-center" aria-label={`Payout status: ${PAYOUT_STEPS[Math.max(0, step)]}`}>
                  {PAYOUT_STEPS.map((label, i) => (
                    <li key={label} className={`flex items-center ${i < PAYOUT_STEPS.length - 1 ? 'flex-1' : ''}`}>
                      <span className="flex flex-col items-center gap-1">
                        <span className={`flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-extrabold transition-colors ${
                          i <= step ? 'bg-emerald-500 text-white' : 'bg-zinc-200 text-zinc-500 dark:bg-zinc-700 dark:text-zinc-400'}`}>
                          {i < step || (i === step && step === 2) ? <IconCheck size={12} strokeWidth={3} /> : i + 1}
                        </span>
                        <span className={`whitespace-nowrap text-[10px] font-bold ${i <= step ? 'text-emerald-600 dark:text-emerald-400' : 'text-ink-3 dark:text-zinc-500'}`}>
                          {label}
                        </span>
                      </span>
                      {i < PAYOUT_STEPS.length - 1 && (
                        <span className={`mx-1.5 mb-4 h-0.5 flex-1 rounded-full ${i < step ? 'bg-emerald-500' : 'bg-zinc-200 dark:bg-zinc-700'}`} aria-hidden />
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </li>
          )
        })}
      </ul>
    </Card>
  )
}

export default function EarnExtras({ data }: { data: MonetizationHome }) {
  const [levels, setLevels] = useState<MyLevels | null>(null)
  const [board, setBoard] = useState<Leaderboard | null>(null)

  useEffect(() => {
    let alive = true
    monetizationApi.levels().then((d) => { if (alive) setLevels(d) }).catch(() => {})
    monetizationApi.leaderboard().then((d) => { if (alive) setBoard(d) }).catch(() => {})
    return () => { alive = false }
  }, [])

  const hasLevels = !!(levels?.creator || levels?.gifter)
  const hasBoard = !!(board && (board.creators.length > 0 || board.supporters.length > 0))

  return (
    <>
      {hasLevels && (
        <div className="grid gap-3 sm:grid-cols-2">
          {levels?.creator && <LevelCard kind="Creator" info={levels.creator} gradient="from-brand-700 via-brand-600 to-accent-600" />}
          {levels?.gifter && <LevelCard kind="Gifter" info={levels.gifter} gradient="from-amber-500 via-orange-500 to-rose-500" />}
        </div>
      )}

      <EarningsChart data={data} />

      {hasBoard && board && (
        <Card icon={<IconTrophy size={20} />} title="Leaderboards" sub="Top creators and their biggest supporters">
          <div className="grid gap-6 sm:grid-cols-2">
            <LeaderboardList title="🏆 Top creators" entries={board.creators} empty="No creator earnings yet — gifts and view rewards will rank creators here." />
            <LeaderboardList title="🎁 Top supporters" entries={board.supporters} empty="No gifts sent yet — be the first supporter on the board." />
          </div>
        </Card>
      )}

      {data.gifts.length > 0 && (
        <Card icon={<IconGift size={20} />} title="Gift catalog" sub="Send these from any profile, reel or live room">
          <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4">
            {data.gifts.map((gift, i) => (
              <div key={gift.id}
                style={{ animationDelay: `${Math.min(i, 11) * 40}ms` }}
                className="group flex animate-pop-in flex-col items-center gap-1 rounded-2xl border border-line/90 bg-surface-2/50 px-2 py-3.5 text-center transition-all duration-150 hover:-translate-y-0.5 hover:border-amber-300 hover:bg-amber-50 hover:shadow-lift dark:border-zinc-800 dark:bg-white/[0.03] dark:hover:border-amber-500/40 dark:hover:bg-amber-500/10">
                <span className="text-4xl leading-none transition-transform duration-200 group-hover:-translate-y-1 group-hover:scale-125 group-hover:-rotate-6" aria-hidden>
                  {gift.emoji}
                </span>
                <span className="mt-1 w-full truncate text-[13px] font-bold tracking-tight">{gift.name}</span>
                <span className="inline-flex items-center gap-1 text-xs font-semibold tabular-nums text-amber-600 dark:text-amber-400">
                  <IconCoin size={13} /> {gift.coins.toLocaleString()}
                </span>
              </div>
            ))}
          </div>
          <p className="mt-3 flex items-center justify-center gap-1.5 text-center text-xs muted">
            <IconCrown size={14} className="text-amber-500" />
            Creators earn from every gift — live gifts land in their wallet instantly.
          </p>
        </Card>
      )}

      <PayoutTimeline data={data} />
    </>
  )
}
