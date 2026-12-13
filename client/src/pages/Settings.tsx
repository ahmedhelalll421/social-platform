import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../lib/api'
import { disablePush, enablePush, getPushStatus, type PushStatus } from '../lib/push'
import type { LoginApproval, LoginAttempt, SessionInfo, TrustedDevice, UserSettings } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { EmptyState, Modal, Spinner, normalizePage, timeAgo } from '../components/ui'
import GetVerified from '../components/GetVerified'
import DevelopersSection from '../components/DevelopersSection'
import { InstallAppSection } from '../components/InstallApp'
import {
  IconBell, IconChevronRight, IconDownload, IconEye, IconFileText, IconKey, IconLock,
  IconSearch, IconSettings, IconShield, IconSparkles, IconTrash, IconWallet,
} from '../components/icons'

const PRIVACY_OPTIONS = [
  { value: 'everyone', label: 'Everyone' },
  { value: 'followers', label: 'Followers only' },
  { value: 'none', label: 'Nobody' },
]

export default function Settings() {
  const [settings, setSettings] = useState<UserSettings | null>(null)
  const [sessions, setSessions] = useState<SessionInfo[]>([])
  const [history, setHistory] = useState<LoginAttempt[]>([])
  const [devices, setDevices] = useState<TrustedDevice[]>([])
  const [approvals, setApprovals] = useState<LoginApproval[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [confirm, setConfirm] = useState<'deactivate' | 'delete' | null>(null)
  const [pushStatus, setPushStatus] = useState<PushStatus | null>(null)
  const [pushBusy, setPushBusy] = useState(false)
  const [twoFa, setTwoFa] = useState<{ secret?: string; qrUrl?: string } | null>(null)
  const [twoFaCode, setTwoFaCode] = useState('')
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [passwordBusy, setPasswordBusy] = useState(false)
  const [query, setQuery] = useState('')
  const { user, logout, changePassword } = useAuth()
  const { toast } = useToast()
  const navigate = useNavigate()

  const load = async () => {
    setLoading(true)
    try {
      const [s, sess, hist, devs, appr] = await Promise.all([
        api.settings(),
        api.sessions().then((d) => normalizePage<SessionInfo>(d).items).catch(() => []),
        api.loginHistory().then((d) => normalizePage<LoginAttempt>(d).items).catch(() => []),
        api.trustedDevices().then((d) => d.items).catch(() => []),
        api.pendingLoginApprovals().then((d) => d.items).catch(() => []),
      ])
      setSettings(s); setSessions(sess); setHistory(hist); setDevices(devs); setApprovals(appr)
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not load settings', 'error') }
    finally { setLoading(false) }
  }
  useEffect(() => { load() }, [])
  useEffect(() => { getPushStatus().then(setPushStatus).catch(() => {}) }, [])
  useEffect(() => {
    if (['#get-verified', '#developers', '#login-security'].includes(window.location.hash)) {
      const id = window.location.hash.slice(1)
      const t = setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150)
      return () => clearTimeout(t)
    }
  }, [])


  const togglePush = async () => {
    if (!pushStatus?.supported) return
    setPushBusy(true)
    try {
      if (pushStatus.subscribed) {
        const r = await disablePush()
        if (!r.ok) toast(r.error || 'Could not turn off push notifications', 'error')
        else toast('Push notifications turned off', 'success')
      } else {
        const r = await enablePush()
        if (!r.ok) toast(r.error || 'Could not turn on push notifications', 'error')
        else toast('Push notifications enabled', 'success')
      }
      setPushStatus(await getPushStatus())
    } finally { setPushBusy(false) }
  }

  const update = async (patch: Partial<UserSettings>) => {
    if (!settings) return
    const next = { ...settings, ...patch }
    setSettings(next)
    setSaving(true)
    try { await api.updateSettings(patch) }
    catch (e) { toast(e instanceof Error ? e.message : 'Could not save settings', 'error'); load() }
    finally { setSaving(false) }
  }

  const downloadData = async () => {
    try {
      const data = await api.exportData()
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `social-data-${user?.username ?? 'export'}.json`
      a.click()
      URL.revokeObjectURL(url)
      toast('Your data download has started', 'success')
    } catch (e) { toast(e instanceof Error ? e.message : 'Export failed', 'error') }
  }

  const revokeSession = async (id: number) => {
    try { await api.deleteSession(id); setSessions((ss) => ss.filter((s) => s.id !== id)); toast('Session signed out', 'success') }
    catch (e) { toast(e instanceof Error ? e.message : 'Could not sign out session', 'error') }
  }

  if (loading) return <div className="mx-auto max-w-2xl px-4 py-6"><Spinner label="Loading settings…" /></div>

  const notifyRow = (key: keyof UserSettings, label: string) => (
    <label className="flex cursor-pointer items-center justify-between gap-3 py-3 text-sm">
      <span className="font-medium">{label}</span>
      <input type="checkbox" checked={!!settings?.[key]} onChange={(e) => update({ [key]: e.target.checked ? 1 : 0 })} className="relative h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-zinc-300 transition-colors duration-200 checked:bg-brand-600 dark:bg-zinc-700 dark:checked:bg-brand-500 after:absolute after:left-0.5 after:top-0.5 after:h-5 after:w-5 after:rounded-full after:bg-white after:shadow after:transition-transform after:duration-200 checked:after:translate-x-5" />
    </label>
  )

  const q = query.trim().toLowerCase()
  const show = (keywords: string) => !q || keywords.toLowerCase().includes(q)
  const head = (Icon: typeof IconSettings, title: string, sub?: string) => (
    <div className="flex items-center gap-3">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-brand-500/10 text-brand-600 dark:bg-brand-500/15 dark:text-brand-300">
        <Icon size={20} />
      </span>
      <span className="min-w-0">
        <h2 className="section-title !text-[17px] leading-tight">{title}</h2>
        {sub && <span className="block text-xs muted">{sub}</span>}
      </span>
    </div>
  )

  return (
    <div className="mx-auto max-w-2xl space-y-4 px-3 py-4 animate-fade-in sm:px-4 sm:py-5">
      <div className="flex items-center gap-3">
        <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-b from-brand-500 to-brand-600 text-white shadow-brand">
          <IconSettings size={22} />
        </span>
        <div>
          <h1 className="page-title !text-[26px] leading-none">Settings</h1>
          <p className="mt-1 text-sm muted">Account, privacy, security and more{saving ? ' · Saving…' : ''}</p>
        </div>
      </div>
      <div className="group relative">
        <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-ink-3 transition-colors group-focus-within:text-brand-500">
          <IconSearch size={18} />
        </span>
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search settings…"
          className="w-full rounded-full border border-line bg-surface py-3 pl-11 pr-4 text-sm shadow-card outline-none transition-all placeholder:text-zinc-400 focus:border-brand-500 focus:ring-4 focus:ring-brand-500/15 dark:border-zinc-800 dark:bg-zinc-900" />
      </div>

      {show('verified badge get verified free week payment') && (
      <div id="get-verified" className="scroll-mt-20">
        <GetVerified />
      </div>)}

      {show('earn wallet coins gifts money creator payout withdraw subscriptions') && (
      <Link to="/earn" className="card flex items-center gap-3 p-5 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lift sm:p-6">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-amber-500/10 text-amber-600 dark:bg-amber-500/15 dark:text-amber-300">
          <IconWallet size={20} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="section-title block !text-[17px] leading-tight">Earn &amp; Wallet</span>
          <span className="block text-xs muted">Coins, gifts, subscriptions, view rewards and payouts</span>
        </span>
        <IconChevronRight size={19} className="shrink-0 text-ink-3 dark:text-zinc-500" />
      </Link>)}

      {show('developers api key app webhook') && <DevelopersSection />}

      {show('install app android iphone pwa home screen download') && <InstallAppSection />}

            {show('privacy messages comments mentions tags stories online status') && (
<section className="card p-5 sm:p-6">
        {head(IconEye, 'Privacy', 'Who can reach you and see your activity')}
        <div className="mt-2 divide-y divide-line/70 dark:divide-zinc-800">
          {([
            ['allow_messages_from', 'Who can message you'],
            ['comment_privacy', 'Who can comment'],
            ['mention_privacy', 'Who can mention you'],
            ['tag_privacy', 'Who can tag you'],
            ['story_privacy', 'Who can see your stories'],
          ] as [keyof UserSettings, string][]).map(([key, label]) => (
            <label key={key} className="flex items-center justify-between gap-3 py-3 text-sm">
              <span className="font-medium">{label}</span>
              <select value={settings?.[key] as string || 'everyone'} onChange={(e) => update({ [key]: e.target.value })}
                className="shrink-0 cursor-pointer rounded-full border border-line bg-surface-2/70 px-3 py-1.5 text-sm font-medium text-ink outline-none transition-all hover:border-zinc-300 focus:border-brand-500 focus:ring-4 focus:ring-brand-500/15 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:border-zinc-600">
                {PRIVACY_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>
          ))}
          <label className="flex cursor-pointer items-center justify-between gap-3 py-3 text-sm">
            <span className="font-medium">Show online status
              <span className="block text-xs font-normal muted">Green dot and “Active now” in chat. Turning this off hides yours and others' from you is unaffected.</span>
            </span>
            <input type="checkbox" checked={settings?.show_online_status !== false && settings?.show_online_status !== 0}
              onChange={(e) => update({ show_online_status: e.target.checked })}
              className="relative h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-zinc-300 transition-colors duration-200 checked:bg-brand-600 dark:bg-zinc-700 dark:checked:bg-brand-500 after:absolute after:left-0.5 after:top-0.5 after:h-5 after:w-5 after:rounded-full after:bg-white after:shadow after:transition-transform after:duration-200 checked:after:translate-x-5" />
          </label>
        </div>
      </section>)}


            {show('recommendations ads personalized interests for you') && (
<section className="card p-5 sm:p-6">
        {head(IconSparkles, 'Recommendations & ads privacy', 'How your activity personalizes For You')}
        <p className="mt-2 text-sm leading-relaxed muted">
          We use only your activity inside this app — watch time, completion, likes, comments, shares, saves,
          follows, searches, hashtags, sounds and groups — to rank For You reels and build internal audience
          reports for future ads. This data is not sold or shared externally. Turning this off excludes you
          from audience segments/exports and makes For You non-personalized.
          <span className="mt-1 block">
            We use your in-app activity only to rank reels and for internal audience reports for future ads.
            Your data is never sold or shared. Turning this off excludes you from segments and exports and makes For You non-personalized.
          </span>
        </p>
        <label className="mt-2 flex cursor-pointer items-center justify-between gap-3 py-3 text-sm">
          <span className="font-medium">Personalized recommendations & ads</span>
          <input type="checkbox"
            checked={settings?.personalized_ads !== false && settings?.personalized_ads !== 0}
            onChange={(e) => update({ personalized_ads: e.target.checked })}
            className="relative h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-zinc-300 transition-colors duration-200 checked:bg-brand-600 dark:bg-zinc-700 dark:checked:bg-brand-500 after:absolute after:left-0.5 after:top-0.5 after:h-5 after:w-5 after:rounded-full after:bg-white after:shadow after:transition-transform after:duration-200 checked:after:translate-x-5" />
        </label>
        <button className="btn-secondary" onClick={async () => {
          try {
            await api.resetInterests()
            toast('Interests reset', 'success')
          } catch (e) {
            toast(e instanceof Error ? e.message : 'Reset failed', 'error')
          }
        }}>
          Reset my interests
        </button>
      </section>)}


            {show('notifications followers likes comments mentions messages groups') && (
<section className="card p-5 sm:p-6">
        {head(IconBell, 'Notifications', 'What you get notified about')}
        <div className="mt-2 divide-y divide-line/70 dark:divide-zinc-800">
          {notifyRow('notify_follow', 'New followers')}
          {notifyRow('notify_like', 'Likes')}
          {notifyRow('notify_comment', 'Comments')}
          {notifyRow('notify_mention', 'Mentions')}
          {notifyRow('notify_message', 'Messages')}
          {notifyRow('notify_group', 'Group activity')}
        </div>
      </section>)}


            {show('push notifications browser alerts') && (
<section className="card p-5 sm:p-6">
        {head(IconBell, 'Push notifications', 'Alerts in this browser, even when the tab is closed')}
        <p className="mt-1 text-sm muted">
          Get notified in your browser even when this tab is closed. Uses Web Push (VAPID).
        </p>
        {pushStatus === null ? (
          <p className="mt-3 text-sm muted">Checking browser support…</p>
        ) : !pushStatus.supported ? (
          <p className="mt-3 text-sm text-amber-600 dark:text-amber-400">{pushStatus.reason || 'Push notifications are not supported in this browser.'}</p>
        ) : (
          <div className="mt-3 flex items-center justify-between gap-3">
            <span className="text-sm">
              {pushStatus.subscribed ? 'Enabled — this browser will receive push notifications.' : 'Off — enable to receive notifications in this browser.'}
              {pushStatus.permission === 'denied' && ' (Browser permission is denied — re-enable it in site settings.)'}
            </span>
            <button onClick={togglePush} disabled={pushBusy}
              className={`shrink-0 ${pushStatus.subscribed ? 'btn-secondary' : 'btn-primary'}`}>
              {pushBusy ? 'Working…' : pushStatus.subscribed ? 'Disable' : 'Enable notifications'}
            </button>
          </div>
        )}
      </section>)}


            {show('two-factor authentication 2fa authenticator security') && (
<section className="card p-5 sm:p-6">
        {head(IconShield, 'Two-factor authentication', 'Extra sign-in protection with an authenticator app')}
        <p className="mt-1 text-sm muted">Add an extra layer of security with an authenticator app.</p>
        {twoFa ? (
          <form onSubmit={async (e) => {
            e.preventDefault()
            try {
              await api.verify2fa(twoFaCode)
              toast('Two-factor authentication enabled', 'success')
              setTwoFa(null)
            } catch (err) { toast(err instanceof Error ? err.message : 'Invalid code', 'error') }
          }} className="mt-3 space-y-3">
            {twoFa.qrUrl && <img src={twoFa.qrUrl} alt="Scan with your authenticator app" className="h-40 w-40 rounded-2xl bg-white p-2 shadow-card ring-1 ring-line dark:ring-zinc-700" />}
            {twoFa.secret && <p className="break-all rounded-xl bg-surface-2 px-3 py-2 font-mono text-xs muted dark:bg-zinc-800">Secret: {twoFa.secret}</p>}
            <input value={twoFaCode} onChange={(e) => setTwoFaCode(e.target.value)} placeholder="6-digit code" inputMode="numeric"
              className="w-full input" />
            <button className="btn-primary">Verify & enable</button>
          </form>
        ) : (
          <div className="mt-3 flex flex-wrap gap-2">
            <button onClick={async () => {
              try { setTwoFa(await api.setup2fa()) }
              catch (e) { toast(e instanceof Error ? e.message : '2FA setup failed', 'error') }
            }} className="btn-primary">Set up 2FA</button>
            <button onClick={async () => {
              try { await api.disable2fa(); toast('2FA disabled', 'success') }
              catch (e) { toast(e instanceof Error ? e.message : 'Could not disable 2FA', 'error') }
            }} className="btn-secondary">Disable 2FA</button>
          </div>
        )}
      </section>)}


            {show('change password security') && (
<section className="card p-5 sm:p-6">
        {head(IconLock, 'Change password', 'Signs out every other browser')}
        <p className="mt-1 text-sm muted">Changing your password signs out every other browser/device. This browser stays signed in with a fresh session.</p>
        <form className="mt-4 space-y-3" onSubmit={async (e) => {
          e.preventDefault()
          if (newPassword.length < 8) { toast('New password must be at least 8 characters', 'error'); return }
          if (newPassword !== confirmPassword) { toast('New passwords do not match', 'error'); return }
          setPasswordBusy(true)
          try {
            await changePassword(currentPassword, newPassword)
            setCurrentPassword(''); setNewPassword(''); setConfirmPassword('')
            toast('Password changed. Other sessions were signed out.', 'success')
            await load()
          } catch (err) {
            toast(err instanceof Error ? err.message : 'Could not change password', 'error')
          } finally { setPasswordBusy(false) }
        }}>
          <input type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} placeholder="Current password" className="w-full input" required />
          <input type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="New password (at least 8 characters)" className="w-full input" required />
          <input type="password" autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder="Confirm new password" className="w-full input" required />
          <button disabled={passwordBusy} className="btn-primary">{passwordBusy ? 'Changing…' : 'Change password'}</button>
        </form>
      </section>)}



            {show('login security approvals trusted devices new device') && (
<section id="login-security" className="card scroll-mt-20 p-5 sm:p-6">
        {head(IconKey, 'Login security', 'Approve new devices before they can sign in')}
        <p className="mt-1 text-sm muted">
          When someone signs in with your password from a new device or place, the login is held
          until you approve it from a signed-in device or enter the code sent to your email.
        </p>
        <label className="mt-2 flex cursor-pointer items-center justify-between gap-3 py-3 text-sm">
          <span className="font-medium">Login approvals
            <span className="block text-xs font-normal muted">
              {user?.role === 'admin' || user?.role === 'super_admin'
                ? 'Always on for admin accounts.'
                : 'Ask before a new device can open your account.'}
            </span>
          </span>
          <input type="checkbox"
            disabled={user?.role === 'admin' || user?.role === 'super_admin'}
            checked={settings?.login_approval_enabled !== false && settings?.login_approval_enabled !== 0}
            onChange={(e) => update({ login_approval_enabled: e.target.checked })}
            className="relative h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-zinc-300 transition-colors duration-200 checked:bg-brand-600 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-zinc-700 dark:checked:bg-brand-500 after:absolute after:left-0.5 after:top-0.5 after:h-5 after:w-5 after:rounded-full after:bg-white after:shadow after:transition-transform after:duration-200 checked:after:translate-x-5" />
        </label>

        {approvals.length > 0 && (
          <div className="mt-2 rounded-2xl border border-amber-300/60 bg-amber-50/70 p-4 dark:border-amber-900/60 dark:bg-amber-950/20">
            <h3 className="text-sm font-bold">Pending login requests</h3>
            <ul className="mt-2 divide-y divide-amber-200/70 dark:divide-amber-900/50">
              {approvals.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{a.device_label || 'New device'}</span>
                    <span className="text-xs tabular-nums faint">
                      {[a.location, a.ip].filter(Boolean).join(' · ') || 'Unknown location'} · {timeAgo(a.created_at)}
                    </span>
                  </span>
                  <span className="flex shrink-0 gap-2">
                    <button className="btn-danger !px-3 !py-1.5 !text-xs" onClick={async () => {
                      try { await api.denyLogin(a.id); toast('Login denied. If this was not you, change your password.', 'success'); load() }
                      catch (e) { toast(e instanceof Error ? e.message : 'Could not deny', 'error') }
                    }}>Deny</button>
                    <button className="btn-primary !px-3 !py-1.5 !text-xs" onClick={async () => {
                      try { await api.approveLogin(a.id); toast('Login approved', 'success'); load() }
                      catch (e) { toast(e instanceof Error ? e.message : 'Could not approve', 'error') }
                    }}>Approve</button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <h3 className="mt-4 text-sm font-bold">Trusted devices</h3>
        {devices.length === 0 ? <p className="mt-1 text-sm muted">No trusted devices yet.</p> : (
          <ul className="mt-1 divide-y divide-line/70 dark:divide-zinc-800">
            {devices.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                <span className="min-w-0">
                  <span className="block truncate font-medium">
                    {d.label || 'Device'}
                    {d.current && <span className="ml-2 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900/60">This device</span>}
                  </span>
                  <span className="text-xs tabular-nums faint">
                    {[d.location, d.ip].filter(Boolean).join(' · ') || 'Unknown location'}
                    {d.last_used_at ? ` · last used ${timeAgo(d.last_used_at)}` : ''}
                  </span>
                </span>
                {!d.current && (
                  <button className="btn-secondary shrink-0 !px-3 !py-1.5 !text-xs" onClick={async () => {
                    try { await api.revokeTrustedDevice(d.id); toast('Device removed and signed out', 'success'); load() }
                    catch (e) { toast(e instanceof Error ? e.message : 'Could not remove device', 'error') }
                  }}>Remove</button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>)}


            {show('active sessions sign out devices browsers') && (
<section className="card p-5 sm:p-6">
        {head(IconShield, 'Active sessions', 'Browsers currently signed in to your account')}
        <p className="mt-1 text-sm muted">A profile or post link never signs anyone in. Only a browser that already completed login has a session below.</p>
        {sessions.length === 0 ? <div className="mt-2"><EmptyState title="No active sessions" /></div> : (
          <ul className="mt-2 divide-y divide-line/70 dark:divide-zinc-800">
            {sessions.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                <span className="min-w-0">
                  <span className="block truncate font-medium">
                    {s.device_info || 'Unknown device'}
                    {s.current && <span className="ml-2 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900/60">This browser</span>}
                  </span>
                  <span className="text-xs tabular-nums faint">
                    {s.ip || ''} · signed in {timeAgo(s.created_at)} · last used {timeAgo(s.last_used_at || s.created_at)}
                  </span>
                </span>
                {!s.current && (
                  <button onClick={() => revokeSession(s.id)} className="btn-secondary shrink-0 !px-3 !py-1.5 !text-xs">Sign out</button>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <button onClick={async () => {
            try {
              const r = await api.logoutOthers()
              toast(r.revoked ? 'Other sessions signed out' : 'No other sessions', 'success')
              await load()
            } catch (e) { toast(e instanceof Error ? e.message : 'Could not sign out other sessions', 'error') }
          }} className="btn-secondary">Sign out other sessions</button>
          <button onClick={async () => { await logout(); navigate('/login') }} className="btn-danger">Log out</button>
          <button onClick={async () => {
            try { await api.logoutAll(); toast('Signed out everywhere', 'success'); await logout(); navigate('/login') }
            catch (e) { toast(e instanceof Error ? e.message : 'Could not sign out everywhere', 'error') }
          }} className="btn-secondary">Sign out of all sessions</button>
        </div>
      </section>)}


            {show('login history attempts') && (
<section className="card p-5 sm:p-6">
        {head(IconFileText, 'Login history', 'Recent sign-in attempts')}
        {history.length === 0 ? <p className="mt-2 text-sm muted">No login attempts recorded.</p> : (
          <ul className="mt-2 divide-y divide-line/70 dark:divide-zinc-800">
            {history.slice(0, 10).map((h) => (
              <li key={h.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                <span className="min-w-0 truncate">{h.location || h.ip || 'unknown location'}{h.device_info ? ` · ${h.device_info}` : ''}</span>
                <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold tabular-nums ring-1 ring-inset ${h.success ? 'bg-emerald-50 text-emerald-700 ring-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900/60' : 'bg-rose-50 text-rose-700 ring-rose-100 dark:bg-rose-950/50 dark:text-rose-300 dark:ring-rose-900/60'}`}>{h.outcome === 'pending_approval' ? 'Pending approval' : h.outcome === 'denied' ? 'Denied' : h.outcome === 'expired' ? 'Expired' : h.outcome === 'approved' ? 'Approved' : h.success ? 'Success' : 'Failed'} · {timeAgo(h.attempted_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>)}


            {show('legal privacy policy terms') && (
<section className="card p-5 sm:p-6">
        {head(IconFileText, 'Legal', 'Privacy Policy and Terms of Service')}
        <p className="mt-2 flex gap-4 text-sm">
          <a href="/privacy" className="link">Privacy Policy</a>
          <a href="/terms" className="link">Terms of Service</a>
        </p>
      </section>)}


            {show('your data download export verification email') && (
<section className="card p-5 sm:p-6">
        {head(IconDownload, 'Your data', 'Download a copy of your information')}
        <p className="mt-1 text-sm muted">Download a copy of everything we store about you.</p>
        <button onClick={downloadData} className="btn-primary mt-3">Download my data (JSON)</button>
        <button onClick={() => api.resendVerification().then(() => toast('Verification email sent', 'success')).catch((e) => toast(e.message, 'error'))}
          className="btn-secondary ml-2 mt-3">Resend verification email</button>
      </section>)}


            {show('danger zone deactivate delete account') && (
<section className="rounded-card border border-rose-200/80 bg-rose-50/70 p-5 shadow-card dark:border-rose-900/60 dark:bg-rose-950/20 sm:p-6">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-rose-500/10 text-rose-600 dark:text-rose-300"><IconTrash size={20} /></span>
          <h2 className="section-title !text-[17px] text-rose-700 dark:text-rose-300">Danger zone</h2>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button onClick={() => setConfirm('deactivate')} className="rounded-full bg-gradient-to-b from-amber-500 to-amber-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition-all hover:from-amber-600 hover:to-amber-700 active:scale-[0.97]">Deactivate account</button>
          <button onClick={() => setConfirm('delete')} className="btn-danger">Delete account</button>
        </div>
      </section>)}


      {q && !['verified','developers','install','privacy','recommendations','notifications','push','two-factor','password','login','sessions','history','legal','data','danger'].some((k) => show(k)) && (
        <p className="card p-6 text-center text-sm muted">No settings match “{query}”.</p>
      )}

      {confirm && (
        <Modal title={confirm === 'delete' ? 'Delete your account?' : 'Deactivate your account?'} onClose={() => setConfirm(null)}>
          <p className="text-sm leading-relaxed muted">
            {confirm === 'delete'
              ? 'This permanently deletes your account, posts, messages and data. This cannot be undone.'
              : 'Deactivating hides your profile and posts until you sign in again.'}
          </p>
          <div className="mt-4 flex gap-2">
            <button onClick={() => setConfirm(null)} className="btn-secondary flex-1 !py-2.5">Cancel</button>
            <button onClick={async () => {
              try {
                if (confirm === 'delete') await api.deleteAccount()
                else await api.deactivate()
                toast(confirm === 'delete' ? 'Account deleted' : 'Account deactivated', 'success')
                await logout()
                navigate('/login')
              } catch (e) { toast(e instanceof Error ? e.message : 'Action failed', 'error') }
            }} className="btn-danger flex-1 !py-2.5">
              {confirm === 'delete' ? 'Delete forever' : 'Deactivate'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
