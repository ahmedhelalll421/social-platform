import { useEffect, useState } from 'react'
import { api, type GmailEmailStatus } from '../lib/api'
import { useToast } from '../context/ToastContext'

// Super-admin only: connect Gmail so verification codes send via Gmail API.
// Secrets are write-only here — the API never returns them.
export default function GmailEmailPanel() {
  const [status, setStatus] = useState<GmailEmailStatus | null>(null)
  const [hidden, setHidden] = useState(false)
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [sender, setSender] = useState('')
  const [busy, setBusy] = useState('')
  const { toast } = useToast()

  const load = () => api.gmailEmailStatus().then((s) => {
    setStatus(s); setClientId(s.client_id); setSender(s.sender)
  }).catch(() => setHidden(true))

  useEffect(() => {
    load()
    const q = new URLSearchParams(window.location.search)
    if (q.get('gmail') === 'connected') toast('Gmail connected — send a test email to confirm', 'success')
    if (q.get('gmail') === 'error') toast(q.get('message') || 'Gmail connect failed', 'error')
  }, [])

  if (hidden) return null
  if (!status) return null

  const save = async () => {
    setBusy('save')
    try {
      const s = await api.saveGmailEmail({ client_id: clientId.trim(), client_secret: clientSecret.trim(), sender: sender.trim() })
      setStatus(s); setClientSecret('')
      toast('Gmail settings saved', 'success')
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not save', 'error') } finally { setBusy('') }
  }
  const connect = async () => {
    setBusy('connect')
    try {
      const { auth_url } = await api.connectGmailEmail()
      window.location.href = auth_url
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not start connect', 'error'); setBusy('') }
  }
  const test = async () => {
    setBusy('test')
    try {
      const r = await api.testGmailEmail()
      toast(`Test email sent to ${r.to}`, 'success'); load()
    } catch (e) { toast(e instanceof Error ? e.message : 'Test failed', 'error'); load() } finally { setBusy('') }
  }
  const copyRedirect = async () => {
    try { await navigator.clipboard.writeText(status.redirect_uri); toast('Redirect URI copied', 'success') } catch { /* clipboard unavailable */ }
  }

  return (
    <section className="card p-5 sm:p-6">
      <h3 className="section-title !text-[17px]">Email sending (Gmail)</h3>
      <p className="mt-0.5 text-xs muted">
        Verification and password-reset codes are sent from your Gmail account.
        Status:{' '}
        <strong className={status.connected ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
          {status.connected ? `Connected (${status.sender})` : status.configured ? 'Saved — not connected yet' : 'Not set up'}
        </strong>
        {status.last_test && (
          <> · Last test {status.last_test.ok ? 'succeeded' : `failed${status.last_test.error ? `: ${status.last_test.error}` : ''}`}
            {status.last_test.at ? ` (${new Date(status.last_test.at).toLocaleString()})` : ''}</>
        )}
      </p>

      <div className="mt-3 rounded-card border border-line bg-surface-2/60 p-3 text-xs dark:border-zinc-800">
        <p className="font-semibold">One-time Google Cloud step</p>
        <p className="mt-1 muted">
          In Google Cloud → Google Auth Platform → Clients → your OAuth client, add this exact
          Authorized redirect URI, then save:
        </p>
        <div className="mt-2 flex items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded-lg bg-black/5 px-2 py-1.5 font-mono text-[11px] dark:bg-white/10">{status.redirect_uri}</code>
          <button onClick={copyRedirect} className="btn-ghost shrink-0 !px-3 !py-1.5 text-xs">Copy</button>
        </div>
      </div>

      <div className="mt-1 divide-y divide-line/70 dark:divide-zinc-800">
        <label className="block py-3 text-sm">
          <span className="mb-1.5 block font-medium">Client ID</span>
          <input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="1234567890-abc.apps.googleusercontent.com" className="w-full input" autoComplete="off" />
        </label>
        <label className="block py-3 text-sm">
          <span className="mb-1.5 block font-medium">Client Secret {status.client_secret_set && <span className="text-xs font-normal muted">(saved — leave blank to keep)</span>}</span>
          <input type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} placeholder={status.client_secret_set ? '••••••••••••' : 'GOCSPX-…'} className="w-full input" autoComplete="new-password" />
        </label>
        <label className="block py-3 text-sm">
          <span className="mb-1.5 block font-medium">Sender email</span>
          <input value={sender} onChange={(e) => setSender(e.target.value)} placeholder="you@gmail.com" className="w-full input" autoComplete="off" />
        </label>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <button onClick={save} disabled={!!busy} className="btn-primary px-5 !py-2.5">{busy === 'save' ? 'Saving…' : 'Save'}</button>
        <button onClick={connect} disabled={!!busy || !status.configured} className="btn-ghost px-5 !py-2.5">
          {busy === 'connect' ? 'Opening Google…' : status.connected ? 'Reconnect Gmail' : 'Connect Gmail'}
        </button>
        <button onClick={test} disabled={!!busy || !status.connected} className="btn-ghost px-5 !py-2.5">
          {busy === 'test' ? 'Sending…' : 'Send test email to me'}
        </button>
      </div>
      <p className="mt-3 text-xs muted">Secrets are encrypted on the server and never shown again. Connect opens Google consent for the sender account (send-only permission).</p>
    </section>
  )
}
