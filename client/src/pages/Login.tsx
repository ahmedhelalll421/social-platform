import { useState } from 'react'
import { Link, useNavigate, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { ApiError } from '../lib/api'
import AuthLayout from '../components/AuthLayout'
import VerifyCode from '../components/VerifyCode'

export default function Login() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState('')
  const [verifyEmail, setVerifyEmail] = useState('')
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
      if (err instanceof ApiError && err.code === 'EMAIL_NOT_VERIFIED') {
        // Correct password, email not verified: show the code screen
        // (the server already sent a fresh code if cooldown allowed).
        setVerifyEmail(email.trim())
        toast('Verify your email to continue · أكّد إيميلك للمتابعة', 'error')
        return
      }
      const message = err instanceof ApiError
        ? err.message
        : 'Connection problem — check your internet and try again · مشكلة في الاتصال، اتأكد من النت وجرّب تاني'
      setFormError(message)
      toast(message, 'error')
    } finally { setBusy(false) }
  }

  if (verifyEmail) {
    return (
      <AuthLayout>
        <div className="card !rounded-[1.75rem] p-6 shadow-lift sm:p-8">
          <VerifyCode email={verifyEmail} onVerified={() => navigate(from, { replace: true })} />
          <p className="mt-4 text-center text-sm muted">
            <button type="button" className="link" onClick={() => setVerifyEmail('')}>
              Back to login · رجوع لتسجيل الدخول
            </button>
          </p>
        </div>
      </AuthLayout>
    )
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
          {formError && (
            <p className="rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm font-medium text-red-500" role="alert">
              {formError}
            </p>
          )}
          <button disabled={busy} className="btn-primary w-full !py-3 text-[15px]">
            {busy ? 'Logging in…' : 'Log in'}
          </button>
        </form>
        <p className="mt-5 text-center text-sm muted">
          Don’t have an account?{' '}
          <Link to="/register" className="link">Create one</Link>
        </p>
      </div>
    </AuthLayout>
  )
}
