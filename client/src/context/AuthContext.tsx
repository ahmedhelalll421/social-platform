import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { api, setToken, ApiError } from '../lib/api'
import type { User } from '../lib/types'
import { connectSocket, disconnectSocket } from '../lib/socket'

interface AuthCtx {
  user: User | null
  loading: boolean
  login: (email: string, password: string) => Promise<{ approvalRequired?: boolean; pendingToken?: string; expiresAt?: string; deviceLabel?: string; location?: string | null }>
  adoptSession: (data: { user?: User; accessToken?: string; token?: string }) => void
  register: (username: string, email: string, password: string, displayName?: string) => Promise<{ verificationRequired?: boolean; email?: string; emailSent?: boolean; message?: string }>
  verifyEmailCode: (email: string, code: string) => Promise<void>
  logout: () => Promise<void>
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>
  refreshUser: () => Promise<void>
}

const Ctx = createContext<AuthCtx>({
  user: null, loading: true,
  login: async () => ({}), adoptSession: () => {}, register: async () => ({}), verifyEmailCode: async () => {}, logout: async () => {}, changePassword: async () => {}, refreshUser: async () => {},
})
export const useAuth = () => useContext(Ctx)

function storeAuth(data: { user?: User; accessToken?: string; token?: string }) {
  const token = data.accessToken || data.token
  if (token) setToken(token)
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)

  const refreshUser = async () => {
    try {
      const me = await api.me()
      setUser(me)
      connectSocket()
    } catch {
      setUser(null)
    }
  }

  useEffect(() => {
    // Access tokens are memory-only, so every fresh page load exchanges
    // the httpOnly refresh cookie for a new one. A copied profile/post
    // link carries no credential: without that cookie this stays logged out.
    api.refresh().then((ok) => {
      if (ok) return refreshUser()
      setUser(null)
    }).finally(() => setLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const adoptSession = (data: { user?: User; accessToken?: string; token?: string }) => {
    storeAuth(data)
    if (data.user) setUser(data.user)
    connectSocket()
  }

  const login = async (email: string, password: string) => {
    const data = await api.login({ email, password })
    // New device: login is held pending owner approval — no session yet.
    if (data.approvalRequired) return data
    adoptSession(data)
    return data
  }

  const register = async (username: string, email: string, password: string, displayName?: string) => {
    // No session yet: the account activates only after the emailed
    // 6-digit code is verified (verifyEmailCode below logs the user in).
    const data = await api.register({ username, email, password, display_name: displayName })
    return { verificationRequired: data.verificationRequired, email: data.email, emailSent: data.emailSent, message: data.message }
  }

  const verifyEmailCode = async (email: string, code: string) => {
    const data = await api.verifyEmailCode(email, code)
    storeAuth(data)
    setUser(data.user)
    connectSocket()
  }

  const changePassword = async (currentPassword: string, newPassword: string) => {
    const data = await api.changePassword(currentPassword, newPassword)
    storeAuth(data)
    setUser(data.user)
    disconnectSocket()
    connectSocket()
  }

  const logout = async () => {
    try { await api.logout() } catch { /* ignore */ }
    setToken(null)
    setUser(null)
    disconnectSocket()
  }

  return <Ctx.Provider value={{ user, loading, login, adoptSession, register, verifyEmailCode, logout, changePassword, refreshUser }}>{children}</Ctx.Provider>
}

export function useApiErrorMessage(e: unknown): string {
  return e instanceof ApiError ? e.message : e instanceof Error ? e.message : 'Something went wrong'
}
