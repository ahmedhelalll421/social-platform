import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api'
import type { VerificationInfo } from '../lib/types'
import { VerifiedBadge } from './ui'
import { IconX } from './icons'

const DISMISS_KEY = 'verified-promo-dismissed-at'
const COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000 // reappear after 7 days

/**
 * Instagram-style Meta Verified promo card for the paid badge.
 * Shown only to unverified users with no pending request, when the admin
 * promo toggle is on; dismissal persists 7 days (localStorage).
 * A pending request shows a slim status strip instead.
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

  if (!info || info.is_verified) return null
  if (info.promo && info.promo.enabled === false) return null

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
  const dismiss = () => {
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())) } catch { /* private mode */ }
    setDismissed(true)
  }

  return (
    <div className="relative mx-3 my-3 overflow-hidden rounded-3xl bg-gradient-to-br from-sky-500 via-blue-600 to-indigo-700 p-5 text-white shadow-lg shadow-blue-600/25 animate-fade-in sm:mx-4">
      <div aria-hidden className="pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full bg-white/15 blur-2xl" />
      <div aria-hidden className="pointer-events-none absolute -bottom-14 -left-8 h-40 w-40 rounded-full bg-cyan-300/25 blur-2xl" />
      <button onClick={dismiss} aria-label="Dismiss · إخفاء"
        className="press absolute right-3 top-3 z-10 rounded-full bg-white/15 p-1.5 text-white/90 backdrop-blur transition hover:bg-white/30">
        <IconX size={14} />
      </button>
      <div className="relative flex items-start gap-4">
        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-white shadow-inner">
          <VerifiedBadge size={34} />
        </div>
        <div className="min-w-0 flex-1 pr-6">
          <h3 className="text-base font-extrabold leading-snug sm:text-lg">
            {headline || 'Get your verified badge · احصل على علامة التوثيق'}
          </h3>
          <ul className="mt-1.5 space-y-0.5 text-[13px] leading-relaxed text-blue-50">
            <li>✓ Blue check next to your name everywhere · علامة زرقاء جنب اسمك في كل مكان</li>
            <li>✓ More trust and credibility · ثقة ومصداقية أكبر لحسابك</li>
            <li>✓ Stand out in comments and search · تميّز في التعليقات والبحث</li>
          </ul>
          {info.price && (
            <p className="mt-2 inline-block rounded-full bg-white/20 px-3 py-1 text-xs font-bold backdrop-blur">
              {info.price}
            </p>
          )}
          <div className="mt-3">
            <Link to="/settings#get-verified"
              className="press inline-flex items-center gap-1.5 rounded-full bg-white px-5 py-2 text-sm font-extrabold text-blue-700 shadow transition hover:bg-blue-50">
              Get verified · وثّق حسابك
            </Link>
          </div>
        </div>
      </div>
    </div>
  )
}
