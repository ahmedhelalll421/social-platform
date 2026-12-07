import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, displayName } from '../lib/api'
import type { AdminStats, AuditLog, Post, Report, User, VerificationRequest, VerificationTrial } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { Avatar, EmptyState, ErrorState, NameWithBadge, Spinner, VerifiedBadge, fmtCount, normalizePage, timeAgo } from '../components/ui'

type Tab = 'overview' | 'users' | 'verification' | 'reports' | 'logs'

export default function Admin() {
  const { user } = useAuth()
  const [searchParams] = useSearchParams()
  const initialTab = (['overview', 'users', 'verification', 'reports', 'logs'] as Tab[])
    .includes(searchParams.get('tab') as Tab) ? (searchParams.get('tab') as Tab) : 'overview'
  const [tab, setTab] = useState<Tab>(initialTab)
  const [stats, setStats] = useState<AdminStats | null>(null)
  const [users, setUsers] = useState<User[]>([])
  const [reports, setReports] = useState<Report[]>([])
  const [logs, setLogs] = useState<AuditLog[]>([])
  const [verifRequests, setVerifRequests] = useState<VerificationRequest[]>([])
  const [verifStatus, setVerifStatus] = useState<'pending' | 'approved' | 'rejected' | 'all'>('pending')
  const [verifPrice, setVerifPrice] = useState('')
  const [promoEnabled, setPromoEnabled] = useState(true)
  const [trialEnabled, setTrialEnabled] = useState(true)
  const [trialUsers, setTrialUsers] = useState<(User & { email?: string; verified_permanent?: boolean; trial?: VerificationTrial })[]>([])
  const [promoHeadline, setPromoHeadline] = useState('')
  const [verifInstructions, setVerifInstructions] = useState('')
  const [verifBusy, setVerifBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const { toast } = useToast()

  const isAdmin = user && ['admin', 'super_admin', 'moderator'].includes(user.role ?? '')

  const loadTab = async (t: Tab) => {
    setLoading(true)
    try {
      if (t === 'overview') setStats(await api.adminStats())
      if (t === 'users') setUsers(normalizePage<User>(await api.adminUsers()).items)
      if (t === 'reports') setReports(normalizePage<Report>(await api.adminReports()).items)
      if (t === 'logs') setLogs(normalizePage<AuditLog>(await api.auditLogs()).items)
      if (t === 'verification') {
        const [reqs, settings, trials] = await Promise.all([
          api.adminVerificationRequests(verifStatus),
          api.adminVerificationSettings(),
          api.adminVerificationTrials().catch(() => ({ items: [] })),
        ])
        setVerifRequests(normalizePage<VerificationRequest>(reqs).items)
        setTrialUsers(trials.items || [])
        setVerifPrice(settings.price)
        setVerifInstructions(settings.instructions)
        setPromoEnabled(settings.promo_enabled !== false)
        setTrialEnabled(settings.trial_enabled !== false)
        setPromoHeadline(settings.promo_headline || '')
      }
      setError('')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load admin data') }
    finally { setLoading(false) }
  }
  useEffect(() => { if (isAdmin) loadTab(tab) }, [tab, isAdmin, verifStatus])
  useEffect(() => {
    const t = searchParams.get('tab') as Tab | null
    if (t && ['overview', 'users', 'verification', 'reports', 'logs'].includes(t)) setTab(t)
  }, [searchParams])

  if (!isAdmin) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-10">
        <ErrorState message="You don't have permission to view the admin panel." />
        <p className="mt-4 text-center text-sm muted"><Link to="/" className="link">Back to home</Link></p>
      </div>
    )
  }

  const userAction = async (u: User, action: 'suspend' | 'ban' | 'restore' | 'verify' | 'revoke') => {
    try {
      if (action === 'suspend') await api.suspendUser(u.id)
      if (action === 'ban') await api.banUser(u.id)
      if (action === 'restore') await api.restoreUser(u.id)
      if (action === 'verify') await api.grantVerification(u.id)
      if (action === 'revoke') await api.revokeVerification(u.id)
      toast(`User ${action}ed`, 'success')
      loadTab('users')
    } catch (e) { toast(e instanceof Error ? e.message : 'Action failed', 'error') }
  }

  const reviewReport = async (r: Report, status: string) => {
    try {
      await api.reviewReport(r.id, status)
      toast(`Report marked ${status}`, 'success')
      loadTab('reports')
    } catch (e) { toast(e instanceof Error ? e.message : 'Review failed', 'error') }
  }

  return (
    <div className="mx-auto max-w-6xl px-3 py-4 animate-fade-in sm:px-4 sm:py-5">
      <h1 className="page-title">Admin panel</h1>
      <p className="mt-1 text-sm muted">Signed in as {displayName(user)} ({user?.role})</p>

      <div className="card no-scrollbar mt-5 flex gap-1 overflow-x-auto p-1.5">
        {(['overview', 'users', 'verification', 'reports', 'logs'] as Tab[]).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`tab-btn whitespace-nowrap capitalize ${tab === t ? 'tab-btn-active' : ''}`}>{t}</button>
        ))}
      </div>

      {loading ? <div className="mt-6"><Spinner /></div>
        : error ? <div className="mt-6"><ErrorState message={error} onRetry={() => loadTab(tab)} /></div>
        : tab === 'overview' && stats ? (
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {Object.entries(stats).map(([k, v]) => (
              <div key={k} className="card-hover p-5">
                <div className="mb-3 h-1 w-8 rounded-full bg-gradient-to-r from-brand-500 to-accent-500" />
                <p className="text-xs font-semibold uppercase tracking-wider faint">{k.replace(/_/g, ' ')}</p>
                <p className="mt-2 text-[32px] font-bold leading-none tracking-tight tabular-nums">{typeof v === 'number' ? fmtCount(v) : String(v)}</p>
              </div>
            ))}
            {Object.keys(stats).length === 0 && <EmptyState title="No stats returned" />}
          </div>
        ) : tab === 'users' ? (
          <div className="card mt-6 overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead>
                <tr className="border-b border-line bg-surface-2/60 text-xs uppercase tracking-wider faint dark:border-zinc-800 dark:bg-zinc-800/40">
                  <th className="px-4 py-3 font-semibold">User</th>
                  <th className="px-4 py-3 font-semibold">Role</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3 font-semibold">Joined</th>
                  <th className="px-4 py-3 font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id} className="border-b border-line/60 transition-colors last:border-0 hover:bg-surface-2/60 dark:border-zinc-800/70 dark:hover:bg-zinc-800/50">
                    <td className="px-4 py-3">
                      <Link to={`/profile/${u.username}`} className="group flex items-center gap-2.5">
                        <Avatar user={u} size={32} />
                        <span className="min-w-0"><span className="block truncate font-semibold transition-colors group-hover:text-brand-700 dark:group-hover:text-brand-300"><NameWithBadge user={u} /></span><span className="block text-xs muted">@{u.username} · {u.email}</span></span>
                      </Link>
                    </td>
                    <td className="px-4 py-3"><span className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-1 text-xs font-semibold capitalize text-brand-700 ring-1 ring-inset ring-brand-100 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20">{u.role}{u.is_verified ? ' ✓' : ''}</span></td>
                    <td className="px-4 py-3"><span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${u.is_banned ? 'bg-rose-50 text-rose-700 ring-rose-100 dark:bg-rose-950/50 dark:text-rose-300 dark:ring-rose-900/60' : u.is_active ? 'bg-emerald-50 text-emerald-700 ring-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900/60' : 'bg-amber-50 text-amber-700 ring-amber-100 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-900/60'}`}><span className="h-1.5 w-1.5 rounded-full bg-current" />{u.is_banned ? 'Banned' : u.is_active ? 'Active' : 'Suspended'}</span></td>
                    <td className="px-4 py-3 tabular-nums faint">{timeAgo(u.created_at)}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1.5">
                        {!u.is_verified && <button onClick={() => userAction(u, 'verify')} className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-100 transition-all hover:bg-emerald-100 active:scale-95 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900/60 dark:hover:bg-emerald-950">Verify</button>}
                        {!!u.is_verified && <button onClick={() => userAction(u, 'revoke')} className="rounded-full bg-sky-50 px-2.5 py-1 text-xs font-semibold text-sky-700 ring-1 ring-inset ring-sky-100 transition-all hover:bg-sky-100 active:scale-95 dark:bg-sky-950/60 dark:text-sky-300 dark:ring-sky-900/60 dark:hover:bg-sky-950">Revoke badge</button>}
                        {u.is_active && !u.is_banned && <button onClick={() => userAction(u, 'suspend')} className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700 ring-1 ring-inset ring-amber-100 transition-all hover:bg-amber-100 active:scale-95 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900/60 dark:hover:bg-amber-950">Suspend</button>}
                        {!u.is_banned && <button onClick={() => userAction(u, 'ban')} className="rounded-full bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700 ring-1 ring-inset ring-rose-100 transition-all hover:bg-rose-100 active:scale-95 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-900/60 dark:hover:bg-rose-950">Ban</button>}
                        {(u.is_banned || !u.is_active) && <button onClick={() => userAction(u, 'restore')} className="rounded-full bg-surface-2 px-2.5 py-1 text-xs font-semibold text-ink-2 ring-1 ring-inset ring-line transition-all hover:bg-zinc-200/70 active:scale-95 dark:bg-zinc-800 dark:text-zinc-200 dark:ring-zinc-700 dark:hover:bg-zinc-700">Restore</button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {users.length === 0 && <div className="p-4"><EmptyState title="No users" /></div>}
          </div>
        ) : tab === 'verification' ? (
          <div className="mt-6 space-y-4">
            <section className="card p-5">
              <h2 className="section-title flex items-center gap-2"><VerifiedBadge size={20} /> Verification price & payment instructions</h2>
              <p className="mt-1 text-sm muted">دي اللي هتظهر للمستخدمين في صفحة طلب التوثيق. حط السعر ورقم فودافون كاش / إنستاباي بتاعك هنا.</p>
              <label className="mt-4 block text-sm">
                <span className="font-medium">Price · السعر</span>
                <input value={verifPrice} onChange={(e) => setVerifPrice(e.target.value)} maxLength={200}
                  placeholder="مثال: 100 جنيه / شهر · e.g. 100 EGP" className="input mt-1.5 w-full" />
              </label>
              <label className="mt-3 block text-sm">
                <span className="font-medium">Payment instructions · تعليمات الدفع</span>
                <textarea value={verifInstructions} onChange={(e) => setVerifInstructions(e.target.value)} rows={4} maxLength={4000}
                  placeholder={'حوّل على فودافون كاش / إنستاباي على الرقم: …\nوبعدين ابعت الطلب مع رقم العملية.'}
                  className="input mt-1.5 w-full" />
              </label>
              <label className="mt-4 flex cursor-pointer items-center justify-between gap-3 text-sm">
                <span className="font-medium">Show verified-badge promo in feed · إظهار إعلان التوثيق في الصفحة الرئيسية</span>
                <input type="checkbox" checked={promoEnabled} onChange={(e) => setPromoEnabled(e.target.checked)}
                  className="relative h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-zinc-300 transition-colors duration-200 checked:bg-brand-600 dark:bg-zinc-700 dark:checked:bg-brand-500 after:absolute after:left-0.5 after:top-0.5 after:h-5 after:w-5 after:rounded-full after:bg-white after:shadow after:transition-transform after:duration-200 checked:after:translate-x-5" />
              </label>
              <label className="mt-4 flex cursor-pointer items-center justify-between gap-3 text-sm">
                <span className="font-medium">Free 7-day verification week · الأسبوع المجاني للتوثيق (مرة واحدة لكل حساب)</span>
                <input type="checkbox" checked={trialEnabled} onChange={(e) => setTrialEnabled(e.target.checked)}
                  className="relative h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-zinc-300 transition-colors duration-200 checked:bg-brand-600 dark:bg-zinc-700 dark:checked:bg-brand-500 after:absolute after:left-0.5 after:top-0.5 after:h-5 after:w-5 after:rounded-full after:bg-white after:shadow after:transition-transform after:duration-200 checked:after:translate-x-5" />
              </label>
              <label className="mt-3 block text-sm">
                <span className="font-medium">Promo headline (optional) · عنوان الإعلان (اختياري)</span>
                <input value={promoHeadline} onChange={(e) => setPromoHeadline(e.target.value)} maxLength={200}
                  placeholder="Get your verified badge · احصل على علامة التوثيق" className="input mt-1.5 w-full" />
              </label>
              <button
                disabled={verifBusy}
                onClick={async () => {
                  setVerifBusy(true)
                  try {
                    await api.updateVerificationSettings({ price: verifPrice, instructions: verifInstructions, promo_enabled: promoEnabled, promo_headline: promoHeadline, trial_enabled: trialEnabled })
                    toast('Verification settings saved', 'success')
                  } catch (e) { toast(e instanceof Error ? e.message : 'Save failed', 'error') }
                  finally { setVerifBusy(false) }
                }}
                className="btn-primary mt-3 disabled:opacity-60">
                {verifBusy ? 'Saving…' : 'Save settings'}
              </button>
            </section>

            <div className="card flex gap-1 p-1.5">
              {(['pending', 'approved', 'rejected', 'all'] as const).map((st) => (
                <button key={st} onClick={() => setVerifStatus(st)}
                  className={`tab-btn capitalize ${verifStatus === st ? 'tab-btn-active' : ''}`}>{st}</button>
              ))}
            </div>

            {verifRequests.length === 0
              ? <EmptyState title="No verification requests" body="Requests from users will queue here." />
              : verifRequests.map((r) => (
                <div key={r.id} className="card-hover p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <Avatar user={r.user} size={44} link />
                      <div className="min-w-0">
                        <Link to={`/profile/${r.user?.username}`} className="block truncate font-semibold hover:underline hover:underline-offset-2">
                          <NameWithBadge user={r.user} />
                        </Link>
                        <p className="truncate text-xs muted">@{r.user?.username} · {r.user?.email} · {timeAgo(r.created_at)}</p>
                      </div>
                    </div>
                    <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold capitalize ring-1 ring-inset ${r.status === 'pending' ? 'bg-amber-50 text-amber-700 ring-amber-100 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-900/60' : r.status === 'approved' ? 'bg-emerald-50 text-emerald-700 ring-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900/60' : 'bg-rose-50 text-rose-700 ring-rose-100 dark:bg-rose-950/50 dark:text-rose-300 dark:ring-rose-900/60'}`}>{r.status}</span>
                  </div>
                  {r.note && (
                    <p className="mt-3 whitespace-pre-line rounded-2xl bg-surface-2/70 px-4 py-3 text-sm leading-relaxed ring-1 ring-inset ring-line/60 dark:bg-white/[0.04] dark:ring-zinc-800">
                      <span className="font-semibold">Payment reference / note:</span> {r.note}
                    </p>
                  )}
                  {r.status === 'pending' && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        onClick={async () => {
                          try { await api.approveVerification(r.id); toast('Approved — badge granted ✓', 'success'); loadTab('verification') }
                          catch (e) { toast(e instanceof Error ? e.message : 'Approve failed', 'error') }
                        }}
                        className="btn-primary !px-4 !py-2 !text-sm">Approve ✓</button>
                      <button
                        onClick={async () => {
                          try { await api.rejectVerification(r.id); toast('Request rejected', 'success'); loadTab('verification') }
                          catch (e) { toast(e instanceof Error ? e.message : 'Reject failed', 'error') }
                        }}
                        className="btn-danger !px-4 !py-2 !text-sm">Reject</button>
                    </div>
                  )}
                </div>
              ))}

            <section className="card p-5">
              <h2 className="section-title flex items-center gap-2"><VerifiedBadge size={20} /> Free-week trials · الأسبوع المجاني</h2>
              <p className="mt-1 text-sm muted">
                {trialUsers.filter((u) => u.trial?.active).length} active now · شغالين دلوقتي — العلامة بتتشال تلقائيًا بعد 7 أيام لو مدفعوش.
              </p>
              {trialUsers.length === 0
                ? <p className="mt-3 text-sm muted">No one has used the free week yet. · لسه محدش استخدم الأسبوع المجاني.</p>
                : (
                  <ul className="mt-3 divide-y divide-line/60 dark:divide-zinc-800/70">
                    {trialUsers.map((u) => (
                      <li key={u.id} className="flex items-center gap-3 py-2.5">
                        <Avatar user={u} size={36} link />
                        <div className="min-w-0 flex-1">
                          <Link to={`/profile/${u.username}`} className="block truncate text-sm font-semibold hover:underline">
                            <NameWithBadge user={u} />
                          </Link>
                          <p className="truncate text-xs muted">@{u.username} · {u.email}</p>
                        </div>
                        {u.verified_permanent
                          ? <span className="shrink-0 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900/60">Verified ✓ موثّق</span>
                          : u.trial?.active
                            ? <span className="shrink-0 rounded-full bg-sky-50 px-2.5 py-1 text-xs font-semibold text-sky-700 ring-1 ring-inset ring-sky-100 dark:bg-sky-950/50 dark:text-sky-300 dark:ring-sky-900/60">Free week · باقي {u.trial.days_left} يوم</span>
                            : <span className="shrink-0 rounded-full bg-surface-2 px-2.5 py-1 text-xs font-semibold muted ring-1 ring-inset ring-line dark:bg-zinc-800 dark:ring-zinc-700">Trial ended · خلص</span>}
                      </li>
                    ))}
                  </ul>
                )}
            </section>
          </div>
        ) : tab === 'reports' ? (
          <div className="mt-6 space-y-3">
            {reports.length === 0 ? <EmptyState title="No open reports" body="Reports from users will queue here." />
              : reports.map((r) => (
                <div key={r.id} className="card-hover p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold tracking-tight">Report #{r.id} · {r.target_type} #{r.target_id}</p>
                      <p className="mt-1.5 text-sm leading-relaxed">{r.reason}</p>
                      <p className="mt-1.5 text-xs tabular-nums faint">By {displayName(r.reporter)} · {timeAgo(r.created_at)} · Status: {r.status}</p>
                    </div>
                    <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold capitalize ring-1 ring-inset ${r.status === 'open' ? 'bg-amber-50 text-amber-700 ring-amber-100 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-900/60' : 'bg-surface-2 text-ink-2 ring-line dark:bg-zinc-800 dark:text-zinc-300 dark:ring-zinc-700'}`}>{r.status}</span>
                  </div>
                  {r.status === 'open' && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button onClick={() => reviewReport(r, 'reviewed')} className="btn-secondary !px-3 !py-1.5 !text-xs">Mark reviewed</button>
                      <button onClick={() => reviewReport(r, 'actioned')} className="btn-danger !px-3 !py-1.5 !text-xs">Action</button>
                      <button onClick={() => reviewReport(r, 'dismissed')} className="btn-secondary !px-3 !py-1.5 !text-xs">Dismiss</button>
                    </div>
                  )}
                </div>
              ))}
          </div>
        ) : (
          <div className="card mt-6 overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead>
                <tr className="border-b border-line bg-surface-2/60 text-xs uppercase tracking-wider faint dark:border-zinc-800 dark:bg-zinc-800/40">
                  <th className="px-4 py-3 font-semibold">When</th>
                  <th className="px-4 py-3 font-semibold">User</th>
                  <th className="px-4 py-3 font-semibold">Action</th>
                  <th className="px-4 py-3 font-semibold">Details</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((l) => (
                  <tr key={l.id} className="border-b border-line/60 transition-colors last:border-0 hover:bg-surface-2/60 dark:border-zinc-800/70 dark:hover:bg-zinc-800/50">
                    <td className="px-4 py-3 tabular-nums faint">{timeAgo(l.created_at)}</td>
                    <td className="px-4 py-3 tabular-nums muted">{l.user_id ?? '—'}</td>
                    <td className="px-4 py-3 font-semibold">{l.action}</td>
                    <td className="break-words px-4 py-3 muted">{l.details ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {logs.length === 0 && <div className="p-4"><EmptyState title="No audit logs" /></div>}
          </div>
        )}
    </div>
  )
}

export type { Post }
