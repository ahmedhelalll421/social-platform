import { useState } from 'react'
import { api } from '../lib/api'
import { useToast } from '../context/ToastContext'
import { Modal } from './ui'

export type ReportTargetType = 'user' | 'post' | 'video' | 'comment' | 'story' | 'group' | 'message'

const CATEGORIES: { key: string; icon: string; en: string; ar: string }[] = [
  { key: 'spam', icon: '🚫', en: 'Spam', ar: 'محتوى مزعج' },
  { key: 'harassment', icon: '😠', en: 'Harassment or bullying', ar: 'مضايقة أو تنمر' },
  { key: 'hate_speech', icon: '🗯️', en: 'Hate speech', ar: 'خطاب كراهية' },
  { key: 'nudity', icon: '🔞', en: 'Nudity or sexual content', ar: 'عُري أو محتوى جنسي' },
  { key: 'violence', icon: '⚠️', en: 'Violence', ar: 'عنف' },
  { key: 'false_information', icon: '📰', en: 'False information', ar: 'معلومات مضللة' },
  { key: 'scam', icon: '🎣', en: 'Scam or fraud', ar: 'نصب أو احتيال' },
  { key: 'impersonation', icon: '🎭', en: 'Impersonation', ar: 'انتحال شخصية' },
  { key: 'self_harm', icon: '🆘', en: 'Self-harm', ar: 'إيذاء النفس' },
  { key: 'other', icon: '✏️', en: 'Other', ar: 'أخرى' },
]

const TARGET_LABEL: Record<ReportTargetType, string> = {
  user: 'Report account · الإبلاغ عن الحساب',
  post: 'Report post · الإبلاغ عن المنشور',
  video: 'Report video · الإبلاغ عن الفيديو',
  comment: 'Report comment · الإبلاغ عن التعليق',
  story: 'Report story · الإبلاغ عن القصة',
  group: 'Report group · الإبلاغ عن المجموعة',
  message: 'Report message · الإبلاغ عن الرسالة',
}

/**
 * Facebook-style report flow: pick a category → optional details →
 * thank-you screen with block/mute shortcuts. The reported person
 * never sees who reported them.
 */
