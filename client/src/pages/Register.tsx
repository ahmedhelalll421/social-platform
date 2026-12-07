import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { useSite } from '../context/SiteContext'
import { ApiError, api } from '../lib/api'
import AuthLayout from '../components/AuthLayout'
import VerifyCode from '../components/VerifyCode'

type FieldErrors = Partial<Record<'username' | 'email' | 'password' | 'display_name' | 'form', string>>

const MSG = {
  emailTaken: 'This email is already registered',
  usernameTaken: 'This username is already taken',
  usernameInvalid: 'Username must be 3–30 letters, numbers or _',
  emailInvalid: 'Enter a valid email address',
  passwordShort: 'Password must be at least 8 characters',
  rateLimited: 'Too many attempts — wait a few minutes and try again',
  network: 'Connection problem — check your internet and try again',
}

export default function Register() {
  const [username, setUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [verifyEmail, setVerifyEmail] = useState('')
  const [emailSent, setEmailSent] = useState(true)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [usernameState, setUsernameState] = useState<'idle' | 'checking' | 'ok' | 'taken' | 'invalid'>('idle')
  const { register } = useAuth()
  const { toast } = useToast()
  const navigate = useNavigate()
  const { site } = useSite()

  const clearError = (field: keyof FieldErrors) =>
    setErrors((prev) => (prev[field] ? { ...prev, [field]: undefined } : prev))

  // Live username availability (same pattern as edit-profile).
  useEffect(() => {
    const name = username.trim()
    if (!name) { setUsernameState('idle'); return }
    if (!/^[a-zA-Z0-9_]{3,30}$/.test(name)) { setUsernameState('invalid'); return }
    setUsernameState('checking')
    const t = window.setTimeout(async () => {
      try {
        const r = await api.checkUsernamePublic(name)
        setUsernameState(r.available ? 'ok' : 'taken')
      } catch { setUsernameState('idle') }
    }, 500)
    return () => window.clearTimeout(t)
  }, [username])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const next: FieldErrors = {}
    if (!/^[a-zA-Z0-9_]{3,30}$/.test(username.trim())) next.username = MSG.usernameInvalid
    else if (usernameState === 'taken') next.username = MSG.usernameTaken
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) next.email = MSG.emailInvalid
    if (password.length < 8) next.password = MSG.passwordShort
    setErrors(next)
    if (Object.keys(next).length) {
      toast(Object.values(next)[0]!, 'error')
      return
    }
    setBusy(true)
    try {
      const res = await register(username.trim(), email.trim(), password, displayName.trim() || undefined)
      if (res.verificationRequired) {
        if (res.emailSent === false) {
          toast(res.message || 'Account created, but the verification email could not be sent right now', 'error')
        } else {
          toast('Account created — enter the code sent to your email', 'success')
        }
        setEmailSent(res.emailSent !== false)
        setVerifyEmail(res.email || email.trim())
        return
      }
      toast('Account created — sign in to continue', 'success')
      navigate('/login', { state: { email: email.trim() }, replace: true })
    } catch (err) {
      if (err instanceof ApiError && err.code === 'EMAIL_TAKEN') {
        // Email already has an account: say so and send them to login
        // with the email prefilled (password focused there).
        toast('This email already exists — log in instead', 'error')
        navigate('/login', { state: { email: email.trim(), emailExists: true } })
        return
      }
      if (err instanceof ApiError) {
        if (err.code === 'EMAIL_UNDELIVERABLE') setErrors({ email: 'Enter a real email address — this domain cannot receive mail' })
        else if (err.code === 'USERNAME_TAKEN') { setErrors({ username: MSG.usernameTaken }); setUsernameState('taken') }
        else if (err.code === 'RATE_LIMITED') setErrors({ form: MSG.rateLimited })
        else if (err.code === 'VALIDATION_ERROR') {
          // Server messages look like "email: Enter a valid email address".
          const field = err.message.split(':')[0]?.trim() as keyof FieldErrors
          const known: Record<string, string> = {
            username: MSG.usernameInvalid, email: MSG.emailInvalid,
            password: MSG.passwordShort,
          }
          if (field && known[field]) setErrors({ [field]: known[field] })
          else setErrors({ form: err.message })
        } else setErrors({ form: err.message })
        toast(
          err.code === 'EMAIL_TAKEN' ? MSG.emailTaken
            : err.code === 'USERNAME_TAKEN' ? MSG.usernameTaken
            : err.code === 'RATE_LIMITED' ? MSG.rateLimited
            : err.message,
          'error',
        )
      } else {
        // Network drop / timeout (e.g. server waking up) — say so plainly
        // instead of a generic "Registration failed".
        setErrors({ form: MSG.network })
        toast(MSG.network, 'error')
      }
    } finally { setBusy(false) }
  }

  const fieldError = (field: keyof FieldErrors) =>
    errors[field] ? <p className="mt-1.5 text-sm font-medium text-red-500" role="alert">{errors[field]}</p> : null

  if (verifyEmail) {
    return (
      <AuthLayout>
        <div className="card !rounded-[1.75rem] p-6 shadow-lift sm:p-8">
          <VerifyCode email={verifyEmail} emailSent={emailSent} onVerified={() => navigate('/', { replace: true })} />
        </div>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout>
      <div className="card !rounded-[1.75rem] p-6 shadow-lift sm:p-8">
        <h1 className="text-[26px] font-extrabold tracking-tight">Create your account</h1>
        <p className="mt-1.5 text-[15px] muted">Join the conversation in under a minute.</p>
        {!site.registration_open && (
          <div className="mt-4 rounded-2xl border border-amber-300/60 bg-amber-50/80 p-4 text-sm font-medium text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200" role="alert">
            Registration is currently closed. Please try again later, or <Link to="/login" className="link">sign in</Link> if you already have an account.
          </div>
        )}
        <form onSubmit={submit} className="mt-7 space-y-4" noValidate>
          <div>
            <label className="label" htmlFor="username">Username</label>
            <input id="username" required autoComplete="username" value={username}
              onChange={(e) => { setUsername(e.target.value); clearError('username') }}
              placeholder="e.g. alice" className="input mt-1.5" aria-invalid={!!errors.username} />
            {errors.username ? fieldError('username') : usernameState === 'checking' ? (
              <p className="mt-1.5 text-sm muted">Checking availability…</p>
            ) : usernameState === 'ok' ? (
              <p className="mt-1.5 text-sm font-medium text-emerald-500">✓ Username is available</p>
            ) : usernameState === 'taken' ? (
              <p className="mt-1.5 text-sm font-medium text-red-500" role="alert">{MSG.usernameTaken}</p>
            ) : usernameState === 'invalid' ? (
              <p className="mt-1.5 text-sm font-medium text-red-500" role="alert">{MSG.usernameInvalid}</p>
            ) : null}
          </div>
          <div>
            <label className="label" htmlFor="displayName">Display name</label>
            <input id="displayName" autoComplete="name" value={displayName} onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Alice Johnson" className="input mt-1.5" />
            {fieldError('display_name')}
          </div>
          <div>
            <label className="label" htmlFor="email">Email</label>
            <input id="email" type="email" required autoComplete="email" value={email}
              onChange={(e) => { setEmail(e.target.value); clearError('email') }}
              placeholder="you@example.com" className="input mt-1.5" aria-invalid={!!errors.email} />
            {fieldError('email')}
            {errors.email === MSG.emailTaken && (
              <p className="mt-1.5 text-sm muted">
                <Link to="/login" state={{ email: email.trim(), emailExists: true }} className="link">Log in</Link>
                {' · '}
                <Link to="/forgot-password" className="link">Forgot password?</Link>
              </p>
            )}
          </div>
          <div>
            <label className="label" htmlFor="password">Password</label>
            <input id="password" type="password" required autoComplete="new-password" value={password}
              onChange={(e) => { setPassword(e.target.value); clearError('password') }}
              placeholder="At least 8 characters" className="input mt-1.5" aria-invalid={!!errors.password} />
            {fieldError('password')}
          </div>
          {errors.form && (
            <p className="rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm font-medium text-red-500" role="alert">
              {errors.form}
            </p>
          )}
          <button disabled={busy} className="btn-primary w-full !py-3 text-[15px]">
            {busy ? 'Creating account…' : 'Sign up'}
          </button>
        </form>
        <p className="mt-5 text-center text-sm muted">
          Already have an account?{' '}
          <Link to="/login" className="link">Log in</Link>
        </p>
      </div>
    </AuthLayout>
  )
}
