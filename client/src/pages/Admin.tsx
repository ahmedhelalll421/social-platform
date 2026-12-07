import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, displayName } from '../lib/api'
import type { AdminOverview, AudienceReport, AuditLog, Post, ReportGroup, User, UserInsights, VerificationRequest, VerificationTrial } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { Avatar, EmptyState, ErrorState, NameWithBadge, Spinner, VerifiedBadge, fmtCount, normalizePage, timeAgo } from '../components/ui'
import { mediaUrl } from '../lib/api'
import { onSocket } from '../lib/socket'

type Tab = 'overview' | 'users' | 'audience' | 'verification' | 'reports' | 'logs'


/** Human-readable audit entry: who did what to whom (Arabic + English). */
export function describeLog(l: AuditLog): { icon: string; text: string } {
  const actor = l.actor ? `@${l.actor.username}` : 'System · النظام'
  const target = l.target ? `@${l.target.username}` : ''
  const d = (typeof l.details === 'object' && l.details) ? l.details as Record<string, unknown> : {}
  const map: Record<string, [string, string]> = {
    'admin.user.suspend': ['⏸️', `${actor} أوقف حساب ${target} · suspended ${target}`],
    'admin.user.ban': ['🚫', `${actor} حظر حساب ${target} · banned ${target}`],
    'admin.user.restore': ['✅', `${actor} أعاد تفعيل حساب ${target} · reactivated ${target}`],
    'admin.user.verify': ['✔️', `${actor} وثّق حساب ${target} · verified ${target}`],
    'admin.user.activate_trial': ['🎁', `${actor} فعّل الأسبوع المجاني لـ ${target} · activated free week for ${target}`],
    'admin.user.role': ['🛡️', `${actor} غيّر صلاحيات ${target} إلى ${String(d.to ?? '')} · changed ${target} role to ${String(d.to ?? '')}`],
    'admin.post.delete': ['🗑️', `${actor} حذف منشور #${String(d.postId ?? '')} · deleted post #${String(d.postId ?? '')}`],
    'admin.report.action': ['🚩', `${actor} تعامل مع بلاغ (${String(d.targetType ?? '')} #${String(d.targetId ?? '')}): ${String(d.action ?? '').replace(/_/g, ' ')} · handled report`],
    'admin.report.review': ['🚩', `${actor} راجع بلاغ #${String(d.reportId ?? '')} · reviewed report #${String(d.reportId ?? '')}`],
    'admin.reports.settings': ['⚙️', `${actor} غيّر حد الإخفاء التلقائي إلى ${String(d.auto_hide_threshold ?? '')} · set auto-hide threshold`],
    'admin.verification.approve': ['✔️', `${actor} وافق على توثيق ${target} · approved verification for ${target}`],
    'admin.verification.reject': ['❌', `${actor} رفض طلب توثيق ${target} · rejected verification for ${target}`],
    'admin.verification.grant': ['✔️', `${actor} منح علامة التوثيق لـ ${target} · granted badge to ${target}`],
    'admin.verification.revoke': ['➖', `${actor} سحب علامة التوثيق من ${target} · revoked badge from ${target}`],
    'admin.verification.settings': ['⚙️', `${actor} حدّث إعدادات التوثيق · updated verification settings`],
    'verification.trial.start': ['🎁', `${actor} بدأ الأسبوع المجاني للتوثيق · started free verification week`],
    'admin.audience.view': ['🎯', `${actor} عرض تقارير الجمهور والاهتمامات · viewed audience insights`],
    'admin.user_insights.view': ['🎯', `${actor} عرض اهتمامات مستخدم · viewed user insights`],
    'admin.audience.export': ['⬇️', `${actor} صدّر شريحة جمهور CSV · exported audience segment`],
  }
  const hit = map[l.action]
  if (hit) return { icon: hit[0], text: hit[1] }
  return { icon: '•', text: `${actor} — ${l.action.replace(/[._]/g, ' ')}${target ? ` → ${target}` : ''}` }
}

function LogRow({ l }: { l: AuditLog }) {
  const { icon, text } = describeLog(l)
  return (
    <li className="flex items-start gap-3 py-3">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface-2 text-base dark:bg-zinc-800" aria-hidden>{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="break-words text-sm leading-relaxed">{text}</p>
        <p className="mt-0.5 text-xs faint">{timeAgo(l.created_at)} · {new Date(l.created_at).toLocaleString()}</p>
      </div>
    </li>
  )
}

/** Animated count-up (respects prefers-reduced-motion). */
function useCountUp(value: number, duration = 750): number {
  const [shown, setShown] = useState(value)
  const prev = useRef(0)
  useEffect(() => {
    const from = prev.current
    prev.current = value
    if (from === value) { setShown(value); return }
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { setShown(value); return }
    let raf = 0
    const t0 = performance.now()
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / duration)
      const eased = 1 - Math.pow(1 - k, 3)
      setShown(Math.round(from + (value - from) * eased))
      if (k < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [value, duration])
  return shown
}

function DeltaChip({ delta }: { delta?: { current: number; previous: number; pct: number } }) {
  if (!delta) return null
  const up = delta.pct > 0
  const flat = delta.pct === 0
  return (
    <span title={`Last 7 days: ${delta.current} · Previous 7 days: ${delta.previous}`}
      className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums ring-1 ring-inset ${flat
        ? 'bg-surface-2 text-ink-3 ring-line dark:bg-zinc-800 dark:text-zinc-400 dark:ring-zinc-700'
        : up
          ? 'bg-emerald-50 text-emerald-700 ring-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900/60'
          : 'bg-rose-50 text-rose-700 ring-rose-100 dark:bg-rose-950/50 dark:text-rose-300 dark:ring-rose-900/60'}`}>
      {flat ? '— 0%' : `${up ? '▲' : '▼'} ${Math.abs(delta.pct)}%`}
      <span className="font-medium opacity-70">7d</span>
    </span>
  )
}

/** Tiny inline trend line for KPI cards. */
function Sparkline({ data, color }: { data: number[]; color: string }) {
  if (data.length < 2) return null
  const max = Math.max(1, ...data)
  const W = 96; const H = 28
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * W},${H - 2 - (v / max) * (H - 6)}`).join(' ')
  const area = `0,${H} ${pts} ${W},${H}`
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-7 w-full" preserveAspectRatio="none" aria-hidden>
      <polygon points={area} fill={color} opacity="0.14" />
      <polyline points={pts} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  )
}