export default function ReportDialog({ targetType, targetId, ownerId, ownerName, onClose }: {
  targetType: ReportTargetType
  targetId: number
  /** Content owner, for block/mute shortcuts on the thank-you screen. */
  ownerId?: number
  ownerName?: string
  onClose: () => void
}) {
  const { toast } = useToast()
  const [step, setStep] = useState<'category' | 'details' | 'done'>('category')
  const [category, setCategory] = useState<string>('')
  const [details, setDetails] = useState('')
  const [busy, setBusy] = useState(false)
  const [duplicate, setDuplicate] = useState(false)

  const submit = async () => {
    setBusy(true)
    try {
      const res = await api.reportContent(targetType, targetId, category, details.trim() || undefined)
      setDuplicate(!!res.duplicate)
      setStep('done')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Report failed · فشل الإبلاغ', 'error')
    } finally { setBusy(false) }
  }

  const shortcut = async (kind: 'block' | 'mute') => {
    if (!ownerId) return
    try {
      if (kind === 'block') await api.block(ownerId)
      else await api.mute(ownerId)
      toast(kind === 'block' ? 'Blocked · تم الحظر' : 'Muted · تم الكتم', 'success')
      onClose()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Action failed', 'error')
    }
  }

  return (
    <Modal title={TARGET_LABEL[targetType]} onClose={onClose}>
      {step === 'category' && (
        <div>
          <p className="text-sm muted">
            Why are you reporting this? · ليه بتبلّغ عن ده؟
            <span className="mt-1 block text-xs faint">
              Your report is anonymous — they won't know who reported. · بلاغك سري، ومش هيعرف مين بلّغ.
            </span>
          </p>
          <div className="mt-4 grid gap-1.5">
            {CATEGORIES.map((c) => (
              <button key={c.key} type="button"
                onClick={() => { setCategory(c.key); setStep('details') }}
                className="flex items-center gap-3 rounded-2xl px-3.5 py-3 text-left ring-1 ring-inset ring-line/70 transition-all hover:bg-surface-2 hover:ring-brand-500/40 active:scale-[0.99] dark:ring-zinc-800 dark:hover:bg-zinc-800/70">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-surface-2 text-lg dark:bg-zinc-800" aria-hidden>{c.icon}</span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold">{c.en}</span>
                  <span className="block text-xs muted">{c.ar}</span>
                </span>
                <span className="ml-auto text-ink-3 dark:text-zinc-500" aria-hidden>›</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {step === 'details' && (
        <div>
          <p className="text-sm">
            <span className="font-semibold">{CATEGORIES.find((c) => c.key === category)?.en}</span>
            <span className="muted"> · {CATEGORIES.find((c) => c.key === category)?.ar}</span>
          </p>
          <label className="mt-4 block text-sm">
            <span className="font-medium">Add details (optional) · تفاصيل إضافية (اختياري)</span>
            <textarea value={details} onChange={(e) => setDetails(e.target.value)} rows={4} maxLength={2000}
              placeholder="Tell us more… · قولنا أكتر…"
              className="input mt-1.5 w-full" />
          </label>
          <div className="mt-4 flex gap-2">
            <button onClick={() => setStep('category')} disabled={busy} className="btn-secondary flex-1 !py-2.5">
              Back · رجوع
            </button>
            <button onClick={submit} disabled={busy} className="btn-primary flex-1 !py-2.5 disabled:opacity-60">
              {busy ? 'Sending… · بيتبعت…' : 'Submit report · إرسال البلاغ'}
            </button>
          </div>
        </div>
      )}

      {step === 'done' && (
        <div className="text-center">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-emerald-50 text-3xl ring-1 ring-inset ring-emerald-100 dark:bg-emerald-950/50 dark:ring-emerald-900/60" aria-hidden>✓</div>
          <h3 className="mt-4 text-lg font-bold tracking-tight">
            {duplicate ? 'Already reported · بلّغت عن ده قبل كده' : 'Thanks for reporting · شكرًا لبلاغك'}
          </h3>
          <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed muted">
            We received your report and our team will review it. We'll notify you with the outcome.
            <span className="mt-1 block">وصلنا بلاغك وفريقنا هيراجعه، وهنبعتلك إشعار بالنتيجة. صاحب المحتوى مش هيعرف مين بلّغ.</span>
          </p>
          {ownerId && (
            <div className="mt-5 grid gap-2 text-left">
              <button onClick={() => shortcut('block')}
                className="flex items-center gap-3 rounded-2xl px-3.5 py-3 ring-1 ring-inset ring-line/70 transition-all hover:bg-rose-50 hover:ring-rose-200 active:scale-[0.99] dark:ring-zinc-800 dark:hover:bg-rose-500/10">
                <span className="text-lg" aria-hidden>⛔</span>
                <span className="text-sm">
                  <span className="block font-semibold">Block {ownerName || 'this account'} · حظر الحساب</span>
                  <span className="block text-xs muted">They won't see you or contact you · مش هيشوفك ولا يكلمك</span>
                </span>
              </button>
              <button onClick={() => shortcut('mute')}
                className="flex items-center gap-3 rounded-2xl px-3.5 py-3 ring-1 ring-inset ring-line/70 transition-all hover:bg-surface-2 active:scale-[0.99] dark:ring-zinc-800 dark:hover:bg-zinc-800/70">
                <span className="text-lg" aria-hidden>🔕</span>
                <span className="text-sm">
                  <span className="block font-semibold">Mute {ownerName || 'this account'} · كتم الحساب</span>
                  <span className="block text-xs muted">Stop seeing their posts · بطّل تشوف منشوراته</span>
                </span>
              </button>
            </div>
          )}
          <button onClick={onClose} className="btn-primary mt-5 w-full !py-2.5">Done · تمام</button>
        </div>
      )}
    </Modal>
  )
}
