import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '../lib/api'
import AuthLayout from '../components/AuthLayout'
import VerifyCode from '../components/VerifyCode'
import { IconCheck } from '../components/icons'

export default function VerifyEmail() {
  const [params] = useSearchParams()
  const [state, setState] = useState<'working' | 'ok' | 'error'>('working')
  const [message, setMessage] = useState('')
  const ran = useRef(false)
  const navigate = useNavigate()
  const [legacyToken] = useState(() => params.get('token'))
  const hasToken = !!legacyToken

  useEffect(() => {
    if (ran.current) return
    ran.current = true
    const token = legacyToken
    if (!token) return // code-entry mode below
    // One-time legacy token: remove it from the address bar/history as
    // soon as it has been captured, before exchanging it in a POST body.
    window.history.replaceState(window.history.state, '', '/verify-email')
    api.verifyEmail(token)
      .then(() => setState('ok'))
      .catch((err) => { setState('error'); setMessage(err instanceof Error ? err.message : 'Verification failed') })
  }, [legacyToken])

  return (
    <AuthLayout>
      <div className="card !rounded-[1.75rem] p-6 shadow-lift sm:p-8">
        {!hasToken && (
          <VerifyCode email={params.get('email') || ''} onVerified={() => navigate('/', { replace: true })} />
        )}
        {hasToken && (<>
        <h1 className="text-[26px] font-extrabold tracking-tight">Verify your email</h1>
        {state === 'working' && <p className="mt-4 text-[15px] muted">Verifying…</p>}
        {state === 'ok' && (
          <div className="mt-6">
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-emerald-50 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400">
              <IconCheck size={22} />
            </span>
            <p className="mt-4 text-[15px] leading-relaxed muted">Your email is verified. You can log in now.</p>
            <Link to="/login" className="btn-primary mt-6 w-full !py-3">Back to login</Link>
          </div>
        )}
        {state === 'error' && (
          <div className="mt-6">
            <p className="text-[15px] leading-relaxed muted">{message}</p>
            <Link to="/login" className="btn-primary mt-6 w-full !py-3">Back to login</Link>
          </div>
        )}
        </>)}
      </div>
    </AuthLayout>
  )
}
