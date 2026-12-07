import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import type { VerificationInfo } from '../lib/types'
import { useToast } from '../context/ToastContext'
import { Spinner, VerifiedBadge } from './ui'

/**
 * Paid verification badge: shows the admin-set price + payment instructions,
 * lets the user submit a request with their payment reference, and tracks
 * its status. Payment itself is manual (to the owner); an admin approves.
 */
export default function GetVerified() {
  const [info, setInfo] = useState<VerificationInfo | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [trialBusy, setTrialBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const { toast } = useToast()

  const load = () => {
    api.verificationInfo()
      .then((d) => { setInfo(d); setFailed(false) })
      .catch(() => setFailed(true))
  }
  useEffect(load, [])

  const submit = async () => {
    setBusy(true)
    try {
      const req = await api.requestVerification(note.trim())
      setInfo((prev) => (prev ? { ...prev, request: req } : prev))
      setNote('')
      toast('تم إرسال طلب التوثيق · Verification request sent', 'success')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not send request', 'error')
      load()
    } finally { setBusy(false) }
  }

  const startTrial = async () => {
    setTrialBusy(true)
    try {
      await api.activateVerificationTrial()
      toast('بدأ أسبوعك المجاني ✓ · Your free verification week started', 'success')
      load()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not start the free week', 'error')
      load()
    } finally { setTrialBusy(false) }
  }

  const status = info?.request?.status
  const statusChip = status === 'pending'
    ? 'bg-amber-50 text-amber-700 ring-amber-100 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-900/60'
    : status === 'approved'
      ? 'bg-emerald-50 text-emerald-700 ring-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900/60'
      : 'bg-rose-50 text-rose-700 ring-rose-100 dark:bg-rose-950/50 dark:text-rose-300 dark:ring-rose-900/60'

  return (
    <section className="card overflow-hidden p-5 sm:p-6">
      <div className="flex items-start gap-3.5">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-sky-50 ring-1 ring-inset ring-sky-100 dark:bg-sky-500/10 dark:ring-sky-500/20">
          <VerifiedBadge size={24} />
        </span>
        <div className="min-w-0">
          <h2 className="section-title">Get verified · احصل على علامة التوثيق</h2>
          <p className="mt-1 text-sm leading-relaxed muted">
            العلامة الزرقاء جنب اسمك في كل مكان في الموقع.
            The blue check next to your name, everywhere on the site.
          </p>
        </div>
      </div>

      {!info && !failed && <div className="mt-4"><Spinner label="Loading…" /></div>}
      {failed && (
        <p className="mt-4 text-sm text-rose-600 dark:text-rose-400">
          Could not load verification info. <button onClick={load} className="font-semibold underline underline-offset-2">Retry</button>
        </p>
      )}

      {info?.verified_permanent && (
        <div className="mt-4 flex items-center gap-2 rounded-2xl bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-100 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900/60">
          <VerifiedBadge size={18} /> حسابك موثّق · Your account is verified
        </div>
      )}

      {info?.trial?.active && !info.verified_permanent && (
        <div className="mt-4 rounded-2xl bg-gradient-to-r from-sky-50 to-indigo-50 px-4 py-3 ring-1 ring-inset ring-sky-100 dark:from-sky-500/10 dark:to-indigo-500/10 dark:ring-sky-500/20">
          <p className="flex items-center gap-2 text-sm font-bold text-sky-800 dark:text-sky-200">
            <VerifiedBadge size={18} />
            Free week active — ends in {info.trial.days_left} {info.trial.days_left === 1 ? 'day' : 'days'}
          </p>
          <p className="mt-1 text-sm text-sky-700 dark:text-sky-300" dir="rtl" lang="ar">
            أسبوعك المجاني شغال — بيخلص كمان {info.trial.days_left} {info.trial.days_left === 1 ? 'يوم' : 'أيام'}.
            وثّق حسابك بالدفع قبل ما يخلص عشان العلامة تفضل معاك.
          </p>
          {info.trial.ends_at && (
            <p className="mt-1 text-xs text-sky-600/80 dark:text-sky-400/80">
              Ends · بينتهي: {new Date(info.trial.ends_at).toLocaleString()}
            </p>
          )}
        </div>
      )}

      {info && !info.verified_permanent && (
        <div className="mt-4 space-y-4">
          {info.trial?.available && (
            <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-sky-500 via-blue-600 to-indigo-700 p-5 text-white shadow-lg shadow-blue-600/25">
              <div aria-hidden className="pointer-events-none absolute -right-10 -top-10 h-36 w-36 rounded-full bg-cyan-300/30 blur-2xl" />
              <div className="relative flex flex-wrap items-center gap-4">
                <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-white shadow">
                  <VerifiedBadge size={34} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-extrabold">Try it free for 7 days</p>
                  <p className="text-sm text-blue-100" dir="rtl" lang="ar">جرّب العلامة الزرقاء أسبوع كامل مجانًا — من غير دفع، مرة واحدة بس لكل حساب.</p>
                </div>
                <button onClick={startTrial} disabled={trialBusy}
                  className="press shrink-0 rounded-full bg-white px-5 py-2.5 text-sm font-extrabold text-blue-700 shadow transition hover:bg-blue-50 disabled:opacity-60">
                  {trialBusy ? 'Starting…' : 'ابدأ الأسبوع المجاني · Start free week'}
                </button>
              </div>
            </div>
          )}
          {info.price && (
            <p className="text-sm">
              <span className="font-semibold">السعر · Price:</span>{' '}
              <span className="text-base font-bold tracking-tight text-sky-600 dark:text-sky-400">{info.price}</span>
            </p>
          )}
          <div className="whitespace-pre-line rounded-2xl bg-surface-2/70 px-4 py-3 text-sm leading-relaxed ring-1 ring-inset ring-line/60 dark:bg-white/[0.04] dark:ring-zinc-800">
            {info.instructions}
          </div>

          {status === 'pending' ? (
            <div className="space-y-2">
              <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ring-1 ring-inset ${statusChip}`}>
                ⏳ طلبك قيد المراجعة · Request pending review
              </span>
              <p className="text-sm muted">
                هنبعتلك إشعار أول ما الإدارة تراجع طلبك.
                You will get a notification once the admin reviews it.
              </p>
              {info.request?.note && (
                <p className="text-xs muted">رقم العملية · Reference: <span className="font-mono">{info.request.note}</span></p>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {status === 'rejected' && (
                <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ring-1 ring-inset ${statusChip}`}>
                  الطلب السابق لم يُقبل — تقدر تقدم تاني · Previous request was not approved — you can apply again
                </span>
              )}
              <label className="block text-sm">
                <span className="font-medium">رقم العملية / ملحوظة · Payment reference / note</span>
                <textarea
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  rows={2}
                  maxLength={1000}
                  placeholder="مثال: رقم عملية فودافون كاش أو إنستاباي · e.g. Vodafone Cash / InstaPay transaction number"
                  className="input mt-1.5 w-full"
                />
              </label>
              <button onClick={submit} disabled={busy} className="btn-primary disabled:opacity-60">
                {busy ? 'Sending…' : 'إرسال طلب التوثيق · Submit verification request'}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
