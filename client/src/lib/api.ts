import type {
  AdminStats, AuditLog, CallHistoryItem, Comment, Conversation, GifPage, Group, GroupEvent, GroupMember,
  GroupRule, LoginAttempt, MediaStatus, Message, AppNotification, Page, Post,
  LoginApproval, PersonSuggestion, Report, SessionInfo, Story, SuggestedGroupPost, TrustedDevice, User, UserSettings, VerificationInfo, VerificationRequest,
} from './types'

import { startUpload } from './uploadProgress'
import { clearPostState, getPostState, rememberPostState } from './postState'

const API_BASE = import.meta.env.VITE_API_URL || ''
const LEGACY_TOKEN_KEY = 'social_access_token'

// Access tokens live in memory only. Persisting them in localStorage made
// any XSS / shared-browser profile a session-theft vector; the httpOnly
// refresh cookie is the only durable credential. Remove the legacy copy.
let accessTokenMemory: string | null = null
try { localStorage.removeItem(LEGACY_TOKEN_KEY) } catch { /* private mode */ }

/** Strip session-token query params if a copied link ever contains one. */
export function stripSensitiveUrlParams() {
  try {
    const url = new URL(window.location.href)
    let changed = false
    for (const key of [...url.searchParams.keys()]) {
      if (['access_token', 'accesstoken', 'refresh_token', 'refreshtoken', 'auth_token', 'authtoken', 'session_token', 'sessiontoken', 'jwt'].includes(key.toLowerCase())) {
        url.searchParams.delete(key)
        changed = true
      }
    }
    if (changed) window.history.replaceState(window.history.state, '', url.toString())
  } catch { /* non-browser/test environment */ }
}

export class ApiError extends Error {
  code: string
  status: number
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

/**
 * The upload stopped making progress (or the server's reply never came
 * back through the tunnel). The file may still have landed server-side —
 * callers verify (re-fetch) before telling the user it failed, instead of
 * spinning on a loading screen forever.
 */
export class UploadTimeoutError extends Error {
  code = 'upload_timeout'
  constructor(message = 'The connection dropped during upload') {
    super(message)
  }
}

export function getToken() { return accessTokenMemory }
export function setToken(t: string | null) {
  // Viewer like/save state is per-account; never leak it across logins.
  // (Token refresh rotates the access token — that must NOT clear it.)
  if (!t || !accessTokenMemory) clearPostState()
  accessTokenMemory = t
  try { localStorage.removeItem(LEGACY_TOKEN_KEY) } catch { /* ignore */ }
}

let refreshPromise: Promise<boolean> | null = null

async function refreshToken(): Promise<boolean> {
  if (!refreshPromise) {
    const run = async (): Promise<boolean> => {
      try {
        const res = await fetch(`${API_BASE}/api/auth/refresh`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'X-Requested-With': 'XMLHttpRequest' },
        })
        if (!res.ok) { setToken(null); return false }
        const data = await res.json()
        const token = data.accessToken || data.token || data.access_token
        if (token) { setToken(token); return true }
        return false
      } catch { return false }
    }
    refreshPromise = (async () => {
      try {
        // Serialize refresh across tabs: rotation + reuse detection means
        // two tabs refreshing with the same cookie must not race.
        const locks = (navigator as Navigator & { locks?: { request: (name: string, cb: () => Promise<boolean>) => Promise<boolean> } }).locks
        return locks ? await locks.request('social-refresh-token', run) : await run()
      } finally {
        refreshPromise = null
      }
    })()
  }
  return refreshPromise
}

export interface UploadOptions {
  /** Label shown next to the top-of-screen progress bar. */
  label?: string
  /**
   * One automatic retry on a dropped connection. Only for uploads where
   * re-sending is harmless (avatar/cover/media — the record just points at
   * the latest file). Posts/stories/messages pass retry:false and verify
   * whether the first attempt landed instead of duplicating it.
   */
  retry?: boolean
  /** Skip the top progress bar (e.g. a text-only message). */
  silent?: boolean
}

// No progress event for this long = the connection died silently. The
// tunnel runs at ~1–25 KB/s, but progress events keep firing while bytes
// move, so this never false-triggers on a merely slow upload.
const UPLOAD_STALL_MS = 30_000
// After the last byte is sent, how long to wait for the server's reply
// before giving up. This was the hang: progress hit 100%, the reply got
// lost in the tunnel, and the loading screen stayed forever.
const UPLOAD_RESPONSE_MS = 60_000

/**
 * Upload a FormData body with real upload progress (fetch has none),
 * shown on the global top progress bar, with stall/response timeouts so
 * it can never hang forever. Returns the parsed JSON response. Throws
 * ApiError on HTTP errors, UploadTimeoutError when the connection dies.
 */
