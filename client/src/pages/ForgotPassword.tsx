import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../lib/api'
import { useToast } from '../context/ToastContext'
import AuthLayout from '../components/AuthLayout'

type Step = 'email' | 'code' | 'password'
const STEP_INDEX: Record<Step, number> = { email: 1, code: 2, password: 3 }

export default function ForgotPassword() {
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [resetToken, setResetToken] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [step, setStep] = useState<Step>('email')
  const [busy, setBusy] = useState(false)
  const [cooldown, setCooldown] = useState(0)
  const { toast } = useToast()
  const navigate = useNavigate()

  useEffect(() => {
    if (cooldown <= 0) return
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000)
    return () => clearTimeout(t)
  }, [cooldown])

  const sendCode = async (e?: React.FormEvent) => {
    e?.preventDefault()
    setBusy(true)
    try {
      await api.forgotPassword(email.trim())
      setStep('code')
      setCode('')
      setCooldown(30)
      toast('If that email exists, a 6-digit code was sent', 'success')
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Request failed', 'error')
    } finally { setBusy(false) }
  }

  const verifyCode = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const res = await api.verifyResetCode(email.trim(), code.trim())
      setResetToken(res.resetToken)
      setStep('password')
      toast('Code verified. Choose a new password.', 'success')
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Invalid or expired code', 'error')
    } finally { setBusy(false) }
  }

  const reset = async (e: React.FormEvent) => {
    e.preventDefault()
    if (password !== confirm) {
      toast('Passwords do not match', 'error')
      return
    }
    setBusy(true)
    try {
      await api.resetPasswordWithToken(resetToken, password)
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
        <div className="mt-4 flex items-center gap-2" aria-label={`Step ${STEP_INDEX[step]} of 3`}>
          {(['email', 'code', 'password'] as Step[]).map((s) => (
            <div key={s} className="flex flex-1 items-center gap-2">
              <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${STEP_INDEX[step] >= STEP_INDEX[s] ? 'bg-brand-600 text-white' : 'muted border border-current'}`}>
                {STEP_INDEX[s]}
              </span>
              <span className={`text-xs font-semibold capitalize ${step === s ? '' : 'muted'}`}>
                {s === 'email' ? 'Email' : s === 'code' ? 'Code' : 'New password'}
              </span>
            </div>
          ))}
        </div>

        {step === 'email' && (
          <>
            <p className="mt-4 text-[15px] muted">Enter your email and we’ll send you a 6-digit code.</p>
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
        )}

        {step === 'code' && (
          <>
            <p className="mt-4 text-[15px] muted">
              Enter the 6-digit code sent to <span className="font-semibold">{email}</span>. The code is valid for 15 minutes.
            </p>
            <form onSubmit={verifyCode} className="mt-7 space-y-4">
              <div>
                <label className="label" htmlFor="code">Code</label>
                <input id="code" inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{6}" maxLength={6}
                  value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                  placeholder="123456" className="input mt-1.5 text-center text-lg tracking-[0.4em]" />
              </div>
              <button disabled={busy || code.length !== 6} className="btn-primary w-full !py-3 text-[15px]">
                {busy ? 'Verifying…' : 'Verify code'}
              </button>
              <button type="button" disabled={busy || cooldown > 0} onClick={() => sendCode()}
                className="w-full text-center text-sm muted disabled:opacity-50">
                {cooldown > 0 ? `Resend code in ${cooldown}s` : 'Didn’t get the code? Resend'}
              </button>
              <button type="button" disabled={busy} onClick={() => setStep('email')}
                className="w-full text-center text-sm muted">
                Use a different email
              </button>
            </form>
          </>
        )}

        {step === 'password' && (
          <>
            <p className="mt-4 text-[15px] muted">Code verified. Choose a new password for your account.</p>
            <form onSubmit={reset} className="mt-7 space-y-4">
              <div>
                <label className="label" htmlFor="password">New password</label>
                <input id="password" type="password" required minLength={8} autoComplete="new-password"
                  value={password} onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 8 characters" className="input mt-1.5" />
              </div>
              <div>
                <label className="label" htmlFor="confirm">Confirm new password</label>
                <input id="confirm" type="password" required minLength={8} autoComplete="new-password"
                  value={confirm} onChange={(e) => setConfirm(e.target.value)}
                  placeholder="Repeat the new password" className="input mt-1.5" />
              </div>
              <button disabled={busy} className="btn-primary w-full !py-3 text-[15px]">
                {busy ? 'Resetting…' : 'Reset password'}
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
