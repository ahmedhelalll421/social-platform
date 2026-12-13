import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, mediaUrl, request } from '../lib/api'
import { adsApi, type AdCampaign, type AdCampaignStats, type AdPlacement } from '../lib/ads'
import { liveApi, type LiveSession } from '../lib/live'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { LiveBadge } from '../components/LiveBits'
import { EmptyState, ErrorState, Spinner, fmtCount } from '../components/ui'
import {
  IconChart, IconCheck, IconCoin, IconEye, IconImage, IconLive, IconMegaphone,
  IconPauseCircle, IconPlayCircle, IconPlus, IconTarget,
} from '../components/icons'

const STATUS_STYLES: Record<string, string> = {
  active: 'bg-emerald-50 text-emerald-700 ring-emerald-100 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-500/20',
  running: 'bg-emerald-50 text-emerald-700 ring-emerald-100 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-500/20',
  approved: 'bg-emerald-50 text-emerald-700 ring-emerald-100 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-500/20',
  pending: 'bg-amber-50 text-amber-700 ring-amber-100 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/20',
  pending_review: 'bg-amber-50 text-amber-700 ring-amber-100 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/20',
  paused: 'bg-zinc-100 text-zinc-600 ring-zinc-200 dark:bg-white/[0.07] dark:text-zinc-300 dark:ring-white/10',
  rejected: 'bg-rose-50 text-rose-700 ring-rose-100 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-500/20',
  completed: 'bg-brand-50 text-brand-700 ring-brand-100 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20',
  ended: 'bg-zinc-100 text-zinc-600 ring-zinc-200 dark:bg-white/[0.07] dark:text-zinc-300 dark:ring-white/10',
}

