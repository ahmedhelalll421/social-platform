import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { request } from '../lib/api'
import { useToast } from '../context/ToastContext'
import { Spinner, timeAgo } from './ui'

type ScopeInfo = { name: string; description: string; admin_only: boolean }
type ApiKeyInfo = {
  id: number; name: string | null; key_prefix: string; usage_count: number
  last_used_at: string | null; revoked_at: string | null; created_at: string
}
type WebhookInfo = {
  id: number; url: string; events: string[]; is_active: boolean
  failure_count: number; last_status: number | null
}
type DevApp = {
  id: number; name: string; description: string | null; scopes: string[]
  rate_limit_per_min: number; is_active: boolean
  keys: ApiKeyInfo[]; webhooks: WebhookInfo[]
}

export default function DevelopersSection() {
  const { toast } = useToast()
  const [apps, setApps] = useState<DevApp[] | null>(null)
  const [scopes, setScopes] = useState<ScopeInfo[]>([])
  const [events, setEvents] = useState<string[]>([])
  const [defaults, setDefaults] = useState<string[]>([])
  const [name, setName] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [revealed, setRevealed] = useState<{ title: string; value: string } | null>(null)
  const [hookUrl, setHookUrl] = useState<Record<number, string>>({})
  const [hookEvents, setHookEvents] = useState<Record<number, string[]>>({})

  const load = async () => {
    try {
      const [a, s] = await Promise.all([
        request<{ items: DevApp[] }>('/api/developer/apps'),
        request<{ scopes: ScopeInfo[]; webhook_events: string[]; default_scopes: string[] }>('/api/developer/scopes'),
      ])
      setApps(a.items); setScopes(s.scopes); setEvents(s.webhook_events); setDefaults(s.default_scopes)
      setSelected((prev) => (prev.length ? prev : s.default_scopes))
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not load developer apps', 'error')
      setApps([])
    }
  }
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const createApp = async () => {
    if (name.trim().length < 2) { toast('App name required', 'error'); return }
    setBusy(true)
    try {
      const res = await request<DevApp & { api_key: string }>('/api/developer/apps', {
        method: 'POST', body: { name: name.trim(), scopes: selected },
      })
      setName('')
      setRevealed({ title: `API key for ${res.name}`, value: res.api_key })
      await load()
    } catch (e) { toast(e instanceof Error ? e.message : 'Failed', 'error') }
    finally { setBusy(false) }
  }

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); toast(ok, 'success'); await load() }
    catch (e) { toast(e instanceof Error ? e.message : 'Failed', 'error') }
  }

  const newKey = async (app: DevApp) => {
    try {
      const res = await request<{ api_key: string }>(`/api/developer/apps/${app.id}/keys`, { method: 'POST', body: {} })
      setRevealed({ title: `New API key for ${app.name}`, value: res.api_key })
      await load()
    } catch (e) { toast(e instanceof Error ? e.message : 'Failed', 'error') }
  }

  const rotateKey = async (app: DevApp, keyId: number) => {
    try {
      const res = await request<{ api_key: string }>(`/api/developer/apps/${app.id}/keys/${keyId}/rotate`, { method: 'POST', body: {} })
      setRevealed({ title: `Rotated API key for ${app.name} (old key revoked)`, value: res.api_key })
      await load()
    } catch (e) { toast(e instanceof Error ? e.message : 'Failed', 'error') }
  }

  const addWebhook = async (app: DevApp) => {
    const url = (hookUrl[app.id] || '').trim()
    const evts = hookEvents[app.id] || []
    if (!url || evts.length === 0) { toast('URL + at least one event', 'error'); return }
    try {
      const res = await request<{ secret: string }>(`/api/developer/apps/${app.id}/webhooks`, {
        method: 'POST', body: { url, events: evts },
      })
      setRevealed({ title: 'Webhook signing secret', value: res.secret })
      await load()
    } catch (e) { toast(e instanceof Error ? e.message : 'Failed', 'error') }
  }

  const toggle = (list: string[], value: string, set: (v: string[]) => void) =>
    set(list.includes(value) ? list.filter((v) => v !== value) : [...list, value])

  if (apps === null) return <section className="card p-5"><Spinner label="Loading developers…" /></section>

  return (
    <section id="developers" className="card scroll-mt-20 p-5 sm:p-6">
      <h2 className="section-title">Developers</h2>
      <p className="mt-1 text-sm faint">
        Connect an AI agent or any app to your account with an API key and specific scopes — like the Facebook Graph API.
        The key acts as you, only within the scopes you choose.{' '}
        <Link to="/developers" className="font-semibold text-brand-600 hover:underline dark:text-brand-400">
          Docs
        </Link>
      </p>

      {revealed && (
        <div className="mt-4 rounded-xl border border-amber-400/60 bg-amber-50 p-4 dark:bg-amber-500/10">
          <p className="text-sm font-bold">⚠️ {revealed.title} — copy it now, it will never be shown again</p>
          <div className="mt-2 flex items-center gap-2">
            <code dir="ltr" className="min-w-0 flex-1 truncate rounded-lg bg-zinc-900 px-3 py-2 text-xs text-emerald-300">{revealed.value}</code>
            <button
              className="btn-primary shrink-0 px-3 py-2 text-sm"
              onClick={async () => { try { await navigator.clipboard.writeText(revealed.value); toast('Copied', 'success') } catch { toast('Copy failed — select the key and copy it manually.', 'error') } }}
            >Copy</button>
            <button aria-label="Dismiss" className="btn-ghost shrink-0 px-3 py-2 text-sm" onClick={() => setRevealed(null)}>✕</button>
          </div>
          <p className="mt-2 text-xs faint">Never share this key — anyone who has it can act as you within its scopes. If it leaks, rotate it immediately.</p>
        </div>
      )}

      <div className="mt-5 rounded-xl border border-line/70 p-4 dark:border-zinc-800">
        <h3 className="font-bold">New app</h3>
        <input
          className="input mt-3 w-full" value={name} onChange={(e) => setName(e.target.value)}
          placeholder="App name — e.g. My AI Agent" maxLength={80}
        />
        <p className="mt-3 text-xs font-semibold faint">Scopes</p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {scopes.map((s) => (
            <button
              key={s.name} type="button" title={s.description}
              onClick={() => toggle(selected, s.name, setSelected)}
              className={`rounded-full px-2.5 py-1 text-xs font-semibold transition ${
                selected.includes(s.name)
                  ? 'bg-brand-600 text-white'
                  : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-300'
              }`}
            >
              {s.name}{s.admin_only ? ' 🛡️' : ''}
            </button>
          ))}
        </div>
        <button className="btn-primary mt-4 px-4 py-2 text-sm" disabled={busy} onClick={createApp}>
          {busy ? '…' : 'Create app + key'}
        </button>
        <p className="mt-2 text-xs faint">Defaults: {defaults.join(', ')}</p>
      </div>

      {apps.length === 0 && <p className="mt-4 text-sm faint">You don't have any apps yet. Create your first app above to get an API key.</p>}

      <div className="mt-4 space-y-4">
        {apps.map((app) => (
          <div key={app.id} className="rounded-xl border border-line/70 p-4 dark:border-zinc-800">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-bold">{app.name}</h3>
              <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs dark:bg-zinc-800">
                {app.rate_limit_per_min} req/min
              </span>
              {!app.is_active && <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-600">disabled</span>}
              <span className="ms-auto flex gap-1">
                <button className="btn-ghost px-2 py-1 text-xs" onClick={() => act(
                  () => request(`/api/developer/apps/${app.id}`, { method: 'PATCH', body: { is_active: !app.is_active } }),
                  app.is_active ? 'App disabled' : 'App enabled',
                )}>{app.is_active ? 'Disable' : 'Enable'}</button>
                <button className="btn-ghost px-2 py-1 text-xs text-red-500" onClick={() => {
                  if (window.confirm(`Delete app "${app.name}" and all its keys?`)) {
                    act(() => request(`/api/developer/apps/${app.id}`, { method: 'DELETE' }), 'App deleted')
                  }
                }}>Delete</button>
              </span>
            </div>
            <p className="mt-1 text-xs faint" dir="ltr">{app.scopes.join(' · ') || 'no scopes'}</p>

            <div className="mt-3 space-y-2">
              {app.keys.map((k) => (
                <div key={k.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-zinc-50 px-3 py-2 text-xs dark:bg-zinc-900">
                  <code dir="ltr" className="font-semibold">{k.key_prefix}…</code>
                  <span className="faint">{k.usage_count} requests{k.last_used_at ? ` · last ${timeAgo(k.last_used_at)}` : ''}</span>
                  {k.revoked_at
                    ? <span className="font-semibold text-red-500">revoked</span>
                    : (
                      <span className="ms-auto flex gap-1">
                        <button className="btn-ghost px-2 py-1" onClick={() => rotateKey(app, k.id)}>Rotate</button>
                        <button className="btn-ghost px-2 py-1 text-red-500" onClick={() => act(
                          () => request(`/api/developer/apps/${app.id}/keys/${k.id}`, { method: 'DELETE' }), 'Key revoked',
                        )}>Revoke</button>
                      </span>
                    )}
                </div>
              ))}
              <button className="btn-ghost px-3 py-1.5 text-xs font-semibold" onClick={() => newKey(app)}>
                + New key
              </button>
            </div>

            <div className="mt-4 border-t border-line/60 pt-3 dark:border-zinc-800">
              <p className="text-xs font-bold">Webhooks</p>
              {app.webhooks.map((w) => (
                <div key={w.id} className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-zinc-50 px-3 py-2 text-xs dark:bg-zinc-900">
                  <code dir="ltr" className="min-w-0 truncate">{w.url}</code>
                  <span className="faint" dir="ltr">{w.events.join(', ')}</span>
                  {w.failure_count > 0 && <span className="text-red-500">{w.failure_count} failures</span>}
                  <button className="btn-ghost ms-auto px-2 py-1 text-red-500" onClick={() => act(
                    () => request(`/api/developer/apps/${app.id}/webhooks/${w.id}`, { method: 'DELETE' }), 'Webhook deleted',
                  )}>Delete</button>
                </div>
              ))}
              <input
                className="input mt-2 w-full text-sm" dir="ltr" placeholder="https://your-server.com/webhook"
                value={hookUrl[app.id] || ''} onChange={(e) => setHookUrl({ ...hookUrl, [app.id]: e.target.value })}
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {events.map((ev) => (
                  <button
                    key={ev} type="button"
                    onClick={() => toggle(hookEvents[app.id] || [], ev, (v) => setHookEvents({ ...hookEvents, [app.id]: v }))}
                    className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                      (hookEvents[app.id] || []).includes(ev)
                        ? 'bg-emerald-600 text-white'
                        : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300'
                    }`}
                  >{ev}</button>
                ))}
              </div>
              <button className="btn-ghost mt-2 px-3 py-1.5 text-xs font-semibold" onClick={() => addWebhook(app)}>
                + Add webhook
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
