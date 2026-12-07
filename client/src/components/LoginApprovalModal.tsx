import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../lib/api'
import type { LoginApproval } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { Modal, timeAgo } from './ui'
import { onSocket } from '../lib/socket'

/**
 * Facebook-style login approval prompt. Whenever a correct-password login
 * from a new device is held pending, every signed-in device gets this
 * modal (live via socket/notification, plus a check on mount and when the
 * tab regains focus, so a push tap lands on it too).
 */
export default function LoginApprovalModal() {
  const { user } = useAuth()
  const { toast } = useToast()
  const navigate = useNavigate()
  const [pending, setPending] = useState<LoginApproval[]>([])
  const [busy, setBusy] = useState(false)
  const [dismissed, setDismissed] = useState<Set<number>>(new Set())

  const load = useCallback(async () => {
    if (!user) return
    try {
      const r = await api.pendingLoginApprovals()
      setPending(r.items || [])
    } catch { /* not signed in / transient */ }
  }, [user])

  useEffect(() => { load() }, [load])
  useEffect(() => {
    const onFocus = () => load()
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [load])
  useEffect(() => onSocket('notification:new', (n) => {
    if (n.type === 'login_approval') load()
  }), [load])

  const current = pending.find((p) => !dismissed.has(p.id))
  if (!user || !current) return null

  const decide = async (approve: boolean) => {
    setBusy(true)
    try {
      if (approve) {
        await api.approveLogin(current.id)
        toast('Login approved', 'success')
      } else {
        const r = await api.denyLogin(current.id)
        toast('Login denied', 'success')
        if (r.suggestPasswordChange) {
          toast('If this was not you, change your password now', 'error')
          navigate('/settings#login-security')
        }
      }
      setPending((ps) => ps.filter((p) => p.id !== current.id))
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save your decision', 'error')
      load()
    } finally { setBusy(false) }
  }

  return (
    <Modal
      title="Approve this login?"
      onClose={() => setDismissed((d) => new Set(d).add(current.id))}
    >
      <div className="space-y-3 text-sm">
        <p className="leading-relaxed muted">
          Someone signed in with your password from a new device. Only approve if this was you.
        </p>
        <div className="rounded-2xl bg-surface-2 px-4 py-3 dark:bg-zinc-800/70">
          <p className="font-semibold">{current.device_label || 'New device'}</p>
          <p className="mt-0.5 text-xs tabular-nums faint">
            {[current.location, current.ip].filter(Boolean).join(' · ') || 'Unknown location'}
            {' · '}{timeAgo(current.created_at)}
          </p>
        </div>
        <div className="flex gap-2 pt-1">
          <button disabled={busy} onClick={() => decide(false)} className="btn-danger flex-1 !py-2.5">
            Deny
          </button>
          <button disabled={busy} onClick={() => decide(true)} className="btn-primary flex-1 !py-2.5">
            {busy ? 'Working…' : 'Approve'}
          </button>
        </div>
        <p className="text-center text-xs muted">
          Not sure? Deny it and change your password in Settings.
        </p>
      </div>
    </Modal>
  )
}
