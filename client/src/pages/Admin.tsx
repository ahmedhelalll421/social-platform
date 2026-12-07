import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, displayName } from '../lib/api'
import type { AdminStats, AuditLog, Post, ReportGroup, User, VerificationRequest, VerificationTrial } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { Avatar, EmptyState, ErrorState, NameWithBadge, Spinner, VerifiedBadge, fmtCount, normalizePage, timeAgo } from '../components/ui'
import { mediaUrl } from '../lib/api'

type Tab = 'overview' | 'users' | 'verification' | 'reports' | 'logs'

export default function Admin() {
  const { user } = useAuth()
  const [searchParams] = useSearchParams()
  const initialTab = (['overview', 'users', 'verification', 'reports', 'logs'] as Tab[])
    .includes(searchParams.get('tab') as Tab) ? (searchParams.get('tab') as Tab) : 'overview'
  const [tab, setTab] = useState<Tab>(initialTab)
  const [stats, setStats] = useState<AdminStats | null>(null)
  const [users, setUsers] = useState<User[]>([])
  const [reportGroups, setReportGroups] = useState<ReportGroup[]>([])
  const [reportStatus, setReportStatus] = useState<'open' | 'actioned' | 'dismissed'>('open')
  const [reportType, setReportType] = useState('')
  const [autoHideThreshold, setAutoHideThreshold] = useState(5)
  const [reportBusyKey, setReportBusyKey] = useState('')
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
      if (t === 'reports') {
        const [grouped, settings] = await Promise.all([
          api.adminReportsGrouped(reportStatus, reportType),
          api.adminReportSettings().catch(() => ({ auto_hide_threshold: 5 })),
        ])
        setReportGroups(normalizePage<ReportGroup>(grouped).items)
        setAutoHideThreshold(settings.auto_hide_threshold)
      }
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
  useEffect(() => { if (isAdmin) loadTab(tab) }, [tab, isAdmin, verifStatus, reportStatus, reportType])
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


  const reportAction = async (g: ReportGroup, action: string, label: string) => {
    if (!confirm(`${label} — ${g.target_type} #${g.target_id}?\nالمراسلين هيوصلهم إشعار بالنتيجة.`)) return
    setReportBusyKey(g.key + action)
    try {
      await api.adminReportAction(g.target_type, g.target_id, action)
      toast('Done ✓ · تم، والمراسلين اتبلغوا بالنتيجة', 'success')
      loadTab('reports')
    } catch (e) { toast(e instanceof Error ? e.message : 'Action failed', 'error') }
    finally { setReportBusyKey('') }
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
            <section className="card p-4">
              <div className="flex flex-wrap items-center gap-2">
                {(['open', 'actioned', 'dismissed'] as const).map((st) => (
                  <button key={st} onClick={() => setReportStatus(st)}
                    className={`tab-btn capitalize ${reportStatus === st ? 'tab-btn-active' : ''}`}>
                    {st === 'open' ? 'Open · مفتوحة' : st === 'actioned' ? 'Actioned · اتخذ إجراء' : 'Dismissed · مرفوضة'}
                  </button>
                ))}
                <select value={reportType} onChange={(e) => setReportType(e.target.value)} className="input !w-auto !py-2 text-sm" aria-label="Report type filter">
                  <option value="">All types · كل الأنواع</option>
                  <option value="user">Accounts · حسابات</option>
                  <option value="post">Posts · منشورات</option>
                  <option value="video">Videos/Reels · فيديوهات</option>
                  <option value="comment">Comments · تعليقات</option>
                  <option value="story">Stories · قصص</option>
                  <option value="group">Groups · مجموعات</option>
                  <option value="message">Messages · رسائل</option>
                </select>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">Auto-hide after · إخفاء تلقائي بعد</span>
                <input type="number" min={2} max={1000} value={autoHideThreshold}
                  onChange={(e) => setAutoHideThreshold(Number(e.target.value))}
                  className="input !w-24 !py-1.5 text-center" aria-label="Auto-hide threshold" />
                <span className="muted">reports from different people · بلاغات من ناس مختلفة</span>
                <button className="btn-secondary !px-3 !py-1.5 !text-xs"
                  onClick={async () => {
                    try {
                      const r = await api.updateAdminReportSettings(autoHideThreshold)
                      setAutoHideThreshold(r.auto_hide_threshold)
                      toast('Saved ✓ · اتحفظ', 'success')
                    } catch (e) { toast(e instanceof Error ? e.message : 'Save failed', 'error') }
                  }}>Save · حفظ</button>
              </div>
            </section>

            {reportGroups.length === 0
              ? <EmptyState title="No reports · مفيش بلاغات" body="Reports from users will queue here, grouped by content. · بلاغات المستخدمين هتظهر هنا مجمّعة حسب المحتوى." />
              : reportGroups.map((g) => (
                <div key={g.key} className="card-hover p-5">
                  <div className="flex items-start gap-3.5">
                    {g.preview?.image_url
                      ? <img src={mediaUrl(g.preview.image_url)} alt="" className="h-16 w-16 shrink-0 rounded-2xl object-cover ring-1 ring-black/5 dark:ring-white/10" />
                      : <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-surface-2 text-2xl dark:bg-zinc-800" aria-hidden>
                          {g.target_type === 'user' ? '👤' : g.target_type === 'video' ? '🎬' : g.target_type === 'comment' ? '💬' : g.target_type === 'story' ? '⭕' : g.target_type === 'group' ? '👥' : g.target_type === 'message' ? '✉️' : '📝'}
                        </span>}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-rose-50 px-2.5 py-0.5 text-xs font-bold text-rose-700 ring-1 ring-inset ring-rose-100 dark:bg-rose-950/50 dark:text-rose-300 dark:ring-rose-900/60">
                          🚩 {g.report_count} report{g.report_count === 1 ? '' : 's'} · {g.reporter_count} reporter{g.reporter_count === 1 ? '' : 's'}
                        </span>
                        <span className="rounded-full bg-surface-2 px-2.5 py-0.5 text-xs font-semibold capitalize ring-1 ring-inset ring-line dark:bg-zinc-800 dark:ring-zinc-700">{g.target_type} #{g.target_id}</span>
                        {g.auto_flagged && (
                          <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-bold text-amber-700 ring-1 ring-inset ring-amber-100 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-900/60">
                            ⚠️ Auto-hidden · اتخفى تلقائيًا
                          </span>
                        )}
                        {g.preview?.moderation_hidden && !g.auto_flagged && (
                          <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-bold text-amber-700 ring-1 ring-inset ring-amber-100 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-900/60">Hidden · مخفي</span>
                        )}
                      </div>
                      {g.preview ? (
                        <Link to={g.preview.link} className="mt-1.5 block truncate font-semibold hover:underline hover:underline-offset-2">
                          {g.preview.title}
                        </Link>
                      ) : (
                        <p className="mt-1.5 font-semibold muted">Content deleted · المحتوى اتحذف</p>
                      )}
                      {g.owner && (
                        <p className="mt-0.5 flex items-center gap-1.5 text-xs muted">
                          by <Link to={`/profile/${g.owner.username}`} className="font-semibold hover:underline"><NameWithBadge user={g.owner} /></Link>
                          <span>@{g.owner.username}</span> · {timeAgo(g.latest_at)}
                        </p>
                      )}
                      <p className="mt-1.5 flex flex-wrap gap-1.5">
                        {Object.entries(g.categories).map(([cat, n]) => (
                          <span key={cat} className="rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-semibold text-brand-700 ring-1 ring-inset ring-brand-100 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20">
                            {cat.replace(/_/g, ' ')} × {n}
                          </span>
                        ))}
                      </p>
                    </div>
                  </div>

                  <details className="mt-3 rounded-2xl bg-surface-2/60 px-4 py-3 ring-1 ring-inset ring-line/60 dark:bg-white/[0.03] dark:ring-zinc-800">
                    <summary className="cursor-pointer text-sm font-semibold">Reports · البلاغات ({g.reports.length})</summary>
                    <ul className="mt-2.5 space-y-2.5">
                      {g.reports.map((r) => (
                        <li key={r.id} className="flex items-start gap-2.5 text-sm">
                          <Avatar user={r.reporter} size={28} link />
                          <div className="min-w-0">
                            <span className="font-semibold"><NameWithBadge user={r.reporter} /></span>
                            <span className="muted"> · {(r.category || 'other').replace(/_/g, ' ')} · {timeAgo(r.created_at)}</span>
                            {r.details && <p className="mt-0.5 whitespace-pre-wrap break-words text-ink-2 dark:text-zinc-300">{r.details}</p>}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </details>

                  {reportStatus === 'open' && (
                    <div className="mt-3.5 flex flex-wrap gap-2">
                      <button disabled={!!reportBusyKey} onClick={() => reportAction(g, 'dismiss', 'Dismiss reports · رفض البلاغات')}
                        className="btn-secondary !px-3 !py-1.5 !text-xs disabled:opacity-50">Dismiss · رفض</button>
                      {g.target_type !== 'user' && (
                        <button disabled={!!reportBusyKey} onClick={() => reportAction(g, 'remove_content', 'Remove/hide content · إخفاء المحتوى')}
                          className="btn-danger !px-3 !py-1.5 !text-xs disabled:opacity-50">Remove content · حذف المحتوى</button>
                      )}
                      {g.preview?.moderation_hidden && (
                        <button disabled={!!reportBusyKey} onClick={() => reportAction(g, 'restore_content', 'Restore content · استرجاع المحتوى')}
                          className="btn-secondary !px-3 !py-1.5 !text-xs disabled:opacity-50">Restore · استرجاع</button>
                      )}
                      <button disabled={!!reportBusyKey} onClick={() => reportAction(g, 'warn_user', 'Warn user · تحذير المستخدم')}
                        className="btn-secondary !px-3 !py-1.5 !text-xs disabled:opacity-50">Warn user · تحذير</button>
                      <button disabled={!!reportBusyKey} onClick={() => reportAction(g, 'suspend_user', 'Suspend user · إيقاف الحساب')}
                        className="btn-secondary !px-3 !py-1.5 !text-xs !text-amber-700 disabled:opacity-50 dark:!text-amber-300">Suspend · إيقاف</button>
                      <button disabled={!!reportBusyKey} onClick={() => reportAction(g, 'ban_user', 'Ban user · حظر الحساب')}
                        className="btn-danger !px-3 !py-1.5 !text-xs disabled:opacity-50">Ban · حظر</button>
                    </div>
                  )}
                  {g.resolution && (
                    <p className="mt-2.5 text-xs font-medium muted">Resolution · القرار: {g.resolution.replace(/_/g, ' ')}</p>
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