function StatusPill({ status }: { status: string }) {
  const key = status.toLowerCase()
  return (
    <span className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[11px] font-bold capitalize ring-1 ring-inset ${STATUS_STYLES[key] ?? STATUS_STYLES.pending}`}>
      {key.replace(/_/g, ' ')}
    </span>
  )
}

const fmtEgp = (v: number | null | undefined) =>
  v === null || v === undefined ? '—' : `EGP ${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`

function CampaignCard({ campaign, onChanged }: { campaign: AdCampaign; onChanged: () => void }) {
  const { toast } = useToast()
  const [stats, setStats] = useState<AdCampaignStats | null>(null)
  const [statsOpen, setStatsOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const isActive = ['active', 'running', 'approved'].includes(campaign.status)
  const impressions = stats?.impressions ?? campaign.impressions
  const clicks = stats?.clicks ?? campaign.clicks
  const spent = stats?.spentEgp ?? campaign.spentEgp
  const budget = stats?.budgetEgp ?? campaign.budgetEgp
  const spentPct = budget && spent !== null && budget > 0 ? Math.min(100, Math.round((spent / budget) * 100)) : null
  const media = mediaUrl(campaign.mediaUrl)

  const toggleStats = async () => {
    const next = !statsOpen
    setStatsOpen(next)
    if (next && !stats) {
      try { setStats(await adsApi.campaignStats(campaign.id)) }
      catch (e) { toast(e instanceof Error ? e.message : 'Could not load campaign stats', 'error') }
    }
  }

  const setStatus = async (status: 'active' | 'paused') => {
    setBusy(true)
    try {
      await adsApi.setCampaignStatus(campaign.id, status)
      toast(status === 'paused' ? 'Campaign paused' : 'Campaign resumed', 'success')
      onChanged()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not update campaign', 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className="card overflow-hidden">
      <div className="flex gap-3.5 p-4 sm:p-5">
        {media ? (
          /\.(mp4|webm|mov)(\?|$)/i.test(media)
            ? <video src={media} muted playsInline preload="metadata" className="h-[72px] w-[72px] shrink-0 rounded-2xl object-cover ring-1 ring-line dark:ring-zinc-800" />
            : <img src={media} alt="" loading="lazy" className="h-[72px] w-[72px] shrink-0 rounded-2xl object-cover ring-1 ring-line dark:ring-zinc-800" />
        ) : (
          <span className="flex h-[72px] w-[72px] shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-600 to-accent-600 text-white">
            {campaign.type === 'boost_live' ? <IconLive size={30} /> : <IconMegaphone size={28} />}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <h3 className="min-w-0 truncate font-extrabold tracking-tight">{campaign.title}</h3>
            <StatusPill status={campaign.status} />
          </div>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium muted">
            <span>{campaign.type === 'boost_live' ? 'Boosted live' : 'Paid campaign'}</span>
            <span aria-hidden>·</span>
            <span className="capitalize">{campaign.placement} feed</span>
            {campaign.liveId ? <><span aria-hidden>·</span><LiveBadge /></> : null}
            {campaign.coins !== null && (
              <span className="flex items-center gap-0.5 font-bold text-amber-600 dark:text-amber-400">
                <IconCoin size={12} /> {campaign.coins.toLocaleString()} coins
              </span>
            )}
          </p>
          {campaign.body && <p className="mt-1 line-clamp-2 text-sm muted">{campaign.body}</p>}
          <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] font-semibold tabular-nums">
            <span className="flex items-center gap-1"><IconEye size={14} className="text-ink-3" /> {impressions === null ? '—' : fmtCount(impressions)} impressions</span>
            <span className="flex items-center gap-1"><IconTarget size={14} className="text-ink-3" /> {clicks === null ? '—' : fmtCount(clicks)} clicks</span>
            <span>{fmtEgp(spent)} spent{budget !== null ? ` of ${fmtEgp(budget)}` : ''}</span>
          </div>
          {spentPct !== null && (
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface-2 dark:bg-zinc-800" role="progressbar"
              aria-valuenow={spentPct} aria-valuemin={0} aria-valuemax={100} aria-label="Budget spent">
              <div className="h-full rounded-full bg-gradient-to-r from-brand-500 to-accent-500 transition-all duration-500" style={{ width: `${spentPct}%` }} />
            </div>
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-2 border-t border-line/70 px-4 py-3 dark:border-zinc-800 sm:px-5">
        <button type="button" onClick={() => void toggleStats()} aria-expanded={statsOpen} className="btn-secondary px-4 !py-2 text-[13px]">
          <IconChart size={15} /> {statsOpen ? 'Hide stats' : 'View stats'}
        </button>
        {campaign.liveId && (
          <Link to={`/live/${campaign.liveId}`} className="btn-secondary px-4 !py-2 text-[13px]">
            <IconLive size={15} className="text-rose-500" /> Open live
          </Link>
        )}
        <span className="ml-auto">
          {isActive ? (
            <button type="button" disabled={busy} onClick={() => void setStatus('paused')} className="btn-secondary px-4 !py-2 text-[13px]">
              <IconPauseCircle size={15} /> Pause
            </button>
          ) : campaign.status === 'paused' ? (
            <button type="button" disabled={busy} onClick={() => void setStatus('active')} className="btn-primary px-4 !py-2 text-[13px]">
              <IconPlayCircle size={15} /> Resume
            </button>
          ) : null}
        </span>
      </div>
      {statsOpen && (
        <div className="grid grid-cols-2 gap-2.5 border-t border-line/70 px-4 py-4 animate-fade-in dark:border-zinc-800 sm:grid-cols-4 sm:px-5">
          {[
            ['Impressions', impressions === null ? '—' : impressions.toLocaleString()],
            ['Clicks', clicks === null ? '—' : clicks.toLocaleString()],
            ['Click rate', stats?.ctr != null ? `${stats.ctr.toFixed(2)}%` : impressions && clicks !== null && impressions > 0 ? `${((clicks / impressions) * 100).toFixed(2)}%` : '—'],
            ['Remaining', fmtEgp(stats?.remainingEgp ?? (budget !== null && spent !== null ? Math.max(0, budget - spent) : null))],
          ].map(([label, value]) => (
            <div key={label} className="rounded-2xl bg-surface-2/70 px-3.5 py-3 dark:bg-white/[0.05]">
              <p className="text-base font-extrabold tabular-nums tracking-tight">{value}</p>
              <p className="text-[11px] font-semibold uppercase tracking-wide muted">{label}</p>
            </div>
          ))}
        </div>
      )}
    </article>
  )
}

function AdminReview() {
  const { toast } = useToast()
  const [rows, setRows] = useState<any[]>([])
  const [busy, setBusy] = useState<number | null>(null)
  const load = useCallback(async () => {
    try {
      const r: any = await request('/api/ads/admin/campaigns?status=pending')
      setRows(r.items ?? r.campaigns ?? [])
    } catch { /* admin only */ }
  }, [])
  useEffect(() => { void load() }, [load])
  const review = async (id: number, decision: 'approve' | 'reject') => {
    setBusy(id)
    try {
      await request(`/api/ads/admin/campaigns/${id}/${decision}`, { method: 'POST', body: {} })
      toast(decision === 'approve' ? 'Campaign approved and running' : 'Campaign rejected', 'success')
      void load()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not review campaign', 'error')
    } finally { setBusy(null) }
  }
  if (rows.length === 0) return null
  return (
    <section aria-label="Admin ad review" className="card p-4 sm:p-5">
      <h2 className="section-title !text-[17px]">Admin review — pending campaigns ({rows.length})</h2>
      <p className="mt-1 text-xs muted">Verify the payment transaction number arrived before approving.</p>
      <div className="mt-3 space-y-3">
        {rows.map((c: any) => (
          <div key={c.id} className="flex flex-wrap items-center gap-3 rounded-2xl bg-surface-2 p-3 dark:bg-zinc-800/60">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-bold">{c.title}</p>
              <p className="text-xs muted">
                {c.advertiser?.username ? `@${c.advertiser.username} · ` : ''}
                {fmtEgp(c.budget_egp ?? (c.budget_piastres != null ? c.budget_piastres / 100 : null))}
                {c.payment_txn ? ` · Txn ${c.payment_txn}` : ''} · {c.placement}
              </p>
            </div>
            <button type="button" disabled={busy === c.id} onClick={() => void review(c.id, 'approve')}
              className="btn-primary !px-4 !py-2 text-sm disabled:opacity-50">Approve</button>
            <button type="button" disabled={busy === c.id} onClick={() => void review(c.id, 'reject')}
              className="btn-ghost !px-4 !py-2 text-sm disabled:opacity-50">Reject</button>
          </div>
        ))}
      </div>
    </section>
  )
}

export default function Ads() {
  const { user } = useAuth()
  const { toast } = useToast()
  const [campaigns, setCampaigns] = useState<AdCampaign[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [myLives, setMyLives] = useState<LiveSession[]>([])

  // Create form
  const [type, setType] = useState<'paid' | 'boost_live'>('paid')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [mediaUrlValue, setMediaUrlValue] = useState<string | null>(null)
  const [mediaBusy, setMediaBusy] = useState(false)
  const [ctaLabel, setCtaLabel] = useState('Learn more')
  const [ctaUrl, setCtaUrl] = useState('')
  const [placement, setPlacement] = useState<AdPlacement | 'both'>('reels')
  const [mediaType, setMediaType] = useState<'image' | 'video' | undefined>(undefined)
  const [budgetEgp, setBudgetEgp] = useState('100')
  const [paymentTxn, setPaymentTxn] = useState('')
  const [coins, setCoins] = useState('100')
  const [liveId, setLiveId] = useState<number | null>(null)
  const [creating, setCreating] = useState(false)

  const load = useCallback(async () => {
    try {
      setCampaigns(await adsApi.myCampaigns())
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your campaigns')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])
  useEffect(() => {
    if (!user) return
    liveApi.list()
      .then((rows) => {
        const mine = rows.filter((l) => l.host.id === user.id)
        setMyLives(mine)
        if (mine[0]) setLiveId((prev) => prev ?? mine[0].id)
      })
      .catch(() => {})
  }, [user])

  const uploadMedia = async (file: File | undefined) => {
    if (!file) return
    setMediaBusy(true)
    try {
      const media = await api.uploadMedia(file, undefined, 'Uploading ad media…')
      setMediaUrlValue(media.url)
      setMediaType(file.type.startsWith('video/') ? 'video' : 'image')
      toast('Ad media uploaded', 'success')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not upload media', 'error')
    } finally {
      setMediaBusy(false)
    }
  }

  const create = async () => {
    if (!title.trim()) { toast('Give your campaign a title', 'error'); return }
    if (type === 'paid') {
      const budget = Number(budgetEgp)
      if (!Number.isFinite(budget) || budget <= 0) { toast('Enter a budget in EGP', 'error'); return }
      if (!paymentTxn.trim()) { toast('Enter the payment transaction number', 'error'); return }
    } else {
      const amount = Number(coins)
      if (!Number.isFinite(amount) || amount <= 0) { toast('Enter a coin budget', 'error'); return }
      if (!liveId) { toast('Go live first, then boost your room', 'error'); return }
    }
    setCreating(true)
    try {
      await adsApi.createCampaign({
        type,
        title: title.trim(),
        body: body.trim() || undefined,
        mediaUrl: mediaUrlValue,
        mediaType,
        ctaLabel: ctaLabel.trim() || undefined,
        ctaUrl: type === 'paid' ? ctaUrl.trim() || undefined : undefined,
        placement,
        ...(type === 'paid'
          ? { budgetEgp: Number(budgetEgp), paymentTxn: paymentTxn.trim() }
          : { liveId: liveId ?? undefined, coins: Math.round(Number(coins)) }),
      })
      toast(type === 'paid'
        ? 'Campaign submitted — it starts once your payment is confirmed'
        : 'Boost started — your live is being promoted', 'success')
      setTitle(''); setBody(''); setMediaUrlValue(null); setMediaType(undefined); setPaymentTxn(''); setCtaUrl('')
      await load()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not create campaign', 'error')
    } finally {
      setCreating(false)
    }
  }

  const totals = {
    impressions: campaigns.reduce((n, c) => n + (c.impressions ?? 0), 0),
    clicks: campaigns.reduce((n, c) => n + (c.clicks ?? 0), 0),
    spent: campaigns.reduce((n, c) => n + (c.spentEgp ?? 0), 0),
    active: campaigns.filter((c) => ['active', 'running', 'approved'].includes(c.status)).length,
  }
  const previewMedia = mediaUrl(mediaUrlValue)

  return (
    <div className="mx-auto max-w-3xl space-y-4 px-3 py-4 animate-fade-in sm:px-4 sm:py-6">
      <div className="relative overflow-hidden rounded-card bg-gradient-to-br from-brand-700 via-brand-600 to-accent-600 p-6 text-white shadow-brand sm:p-7">
        <span aria-hidden className="pointer-events-none absolute -right-10 -top-14 h-52 w-52 rounded-full bg-white/10 blur-2xl" />
        <div className="relative">
          <p className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-white/80">
            <IconMegaphone size={17} /> Ads manager
          </p>
          <h1 className="mt-2 text-2xl font-extrabold tracking-tight">Grow with sponsored posts &amp; boosted lives</h1>
          <div className="mt-5 grid grid-cols-4 gap-3">
            {[
              [String(totals.active), 'Active'],
              [fmtCount(totals.impressions), 'Impressions'],
              [fmtCount(totals.clicks), 'Clicks'],
              [fmtEgp(totals.spent), 'Spent'],
            ].map(([value, label]) => (
              <div key={label}>
                <p className="break-words text-lg font-extrabold tabular-nums tracking-tight sm:text-2xl">{value}</p>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-white/70">{label}</p>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Create campaign */}
      <section className="card p-5 sm:p-6" aria-label="Create a campaign">
        <h2 className="section-title flex items-center gap-2 !text-[17px]">
          <IconPlus size={19} className="text-brand-600 dark:text-brand-400" /> New campaign
        </h2>
        <div className="mt-4 grid grid-cols-2 gap-2" role="tablist" aria-label="Campaign type">
          {([
            ['paid', 'Sponsored post', 'Pay in EGP, link anywhere'],
            ['boost_live', 'Boost my live', 'Spend coins, fill your room'],
          ] as const).map(([value, label, sub]) => (
            <button key={value} type="button" role="tab" aria-selected={type === value} onClick={() => setType(value)}
              className={`rounded-2xl px-4 py-3 text-left transition-all active:scale-[0.98] ${
                type === value
                  ? 'bg-gradient-to-b from-brand-500 to-brand-600 text-white shadow-brand'
                  : 'bg-surface-2/70 text-ink-2 ring-1 ring-inset ring-line hover:text-ink dark:bg-white/[0.05] dark:text-zinc-300 dark:ring-zinc-700 dark:hover:text-white'}`}>
              <span className="flex items-center gap-1.5 text-sm font-extrabold">
                {value === 'boost_live' ? <IconLive size={16} /> : <IconMegaphone size={16} />} {label}
              </span>
              <span className={`mt-0.5 block text-xs ${type === value ? 'text-white/80' : 'muted'}`}>{sub}</span>
            </button>
          ))}
        </div>

        <div className="mt-4 space-y-4">
          <div>
            <label className="label" htmlFor="ad-title">Headline</label>
            <input id="ad-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={90}
              placeholder={type === 'boost_live' ? 'My live title' : 'What are you promoting?'} className="input mt-1.5" />
          </div>
          <div>
            <label className="label" htmlFor="ad-body">Description</label>
            <textarea id="ad-body" value={body} onChange={(e) => setBody(e.target.value)} rows={2} maxLength={300}
              placeholder="Tell people why they should tap…" className="input mt-1.5 resize-none" />
          </div>
          <div className="flex items-center gap-3">
            {previewMedia ? (
              /\.(mp4|webm|mov)(\?|$)/i.test(previewMedia)
                ? <video src={previewMedia} muted playsInline className="h-16 w-16 rounded-2xl object-cover ring-1 ring-line dark:ring-zinc-700" />
                : <img src={previewMedia} alt="Ad media" className="h-16 w-16 rounded-2xl object-cover ring-1 ring-line dark:ring-zinc-700" />
            ) : (
              <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-surface-2 text-ink-3 ring-1 ring-inset ring-line dark:bg-white/[0.06] dark:ring-zinc-700">
                <IconImage size={22} />
              </span>
            )}
            <div>
              <label className="btn-secondary cursor-pointer px-4 !py-2 text-sm">
                {mediaBusy ? 'Uploading…' : mediaUrlValue ? 'Change media' : 'Add photo or video'}
                <input type="file" accept="image/*,video/*" className="hidden" disabled={mediaBusy}
                  onChange={(e) => void uploadMedia(e.target.files?.[0])} />
              </label>
              <p className="mt-1 text-xs muted">Vertical video works best in the Reels feed.</p>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="ad-cta">Button label</label>
              <input id="ad-cta" value={ctaLabel} onChange={(e) => setCtaLabel(e.target.value)} maxLength={30} className="input mt-1.5" />
            </div>
            <div>
              <span className="label">Placement</span>
              <div className="mt-1.5 grid grid-cols-3 gap-2">
                {([['reels', 'Reels'], ['home', 'Home'], ['both', 'Both']] as const).map(([value, label]) => (
                  <button key={value} type="button" onClick={() => setPlacement(value)} aria-pressed={placement === value}
                    className={`rounded-xl px-3 py-2.5 text-sm font-bold transition-all active:scale-[0.98] ${
                      placement === value ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900'
                        : 'bg-surface-2 text-ink-2 ring-1 ring-inset ring-line dark:bg-white/[0.06] dark:text-zinc-300 dark:ring-zinc-700'}`}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {type === 'paid' ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="ad-url">Destination link</label>
                <input id="ad-url" value={ctaUrl} onChange={(e) => setCtaUrl(e.target.value)}
                  placeholder="https://…" inputMode="url" className="input mt-1.5" />
              </div>
              <div>
                <label className="label" htmlFor="ad-budget">Budget (EGP)</label>
                <input id="ad-budget" type="number" min={1} value={budgetEgp}
                  onChange={(e) => setBudgetEgp(e.target.value)} className="input mt-1.5" />
              </div>
              <div className="sm:col-span-2">
                <label className="label" htmlFor="ad-txn">Payment transaction number</label>
                <input id="ad-txn" value={paymentTxn} onChange={(e) => setPaymentTxn(e.target.value)}
                  placeholder="Pay first (Vodafone Cash / InstaPay), then paste the transaction number"
                  autoComplete="off" className="input mt-1.5" />
                <p className="mt-1.5 text-xs muted">Your campaign starts once we confirm the payment — same manual flow as coin top-ups.</p>
              </div>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="ad-live">Your live room</label>
                {myLives.length > 0 ? (
                  <select id="ad-live" value={liveId ?? ''} onChange={(e) => setLiveId(Number(e.target.value))} className="input mt-1.5">
                    {myLives.map((l) => (
                      <option key={l.id} value={l.id}>{l.title} · {fmtCount(l.viewerCount)} watching</option>
                    ))}
                  </select>
                ) : (
                  <p className="mt-1.5 rounded-xl bg-amber-50 px-3.5 py-2.5 text-sm font-medium text-amber-800 ring-1 ring-inset ring-amber-100 dark:bg-amber-500/10 dark:text-amber-200 dark:ring-amber-500/20">
                    You are not live right now. <Link to="/live/start" className="font-bold underline underline-offset-2">Go live</Link> first, then boost.
                  </p>
                )}
              </div>
              <div>
                <label className="label" htmlFor="ad-coins">Coins budget</label>
                <input id="ad-coins" type="number" min={1} value={coins}
                  onChange={(e) => setCoins(e.target.value)} className="input mt-1.5" />
                <p className="mt-1.5 text-xs muted">Coins come from your wallet. <Link to="/earn" className="link">Top up</Link></p>
              </div>
            </div>
          )}

          <button type="button" onClick={() => void create()} disabled={creating}
            className="btn-primary w-full !py-3 disabled:opacity-50">
            {creating ? 'Creating…' : <><IconCheck size={17} /> {type === 'paid' ? 'Submit campaign' : 'Start boost'}</>}
          </button>
          <p className="text-center text-xs muted">
            Ads are always labeled “Sponsored”. Campaigns that break the <Link to="/terms" className="link">Terms</Link> are rejected.
          </p>
        </div>
      </section>

      {/* My campaigns */}
      <section aria-label="My campaigns">
        <h2 className="section-title px-1 !text-[17px]">My campaigns</h2>
        {loading ? (
          <Spinner label="Loading campaigns…" />
        ) : error ? (
          <div className="mt-3"><ErrorState message={error} onRetry={() => { setLoading(true); void load() }} /></div>
        ) : campaigns.length === 0 ? (
          <div className="mt-3">
            <EmptyState title="No campaigns yet"
              body="Create your first sponsored post or boost a live room to reach more people." />
          </div>
        ) : (
          <div className="mt-3 space-y-3">
            {campaigns.map((c) => <CampaignCard key={c.id} campaign={c} onChanged={() => void load()} />)}
          </div>
        )}
      </section>

      {user && ['admin', 'super_admin'].includes(user.role ?? '') && <AdminReview />}
    </div>
  )
}
