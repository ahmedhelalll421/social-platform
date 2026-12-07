import { useEffect, useState } from 'react'
import { api, ApiError } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'

/**
 * 6-digit email verification code entry. Used after registration and
 * when login is blocked because the email is not verified yet.
 * On success the user is logged in (tokens issued by the server).
 */
export default function VerifyCode({
  email: initialEmail,
  emailSent = true,
  onVerified,
}: {
  email: string
  emailSent?: boolean
  onVerified: () => void
}) {
  const [email, setEmail] = useState(initialEmail)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [cooldown, setCooldown] = useState(60)
  const { verifyEmailCode } = useAuth()
  const { toast } = useToast()

  useEffect(() => {
    if (cooldown <= 0) return
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000)
    return () => clearTimeout(t)
  }, [cooldown])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!/^\d{6}$/.test(code.trim())) {
      setError('Enter the 6-digit code')
      return
    }
    setBusy(true)
    setError('')
    try {
      await verifyEmailCode(email.trim(), code.trim())
      toast('Email verified — welcome!', 'success')
      onVerified()
    } catch (err) {
      const message =
        err instanceof ApiError
          ? err.code === 'INVALID_VERIFICATION_CODE'
            ? 'Invalid or expired code — check the code or request a new one'
            : err.message
          : 'Connection problem — check your internet and try again'
      setError(message)
      toast(message, 'error')
    } finally {
      setBusy(false)
    }
  }

  const resend = async () => {
    if (cooldown > 0 || busy) return
    setBusy(true)
    try {
      await api.resendVerificationCode(email.trim())
      setCode('')
      setCooldown(60)
      toast('A new code was sent to your email', 'success')
    } catch (err) {
      const message =
        err instanceof ApiError ? err.message : 'Connection problem — try again'
      setError(message)
      toast(message, 'error')
      if (err instanceof ApiError && err.code === 'RESEND_COOLDOWN') setCooldown(30)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <h1 className="text-[26px] font-extrabold tracking-tight">Verify your email</h1>
      <p className="mt-1.5 text-[15px] leading-relaxed muted">
        We sent a 6-digit code to <span className="font-semibold">{email}</span>. Enter it to
        activate your account.
      </p>
      {!emailSent && (
        <p className="mt-3 rounded-xl bg-amber-50 px-3.5 py-3 text-sm font-medium text-amber-800 ring-1 ring-inset ring-amber-200 dark:bg-amber-950/50 dark:text-amber-200 dark:ring-amber-900/60" role="alert">
          ⚠️ The verification email could not be sent right now — our email service is having
          a problem. Wait a few minutes and tap “Resend code”, or ask the admin to activate
          your account manually.
        </p>
      )}
      <form onSubmit={submit} className="mt-7 space-y-4" noValidate>
        {!initialEmail && (
          <div>
            <label className="label" htmlFor="verify-email">Email</label>
            <input
              id="verify-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="input mt-1.5"
            />
          </div>
        )}
        <div>
          <label className="label" htmlFor="verify-code">Verification code</label>
          <input
            id="verify-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => {
              setCode(e.target.value.replace(/\D/g, '').slice(0, 6))
              setError('')
            }}
            placeholder="••••••"
            className="input mt-1.5 text-center text-2xl font-bold tracking-[0.5em]"
            aria-invalid={!!error}
            autoFocus
          />
          {error && (
            <p className="mt-1.5 text-sm font-medium text-red-500" role="alert">
              {error}
            </p>
          )}
        </div>
        <button disabled={busy || code.length !== 6} className="btn-primary w-full !py-3 text-[15px]">
          {busy ? 'Verifying…' : 'Verify and continue'}
        </button>
      </form>
      <p className="mt-5 text-center text-sm muted">
        Didn’t get the code?{' '}
        <button
          type="button"
          onClick={resend}
          disabled={cooldown > 0 || busy}
          className="link disabled:cursor-not-allowed disabled:opacity-50"
        >
          {cooldown > 0 ? `Resend in ${cooldown}s` : 'Resend code'}
        </button>
      </p>
    </div>
  )
}
