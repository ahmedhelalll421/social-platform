import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../lib/api'
import { useToast } from '../context/ToastContext'
import AuthLayout from '../components/AuthLayout'

export default function ForgotPassword() {
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [step, setStep] = useState<'email' | 'code'>('email')
  const [busy, setBusy] = useState(false)
  const { toast } = useToast()
  const navigate = useNavigate()

  const sendCode = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      await api.forgotPassword(email.trim())
      setStep('code')
      toast('If that email exists, a 6-digit code was sent', 'success')
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Request failed', 'error')
    } finally { setBusy(false) }
  }

  const reset = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      await api.resetPassword(email.trim(), code.trim(), password)
      toast('Password reset. Please log in again.', 'success')
      navigate('/login')
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Reset failed', 'error')
    } finally { setBusy(false) }
  }

  return (
    <AuthLayout>
      <div className="card !rounded-[1.75rem] p-6 shadow-lift sm:p-8">
        <h1 className="text-[26px] font-extrabold tracking-tight">Reset your password</h1>
        {step === 'email' ? (
          <>
            <p className="mt-1.5 text-[15px] muted">Enter your email and we’ll send you a 6-digit code.</p>
            <form onSubmit={sendCode} className="mt-7 space-y-4">
              <div>
                <label className="label" htmlFor="email">Email</label>
                <input id="email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com" className="input mt-1.5" />
              </div>
              <button disabled={busy} className="btn-primary w-full !py-3 text-[15px]">
                {busy ? 'Sending…' : 'Send code'}
              </button>
            </form>
          </>
        ) : (
          <>
            <p className="mt-1.5 text-[15px] muted">
              Enter the 6-digit code sent to <span className="font-semibold">{email}</span> and choose a new password. The code is valid for 15 minutes.
            </p>
            <form onSubmit={reset} className="mt-7 space-y-4">
              <div>
                <label className="label" htmlFor="code">Code</label>
                <input id="code" inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{6}" maxLength={6}
                  value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                  placeholder="123456" className="input mt-1.5 text-center text-lg tracking-[0.4em]" />
              </div>
              <div>
                <label className="label" htmlFor="password">New password</label>
                <input id="password" type="password" required minLength={8} autoComplete="new-password"
                  value={password} onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 8 characters" className="input mt-1.5" />
              </div>
              <button disabled={busy} className="btn-primary w-full !py-3 text-[15px]">
                {busy ? 'Resetting…' : 'Reset password'}
              </button>
              <button type="button" disabled={busy} onClick={() => setStep('email')}
                className="w-full text-center text-sm muted">
                Didn’t get the code? Send it again
              </button>
            </form>
          </>
        )}
        <p className="mt-5 text-center text-sm muted">
          Remembered it?{' '}
          <Link to="/login" className="link">Back to login</Link>
        </p>
      </div>
    </AuthLayout>
  )
}