export async function uploadWithProgress<T>(
  path: string,
  formData: FormData,
  onProgress?: (pct: number) => void,
  opts: UploadOptions = {},
): Promise<T> {
  // Thumbnail/name for the Facebook-style upload card: first file in the form.
  let meta: { fileName?: string; fileKind?: 'image' | 'video' | 'file'; thumbUrl?: string } = {}
  if (!opts.silent) {
    for (const value of formData.values()) {
      if (value instanceof File) {
        const kind = value.type.startsWith('image/') ? 'image' : value.type.startsWith('video/') ? 'video' : 'file'
        meta = {
          fileName: value.name,
          fileKind: kind,
          thumbUrl: kind === 'file' ? undefined : URL.createObjectURL(value),
        }
        break
      }
    }
  }
  const bar = opts.silent ? null : startUpload(opts.label || 'Uploading…', meta)
  const report = (pct: number) => {
    bar?.set(pct)
    onProgress?.(pct)
  }
  const attempt = async (): Promise<T> => {
    const res = await new Promise<{ status: number; text: string }>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', `${API_BASE}${path}`)
      const token = getToken()
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`)
      xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest')
      xhr.withCredentials = true
      // No total timeout (a big video on a slow tunnel is legitimately
      // slow) — the stall/response timers below catch a dead connection.
      xhr.timeout = 0
      let timer: number | undefined
      const arm = (ms: number) => {
        window.clearTimeout(timer)
        timer = window.setTimeout(() => {
          xhr.abort()
          reject(new UploadTimeoutError())
        }, ms)
      }
      const disarm = () => window.clearTimeout(timer)
      arm(UPLOAD_STALL_MS)
      xhr.upload.onprogress = (ev) => {
        arm(UPLOAD_STALL_MS)
        if (ev.lengthComputable) report(Math.round((ev.loaded / ev.total) * 100))
      }
      xhr.upload.onload = () => { arm(UPLOAD_RESPONSE_MS); bar?.processing() }
      xhr.onload = () => { disarm(); resolve({ status: xhr.status, text: xhr.responseText }) }
      xhr.onerror = () => { disarm(); reject(new TypeError('Network error during upload')) }
      xhr.ontimeout = () => { disarm(); reject(new UploadTimeoutError()) }
      xhr.send(formData)
    })
    if (res.status === 401 && getToken()) {
      // Token may have expired mid-upload — refresh once and retry.
      if (await refreshToken()) return attempt()
    }
    if (res.status < 200 || res.status >= 300) {
      let code = 'request_failed'
      let message = `Request failed (${res.status})`
      try {
        const data = JSON.parse(res.text)
        if (data?.error) { code = data.error.code || code; message = data.error.message || message }
      } catch { /* ignore */ }
      if (res.status === 401) setToken(null)
      throw new ApiError(res.status, code, message)
    }
    return res.text ? (JSON.parse(res.text) as T) : (undefined as T)
  }
  const run = async (autoRetried = false): Promise<T> => {
    try {
      const result = await attempt()
      bar?.done()
      return result
    } catch (e) {
      // Tunnel stall OR a transient "no tunnel" 502 flap — one retry after a
      // short pause, where re-uploading is harmless (see UploadOptions.retry).
      const transient =
        e instanceof TypeError || e instanceof UploadTimeoutError ||
        (e instanceof ApiError && [502, 503, 504].includes(e.status))
      if (transient && opts.retry !== false && !autoRetried) {
        bar?.restart()
        report(0)
        await new Promise((r) => setTimeout(r, 800))
        return run(true)
      }
      // Error card with a manual Retry (re-runs the same upload; the
      // caller's promise already rejected, so callers that verify/recover
      // a lost reply keep working exactly as before).
      bar?.fail(e instanceof Error ? e.message : 'Upload failed', () => {
        bar.restart()
        run().catch(() => { /* card shows the new error */ })
      })
      throw e
    }
  }
  return run()
}

export interface RequestOptions {
  method?: string
  body?: unknown
  formData?: FormData
  signal?: AbortSignal
  /**
   * Retry once after a short pause on a dropped connection (TypeError) or a
   * transient gateway flap (502/503/504). Only for idempotent methods —
   * never POST, where a retry could duplicate the action after the first
   * attempt actually succeeded server-side.
   */
  retryTransient?: boolean
}

export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const doFetch = async (): Promise<Response> => {
    const headers: Record<string, string> = { 'X-Requested-With': 'XMLHttpRequest' }
    const token = getToken()
    if (token) headers['Authorization'] = `Bearer ${token}`
    if (!opts.formData) headers['Content-Type'] = 'application/json'
    // Hard cap so a reply lost in the tunnel can't hang the UI forever
    // (fetch has no timeout of its own). All remaining fetch calls are
    // small JSON APIs — uploads go through uploadWithProgress instead.
    // A timeout surfaces as a TypeError, i.e. "connection dropped", which
    // the transient-retry logic below already handles.
    const ctrl = new AbortController()
    const timer = window.setTimeout(() => ctrl.abort(), 60_000)
    const onCallerAbort = () => ctrl.abort()
    opts.signal?.addEventListener('abort', onCallerAbort)
    try {
      return await fetch(`${API_BASE}${path}`, {
        method: opts.method || 'GET',
        cache: !opts.method || opts.method === 'GET' ? 'no-store' : undefined,
        headers,
        credentials: 'include',
        body: opts.formData ? opts.formData : opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: ctrl.signal,
      })
    } catch (e) {
      if (ctrl.signal.aborted && !opts.signal?.aborted) {
        throw new TypeError('Request timed out — connection dropped')
      }
      throw e
    } finally {
      window.clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onCallerAbort)
    }
  }

  // The public tunnel stalls individual requests (curl 000 / 502 "no tunnel"
  // that succeed on retry). A dropped connection surfaces as a TypeError
  // ("Failed to fetch") with no Response at all — retry idempotent GETs once
  // after a short pause instead of flashing an error toast for a blip.
  // Callers can opt non-GET idempotent calls (PATCH/PUT/DELETE) into the
  // same retry via retryTransient; a 502/503/504 means the gateway never
  // reached the backend, so re-applying the same body is safe.
  const method = (opts.method || 'GET').toUpperCase()
  const retryable = !opts.method || opts.method === 'GET' || (!!opts.retryTransient && method !== 'POST')
  let res: Response
  let attempt = 0
  for (;;) {
    try {
      res = await doFetch()
    } catch (e) {
      if (retryable && e instanceof TypeError && !opts.signal?.aborted && attempt === 0) {
        attempt++
        await new Promise((r) => setTimeout(r, 800))
        continue
      }
      throw e
    }
    if (retryable && [502, 503, 504].includes(res.status) && attempt === 0) {
      attempt++
      await new Promise((r) => setTimeout(r, 800))
      continue
    }
    break
  }
  if (res.status === 401 && getToken()) {
    const ok = await refreshToken()
    if (ok) res = await doFetch()
  }
  if (!res.ok) {
    let code = 'request_failed'
    let message = `Request failed (${res.status})`
    try {
      const data = await res.json()
      if (data?.error) { code = data.error.code || code; message = data.error.message || message }
    } catch { /* ignore */ }
    if (res.status === 401) { setToken(null) }
    throw new ApiError(res.status, code, message)
  }
  if (res.status === 204) return undefined as T
  const text = await res.text()
  if (!text) return undefined as T
  try { return JSON.parse(text) as T } catch {
    throw new ApiError(res.status, 'bad_response', 'The server sent an unexpected response. Please try again.')
  }
}

const q = (params: Record<string, string | number | undefined>) => {
  const s = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined) s.set(k, String(v))
  const str = s.toString()
  return str ? `?${str}` : ''
}

export const api = {
  // ---- Auth ----
  register: (body: { username: string; email: string; password: string; display_name?: string }) =>
    request<{ user: User; verificationRequired?: boolean; email?: string; emailSent?: boolean; message?: string }>('/api/auth/register', { method: 'POST', body }),
  verifyEmailCode: (email: string, code: string) =>
    request<{ ok: boolean; user: User; accessToken?: string; token?: string }>('/api/auth/verify-email-code', { method: 'POST', body: { email, code } }),
  resendVerificationCode: (email: string) =>
    request('/api/auth/resend-verification-code', { method: 'POST', body: { email } }),
  checkUsernamePublic: (username: string) =>
    request<{ available: boolean; reason?: string }>(`/api/auth/check-username${q({ username })}`),
  login: (body: { email: string; password: string }) =>
    request<{ user?: User; accessToken?: string; token?: string; approvalRequired?: boolean; pendingToken?: string; expiresAt?: string; deviceLabel?: string; location?: string | null; message?: string }>('/api/auth/login', { method: 'POST', body }),
  loginApprovalStatus: (pendingToken: string) =>
    request<{ status: string; expiresAt?: string; user?: User; accessToken?: string }>('/api/auth/login-approval/status', { method: 'POST', body: { pendingToken } }),
  loginApprovalEmailCode: (pendingToken: string, code: string) =>
    request<{ status: string; user?: User; accessToken?: string }>('/api/auth/login-approval/email-code', { method: 'POST', body: { pendingToken, code } }),
  pendingLoginApprovals: () => request<{ items: LoginApproval[] }>('/api/auth/login-approvals'),
  approveLogin: (id: number) => request<{ ok: boolean; status: string }>(`/api/auth/login-approvals/${id}/approve`, { method: 'POST' }),
  denyLogin: (id: number) => request<{ ok: boolean; status: string; suggestPasswordChange?: boolean }>(`/api/auth/login-approvals/${id}/deny`, { method: 'POST' }),
  trustedDevices: () => request<{ items: TrustedDevice[] }>('/api/auth/trusted-devices'),
  revokeTrustedDevice: (id: number) => request<{ ok: boolean }>(`/api/auth/trusted-devices/${id}`, { method: 'DELETE' }),
  logout: () => request('/api/auth/logout', { method: 'POST' }),
  logoutAll: () => request('/api/auth/logout-all', { method: 'POST' }),
  logoutOthers: () => request<{ ok: boolean; revoked: number }>('/api/auth/logout-others', { method: 'POST' }),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean; accessToken: string; user: User }>('/api/auth/change-password', { method: 'POST', body: { currentPassword, newPassword } }),
  refresh: () => refreshToken(),
  verifyEmail: (token: string) => request('/api/auth/verify-email', { method: 'POST', body: { token } }),
  resendVerification: () => request('/api/auth/resend-verification', { method: 'POST' }),
  forgotPassword: (email: string) => request('/api/auth/forgot-password', { method: 'POST', body: { email } }),
  resetPassword: (email: string, code: string, password: string) =>
    request('/api/auth/reset-password', { method: 'POST', body: { email, code, password } }),
  verifyResetCode: (email: string, code: string) =>
    request<{ ok: boolean; resetToken: string }>('/api/auth/verify-reset-code', { method: 'POST', body: { email, code } }),
  resetPasswordWithToken: (resetToken: string, password: string) =>
    request('/api/auth/reset-password', { method: 'POST', body: { resetToken, password } }),
  setup2fa: () => request<{ secret?: string; qrUrl?: string; otpauth_url?: string }>('/api/auth/2fa/setup', { method: 'POST' }),
  verify2fa: (code: string) => request('/api/auth/2fa/verify', { method: 'POST', body: { code } }),
  disable2fa: () => request('/api/auth/2fa/disable', { method: 'POST' }),
  sessions: () => request<SessionInfo[] | Page<SessionInfo>>('/api/auth/sessions'),
  deleteSession: (id: number) => request(`/api/auth/sessions/${id}`, { method: 'DELETE' }),
  loginHistory: () => request<LoginAttempt[] | Page<LoginAttempt>>('/api/auth/login-history'),
  deactivate: () => request('/api/auth/deactivate', { method: 'POST' }),
  deleteAccount: () => request('/api/auth/delete-account', { method: 'POST' }),

  // ---- Users ----
  me: () => request<User>('/api/users/me'),
  updateMe: (body: Partial<User>) => request<User>('/api/users/me', { method: 'PATCH', body, retryTransient: true }),
  getUser: (username: string) => request<User>(`/api/users/${encodeURIComponent(username)}`),
  userPosts: (id: number, page = 1) => request<Page<Post>>(`/api/users/${id}/posts${q({ page })}`).then((d) => normalizePagePosts(d) as Page<Post>),
  checkUsername: (username: string) =>
    request<{ available: boolean; current?: boolean; reason?: string }>(`/api/users/check-username${q({ username })}`),
  searchUsers: (query: string, page = 1) => request<Page<User>>(`/api/users/search${q({ q: query, page })}`),
  follow: (id: number) => request(`/api/users/${id}/follow`, { method: 'POST' }),
  unfollow: (id: number) => request(`/api/users/${id}/follow`, { method: 'DELETE' }),
  followers: (id: number, page = 1) => request<Page<User>>(`/api/users/${id}/followers${q({ page })}`),
  following: (id: number, page = 1) => request<Page<User>>(`/api/users/${id}/following${q({ page })}`),
  block: (id: number) => request(`/api/users/${id}/block`, { method: 'POST' }),
  unblock: (id: number) => request(`/api/users/${id}/block`, { method: 'DELETE' }),
  mute: (id: number) => request(`/api/users/${id}/mute`, { method: 'POST' }),
  unmute: (id: number) => request(`/api/users/${id}/mute`, { method: 'DELETE' }),
  restrict: (id: number) => request(`/api/users/${id}/restrict`, { method: 'POST' }),
  unrestrict: (id: number) => request(`/api/users/${id}/restrict`, { method: 'DELETE' }),
  followRequests: () => request<Page<User> | User[]>('/api/users/me/follow-requests'),
  acceptFollowRequest: (id: number) => request(`/api/users/me/follow-requests/${id}/accept`, { method: 'POST' }),
  rejectFollowRequest: (id: number) => request(`/api/users/me/follow-requests/${id}/reject`, { method: 'POST' }),
  reportUser: (id: number, reason: string) => request(`/api/users/${id}/report`, { method: 'POST', body: { reason } }),
  reportContent: (targetType: string, targetId: number, category: string, details?: string) =>
    request<{ id: number; status: string; duplicate?: boolean; message?: string }>('/api/reports', {
      method: 'POST', body: { target_type: targetType, target_id: targetId, category, details },
    }),
  saved: (page = 1) => request<Page<Post>>(`/api/users/me/saved${q({ page })}`).then((d) => normalizePagePosts(d) as Page<Post>),
  liked: (page = 1) => request<Page<Post>>(`/api/users/me/liked${q({ page })}`).then((d) => normalizePagePosts(d) as Page<Post>),
  uploadAvatar: (file: File, onProgress?: (pct: number) => void) => {
    const fd = new FormData(); fd.append('avatar', file)
    return uploadWithProgress<User>('/api/users/me/avatar', fd, onProgress, { label: 'Uploading profile photo…' })
  },
  uploadCover: (file: File, onProgress?: (pct: number) => void) => {
    const fd = new FormData(); fd.append('cover', file)
    return uploadWithProgress<User>('/api/users/me/cover', fd, onProgress, { label: 'Uploading cover photo…' })
  },
  settings: () => request<UserSettings>('/api/users/me/settings'),
  updateSettings: (body: Partial<UserSettings>) => request<UserSettings>('/api/users/me/settings', { method: 'PATCH', body, retryTransient: true }),
  exportData: () => request<Record<string, unknown>>('/api/users/me/export'),

  // ---- Posts ----
  // XHR uploads (progress + timeouts + top bar), retry:false — a blind
  // re-send could duplicate the post; the composer verifies on timeout.
  createPost: (fd: FormData, onProgress?: (pct: number) => void) =>
    uploadWithProgress<Post>('/api/posts', fd, onProgress, { label: 'Publishing post…', retry: false }).then(normalizePost),
  createGroupPost: (groupId: number, fd: FormData, onProgress?: (pct: number) => void) =>
    uploadWithProgress<Post>(`/api/groups/${groupId}/posts`, fd, onProgress, { label: 'Posting in group…', retry: false }).then(normalizePost),
  // ---- Feed suggestions (People you may know / suggested group posts) ----
  peopleSuggestions: (limit = 12) =>
    request<{ items: PersonSuggestion[]; section_dismissed: boolean }>(`/api/suggestions/people${q({ limit })}`),
  suggestedGroupPosts: (limit = 6) =>
    request<{ items: SuggestedGroupPost[] }>(`/api/suggestions/group-posts${q({ limit })}`)
      .then((d) => ({ items: (d.items || []).map((x) => ({ ...x, post: normalizePost(x.post) })) })),
  dismissSuggestion: (kind: 'person' | 'group_post' | 'group' | 'people_section', targetId = 0) =>
    request('/api/suggestions/dismiss', { method: 'POST', body: { kind, target_id: targetId } }),
  feed: (page = 1, limit = 20, tab: 'foryou' | 'following' = 'foryou', sessionId?: string) =>
    request<Page<Post>>(`/api/posts/feed${q({ page, limit, tab, session_id: sessionId })}`).then((d) => normalizePagePosts(d) as Page<Post>),
  getPost: (id: number) => request<Post>(`/api/posts/${id}`).then(normalizePost),
  updatePost: (id: number, body: Partial<Post>) => request<Post>(`/api/posts/${id}`, { method: 'PATCH', body }).then(normalizePost),
  deletePost: (id: number) => request(`/api/posts/${id}`, { method: 'DELETE' }),
  likePost: (id: number) => request(`/api/posts/${id}/like`, { method: 'POST' }),
  unlikePost: (id: number) => request(`/api/posts/${id}/like`, { method: 'DELETE' }),
  reactPost: (id: number, type: string) => request<{ my_reaction: string | null; reactions: Record<string, number>; reaction_count?: number; like_count?: number }>(`/api/posts/${id}/react`, { method: 'POST', body: { type } }),
  unreactPost: (id: number) => request<{ my_reaction: string | null; reactions: Record<string, number>; reaction_count?: number; like_count?: number }>(`/api/posts/${id}/react`, { method: 'DELETE' }),
  comments: (id: number, page = 1, limit = 50) => request<Page<Comment>>(`/api/posts/${id}/comments${q({ page, limit })}`),
  addComment: (id: number, body: string, parentId?: number) =>
    request<Comment>(`/api/posts/${id}/comments`, { method: 'POST', body: { body, parent_id: parentId } }),
  updateComment: (id: number, body: string) => request<Comment>(`/api/comments/${id}`, { method: 'PATCH', body: { body } }),
  deleteComment: (id: number) => request(`/api/comments/${id}`, { method: 'DELETE' }),
  likeComment: (id: number) => request<{ liked: boolean; like_count: number }>(`/api/comments/${id}/like`, { method: 'POST' }),
  sharePost: (id: number) => request(`/api/posts/${id}/share`, { method: 'POST' }),
  repostPost: (id: number, caption?: string) =>
    request<Post>(`/api/posts/${id}/repost`, { method: 'POST', body: { caption: caption ?? '' } }).then(normalizePost),
  unrepostPost: (id: number) => request(`/api/posts/${id}/repost`, { method: 'DELETE' }),
  savePost: (id: number) => request(`/api/posts/${id}/save`, { method: 'POST' }),
  unsavePost: (id: number) => request(`/api/posts/${id}/save`, { method: 'DELETE' }),
  hidePost: (id: number) => request(`/api/posts/${id}/hide`, { method: 'POST' }),
  reportPost: (id: number, reason: string) => request(`/api/posts/${id}/report`, { method: 'POST', body: { reason } }),
  viewPost: (id: number, watchSeconds = 0, completed = false, replay = false) =>
    request(`/api/posts/${id}/view`, { method: 'POST', body: { watch_seconds: watchSeconds, completed, replay } }),

  // ---- Videos / Reels ----
  videosForYou: (page = 1, sessionId?: string) => request<Page<Post>>(`/api/videos/foryou${q({ page, session_id: sessionId })}`).then((d) => normalizePagePosts(d) as Page<Post>),
  watchEvents: (session_id: string, events: unknown[]) => request<{ recorded: number }>('/api/videos/watch-events', { method: 'POST', body: { session_id, events } }),
  resetInterests: () => request<{ reset: boolean }>('/api/videos/interests/reset', { method: 'POST', body: {} }),
  videosFollowing: (page = 1) => request<Page<Post>>(`/api/videos/following${q({ page })}`).then((d) => normalizePagePosts(d) as Page<Post>),
  videosTrending: (page = 1) => request<Page<Post>>(`/api/videos/trending${q({ page })}`).then((d) => normalizePagePosts(d) as Page<Post>),

  // ---- Sounds (TikTok-style reuse) ----
  soundsTrending: (page = 1, filters: { category?: string; mood?: string; source_type?: string } = {}) =>
    request<Page<import('./types').Sound>>(`/api/sounds/trending${q({ page, limit: 30, ...filters })}`),
  soundsSearch: (query: string, page = 1, filters: { category?: string; mood?: string; source_type?: string } = {}) =>
    request<Page<import('./types').Sound>>(`/api/sounds/search${q({ q: query, page, limit: 30, ...filters })}`),
  soundsFavorites: (page = 1) =>
    request<Page<import('./types').Sound>>(`/api/sounds/favorites${q({ page, limit: 30 })}`),
  soundCategories: () =>
    request<{ categories: { key: string; count: number }[]; moods: { key: string; count: number }[] }>('/api/sounds/categories'),
  favoriteSound: (id: number) =>
    request<{ favorited: boolean; favorite_count: number }>(`/api/sounds/${id}/favorite`, { method: 'POST', body: {} }),
  unfavoriteSound: (id: number) =>
    request<{ favorited: boolean; favorite_count: number }>(`/api/sounds/${id}/favorite`, { method: 'DELETE' }),
  getSound: (id: number, page = 1) =>
    request<{ sound: import('./types').Sound; reels: Page<Post> }>(`/api/sounds/${id}${q({ page, limit: 30 })}`)
      .then((d) => ({ ...d, reels: { ...d.reels, items: (d.reels?.items || []).map(normalizePost) } })),

  // ---- Stories ----
  createStory: (fd: FormData, onProgress?: (pct: number) => void) =>
    uploadWithProgress<Story>('/api/stories', fd, onProgress, { label: 'Publishing story…', retry: false }),
  storiesFeed: () => request<Story[] | Page<Story> | Record<string, Story[]>>('/api/stories/feed'),
  getStory: (id: number) => request<Story>(`/api/stories/${id}`),
  deleteStory: (id: number) => request(`/api/stories/${id}`, { method: 'DELETE' }),
  viewStory: (id: number) => request(`/api/stories/${id}/view`, { method: 'POST' }),
  reactStory: (id: number, type: string) => request(`/api/stories/${id}/react`, { method: 'POST', body: { type } }),
  replyStory: (id: number, body: string) => request(`/api/stories/${id}/reply`, { method: 'POST', body: { body } }),
  storyViewers: (id: number) => request<Page<User> | User[]>(`/api/stories/${id}/viewers`),
  storyReactions: (id: number) => request<{ items: { id: number; type: string; emoji: string; created_at: string; user: User }[]; total: number }>(`/api/stories/${id}/reactions`),
  highlightStory: (id: number) => request(`/api/stories/${id}/highlight`, { method: 'POST' }),
  highlights: (username: string) => request<Story[]>(`/api/users/${encodeURIComponent(username)}/highlights`),
  userStories: (userId: number) => request<{ items: Story[]; total: number }>(`/api/stories/user/${userId}`),

  // ---- Groups ----
  createGroup: (body: { name: string; description?: string; privacy?: string; cover_url?: string }) =>
    request<Group>('/api/groups', { method: 'POST', body }),
  listGroups: (page = 1) => request<Page<Group>>(`/api/groups${q({ page })}`),
  getGroup: (id: number) => request<Group>(`/api/groups/${id}`),
  updateGroup: (id: number, body: Partial<Group>) => request<Group>(`/api/groups/${id}`, { method: 'PATCH', body }),
  deleteGroup: (id: number) => request(`/api/groups/${id}`, { method: 'DELETE' }),
  joinGroup: (id: number) => request(`/api/groups/${id}/join`, { method: 'POST' }),
  addGroupMember: (id: number, userId: number) =>
    request(`/api/groups/${id}/members`, { method: 'POST', body: { user_id: userId } }),
  leaveGroup: (id: number) => request(`/api/groups/${id}/leave`, { method: 'POST' }),
  groupMembers: (id: number, page = 1, status?: string) =>
    request<Page<GroupMember>>(`/api/groups/${id}/members${q({ page, ...(status ? { status } : {}) })}`),
  setMemberRole: (gid: number, uid: number, role: string) =>
    request(`/api/groups/${gid}/members/${uid}/role`, { method: 'POST', body: { role } }),
  approveMember: (gid: number, uid: number) => request(`/api/groups/${gid}/members/${uid}/approve`, { method: 'POST' }),
  removeMember: (gid: number, uid: number) => request(`/api/groups/${gid}/members/${uid}/remove`, { method: 'POST' }),
  banMember: (gid: number, uid: number) => request(`/api/groups/${gid}/members/${uid}/ban`, { method: 'POST' }),
  // Group posts are real posts now (Post rows with group_id): the feed
  // renders them with the same PostCard as the main timeline, so they get
  // reactions, comments, shares, saves and view counts for free.
  groupPosts: (id: number, page = 1) =>
    request<Page<Post>>(`/api/groups/${id}/posts${q({ page })}`).then((pg) => ({ ...pg, items: pg.items.map(normalizePost) })),
  createAnnouncement: (id: number, body: { caption: string }) =>
    request<Post>(`/api/groups/${id}/announcements`, { method: 'POST', body }).then(normalizePost),
  pinGroupPost: (gid: number, postId: number, pinned: boolean) =>
    request<Post>(`/api/groups/${gid}/posts/${postId}/pin`, { method: 'POST', body: { pinned } }).then(normalizePost),
  deleteGroupPost: (gid: number, postId: number) =>
    request(`/api/groups/${gid}/posts/${postId}`, { method: 'DELETE' }),
  groupEvents: (id: number) => request<GroupEvent[] | Page<GroupEvent>>(`/api/groups/${id}/events`),
  createGroupEvent: (id: number, body: { title: string; description?: string; starts_at: string; location?: string }) =>
    request<GroupEvent>(`/api/groups/${id}/events`, { method: 'POST', body }),
  groupRules: (id: number) => request<GroupRule[] | Page<GroupRule>>(`/api/groups/${id}/rules`),
  createGroupRule: (id: number, body: { title: string; body?: string }) =>
    request<GroupRule>(`/api/groups/${id}/rules`, { method: 'POST', body }),

  // ---- Messages ----
  conversations: (page = 1) => request<Page<Conversation>>(`/api/conversations${q({ page })}`),
  createConversation: (body: { userId?: number; userIds?: number[]; title?: string }) =>
    request<Conversation>('/api/conversations', { method: 'POST', body }),
  getConversation: (id: number) => request<Conversation>(`/api/conversations/${id}`),
  messages: (id: number, page = 1, limit = 50) =>
    request<Page<Message>>(`/api/conversations/${id}/messages${q({ page, limit })}`),
  sendMessage: (id: number, fd: FormData, onProgress?: (pct: number) => void) =>
    uploadWithProgress<Message>(`/api/conversations/${id}/messages`, fd, onProgress, {
      label: 'Sending attachment…', retry: false, silent: !fd.has('media'),
    }),
  updateMessage: (id: number, body: string) => request<Message>(`/api/messages/${id}`, { method: 'PATCH', body: { body } }),
  deleteMessage: (id: number) => request(`/api/messages/${id}`, { method: 'DELETE' }),
  reactMessage: (id: number, type: string) => request(`/api/messages/${id}/react`, { method: 'POST', body: { type } }),
  markRead: (id: number) => request(`/api/conversations/${id}/read`, { method: 'POST' }),
  messagesUnreadCount: () => request<{ unreadCount?: number; count?: number }>('/api/conversations/unread-count'),
  pinConversation: (id: number) => request(`/api/conversations/${id}/pin`, { method: 'POST' }),
  archiveConversation: (id: number) => request(`/api/conversations/${id}/archive`, { method: 'POST' }),
  muteConversation: (id: number) => request(`/api/conversations/${id}/mute`, { method: 'POST' }),

  // ---- GIF search (GIPHY via server proxy; key never reaches client) ----
  gifTrending: (offset = 0, limit = 24) =>
    request<GifPage>(`/api/gifs/trending${q({ limit, offset })}`),
  gifSearch: (query: string, offset = 0, limit = 24) =>
    request<GifPage>(`/api/gifs/search${q({ q: query, limit, offset })}`),

  // ---- Notifications ----
  notifications: (page = 1) => request<Page<AppNotification>>(`/api/notifications${q({ page })}`),
  unreadCount: () => request<{ unreadCount?: number; count?: number; unread?: number } | number>('/api/notifications/unread-count'),
  readNotification: (id: number) => request(`/api/notifications/${id}/read`, { method: 'POST' }),
  readAllNotifications: () => request('/api/notifications/read-all', { method: 'POST' }),
  notificationPreferences: () => request<UserSettings>('/api/notifications/preferences'),

  // ---- Search / Explore ----
  search: (query: string, type?: string, page = 1) =>
    request<Page<unknown>>(`/api/search${q({ q: query, type, page })}`)
      .then((d) => (d && Array.isArray(d.items)
        ? { ...d, items: d.items.map((x) => (x && typeof x === 'object' && 'caption' in x && 'media' in x ? normalizePost(x as Post) : x)) }
        : d)),
  trending: () => request<{ hashtags?: { tag: string; count: number }[]; [k: string]: unknown }>('/api/search/trending'),
  explore: (page = 1) => request<Page<Post>>(`/api/explore${q({ page })}`).then((d) => normalizePagePosts(d) as Page<Post>),
  hashtag: (tag: string, page = 1) => request<Page<Post>>(`/api/hashtags/${encodeURIComponent(tag)}${q({ page })}`).then((d) => normalizePagePosts(d) as Page<Post>),

  // ---- Calls ----
  callHistory: (page = 1) => request<Page<CallHistoryItem>>(`/api/calls/history${q({ page })}`),
  conversationCalls: (conversationId: number, page = 1) =>
    request<Page<CallHistoryItem>>(`/api/conversations/${conversationId}/calls${q({ page })}`),
  getCall: (id: number) => request<CallHistoryItem>(`/api/calls/${id}`),
  pendingCalls: () => request<{ items: { callId: number; conversationId: number | null; initiatorId: number; kind: 'voice' | 'video'; initiator?: { id: number; username: string; display_name?: string | null; avatar_url?: string | null } }[] }>('/api/calls/pending'),

  // ---- Media (ffmpeg transcode status) ----
  uploadMedia: (file: File, onProgress?: (pct: number) => void, label = 'Uploading photo…') => {
    const fd = new FormData(); fd.append('file', file)
    return uploadWithProgress<{ id: number; url: string; kind: string }>('/api/media', fd, onProgress, { label })
  },
  mediaStatus: (id: number) => request<MediaStatus>(`/api/media/${id}/status`),

  // ---- Web Push (VAPID) ----
  vapidPublicKey: () => request<{ publicKey: string; configured: boolean }>('/api/push/vapid-public-key'),
  subscribePush: (subscription: { endpoint: string; keys: { p256dh: string; auth: string } }) =>
    request<{ subscribed: boolean }>('/api/push/subscribe', { method: 'POST', body: { subscription } }),
  unsubscribePush: (endpoint?: string) =>
    request<{ unsubscribed: boolean }>('/api/push/unsubscribe', { method: 'DELETE', body: endpoint ? { endpoint } : {} }),
  pushSubscriptions: () => request<{ items: { id: number; endpoint: string; createdAt: string }[]; total: number }>('/api/push/subscriptions'),

  // ---- Admin ----
  adminStats: () => request<AdminStats>('/api/admin/stats'),
  adminOverview: () => request<import('./types').AdminOverview>('/api/admin/overview'),
  adminAudience: (filters: Record<string, string | number | undefined> = {}) =>
    request<import('./types').AudienceReport>(`/api/admin/audience${q(filters)}`),
  adminUserInsights: (id: number) =>
    request<import('./types').UserInsights>(`/api/admin/users/${id}/insights`),
  adminAudienceExport: async (filters: Record<string, string | number | undefined> = {}) => {
    const path = `/api/admin/audience/export${q(filters)}`
    const run = () => fetch(`${API_BASE}${path}`, {
      credentials: 'include',
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
        ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}),
      },
    })
    let res = await run()
    if (res.status === 401 && await refreshToken()) res = await run()
    if (!res.ok) throw new ApiError(res.status, 'export_failed', 'Audience export failed')
    return res.blob()
  },
  adminUsers: (page = 1, includeDeleted = false) => request<Page<User>>(`/api/admin/users${q({ page, include_deleted: includeDeleted ? 1 : undefined })}`),
  suspendUser: (id: number) => request(`/api/admin/users/${id}/suspend`, { method: 'POST' }),
  banUser: (id: number) => request(`/api/admin/users/${id}/ban`, { method: 'POST' }),
  restoreUser: (id: number) => request(`/api/admin/users/${id}/restore`, { method: 'POST' }),
  verifyUser: (id: number) => request(`/api/admin/users/${id}/verify`, { method: 'POST' }),
  verifyUserEmail: (id: number) => request(`/api/admin/users/${id}/verify-email`, { method: 'POST' }),
  adminPosts: (page = 1) => request<Page<Post>>(`/api/admin/posts${q({ page })}`),
  adminDeletePost: (id: number) => request(`/api/admin/posts/${id}`, { method: 'DELETE' }),
  adminGroups: (page = 1) => request<Page<Group>>(`/api/admin/groups${q({ page })}`),
  adminReports: (page = 1) => request<Page<Report>>(`/api/admin/reports${q({ page })}`),
  adminReportsGrouped: (status = 'open', type = '', page = 1) =>
    request<Page<import('./types').ReportGroup>>(`/api/admin/reports/grouped${q({ status, type: type || undefined, page })}`),
  adminReportAction: (targetType: string, targetId: number, action: string) =>
    request<{ ok: boolean; reports_resolved: number }>('/api/admin/reports/action', {
      method: 'POST', body: { target_type: targetType, target_id: targetId, action },
    }),
  adminReportSettings: () => request<{ auto_hide_threshold: number }>('/api/admin/reports/settings'),
  updateAdminReportSettings: (autoHideThreshold: number) =>
    request<{ auto_hide_threshold: number }>('/api/admin/reports/settings', {
      method: 'PUT', body: { auto_hide_threshold: autoHideThreshold },
    }),
  reviewReport: (id: number, status: string) =>
    request(`/api/admin/reports/${id}/review`, { method: 'POST', body: { status } }),
  unsuspendUser: (id: number) => request<User>(`/api/admin/users/${id}/unsuspend`, { method: 'POST' }),
  activateTrialForUser: (id: number) => request<User>(`/api/admin/users/${id}/activate-trial`, { method: 'POST' }),
  setUserRole: (id: number, role: string) =>
    request<User>(`/api/admin/users/${id}/role`, { method: 'POST', body: { role } }),
  auditLogs: (page = 1) => request<Page<AuditLog>>(`/api/admin/audit-logs${q({ page })}`),

  // ---- Verification badge (paid, manual payment) ----
  verificationInfo: () => request<VerificationInfo>('/api/verification'),
  requestVerification: (note: string) =>
    request<VerificationRequest>('/api/verification/request', { method: 'POST', body: { note } }),
  activateVerificationTrial: () =>
    request<{ is_verified: boolean; trial: import('./types').VerificationTrial }>('/api/verification/trial', { method: 'POST' }),
  adminVerificationPendingCount: () =>
    request<{ pending: number; active_trials: number }>('/api/verification/admin/pending-count'),
  adminVerificationTrials: () =>
    request<{ items: (User & { email?: string; verified_permanent?: boolean; trial?: import('./types').VerificationTrial })[] }>('/api/verification/admin/trials'),
  adminVerificationRequests: (status = 'pending', page = 1) =>
    request<Page<VerificationRequest>>(`/api/verification/admin/requests${q({ status, page })}`),
  approveVerification: (id: number) =>
    request<VerificationRequest>(`/api/verification/admin/requests/${id}/approve`, { method: 'POST' }),
  rejectVerification: (id: number) =>
    request<VerificationRequest>(`/api/verification/admin/requests/${id}/reject`, { method: 'POST' }),
  adminVerificationSettings: () =>
    request<{ price: string; instructions: string; promo_enabled: boolean; promo_headline: string; trial_enabled: boolean }>('/api/verification/admin/settings'),
  updateVerificationSettings: (body: { price: string; instructions: string; promo_enabled?: boolean; promo_headline?: string; trial_enabled?: boolean }) =>
    request<{ price: string; instructions: string; promo_enabled: boolean; promo_headline: string; trial_enabled: boolean }>('/api/verification/admin/settings', { method: 'PUT', body }),
  grantVerification: (userId: number) =>
    request<User>(`/api/verification/admin/users/${userId}/grant`, { method: 'POST' }),
  revokeVerification: (userId: number) =>
    request<User>(`/api/verification/admin/users/${userId}/revoke`, { method: 'POST' }),
  siteSettings: () => request<import('./types').PublicSiteSettings>('/api/site-settings'),
  adminSiteSettings: () => request<import('./types').SiteSettings>('/api/admin/site-settings'),
  updateSiteSettings: (body: Partial<import('./types').SiteSettings>) =>
    request<import('./types').SiteSettings>('/api/admin/site-settings', { method: 'PUT', body }),
  gmailEmailStatus: () => request<GmailEmailStatus>('/api/admin/gmail-email'),
  saveGmailEmail: (body: { client_id: string; client_secret: string; sender: string }) =>
    request<GmailEmailStatus>('/api/admin/gmail-email', { method: 'PUT', body }),
  connectGmailEmail: () => request<{ auth_url: string }>('/api/admin/gmail-email/connect', { method: 'POST' }),
  testGmailEmail: () => request<{ ok: boolean; to: string }>('/api/admin/gmail-email/test', { method: 'POST' }),
}

export interface GmailEmailStatus {
  configured: boolean
  connected: boolean
  client_id: string
  client_secret_set: boolean
  sender: string
  connected_at: string | null
  last_test: { ok: boolean; to?: string; error?: string; at?: string } | null
  redirect_uri: string
  scope: string
}

export function mediaUrl(url?: string | null): string | undefined {
  if (!url) return undefined
  if (url.startsWith('http') || url.startsWith('blob:')) return url
  return `${API_BASE}${url}`
}

export function avatarUrl(u?: User | null): string | undefined {
  return mediaUrl(u?.avatar_url)
}

/** Platform identity shipped by the server for system notifications. */
export const SYSTEM_ACTOR: User = {
  id: 0, username: 'social', display_name: 'Social',
  avatar_url: null, is_verified: true, is_system: true,
}
export const DELETED_ACTOR: User = {
  id: 0, username: '', display_name: 'Deleted user',
  avatar_url: null, is_verified: false, is_deleted: true,
}

/** Guarantee a renderable actor on any notification payload (incl. legacy). */
export function notificationActor(n: AppNotification): User {
  if (n.actor && (n.actor.display_name || n.actor.username)) return n.actor
  return n.actor_id ? { ...DELETED_ACTOR, id: n.actor_id } : SYSTEM_ACTOR
}

export function displayName(u?: User | null): string {
  // System notifications carry the platform identity (is_system); a
  // missing actor means the account is gone — never render "Unknown".
  if (u?.is_system) return u.display_name || 'Social'
  return u?.display_name || u?.username || 'Deleted user'
}

/** The server returns `liked`/`saved`; the UI reads `is_liked`/`is_saved`. Normalize. */
export function normalizePost<T extends Post>(p: T): T {
  // Fresh server payloads refresh the shared viewer-state store; fields
  // the payload omits fall back to the store (e.g. liked in the viewer,
  // then reopened from a stale list snapshot) instead of defaulting false.
  rememberPostState(p)
  const known = getPostState(p.id)
  return {
    ...p,
    is_liked: p.is_liked ?? p.liked ?? known?.is_liked ?? false,
    is_saved: p.is_saved ?? p.saved ?? known?.is_saved ?? false,
    is_following: p.is_following ?? known?.is_following ?? false,
    my_reaction: p.my_reaction ?? known?.my_reaction ?? null,
    reactions: p.reactions ?? known?.reactions ?? {},
    reaction_count: p.reaction_count
      ?? (p.reactions ? Object.values(p.reactions).reduce((n, c) => n + c, 0) : known?.reaction_count ?? 0),
    my_repost: p.my_repost ?? false,
    reposted: p.reposted ? normalizePost(p.reposted) : p.reposted ?? null,
  }
}

function normalizePagePosts<T>(data: Page<Post> | T): Page<Post> | T {
  if (data && typeof data === 'object' && Array.isArray((data as Page<Post>).items)) {
    const pg = data as Page<Post>
    return { ...pg, items: pg.items.map(normalizePost) }
  }
  return data
}
