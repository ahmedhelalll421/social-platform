import { useState } from 'react'
import { Link, useNavigate, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { ApiError } from '../lib/api'
import AuthLayout from '../components/AuthLayout'

export default function Login() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const { login } = useAuth()
  const { toast } = useToast()
  const navigate = useNavigate()
  const location = useLocation()
  const from = (location.state as { from?: string } | null)?.from || '/'

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      await login(email.trim(), password)
      toast('Welcome back!', 'success')
      navigate(from, { replace: true })
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Login failed', 'error')
    } finally { setBusy(false) }
  }

  return (
    <AuthLayout>
      <div className="card !rounded-[1.75rem] p-6 shadow-lift sm:p-8">
        <h1 className="text-[26px] font-extrabold tracking-tight">Welcome back</h1>
        <p className="mt-1.5 text-[15px] muted">Sign in to your account to continue.</p>
        <form onSubmit={submit} className="mt-7 space-y-4">
          <div>
            <label className="label" htmlFor="email">Email</label>
            <input id="email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com" className="input mt-1.5" />
          </div>
          <div>
            <div className="flex items-center justify-between">
              <label className="label" htmlFor="password">Password</label>
              <Link to="/forgot-password" className="link text-sm">Forgot password?</Link>
            </div>
            <input id="password" type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••" className="input mt-1.5" />
          </div>
          <button disabled={busy} className="btn-primary w-full !py-3 text-[15px]">
            {busy ? 'Logging in…' : 'Log in'}
          </button>
        </form>
        <p className="mt-5 text-center text-sm muted">
          Don’t have an account?{' '}
          <Link to="/register" className="link">Create one</Link>
        </p>
        <div className="mt-6 rounded-2xl border border-line/80 bg-surface-2/70 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-800/50">
          <p className="text-[11px] font-bold uppercase tracking-widest text-ink-3 dark:text-zinc-500">Demo accounts</p>
          <p className="mt-1 text-[13px] leading-relaxed muted">
            admin@demo.local / Admin123! · alice@demo.local / Alice123!
          </p>
        </div>
      </div>
    </AuthLayout>
  )
}