function KpiCard({ icon, label, value, sub, onClick, delta, spark, sparkColor = '#6366f1', index = 0 }: {
  icon: string; label: string; value: number; sub?: string; onClick?: () => void
  delta?: { current: number; previous: number; pct: number }; spark?: number[]; sparkColor?: string; index?: number
}) {
  const shown = useCountUp(value)
  const inner = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-brand-50 text-lg ring-1 ring-inset ring-brand-100 transition-transform duration-300 group-hover:scale-110 group-hover:-rotate-6 dark:bg-brand-500/10 dark:ring-brand-500/20" aria-hidden>{icon}</span>
        <DeltaChip delta={delta} />
        {onClick && !delta && <span className="text-xs font-semibold text-brand-600 dark:text-brand-300">Open ←</span>}
      </div>
      <p className="mt-3 text-[28px] font-bold leading-none tracking-tight tabular-nums">{fmtCount(shown)}</p>
      <p className="mt-1.5 text-xs font-semibold uppercase tracking-wider faint">{label}</p>
      {sub && <p className="mt-1 text-xs muted">{sub}</p>}
      {spark && <div className="mt-2"><Sparkline data={spark} color={sparkColor} /></div>}
    </>
  )
  const cls = 'card-hover group animate-card-in p-4 text-left transition-transform duration-300 hover:-translate-y-0.5 active:scale-[0.985] sm:p-5'
  const style = { animationDelay: `${Math.min(index, 11) * 55}ms` }
  return onClick
    ? <button onClick={onClick} className={cls} style={style}>{inner}</button>
    : <div className={cls} style={style}>{inner}</div>
}

/** Interactive SVG bar chart: animated bars, hover/tap tooltip, legend. */
function BarChart({ title, data, color }: { title: string; data: { date: string; value: number }[]; color: string }) {
  const [active, setActive] = useState<number | null>(null)
  const max = Math.max(1, ...data.map((d) => d.value))
  const W = 560; const H = 150; const pad = 6
  const bw = (W - pad * 2) / Math.max(1, data.length)
  const total = data.reduce((a, d) => a + d.value, 0)
  const peak = data.every((d) => !d.value) ? 0 : max
  const sel = active !== null ? data[active] : null
  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: color }} aria-hidden />
          {title}
        </p>
        <span className={`rounded-full px-2.5 py-1 text-xs font-bold tabular-nums ring-1 ring-inset transition-all duration-200 ${sel
          ? 'bg-brand-50 text-brand-700 ring-brand-100 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20'
          : 'bg-surface-2 text-ink-3 ring-line dark:bg-zinc-800 dark:text-zinc-400 dark:ring-zinc-700'}`}>
          {sel ? `${sel.date} · ${fmtCount(sel.value)}` : `Total · الإجمالي ${fmtCount(total)}`}
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-2 w-full touch-manipulation" role="img" aria-label={title}
        onMouseLeave={() => setActive(null)}>
        {[0.25, 0.5, 0.75, 1].map((f) => (
          <line key={f} x1={pad} x2={W - pad} y1={H - 20 - f * (H - 42)} y2={H - 20 - f * (H - 42)}
            stroke="currentColor" strokeWidth="1" opacity="0.08" strokeDasharray="3 4" />
        ))}
        {data.map((d, i) => {
          const h = Math.max(2, (d.value / max) * (H - 42))
          const isActive = active === i
          return (
            <g key={d.date} className="cursor-pointer"
              onMouseEnter={() => setActive(i)}
              onClick={() => setActive(isActive ? null : i)}>
              <rect x={pad + i * bw} y={0} width={bw} height={H - 18} fill="transparent" />
              <rect x={pad + i * bw + 1} y={H - 20 - h} width={Math.max(2, bw - 2)} height={h} rx={3}
                fill={color} opacity={active === null || isActive ? (d.value ? 1 : 0.22) : 0.35}
                className="animate-bar-grow transition-opacity duration-200"
                style={{ transformOrigin: `${pad + i * bw + bw / 2}px ${H - 20}px`, animationDelay: `${i * 18}ms` }}>
                <title>{d.date}: {d.value}</title>
              </rect>
              {isActive && (
                <circle cx={pad + i * bw + bw / 2} cy={H - 26 - h} r={4} fill={color} stroke="white" strokeWidth="2" />
              )}
              {(i === 0 || i === data.length - 1 || i % Math.ceil(data.length / 5) === 0) && (
                <text x={pad + i * bw + bw / 2} y={H - 5} textAnchor="middle" fontSize="10" fill="currentColor" opacity="0.55">
                  {d.date.slice(5)}
                </text>
              )}
            </g>
          )
        })}
      </svg>
      <p className="text-xs faint">Peak/day · أعلى يوم: {fmtCount(peak)} · Avg/day · المتوسط: {data.length ? (total / data.length).toFixed(1) : 0} — tap a bar · دوس على عمود</p>
    </div>
  )
}

/** Animated proportion rows (reports by category, verification funnel). */
function ProgressRows({ rows }: { rows: { label: string; count: number; color: string; onClick?: () => void }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.count))
  return (
    <ul className="mt-3 space-y-2.5">
      {rows.map((r, i) => {
        const inner = (
          <>
            <span className="flex items-center justify-between gap-2 text-sm">
              <span className="min-w-0 truncate font-medium">{r.label}</span>
              <span className="shrink-0 font-bold tabular-nums">{fmtCount(r.count)}</span>
            </span>
            <span className="mt-1 block h-2 overflow-hidden rounded-full bg-surface-2 dark:bg-zinc-800">
              <span className="block h-full rounded-full transition-[width] duration-700 ease-out"
                style={{ width: `${Math.max(r.count ? 4 : 0, (r.count / max) * 100)}%`, background: r.color, transitionDelay: `${i * 70}ms` }} />
            </span>
          </>
        )
        return (
          <li key={r.label} className="animate-card-in" style={{ animationDelay: `${i * 55}ms` }}>
            {r.onClick
              ? <button onClick={r.onClick} className="block w-full text-left transition-transform duration-200 hover:translate-x-0.5 active:scale-[0.99]">{inner}</button>
              : inner}
          </li>
        )
      })}
    </ul>
  )
}

