import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api'
import { useToast } from '../context/ToastContext'
import AuthLayout from '../components/AuthLayout'
import { IconCheck } from '../components/icons'

export default function ForgotPassword() {
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const { toast } = useToast()

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try { await api.forgotPassword(email.trim()); setSent(true); toast('If that email exists, a reset link was sent', 'success') }
    catch (err) { toast(err instanceof Error ? err.message : 'Request failed', 'error') }
    finally { setBusy(false) }
  }

  return (
    <AuthLayout>
      <div className="card !rounded-[1.75rem] p-6 shadow-lift sm:p-8">
        <h1 className="text-[26px] font-extrabold tracking-tight">Reset your password</h1>
        {sent ? (
          <div className="mt-6">
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-emerald-50 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400">
              <IconCheck size={22} />
            </span>
            <p className="mt-4 text-[15px] leading-relaxed muted">
              Check your inbox for a reset link. If you don’t see it, check your spam folder.
            </p>
            <Link to="/login" className="btn-primary mt-6 w-full !py-3">Back to login</Link>
          </div>
        ) : (
          <>
            <p className="mt-1.5 text-[15px] muted">Enter your email and we’ll send you a reset link.</p>
            <form onSubmit={submit} className="mt-7 space-y-4">
              <div>
                <label className="label" htmlFor="email">Email</label>
                <input id="email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com" className="input mt-1.5" />
              </div>
              <button disabled={busy} className="btn-primary w-full !py-3 text-[15px]">
                {busy ? 'Sending…' : 'Send reset link'}
              </button>
            </form>
            <p className="mt-5 text-center text-sm muted">
              Remembered it?{' '}
              <Link to="/login" className="link">Back to login</Link>
            </p>
          </>
        )}
      </div>
    </AuthLayout>
  )
}
