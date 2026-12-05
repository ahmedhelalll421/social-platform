import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { api, getToken, setToken, ApiError } from '../lib/api'
import type { User } from '../lib/types'
import { connectSocket, disconnectSocket } from '../lib/socket'

interface AuthCtx {
  user: User | null
  loading: boolean
  login: (email: string, password: string) => Promise<void>
  register: (username: string, email: string, password: string, displayName?: string) => Promise<void>
  logout: () => Promise<void>
  refreshUser: () => Promise<void>
}

const Ctx = createContext<AuthCtx>({
  user: null, loading: true,
  login: async () => {}, register: async () => {}, logout: async () => {}, refreshUser: async () => {},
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
    if (getToken()) {
      refreshUser().finally(() => setLoading(false))
    } else {
      // Try silent refresh (httpOnly cookie) so a returning user stays signed in
      api.refresh().then((ok) => {
        if (ok) return refreshUser()
      }).finally(() => setLoading(false))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const login = async (email: string, password: string) => {
    const data = await api.login({ email, password })
    storeAuth(data)
    setUser(data.user)
    connectSocket()
  }

  const register = async (username: string, email: string, password: string, displayName?: string) => {
    const data = await api.register({ username, email, password, display_name: displayName })
    storeAuth(data)
    if (data.user) { setUser(data.user); connectSocket() }
  }

  const logout = async () => {
    try { await api.logout() } catch { /* ignore */ }
    setToken(null)
    setUser(null)
    disconnectSocket()
  }

  return <Ctx.Provider value={{ user, loading, login, register, logout, refreshUser }}>{children}</Ctx.Provider>
}

export function useApiErrorMessage(e: unknown): string {
  return e instanceof ApiError ? e.message : e instanceof Error ? e.message : 'Something went wrong'
}