function DashboardSkeleton() {
  return (
    <div className="mt-6 space-y-4" role="status" aria-label="Loading dashboard · جارٍ التحميل">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="card animate-card-in p-4 sm:p-5" style={{ animationDelay: `${i * 55}ms` }}>
            <div className="h-10 w-10 animate-pulse rounded-2xl bg-surface-2 dark:bg-zinc-800" />
            <div className="mt-3 h-7 w-20 animate-pulse rounded-lg bg-surface-2 dark:bg-zinc-800" />
            <div className="mt-2 h-3 w-28 animate-pulse rounded bg-surface-2 dark:bg-zinc-800" />
            <div className="mt-3 h-7 w-full animate-pulse rounded-lg bg-surface-2/70 dark:bg-zinc-800/70" />
          </div>
        ))}
      </div>
      <div className="card p-5">
        <div className="h-4 w-36 animate-pulse rounded bg-surface-2 dark:bg-zinc-800" />
        <div className="mt-4 flex h-36 items-end gap-1.5">
          {[35, 55, 40, 70, 48, 85, 60, 92, 66, 78, 52, 88, 72, 96].map((h, i) => (
            <div key={i} className="flex-1 animate-pulse rounded-t-md bg-brand-100 dark:bg-brand-500/20" style={{ height: `${h}%`, animationDelay: `${i * 60}ms` }} />
          ))}
        </div>
      </div>
    </div>
  )
}


function InterestBars({ insights }: { insights: UserInsights }) {
  if (insights.opted_out) {
    return <p className="rounded-2xl bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-700 dark:bg-amber-950/50 dark:text-amber-300">
      Opted out of personalized ads/interests · رافض التخصيص — excluded from segments/export
    </p>
  }
  if (!insights.interests.length) return <p className="text-sm muted">No interest signals yet · لسه مفيش إشارات اهتمام</p>
  return (
    <div className="space-y-2.5">
      {insights.interests.slice(0, 10).map((interest) => (
        <div key={interest.key}>
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="font-semibold">{interest.label} {interest.trend === 'rising' && <span className="text-rose-500">↗</span>}</span>
            <span className="font-black tabular-nums">{interest.score}</span>
          </div>
          <div className="mt-1 h-2.5 overflow-hidden rounded-full bg-surface-2 dark:bg-zinc-800">
            <div className="h-full rounded-full bg-gradient-to-r from-brand-500 to-fuchsia-500 transition-all duration-500" style={{ width: `${interest.score}%` }} />
          </div>
        </div>
      ))}
    </div>
  )
}

function UserInsightsCard({ insights }: { insights: UserInsights }) {
  const e = insights.engagement
  return (
    <section className="card p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-3">
        <Avatar user={insights.user} size={48} link />
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-black"><NameWithBadge user={insights.user} /></h3>
          <p className="text-xs muted">@{insights.user.username} · {fmtCount(insights.followers)} followers · activity: {insights.activity_level}</p>
        </div>
        <Link to={`/profile/${insights.user.username}`} className="btn-secondary !px-3 !py-1.5 !text-xs">Profile</Link>
      </div>
      <div className="mt-4 grid gap-5 lg:grid-cols-2">
        <div>
          <h4 className="mb-3 text-sm font-black">Interests · الاهتمامات</h4>
          <InterestBars insights={insights} />
        </div>
        <div className="space-y-4 text-sm">
          <div className="grid grid-cols-2 gap-2">
            {[
              ['Watch minutes · دقائق مشاهدة', e.watch_minutes ?? 0],
              ['Completion · الإكمال', `${Math.round((e.avg_completion_rate || 0) * 100)}%`],
              ['Replays · إعادة', e.replay_count ?? 0],
              ['Skip rate · تخطي', `${Math.round((e.skip_rate || 0) * 100)}%`],
              ['Engagement rate · تفاعل', e.engagement_rate ?? 0],
              ['Searches · بحث', e.searches ?? 0],
            ].map(([label, value]) => (
              <div key={label} className="rounded-2xl bg-surface-2 p-3 dark:bg-zinc-800">
                <p className="text-lg font-black tabular-nums">{value}</p>
                <p className="text-[11px] font-semibold muted">{label}</p>
              </div>
            ))}
          </div>
          <p><span className="font-bold">Best times · أفضل أوقات:</span>{' '}
            {insights.best_times.length ? insights.best_times.map((t) => t.label).join(' · ') : '—'} (Cairo)</p>
          <p><span className="font-bold">Content · المحتوى:</span>{' '}
            Reels {insights.content_types.reels}% · Posts {insights.content_types.posts}% · Stories {insights.content_types.stories}%</p>
          <p><span className="font-bold">Language · اللغة:</span>{' '}
            {insights.language} (Arabic {insights.language_mix.arabic}% / English {insights.language_mix.english}%)</p>
          {!!insights.top_hashtags.length && (
            <p className="flex flex-wrap gap-1.5">
              {insights.top_hashtags.slice(0, 8).map((h) => (
                <span key={h.tag} className="rounded-full bg-brand-50 px-2.5 py-1 text-xs font-bold text-brand-700 dark:bg-brand-500/10 dark:text-brand-300">#{h.tag}</span>
              ))}
            </p>
          )}
          {!!insights.top_sounds.length && (
            <p className="text-xs muted">♪ {insights.top_sounds.map((sound) => sound.title).join(' · ')}</p>
          )}
        </div>
      </div>
    </section>
  )
}

