import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api'
import type { VerificationInfo } from '../lib/types'
import { VerifiedBadge } from './ui'
import { IconCheck, IconShield, IconSparkles, IconX } from './icons'

const DISMISS_KEY = 'verified-promo-dismissed-at'
const COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000 // reappear after 7 days

const BENEFITS = [
  { Icon: IconCheck, en: 'Blue check next to your name, everywhere', ar: 'علامة زرقاء جنب اسمك في كل مكان' },
  { Icon: IconShield, en: 'More trust and credibility', ar: 'ثقة ومصداقية أكبر لحسابك' },
  { Icon: IconSparkles, en: 'Stand out in comments and search', ar: 'تميّز في التعليقات والبحث' },
]

/**
 * Instagram-style Meta Verified promo card for the paid badge.
 * Shown only to unverified users with no pending request, when the admin
 * promo toggle is on; dismissal persists 7 days (localStorage).
 * A pending request shows a slim status strip instead; an active free
 * week shows a countdown strip. Advertises the free 7-day trial when
 * the account can still claim it.
 */
export default function VerifiedPromo() {
  const [info, setInfo] = useState<VerificationInfo | null>(null)
  const [dismissed, setDismissed] = useState(() => {
    try {
      const at = Number(localStorage.getItem(DISMISS_KEY) || 0)
      return at > 0 && Date.now() - at < COOLDOWN_MS
    } catch { return false }
  })

  useEffect(() => {
    let alive = true
    api.verificationInfo().then((d) => { if (alive) setInfo(d) }).catch(() => {})
    return () => { alive = false }
  }, [])

  if (!info) return null
  if (info.promo && info.promo.enabled === false) return null

  // On the free week: slim countdown strip (badge already showing).
  if (info.trial?.active && !info.verified_permanent) {
    return (
      <div className="mx-3 my-3 flex items-center gap-2.5 rounded-2xl border border-sky-200 bg-gradient-to-r from-sky-50 to-indigo-50 px-4 py-3 text-sm dark:border-sky-500/30 dark:from-sky-500/10 dark:to-indigo-500/10 sm:mx-4">
        <VerifiedBadge size={18} />
        <p className="min-w-0 flex-1 font-medium text-sky-900 dark:text-sky-100">
          Free week active — {info.trial.days_left} {info.trial.days_left === 1 ? 'day' : 'days'} left
          <span className="block text-xs font-normal opacity-80" dir="rtl" lang="ar">
            أسبوعك المجاني شغال — باقي {info.trial.days_left} {info.trial.days_left === 1 ? 'يوم' : 'أيام'}
          </span>
        </p>
        <Link to="/settings#get-verified" className="shrink-0 text-xs font-bold text-sky-700 hover:underline dark:text-sky-300">
          Keep it · كمّل
        </Link>
      </div>
    )
  }

  if (info.is_verified) return null

  if (info.request?.status === 'pending') {
    return (
      <div className="mx-3 my-3 flex items-center gap-2.5 rounded-2xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm dark:border-sky-500/30 dark:bg-sky-500/10 sm:mx-4">
        <VerifiedBadge size={18} />
        <p className="min-w-0 flex-1 font-medium text-sky-900 dark:text-sky-100">
          Verification pending review · طلب التوثيق قيد المراجعة
        </p>
        <Link to="/settings#get-verified" className="shrink-0 text-xs font-bold text-sky-700 hover:underline dark:text-sky-300">
          View · عرض
        </Link>
      </div>
    )
  }

  if (dismissed) return null

  const headline = info.promo?.headline?.trim()
  const trialAvailable = !!info.trial?.available
  const dismiss = () => {
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())) } catch { /* private mode */ }
    setDismissed(true)
  }

  return (
    <div className="relative mx-3 my-3 overflow-hidden rounded-[28px] bg-gradient-to-br from-sky-400 via-blue-600 to-indigo-800 p-5 text-white shadow-xl shadow-blue-700/30 ring-1 ring-white/20 animate-fade-in sm:mx-4 sm:p-6">
      {/* glass glow + sheen */}
      <div aria-hidden className="pointer-events-none absolute -right-12 -top-16 h-48 w-48 rounded-full bg-cyan-300/40 blur-3xl" />
      <div aria-hidden className="pointer-events-none absolute -bottom-20 -left-10 h-48 w-48 rounded-full bg-fuchsia-400/25 blur-3xl" />
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-gradient-to-t from-indigo-950/25 via-transparent to-white/10" />
      <button onClick={dismiss} aria-label="Dismiss · إخفاء"
        className="press absolute right-3 top-3 z-10 rounded-full bg-white/15 p-1.5 text-white/90 backdrop-blur transition hover:bg-white/30">
        <IconX size={14} />
      </button>

      <div className="relative">
        <div className="flex items-center gap-4">
          <div className="relative shrink-0 animate-badge-float">
            <div className="relative flex h-16 w-16 items-center justify-center overflow-hidden rounded-[22px] bg-white/95 shadow-lg shadow-blue-900/30 ring-1 ring-white/60">
              <VerifiedBadge size={40} />
              <span aria-hidden className="pointer-events-none absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-sky-200/70 to-transparent animate-badge-shine" />
            </div>
            {trialAvailable && (
              <span className="absolute -bottom-2 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-amber-400 px-2 py-0.5 text-[10px] font-extrabold text-amber-950 shadow">
                FREE WEEK · أسبوع مجاني
              </span>
            )}
          </div>
          <div className="min-w-0 flex-1 pr-5">
            {headline ? (
              <h3 className="text-lg font-extrabold leading-snug tracking-tight sm:text-xl">{headline}</h3>
            ) : (
              <>
                <h3 className="text-lg font-extrabold leading-snug tracking-tight sm:text-xl">Get your verified badge</h3>
                <p className="mt-0.5 text-[15px] font-bold leading-snug text-blue-100" dir="rtl" lang="ar">احصل على علامة التوثيق الزرقاء</p>
              </>
            )}
            {trialAvailable && (
              <p className="mt-1.5 text-[13px] font-semibold text-amber-200">
                First 7 days free — no payment needed
                <span className="block font-medium text-amber-100/90" dir="rtl" lang="ar">أول 7 أيام مجانًا — من غير ما تدفع حاجة</span>
              </p>
            )}
          </div>
        </div>

        <ul className="mt-5 space-y-2.5">
          {BENEFITS.map(({ Icon, en, ar }) => (
            <li key={en} className="flex items-start gap-2.5 rounded-2xl bg-white/10 px-3.5 py-2.5 ring-1 ring-inset ring-white/15 backdrop-blur-sm">
              <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/20">
                <Icon size={13} />
              </span>
              <span className="min-w-0 text-[13px] leading-snug">
                <span className="block font-semibold">{en}</span>
                <span className="block text-blue-100/90" dir="rtl" lang="ar">{ar}</span>
              </span>
            </li>
          ))}
        </ul>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Link to="/settings#get-verified"
            className="press inline-flex items-center gap-2 rounded-full bg-white px-6 py-2.5 text-sm font-extrabold text-blue-700 shadow-lg shadow-blue-950/25 transition hover:bg-blue-50">
            <VerifiedBadge size={16} />
            {trialAvailable ? 'Start free week · ابدأ الأسبوع المجاني' : 'Get verified · وثّق حسابك'}
          </Link>
          {info.price && (
            <span className="rounded-full bg-white/15 px-3.5 py-1.5 text-xs font-bold ring-1 ring-inset ring-white/25 backdrop-blur">
              {trialAvailable ? `then ${info.price} · بعدها ${info.price}` : info.price}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
