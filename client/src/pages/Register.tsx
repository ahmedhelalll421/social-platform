import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { ApiError } from '../lib/api'
import AuthLayout from '../components/AuthLayout'

export default function Register() {
  const [username, setUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const { register } = useAuth()
  const { toast } = useToast()
  const navigate = useNavigate()

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (password.length < 8) { toast('Password must be at least 8 characters', 'error'); return }
    setBusy(true)
    try {
      await register(username.trim(), email.trim(), password, displayName.trim() || undefined)
      toast('Account created — welcome!', 'success')
      navigate('/', { replace: true })
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Registration failed', 'error')
    } finally { setBusy(false) }
  }

  return (
    <AuthLayout>
      <div className="card !rounded-[1.75rem] p-6 shadow-lift sm:p-8">
        <h1 className="text-[26px] font-extrabold tracking-tight">Create your account</h1>
        <p className="mt-1.5 text-[15px] muted">Join the conversation in under a minute.</p>
        <form onSubmit={submit} className="mt-7 space-y-4">
          <div>
            <label className="label" htmlFor="username">Username</label>
            <input id="username" required autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. alice" className="input mt-1.5" />
          </div>
          <div>
            <label className="label" htmlFor="displayName">Display name</label>
            <input id="displayName" autoComplete="name" value={displayName} onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Alice Johnson" className="input mt-1.5" />
          </div>
          <div>
            <label className="label" htmlFor="email">Email</label>
            <input id="email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com" className="input mt-1.5" />
          </div>
          <div>
            <label className="label" htmlFor="password">Password</label>
            <input id="password" type="password" required autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters" className="input mt-1.5" />
          </div>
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