function AudiencePanel({ initialUserId }: { initialUserId?: number }) {
  const { toast } = useToast()
  const [report, setReport] = useState<AudienceReport | null>(null)
  const [selected, setSelected] = useState<UserInsights | null>(null)
  const [loading, setLoading] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [filters, setFilters] = useState({
    interest: '', min_score: '15', activity: '', verified: '',
    min_followers: '', joined_after: '', joined_before: '',
  })
  const cleanFilters = () => Object.fromEntries(
    Object.entries(filters).filter(([, v]) => v !== ''),
  )
  const load = async (nextFilters = filters) => {
    setLoading(true)
    try {
      const clean = Object.fromEntries(Object.entries(nextFilters).filter(([, v]) => v !== ''))
      setReport(await api.adminAudience(clean))
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not load audience insights', 'error')
    } finally { setLoading(false) }
  }
  useEffect(() => { void load() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (initialUserId) {
      api.adminUserInsights(initialUserId).then(setSelected).catch(() => {})
    }
  }, [initialUserId])
  const openUser = async (id: number) => {
    try { setSelected(await api.adminUserInsights(id)) }
    catch (e) { toast(e instanceof Error ? e.message : 'Could not load user insights', 'error') }
  }
  const exportCsv = async () => {
    setExporting(true)
    try {
      const blob = await api.adminAudienceExport(cleanFilters())
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'audience-segment.csv'
      a.click()
      URL.revokeObjectURL(url)
      toast('Segment exported · اتصدّرت الشريحة', 'success')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Export failed', 'error')
    } finally { setExporting(false) }
  }
  if (loading && !report) return <div className="mt-6"><Spinner label="Building audience insights · بيجهز تقارير الجمهور" /></div>
  if (!report) return <div className="mt-6"><EmptyState title="No audience data · مفيش بيانات جمهور" /></div>
  return (
    <div className="mt-6 space-y-4">
      <section className="card overflow-hidden">
        <div className="bg-gradient-to-r from-brand-600 via-fuchsia-600 to-rose-500 p-5 text-white">
          <h2 className="text-xl font-black">Audience / Insights · الجمهور والاهتمامات 🎯</h2>
          <p className="mt-1 max-w-3xl text-sm text-white/85">
            First-party interest profiles for recommendations and future ad targeting. Admin-only, audit-logged,
            never sold or shared externally. Opted-out users are excluded.
          </p>
          <p className="mt-3 text-sm font-bold">
            {fmtCount(report.eligible_users)} eligible users · {fmtCount(report.total_users_scanned)} scanned
          </p>
        </div>
        <div className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-xs font-bold">Interest · اهتمام
            <select value={filters.interest} onChange={(e) => setFilters({ ...filters, interest: e.target.value })} className="input mt-1 w-full">
              <option value="">All interests · الكل</option>
              {report.taxonomy.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
            </select>
          </label>
          <label className="text-xs font-bold">Min score · أقل درجة
            <input type="number" min={0} max={100} value={filters.min_score}
              onChange={(e) => setFilters({ ...filters, min_score: e.target.value })} className="input mt-1 w-full" />
          </label>
          <label className="text-xs font-bold">Activity · النشاط
            <select value={filters.activity} onChange={(e) => setFilters({ ...filters, activity: e.target.value })} className="input mt-1 w-full">
              <option value="">Any · أي نشاط</option>
              <option value="power">Power</option><option value="high">High</option>
              <option value="medium">Medium</option><option value="low">Low</option>
            </select>
          </label>
          <label className="text-xs font-bold">Verified · موثق
            <select value={filters.verified} onChange={(e) => setFilters({ ...filters, verified: e.target.value })} className="input mt-1 w-full">
              <option value="">Any · الكل</option><option value="true">Verified only</option><option value="false">Not verified</option>
            </select>
          </label>
          <label className="text-xs font-bold">Min followers · أقل متابعين
            <input type="number" min={0} value={filters.min_followers}
              onChange={(e) => setFilters({ ...filters, min_followers: e.target.value })} className="input mt-1 w-full" />
          </label>
          <label className="text-xs font-bold">Joined after · انضم بعد
            <input type="date" value={filters.joined_after}
              onChange={(e) => setFilters({ ...filters, joined_after: e.target.value })} className="input mt-1 w-full" />
          </label>
          <label className="text-xs font-bold">Joined before · انضم قبل
            <input type="date" value={filters.joined_before}
              onChange={(e) => setFilters({ ...filters, joined_before: e.target.value })} className="input mt-1 w-full" />
          </label>
          <div className="flex items-end gap-2">
            <button onClick={() => load()} disabled={loading} className="btn-primary flex-1">
              {loading ? 'Loading…' : `Preview (${report.users.length}) · معاينة`}
            </button>
            <button onClick={exportCsv} disabled={exporting || !report.users.length} className="btn-secondary flex-1">
              {exporting ? 'Exporting…' : '⬇ CSV'}
            </button>
          </div>
        </div>
      </section>

      <section>
        <h3 className="section-title">Auto segments · شرائح جاهزة</h3>
        {report.segments.length === 0
          ? <p className="mt-2 text-sm muted">Segments appear as watch/interaction signals grow · الشرائح هتظهر مع نمو الإشارات</p>
          : (
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {report.segments.map((segment) => (
                <button key={segment.key} onClick={() => {
                  const next = { ...filters, interest: segment.key, min_score: '15' }
                  setFilters(next); void load(next)
                }} className="card-hover p-4 text-left">
                  <p className="font-black">{segment.label}</p>
                  <p className="mt-2 text-3xl font-black tabular-nums">{fmtCount(segment.size)}</p>
                  <p className="mt-1 text-xs muted">
                    users · avg score {segment.avg_score} · engagement {segment.avg_engagement_rate}
                    {' '}· <span className={segment.growth_pct >= 0 ? 'font-bold text-emerald-600' : 'font-bold text-rose-500'}>
                      {segment.growth_pct >= 0 ? '▲' : '▼'} {Math.abs(segment.growth_pct)}%
                    </span>
                  </p>
                </button>
              ))}
            </div>
          )}
      </section>

      {selected && <UserInsightsCard insights={selected} />}

      <section className="card p-4 sm:p-5">
        <h3 className="section-title">Segment users · مستخدمين الشريحة ({report.users.length})</h3>
        {report.users.length === 0
          ? <p className="mt-3 text-sm muted">No users match these filters · مفيش مستخدمين مطابقين</p>
          : (
            <ul className="mt-3 divide-y divide-line/60 dark:divide-zinc-800/70">
              {report.users.slice(0, 100).map((u) => (
                <li key={u.user.id} className="flex flex-wrap items-center gap-3 py-3">
                  <Avatar user={u.user} size={42} link />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-bold"><NameWithBadge user={u.user} /></p>
                    <p className="truncate text-xs muted">
                      @{u.user.username} · {u.activity_level} · {fmtCount(u.followers)} followers
                      {u.interests[0] ? ` · ${u.interests[0].label} ${u.interests[0].score}` : ''}
                    </p>
                    {!!u.interests.length && (
                      <p className="mt-1 flex flex-wrap gap-1">
                        {u.interests.slice(0, 4).map((i) => (
                          <span key={i.key} className="rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-bold dark:bg-zinc-800">
                            {i.key} {i.score}
                          </span>
                        ))}
                      </p>
                    )}
                  </div>
                  <button onClick={() => openUser(u.user.id)} className="btn-secondary !px-3 !py-1.5 !text-xs">
                    Insights · الاهتمامات
                  </button>
                </li>
              ))}
            </ul>
          )}
      </section>
    </div>
  )
}

export default function Admin() {
  const { user } = useAuth()
  const [searchParams] = useSearchParams()
  const initialTab = (['overview', 'users', 'audience', 'verification', 'reports', 'logs'] as Tab[])
    .includes(searchParams.get('tab') as Tab) ? (searchParams.get('tab') as Tab) : 'overview'
  const [tab, setTab] = useState<Tab>(initialTab)
  const [overview, setOverview] = useState<AdminOverview | null>(null)
  const [showDeleted, setShowDeleted] = useState(false)
  const [userSearch, setUserSearch] = useState('')
  const [chartRange, setChartRange] = useState<7 | 30>(7)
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
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null)
  const [liveFlash, setLiveFlash] = useState('')
  const [error, setError] = useState('')
  const { toast } = useToast()

  const isAdmin = user && ['admin', 'super_admin', 'moderator'].includes(user.role ?? '')
  const isFullAdmin = user && ['admin', 'super_admin'].includes(user.role ?? '')

  const loadTab = async (t: Tab) => {
    setLoading(true)
    try {
      if (t === 'overview') { setOverview(await api.adminOverview()); setLastUpdated(new Date()) }
      if (t === 'users') setUsers(normalizePage<User>(await api.adminUsers(1, showDeleted)).items)
      if (t === 'audience') { /* AudiencePanel loads its own report */ }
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
  useEffect(() => { if (isAdmin) loadTab(tab) }, [tab, isAdmin, verifStatus, reportStatus, reportType, showDeleted])
  useEffect(() => { if (isAdmin && !overview) api.adminOverview().then((o) => { setOverview(o); setLastUpdated(new Date()) }).catch(() => {}) }, [isAdmin])

  // Live dashboard: admin-relevant notifications (new report, verification
  // request/trial) refresh the numbers + badges instantly with a toast;
  // a quiet 60s poll keeps everything else fresh.
  useEffect(() => {
    if (!isAdmin) return
    const refresh = () => api.adminOverview()
      .then((o) => { setOverview(o); setLastUpdated(new Date()) })
      .catch(() => {})
    const off = onSocket('notification:new', (n) => {
      if (n.type === 'report_new' || n.type === 'verification_request' || n.type === 'verification_trial_started') {
        setLiveFlash(n.type)
        toast(n.type === 'report_new'
          ? '🚩 New report · بلاغ جديد — dashboard updated'
          : '✔️ Verification activity · نشاط توثيق — dashboard updated', 'info')
        refresh()
        window.setTimeout(() => setLiveFlash(''), 4000)
      }
    })
    const t = window.setInterval(refresh, 60000)
    return () => { off(); window.clearInterval(t) }
  }, [isAdmin, toast])
  useEffect(() => {
    const t = searchParams.get('tab') as Tab | null
    if (t && ['overview', 'users', 'audience', 'verification', 'reports', 'logs'].includes(t)) setTab(t)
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
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="page-title">Admin dashboard · لوحة التحكم</h1>
          <p className="mt-1 text-sm muted">Signed in as {displayName(user)} ({user?.role})</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold ring-1 ring-inset transition-all duration-300 ${liveFlash
            ? 'bg-brand-600 text-white ring-brand-600 shadow-brand'
            : 'bg-emerald-50 text-emerald-700 ring-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900/60'}`}>
            <span className="h-2 w-2 animate-live-dot rounded-full bg-current" />
            Live · مباشر{lastUpdated ? ` · ${lastUpdated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}` : ''}
          </span>
          {overview && (
            <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold ring-1 ring-inset ${overview.health.db === 'ok' ? 'bg-emerald-50 text-emerald-700 ring-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900/60' : 'bg-rose-50 text-rose-700 ring-rose-100 dark:bg-rose-950/50 dark:text-rose-300 dark:ring-rose-900/60'}`}>
              <span className="h-2 w-2 rounded-full bg-current" />
              API {overview.health.api} · DB {overview.health.db}
            </span>
          )}
          <button onClick={() => loadTab(tab)} className="btn-secondary !px-3 !py-1.5 !text-xs active:scale-95">
            ⟳ Refresh · تحديث
          </button>
        </div>
      </div>

      <div className="card no-scrollbar mt-5 flex gap-1 overflow-x-auto p-1.5">
        {([
          ['overview', 'Overview · نظرة عامة', 0],
          ['users', 'Users · المستخدمين', 0],
          ...(isFullAdmin ? [['audience', 'Audience · الجمهور والاهتمامات', 0] as [Tab, string, number]] : []),
          ['verification', 'Verification · التوثيق', overview?.kpis.verification_pending ?? 0],
          ['reports', 'Reports · البلاغات', overview?.kpis.reports_open ?? 0],
          ['logs', 'Logs · السجل', 0],
        ] as [Tab, string, number][]).map(([t, label, badge]) => (
          <button key={t} onClick={() => setTab(t)} className={`tab-btn relative whitespace-nowrap ${tab === t ? 'tab-btn-active' : ''}`}>
            {label}
            {badge > 0 && (
              <span key={badge} className="ml-1.5 inline-flex min-w-5 animate-pop-in items-center justify-center rounded-full bg-rose-500 px-1.5 py-0.5 text-[11px] font-bold text-white">{badge}</span>
            )}
          </button>
        ))}
      </div>

      {loading && tab === 'overview' && !overview ? <DashboardSkeleton />
        : loading ? <div className="mt-6"><Spinner /></div>
        : error ? <div className="mt-6"><ErrorState message={error} onRetry={() => loadTab(tab)} /></div>
        : tab === 'overview' && overview ? (
          <div key="overview" className="mt-6 animate-fade-in space-y-4">
            {(overview.kpis.reports_open > 0 || overview.kpis.verification_pending > 0) && (
              <div className="grid gap-3 sm:grid-cols-2">
                <button onClick={() => setTab('reports')} className="card-hover flex items-center gap-3.5 p-4 text-left">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-rose-50 text-xl ring-1 ring-inset ring-rose-100 dark:bg-rose-950/50 dark:ring-rose-900/60" aria-hidden>🚩</span>
                  <span className="min-w-0">
                    <span className="block font-bold">{overview.kpis.reports_open} open reports · بلاغات مفتوحة</span>
                    <span className="block text-xs muted">Review the queue · راجع البلاغات ←</span>
                  </span>
                </button>
                <button onClick={() => setTab('verification')} className="card-hover flex items-center gap-3.5 p-4 text-left">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-sky-50 text-xl ring-1 ring-inset ring-sky-100 dark:bg-sky-950/50 dark:ring-sky-900/60" aria-hidden>✔️</span>
                  <span className="min-w-0">
                    <span className="block font-bold">{overview.kpis.verification_pending} verification requests · طلبات توثيق</span>
                    <span className="block text-xs muted">Approve or reject · وافق أو ارفض ←</span>
                  </span>
                </button>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <KpiCard index={0} icon="👥" label="Total users · المستخدمين" value={overview.kpis.users_total} sub={`${fmtCount(overview.kpis.users_active)} active · نشط`}
                delta={overview.deltas?.users} spark={overview.series.slice(-14).map((d) => d.signups)} sparkColor="#6366f1" onClick={() => setTab('users')} />
              <KpiCard index={1} icon="✨" label="New today · جداد النهارده" value={overview.kpis.new_users_today} sub={`${fmtCount(overview.kpis.new_users_week)} this week · الأسبوع ده`}
                spark={overview.series.slice(-14).map((d) => d.signups)} sparkColor="#8b5cf6" />
              <KpiCard index={2} icon="📝" label="Posts · المنشورات" value={overview.kpis.posts} sub={`${fmtCount(overview.kpis.videos)} videos/reels · فيديو`}
                delta={overview.deltas?.posts} spark={overview.series.slice(-14).map((d) => d.posts)} sparkColor="#10b981" />
              <KpiCard index={3} icon="💬" label="Comments · التعليقات" value={overview.kpis.comments}
                delta={overview.deltas?.comments} spark={overview.series.slice(-14).map((d) => d.comments ?? 0)} sparkColor="#0ea5e9" />
              <KpiCard index={4} icon="❤️" label="Likes · الإعجاب" value={overview.kpis.likes}
                delta={overview.deltas?.likes} spark={overview.series.slice(-14).map((d) => d.likes ?? 0)} sparkColor="#f43f5e" />
              <KpiCard index={5} icon="🚩" label="Open reports · بلاغات مفتوحة" value={overview.kpis.reports_open} onClick={() => setTab('reports')} />
              <KpiCard index={6} icon="✔️" label="Verification pending · توثيق منتظر" value={overview.kpis.verification_pending} sub={`${fmtCount(overview.kpis.trials_active)} free weeks active · أسبوع مجاني شغال`} onClick={() => setTab('verification')} />
              <KpiCard index={7} icon="🟢" label="Active sessions · جلسات نشطة" value={overview.kpis.sessions_active} sub={`${fmtCount(overview.kpis.groups)} groups · مجموعة`} />
            </div>

            <section className="card p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="section-title">Growth · النمو</h2>
                <div className="flex gap-1">
                  {([7, 30] as const).map((r) => (
                    <button key={r} onClick={() => setChartRange(r)} className={`tab-btn !px-3 !py-1.5 text-xs ${chartRange === r ? 'tab-btn-active' : ''}`}>{r} days · {r} يوم</button>
                  ))}
                </div>
              </div>
              <div className="mt-4 grid gap-6 lg:grid-cols-2">
                <BarChart key={`signups-${chartRange}`} title="Signups · تسجيلات جديدة" color="#6366f1"
                  data={overview.series.slice(-chartRange).map((d) => ({ date: d.date, value: d.signups }))} />
                <BarChart key={`posts-${chartRange}`} title="Posts · منشورات" color="#10b981"
                  data={overview.series.slice(-chartRange).map((d) => ({ date: d.date, value: d.posts }))} />
              </div>
            </section>

            <div className="grid gap-4 lg:grid-cols-3">
              <section className="card animate-card-in p-4 sm:p-5" style={{ animationDelay: '120ms' }}>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="section-title">🚩 Reports by category · البلاغات حسب النوع</h2>
                  <button onClick={() => setTab('reports')} className="text-xs font-semibold text-brand-600 hover:underline dark:text-brand-300">Open ←</button>
                </div>
                {(overview.reports_by_category?.length ?? 0) === 0
                  ? <p className="mt-3 text-sm muted">No open reports 🎉 · مفيش بلاغات مفتوحة</p>
                  : <ProgressRows rows={(overview.reports_by_category ?? []).map((r, i) => ({
                      label: r.category.replace(/_/g, ' '), count: r.count,
                      color: ['#f43f5e', '#f59e0b', '#8b5cf6', '#0ea5e9', '#10b981', '#6366f1'][i % 6],
                      onClick: () => setTab('reports'),
                    }))} />}
              </section>

              <section className="card animate-card-in p-4 sm:p-5" style={{ animationDelay: '180ms' }}>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="section-title">✔️ Verification · التوثيق</h2>
                  <button onClick={() => setTab('verification')} className="text-xs font-semibold text-brand-600 hover:underline dark:text-brand-300">Open ←</button>
                </div>
                <ProgressRows rows={[
                  { label: 'Pending · منتظر', count: overview.verification?.pending ?? overview.kpis.verification_pending, color: '#f59e0b', onClick: () => setTab('verification') },
                  { label: 'Free week active · أسبوع مجاني شغال', count: overview.verification?.trials_active ?? overview.kpis.trials_active, color: '#0ea5e9' },
                  { label: 'Approved · اتوافق', count: overview.verification?.approved ?? 0, color: '#10b981' },
                  { label: 'Rejected · اترفض', count: overview.verification?.rejected ?? 0, color: '#f43f5e' },
                  { label: 'Verified accounts · حسابات موثقة', count: overview.verification?.verified_total ?? 0, color: '#6366f1' },
                ]} />
                <p className="mt-3 text-xs muted">
                  Price · السعر: <span className="font-bold text-ink dark:text-zinc-100">{overview.verification?.price || '—'}</span>
                  {overview.verification?.revenue_estimate != null && (
                    <> · Est. revenue · إيراد تقديري: <span className="font-bold text-emerald-600 dark:text-emerald-400">{fmtCount(overview.verification.revenue_estimate)}</span></>
                  )}
                  {' '}· Trials used · تجارب مستخدمة: {fmtCount(overview.verification?.trials_total ?? 0)}
                </p>
              </section>

              <section className="card animate-card-in p-4 sm:p-5" style={{ animationDelay: '240ms' }}>
                <h2 className="section-title">🔥 Top content · أعلى المحتوى</h2>
                {(overview.top_content?.length ?? 0) === 0
                  ? <p className="mt-3 text-sm muted">No posts yet. · لسه مفيش منشورات</p>
                  : (
                    <ul className="mt-3 space-y-2">
                      {(overview.top_content ?? []).map((post, i) => (
                        <li key={post.id} className="animate-card-in" style={{ animationDelay: `${i * 60}ms` }}>
                          <Link to={`/post/${post.id}`}
                            className="flex items-center gap-3 rounded-2xl p-2 transition-all duration-200 hover:bg-surface-2 hover:translate-x-0.5 active:scale-[0.99] dark:hover:bg-zinc-800/70">
                            <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-black ${i === 0 ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300' : 'bg-surface-2 text-ink-3 dark:bg-zinc-800 dark:text-zinc-400'}`}>{i + 1}</span>
                            {post.image_url
                              ? <img src={mediaUrl(post.image_url)} alt="" className="h-11 w-11 shrink-0 rounded-xl object-cover ring-1 ring-black/5 dark:ring-white/10" />
                              : <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-lg dark:bg-zinc-800" aria-hidden>{post.media_type === 'video' ? '🎬' : '📝'}</span>}
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-semibold">{post.caption || '(no caption · بدون نص)'}</span>
                              <span className="block truncate text-xs muted">
                                {post.author ? `@${post.author.username}` : ''} · ❤️ {fmtCount(post.likes)} · 💬 {fmtCount(post.comments)} · 👁 {fmtCount(post.view_count)}
                              </span>
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
              </section>
            </div>

            {overview.algorithm && (
              <section className="card animate-card-in overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 bg-gradient-to-r from-brand-600 to-fuchsia-600 px-5 py-4 text-white">
                  <div>
                    <h2 className="font-black">🤖 Recommendation algorithm · خوارزمية التوصية</h2>
                    <p className="text-xs text-white/80">For You ranking signals, last 7 days · إشارات ترتيب For You آخر 7 أيام</p>
                  </div>
                  <button onClick={() => setTab('audience')} className="rounded-full bg-white px-4 py-2 text-xs font-black text-brand-700">
                    Audience insights · الجمهور
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 lg:grid-cols-6">
                  {[
                    ['Watch events', fmtCount(overview.algorithm.watch_events_7d)],
                    ['Watch minutes', fmtCount(Math.round(overview.algorithm.watch_minutes_7d))],
                    ['Avg completion', `${Math.round(overview.algorithm.avg_completion_rate * 100)}%`],
                    ['Skip rate', `${Math.round(overview.algorithm.skip_rate * 100)}%`],
                    ['Replays', fmtCount(overview.algorithm.replays_7d)],
                    ['Exploration', `${Math.round(overview.algorithm.exploration_share * 100)}%`],
                  ].map(([label, value]) => (
                    <div key={label} className="rounded-2xl bg-surface-2 p-3 dark:bg-zinc-800">
                      <p className="text-xl font-black tabular-nums">{value}</p>
                      <p className="text-[11px] font-semibold muted">{label}</p>
                    </div>
                  ))}
                </div>
                <div className="space-y-2 px-5 pb-5">
                  {overview.algorithm.top_signals.map((signal) => (
                    <div key={signal.key} className="flex items-center gap-3 text-sm">
                      <span className="w-52 shrink-0 truncate font-semibold">{signal.label}</span>
                      <span className="h-2.5 flex-1 overflow-hidden rounded-full bg-surface-2 dark:bg-zinc-800">
                        <span className="block h-full rounded-full bg-gradient-to-r from-brand-500 to-fuchsia-500" style={{ width: `${Math.min(100, signal.weight * 3.4)}%` }} />
                      </span>
                      <span className="w-10 text-right font-black tabular-nums">{signal.weight}</span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <div className="grid gap-4 lg:grid-cols-5">
              <section className="card p-4 sm:p-5 lg:col-span-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="section-title">Recent activity · آخر النشاط</h2>
                  <button onClick={() => setTab('logs')} className="text-xs font-semibold text-brand-600 hover:underline dark:text-brand-300">All logs · كل السجل ←</button>
                </div>
                {overview.recent_activity.length === 0
                  ? <p className="mt-3 text-sm muted">No admin activity yet. · لسه مفيش نشاط إداري.</p>
                  : <ul className="mt-1 divide-y divide-line/60 dark:divide-zinc-800/70">{overview.recent_activity.map((l) => <LogRow key={l.id} l={l} />)}</ul>}
              </section>
              <section className="card p-4 sm:p-5 lg:col-span-2">
                <h2 className="section-title">Quick actions · إجراءات سريعة</h2>
                <div className="mt-3 grid gap-2">
                  <button onClick={() => setTab('reports')} className="btn-secondary justify-start">🚩 Review reports · مراجعة البلاغات{overview.kpis.reports_open ? ` (${overview.kpis.reports_open})` : ''}</button>
                  <button onClick={() => setTab('verification')} className="btn-secondary justify-start">✔️ Verification queue · طلبات التوثيق{overview.kpis.verification_pending ? ` (${overview.kpis.verification_pending})` : ''}</button>
                  <button onClick={() => setTab('users')} className="btn-secondary justify-start">👥 Manage users · إدارة المستخدمين</button>
                  <button onClick={() => setTab('logs')} className="btn-secondary justify-start">🧾 Audit logs · سجل الإجراءات</button>
                </div>
                <h3 className="mt-5 text-sm font-semibold">System health · حالة النظام</h3>
                <ul className="mt-2 space-y-1.5 text-sm">
                  <li className="flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-emerald-500" /> API: {overview.health.api}</li>
                  <li className="flex items-center gap-2"><span className={`h-2 w-2 rounded-full ${overview.health.db === 'ok' ? 'bg-emerald-500' : 'bg-rose-500'}`} /> Database · قاعدة البيانات: {overview.health.db}</li>
                  <li className="muted">Uptime · وقت التشغيل: {Math.floor(overview.health.uptime_seconds / 3600)}h {Math.floor((overview.health.uptime_seconds % 3600) / 60)}m</li>
                </ul>
              </section>
            </div>
          </div>
        ) : tab === 'users' ? (
          <div className="mt-6 space-y-3">
            <div className="card flex flex-wrap items-center gap-2.5 p-3.5">
              <input value={userSearch} onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Search name, @username, email… · ابحث…"
                className="input min-w-0 flex-1 !py-2 text-sm" aria-label="Search users" />
              <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
                <input type="checkbox" checked={showDeleted} onChange={(e) => setShowDeleted(e.target.checked)}
                  className="h-4 w-4 rounded accent-brand-600" />
                Show deleted · إظهار المحذوفين
              </label>
            </div>
            {users
              .filter((u) => {
                const q = userSearch.trim().toLowerCase()
                if (!q) return true
                return [u.username, u.display_name || '', u.email || ''].some((v) => v.toLowerCase().includes(q))
              })
              .map((u) => (
                <div key={u.id} className={`card-hover p-4 ${u.deleted_at ? 'opacity-60' : ''}`}>
                  <div className="flex items-start gap-3">
                    <Avatar user={u} size={44} link />
                    <div className="min-w-0 flex-1">
                      <Link to={`/profile/${u.username}`} className="block truncate font-semibold hover:underline hover:underline-offset-2">
                        <NameWithBadge user={u} />
                      </Link>
                      <p className="truncate text-xs muted">@{u.username}{u.email ? ` · ${u.email}` : ''}</p>
                      <p className="mt-0.5 text-xs faint">Joined · انضم {timeAgo(u.created_at)}</p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1.5">
                      <span className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-1 text-xs font-semibold capitalize text-brand-700 ring-1 ring-inset ring-brand-100 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20">{u.role}{u.is_verified ? ' ✓' : ''}</span>
                      <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${u.deleted_at ? 'bg-zinc-100 text-zinc-600 ring-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:ring-zinc-700' : u.is_banned ? 'bg-rose-50 text-rose-700 ring-rose-100 dark:bg-rose-950/50 dark:text-rose-300 dark:ring-rose-900/60' : u.is_active ? 'bg-emerald-50 text-emerald-700 ring-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900/60' : 'bg-amber-50 text-amber-700 ring-amber-100 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-900/60'}`}>
                        <span className="h-1.5 w-1.5 rounded-full bg-current" />
                        {u.deleted_at ? 'Deleted · محذوف' : u.is_banned ? 'Banned · محظور' : u.is_active ? 'Active · نشط' : 'Suspended · موقوف'}
                      </span>
                    </div>
                  </div>
                  {!u.deleted_at && (
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {!u.is_verified && <button onClick={() => userAction(u, 'verify')} className="rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-100 transition-all hover:bg-emerald-100 active:scale-95 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900/60">Verify · توثيق</button>}
                      {!!u.is_verified && <button onClick={() => userAction(u, 'revoke')} className="rounded-full bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-700 ring-1 ring-inset ring-sky-100 transition-all hover:bg-sky-100 active:scale-95 dark:bg-sky-950/60 dark:text-sky-300 dark:ring-sky-900/60">Revoke badge · سحب العلامة</button>}
                      {u.is_active && !u.is_banned && <button onClick={() => userAction(u, 'suspend')} className="rounded-full bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-700 ring-1 ring-inset ring-amber-100 transition-all hover:bg-amber-100 active:scale-95 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900/60">Suspend · إيقاف</button>}
                      {!u.is_banned && <button onClick={() => userAction(u, 'ban')} className="rounded-full bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 ring-1 ring-inset ring-rose-100 transition-all hover:bg-rose-100 active:scale-95 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-900/60">Ban · حظر</button>}
                      {(u.is_banned || !u.is_active) && <button onClick={() => userAction(u, 'restore')} className="rounded-full bg-surface-2 px-3 py-1.5 text-xs font-semibold text-ink-2 ring-1 ring-inset ring-line transition-all hover:bg-zinc-200/70 active:scale-95 dark:bg-zinc-800 dark:text-zinc-200 dark:ring-zinc-700">Restore · إعادة تفعيل</button>}
                      <Link to={`/profile/${u.username}`} className="rounded-full bg-surface-2 px-3 py-1.5 text-xs font-semibold text-ink-2 ring-1 ring-inset ring-line transition-all hover:bg-zinc-200/70 active:scale-95 dark:bg-zinc-800 dark:text-zinc-200 dark:ring-zinc-700">Profile · البروفايل</Link>
                      {isFullAdmin && (
                        <Link to={`/admin?tab=audience&user=${u.id}`} className="rounded-full bg-fuchsia-50 px-3 py-1.5 text-xs font-semibold text-fuchsia-700 ring-1 ring-inset ring-fuchsia-100 transition-all hover:bg-fuchsia-100 active:scale-95 dark:bg-fuchsia-950/60 dark:text-fuchsia-300 dark:ring-fuchsia-900/60">
                          🎯 Insights · الاهتمامات
                        </Link>
                      )}
                    </div>
                  )}
                </div>
              ))}
            {users.length === 0 && <EmptyState title="No users · مفيش مستخدمين" />}
          </div>
        ) : tab === 'audience' && isFullAdmin ? (
          <AudiencePanel initialUserId={Number(searchParams.get('user')) || undefined} />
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
          <div className="card mt-6 p-4 sm:p-5">
            <h2 className="section-title">Audit logs · سجل إجراءات الإدارة</h2>
            <p className="mt-1 text-sm muted">مين عمل إيه لمين وإمتى · Who did what to whom, and when.</p>
            {logs.length === 0
              ? <div className="mt-4"><EmptyState title="No audit logs · مفيش سجل لسه" /></div>
              : <ul className="mt-2 divide-y divide-line/60 dark:divide-zinc-800/70">{logs.map((l) => <LogRow key={l.id} l={l} />)}</ul>}
          </div>
        )}
    </div>
  )
}

export type { Post }
