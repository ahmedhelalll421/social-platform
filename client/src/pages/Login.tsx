import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useLocation, useSearchParams } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { api, ApiError } from '../lib/api'
import AuthLayout from '../components/AuthLayout'
import VerifyCode from '../components/VerifyCode'

interface PendingApproval {
  pendingToken: string
  expiresAt?: string
  deviceLabel?: string
  location?: string | null
}

export default function Login() {
  const location0 = useLocation()
  const [searchParams] = useSearchParams()
  const prefill = (location0.state as { email?: string; emailExists?: boolean } | null) || {}
  const [email, setEmail] = useState(prefill.email || searchParams.get('email') || '')
  const [emailExistsNotice] = useState(!!prefill.emailExists)
  const [password, setPassword] = useState('')
  const passwordRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState('')
  const [verifyEmail, setVerifyEmail] = useState('')
  const [pending, setPending] = useState<PendingApproval | null>(null)
  const [pendingState, setPendingState] = useState<'waiting' | 'denied' | 'expired'>('waiting')
  const [secondsLeft, setSecondsLeft] = useState(600)
  const [code, setCode] = useState('')
  const [codeBusy, setCodeBusy] = useState(false)
  const doneRef = useRef(false)
  const { login, adoptSession } = useAuth()
  const { toast } = useToast()
  const navigate = useNavigate()
  const from = (location0.state as { from?: string } | null)?.from || '/'

  // Arrived from Register with an existing email: email is prefilled,
  // put the cursor straight in the password field.
  useEffect(() => {
    if (emailExistsNotice) passwordRef.current?.focus()
  }, [emailExistsNotice])

  const finishApproved = (data: { user?: never; accessToken?: string }) => {
    if (doneRef.current) return
    doneRef.current = true
    adoptSession(data as Parameters<typeof adoptSession>[0])
    toast('Login approved — welcome back!', 'success')
    navigate(from, { replace: true })
  }

  // Poll while waiting for approval from another device.
  useEffect(() => {
    if (!pending || pendingState !== 'waiting') return
    const tick = () => {
      if (pending.expiresAt) {
        setSecondsLeft(Math.max(0, Math.floor((new Date(pending.expiresAt).getTime() - Date.now()) / 1000)))
      }
    }
    tick()
    const countdown = setInterval(tick, 1000)
    const poll = setInterval(async () => {
      try {
        const r = await api.loginApprovalStatus(pending.pendingToken)
        if (r.status === 'approved') finishApproved(r as never)
        else if (r.status === 'denied') setPendingState('denied')
        else if (r.status === 'expired') setPendingState('expired')
      } catch { /* transient network error: keep polling */ }
    }, 3000)
    return () => { clearInterval(countdown); clearInterval(poll) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, pendingState])

  const submitCode = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!pending || code.trim().length !== 6) return
    setCodeBusy(true)
    try {
      const r = await api.loginApprovalEmailCode(pending.pendingToken, code.trim())
      finishApproved(r as never)
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Invalid code', 'error')
    } finally { setCodeBusy(false) }
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const data = await login(email.trim(), password)
      if (data.approvalRequired && data.pendingToken) {
        doneRef.current = false
        setPendingState('waiting')
        setPending({
          pendingToken: data.pendingToken,
          expiresAt: data.expiresAt,
          deviceLabel: data.deviceLabel,
          location: data.location,
        })
        return
      }
      toast('Welcome back!', 'success')
      navigate(from, { replace: true })
    } catch (err) {
      if (err instanceof ApiError && err.code === 'EMAIL_NOT_VERIFIED') {
        // Correct password, email not verified: show the code screen
        // (the server already sent a fresh code if cooldown allowed).
        setVerifyEmail(email.trim())
        toast('Verify your email to continue', 'error')
        return
      }
      const message = err instanceof ApiError
        ? err.message
        : 'Connection problem — check your internet and try again'
      setFormError(message)
      toast(message, 'error')
    } finally { setBusy(false) }
  }

  if (pending) {
    const mm = String(Math.floor(secondsLeft / 60)).padStart(2, '0')
    const ss = String(secondsLeft % 60).padStart(2, '0')
    return (
      <AuthLayout>
        <div className="card !rounded-[1.75rem] p-6 shadow-lift sm:p-8">
          {pendingState === 'waiting' ? (
            <>
              <h1 className="text-[26px] font-extrabold tracking-tight">Waiting for approval</h1>
              <p className="mt-2 text-sm leading-relaxed muted">
                This is a new device{pending.deviceLabel ? ` (${pending.deviceLabel}${pending.location ? ` · ${pending.location}` : ''})` : ''}.
                We sent an approval request to your signed-in devices and a code to your email.
                Approve it there, or enter the email code below.
              </p>
              <p className="mt-4 text-center text-3xl font-extrabold tabular-nums" aria-live="polite">{mm}:{ss}</p>
              <p className="mt-1 text-center text-xs muted">This request expires when the timer ends.</p>
              <form onSubmit={submitCode} className="mt-6 space-y-3">
                <label className="label" htmlFor="approval-code">Email code</label>
                <input id="approval-code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="6-digit code" inputMode="numeric" autoComplete="one-time-code" className="input text-center text-lg tracking-[0.3em]" />
                <button disabled={codeBusy || code.length !== 6} className="btn-primary w-full !py-3 text-[15px]">
                  {codeBusy ? 'Checking…' : 'Approve with email code'}
                </button>
              </form>
            </>
          ) : (
            <>
              <h1 className="text-[26px] font-extrabold tracking-tight">
                {pendingState === 'denied' ? 'Login denied' : 'Request expired'}
              </h1>
              <p className="mt-2 text-sm leading-relaxed muted">
                {pendingState === 'denied'
                  ? 'This login was denied from another device. If that was not you, change your password right away.'
                  : 'The approval window ended. Sign in again to send a new request.'}
              </p>
            </>
          )}
          <p className="mt-5 text-center text-sm muted">
            <button type="button" className="link" onClick={() => { setPending(null); setCode('') }}>
              Back to login
            </button>
          </p>
        </div>
      </AuthLayout>
    )
  }

  if (verifyEmail) {
    return (
      <AuthLayout>
        <div className="card !rounded-[1.75rem] p-6 shadow-lift sm:p-8">
          <VerifyCode email={verifyEmail} onVerified={() => navigate(from, { replace: true })} />
          <p className="mt-4 text-center text-sm muted">
            <button type="button" className="link" onClick={() => setVerifyEmail('')}>
              Back to login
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
        {emailExistsNotice && (
          <p className="mt-4 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm font-medium text-amber-600 dark:text-amber-400" role="alert">
            This email already exists. Log in to continue.
          </p>
        )}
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
            <input id="password" ref={passwordRef} type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)}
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
