import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import type { SiteSettings } from '../lib/types'
import { useSite } from '../context/SiteContext'
import { useToast } from '../context/ToastContext'
import { Spinner } from './ui'
import GmailEmailPanel from './GmailEmailPanel'

const toggleCls = 'relative h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-zinc-300 transition-colors duration-200 checked:bg-brand-600 dark:bg-zinc-700 dark:checked:bg-brand-500 after:absolute after:left-0.5 after:top-0.5 after:h-5 after:w-5 after:rounded-full after:bg-white after:shadow after:transition-transform after:duration-200 checked:after:translate-x-5'

export default function SiteSettingsPanel() {
  const [s, setS] = useState<SiteSettings | null>(null)
  const [busy, setBusy] = useState(false)
  const { toast } = useToast()
  const { refreshSite } = useSite()

  useEffect(() => {
    api.adminSiteSettings().then(setS).catch((e) => toast(e instanceof Error ? e.message : 'Could not load site settings', 'error'))
  }, [])

  if (!s) return <div className="mt-6"><Spinner label="Loading site settings…" /></div>

  const set = <K extends keyof SiteSettings>(key: K, value: SiteSettings[K]) =>
    setS((prev) => (prev ? { ...prev, [key]: value } : prev))

  const save = async () => {
    setBusy(true)
    try {
      const saved = await api.updateSiteSettings(s)
      setS(saved)
      refreshSite()
      toast('Site settings saved', 'success')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save site settings', 'error')
    } finally { setBusy(false) }
  }

  const toggle = (key: keyof SiteSettings, label: string, sub: string, danger = false) => (
    <label className="flex cursor-pointer items-center justify-between gap-3 py-3 text-sm">
      <span className="font-medium">
        <span className={danger && s[key] ? 'text-rose-600 dark:text-rose-400' : ''}>{label}</span>
        <span className="block text-xs font-normal muted">{sub}</span>
      </span>
      <input type="checkbox" checked={!!s[key]} onChange={(e) => set(key, e.target.checked as never)} className={toggleCls} />
    </label>
  )

  const text = (key: keyof SiteSettings, label: string, placeholder = '', area = false) => (
    <label className="block py-3 text-sm">
      <span className="mb-1.5 block font-medium">{label}</span>
      {area
        ? <textarea value={String(s[key] ?? '')} onChange={(e) => set(key, e.target.value as never)} placeholder={placeholder} rows={3} className="w-full input" />
        : <input value={String(s[key] ?? '')} onChange={(e) => set(key, e.target.value as never)} placeholder={placeholder} className="w-full input" />}
    </label>
  )

  const num = (key: keyof SiteSettings, label: string, sub: string, min: number, max: number) => (
    <label className="flex items-center justify-between gap-3 py-3 text-sm">
      <span className="font-medium">{label}<span className="block text-xs font-normal muted">{sub}</span></span>
      <input type="number" min={min} max={max} value={Number(s[key])}
        onChange={(e) => set(key, Number(e.target.value) as never)}
        className="w-24 shrink-0 rounded-full border border-line bg-surface-2/70 px-3 py-1.5 text-center text-sm font-semibold outline-none focus:border-brand-500 focus:ring-4 focus:ring-brand-500/15 dark:border-zinc-700 dark:bg-zinc-800" />
    </label>
  )

  const section = (title: string, sub: string, children: React.ReactNode) => (
    <section className="card p-5 sm:p-6">
      <h3 className="section-title !text-[17px]">{title}</h3>
      <p className="mt-0.5 text-xs muted">{sub}</p>
      <div className="mt-1 divide-y divide-line/70 dark:divide-zinc-800">{children}</div>
    </section>
  )

  return (
    <div className="mt-5 space-y-4 animate-fade-in">
      {s.maintenance_mode && (
        <div className="rounded-card border border-rose-300/70 bg-rose-50/80 p-4 text-sm font-semibold text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300">
          Maintenance mode is ON — only admins can use the site right now.
        </div>
      )}
      {section('Site identity', 'Name and tagline shown in the top bar, sidebar and footer', <>
        {text('site_name', 'Site name', 'Social')}
        {text('site_tagline', 'Tagline', 'Connect · Share · Belong')}
      </>)}
      {section('Access', 'Who can join and use the site', <>
        {toggle('registration_open', 'Registration open', 'Turn off to block new sign-ups with a clear message')}
        {toggle('email_verification_required', 'Email verification required', 'New accounts must enter the emailed code before signing in')}
        {toggle('maintenance_mode', 'Maintenance mode', 'Blocks everyone except admins until you turn it off', true)}
        {text('maintenance_message', 'Maintenance message', 'We will be back soon.', true)}
      </>)}
      {section('Announcement banner', 'Shown at the top of every page', <>
        {toggle('announcement_enabled', 'Show announcement banner', 'Site-wide banner under the top of the page')}
        {text('announcement_text', 'Banner text', 'Welcome to the site!', true)}
      </>)}
      {section('Verification badge', 'Paid badge price, payment instructions, promo and free week', <>
        {text('verification_price', 'Price (as displayed)', '100')}
        {text('verification_instructions', 'Payment instructions', 'Pay via Vodafone Cash / InstaPay to … then submit the transaction number.', true)}
        {toggle('verification_trial_enabled', 'Free week trial', 'Users can try the badge free for 7 days, once per account')}
        {toggle('verification_promo_enabled', 'Verification promo in feed', 'Instagram-style promo card in the home feed')}
        {text('verification_promo_headline', 'Promo headline', 'Get verified')}
      </>)}
      {section('Content & uploads', 'Limits and moderation automation', <>
        {num('max_upload_mb', 'Max upload size (MB)', 'Per file, capped by type limits (image 10 · audio 25 · video 50)', 1, 200)}
        {num('report_auto_hide_threshold', 'Auto-hide report threshold', 'Distinct reporters before content is auto-hidden', 1, 100)}
      </>)}
      {section('Algorithms', 'Turn off to make feeds purely chronological', <>
        {toggle('feed_algorithm_enabled', 'Home feed algorithm (For You)', 'Personalized ranking by interests and friends')}
        {toggle('reels_algorithm_enabled', 'Reels algorithm (For You)', 'Personalized ranking by watch time and interests')}
      </>)}
      <GmailEmailPanel />
      <div className="sticky bottom-20 z-10 flex justify-end lg:bottom-4">
        <button onClick={save} disabled={busy} className="btn-primary px-6 !py-3 shadow-lift">
          {busy ? 'Saving…' : 'Save site settings'}
        </button>
      </div>
    </div>
  )
}
