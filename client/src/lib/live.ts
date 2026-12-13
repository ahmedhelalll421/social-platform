import { request } from './api'
import type { User } from './types'

/**
 * TikTok-style LIVE API. The backend is built in parallel, so every
 * payload is normalized defensively: camelCase (contract) and
 * snake_case (rest of this codebase) are both accepted, and counts
 * always come from the server/socket — never invented client-side.
 */

export interface LiveHost {
  id: number
  username: string
  displayName: string
  avatarUrl: string | null
  verified: boolean
  isFollowing?: boolean
}

export interface LiveSession {
  id: number
  title: string
  coverUrl: string | null
  category: string
  tags: string[]
  host: LiveHost
  viewerCount: number
  likesCount: number
  startedAt: string | null
  status: string
  saveReplay?: boolean
  guests: LiveHost[]
  viewers: LiveHost[]
  guestRequests: LiveHost[]
  pinnedMessage: LiveChatMessage | null
  topGifters: LiveGifter[]
  giftCoins: number | null
  slowmodeSeconds: number
  myRole: string | null
  guestRequestStatus: string | null
  recentChat: LiveChatMessage[]
  raw: Record<string, unknown>
}

export interface LiveChatMessage {
  id: string
  body: string
  user: LiveHost
  createdAt: string | null
  pinned?: boolean
  kind?: string
}

export interface LiveGifter {
  user: LiveHost
  coins: number
}

export interface LiveAnalytics {
  viewerCount: number | null
  peakViewers: number | null
  totalViewers: number | null
  likesCount: number | null
  giftCoins: number | null
  earningsPiastres: number | null
  durationSeconds: number | null
  topGifters: LiveGifter[]
  raw: Record<string, unknown>
}

export const LIVE_CATEGORIES = [
  'All', 'Chat', 'Gaming', 'Music', 'Education', 'Sports', 'Beauty',
  'Comedy', 'Cooking', 'Fitness', 'News', 'Other',
] as const

/** Mesh cap: host uploads one encoded stream per viewer (no SFU). */
export const LIVE_MESH_CAP = 50

type Raw = Record<string, any>

const num = (...vals: unknown[]): number | null => {
  for (const v of vals) {
    if (typeof v === 'number' && Number.isFinite(v)) return v
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v)
  }
  return null
}
const str = (...vals: unknown[]): string | null => {
  for (const v of vals) if (typeof v === 'string' && v.trim() !== '') return v
  return null
}
const bool = (...vals: unknown[]): boolean => vals.some((v) => v === true || v === 1 || v === '1')

export function normalizeLiveUser(raw: Raw | null | undefined): LiveHost {
  const r = raw ?? {}
  const u = (r.user ?? r) as Raw
  return {
    id: num(u.id, u.userId, u.user_id) ?? 0,
    username: str(u.username) ?? '',
    displayName: str(u.displayName, u.display_name, u.name, u.username) ?? 'Creator',
    avatarUrl: str(u.avatarUrl, u.avatar_url),
    verified: bool(u.verified, u.is_verified, u.isVerified),
    isFollowing: bool(u.isFollowing, u.is_following) || undefined,
  }
}

/** LiveHost -> the User shape Avatar/displayName expect. */
export function liveHostAsUser(h: LiveHost): User {
  return {
    id: h.id,
    username: h.username,
    display_name: h.displayName,
    avatar_url: h.avatarUrl,
    is_verified: h.verified,
    is_following: h.isFollowing,
  }
}

export function normalizeChatMessage(raw: Raw): LiveChatMessage {
  const r = raw?.message && typeof raw.message === 'object' ? raw.message : raw ?? {}
  return {
    id: String(r.id ?? r.messageId ?? `${r.userId ?? r.user_id ?? r.user?.id ?? 'u'}-${r.createdAt ?? r.created_at ?? Date.now()}-${Math.random().toString(36).slice(2, 7)}`),
    body: str(r.body, r.text, r.message) ?? '',
    user: normalizeLiveUser(r.user ?? r.sender ?? r.author ?? r),
    createdAt: str(r.createdAt, r.created_at),
    pinned: bool(r.pinned, r.is_pinned),
    kind: str(r.kind, r.type) ?? undefined,
  }
}

function normalizeGifters(raw: unknown): LiveGifter[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((g: Raw) => ({
      user: normalizeLiveUser(g?.user ?? g?.sender ?? g),
      coins: num(g?.coins, g?.totalCoins, g?.total_coins, g?.amount) ?? 0,
    }))
    .filter((g) => g.user.id > 0)
    .sort((a, b) => b.coins - a.coins)
}

export function normalizeLive(raw: Raw): LiveSession {
  const r = (raw?.live && typeof raw.live === 'object' ? raw.live : raw) ?? {}
  const tagsRaw = r.tags
  const tags = Array.isArray(tagsRaw)
    ? tagsRaw.map(String).filter(Boolean)
    : typeof tagsRaw === 'string'
      ? tagsRaw.split(/[,\s]+/).map((t) => t.replace(/^#/, '')).filter(Boolean)
      : []
  const pinnedRaw = r.pinnedMessage ?? r.pinned_message ?? r.pinned
  const host = normalizeLiveUser(r.host ?? r.creator ?? r.user ?? r)
  if (r.is_following_host !== undefined || r.isFollowingHost !== undefined) {
    host.isFollowing = bool(r.is_following_host, r.isFollowingHost)
  }
  return {
    id: num(r.id, r.liveId, r.live_id) ?? 0,
    title: str(r.title) ?? 'Live now',
    coverUrl: str(r.coverUrl, r.cover_url, r.thumbnailUrl, r.thumbnail_url),
    category: str(r.category) ?? 'Chat',
    tags,
    host,
    viewerCount: num(r.viewerCount, r.viewer_count, r.viewers, r.currentViewers) ?? 0,
    likesCount: num(r.likesCount, r.likes_count, r.likeCount, r.likes) ?? 0,
    startedAt: str(r.startedAt, r.started_at, r.createdAt, r.created_at),
    status: str(r.status) ?? 'live',
    saveReplay: r.saveReplay ?? r.save_replay,
    guests: Array.isArray(r.guests) ? r.guests.map((g: Raw) => normalizeLiveUser(g?.user ?? g)) : [],
    viewers: Array.isArray(r.viewersList ?? r.viewerList ?? r.currentViewersList)
      ? (r.viewersList ?? r.viewerList ?? r.currentViewersList).map((v: Raw) => normalizeLiveUser(v?.user ?? v))
      : Array.isArray(r.viewers) ? r.viewers.map((v: Raw) => normalizeLiveUser(v?.user ?? v)) : [],
    guestRequests: Array.isArray(r.guestRequests ?? r.guest_requests)
      ? (r.guestRequests ?? r.guest_requests).map((g: Raw) => normalizeLiveUser(g?.user ?? g))
      : [],
    // Server stores the pin as plain text; older/object shapes tolerated.
    pinnedMessage: typeof pinnedRaw === 'string' && pinnedRaw.trim()
      ? { id: 'pinned', body: pinnedRaw, user: host, createdAt: null, pinned: true }
      : pinnedRaw && typeof pinnedRaw === 'object' && (pinnedRaw.body || pinnedRaw.message)
        ? { ...normalizeChatMessage(pinnedRaw), user: pinnedRaw.user ? normalizeLiveUser(pinnedRaw.user) : host }
        : null,
    topGifters: normalizeGifters(r.topGifters ?? r.top_gifters),
    giftCoins: num(r.giftCoins, r.gift_coins, r.totalGiftCoins, r.coinsEarned, r.earningsCoins),
    slowmodeSeconds: num(r.slowmodeSeconds, r.slowmode_seconds, r.slowModeSec, r.slow_mode_sec, r.slowMode) ?? 0,
    myRole: str(r.myRole, r.my_role),
    guestRequestStatus: str(r.my_guest_request?.status, r.myGuestRequest?.status),
    recentChat: Array.isArray(r.recent_chat ?? r.recentChat)
      ? (r.recent_chat ?? r.recentChat).map(normalizeChatMessage).filter((m: LiveChatMessage) => m.body)
      : [],
    raw: r,
  }
}

function normalizeAnalytics(raw: Raw): LiveAnalytics {
  const r = (raw?.analytics && typeof raw.analytics === 'object' ? raw.analytics : raw) ?? {}
  return {
    viewerCount: num(r.viewerCount, r.viewer_count, r.currentViewers),
    peakViewers: num(r.peakViewers, r.peak_viewers, r.peakViewerCount),
    totalViewers: num(r.totalViewers, r.total_viewers, r.uniqueViewers, r.views),
    likesCount: num(r.likesCount, r.likes_count, r.likes),
    giftCoins: num(r.giftCoins, r.gift_coins, r.totalGiftCoins, r.coinsEarned, r.earningsCoins),
    earningsPiastres: num(r.earningsPiastres, r.earnings_piastres, r.earnings),
    durationSeconds: num(r.durationSeconds, r.duration_seconds, r.duration),
    topGifters: normalizeGifters(r.topGifters ?? r.top_gifters),
    raw: r,
  }
}

export type ModerateAction = 'mute' | 'unmute' | 'block' | 'kick' | 'pin' | 'unpin' | 'slowmode'

export const liveApi = {
  list: () =>
    request<Raw>('/api/live').then((d) => {
      const rows: Raw[] = Array.isArray(d) ? d : d?.lives ?? d?.items ?? d?.data ?? []
      return rows.map(normalizeLive).filter((l) => l.id > 0)
    }),
  get: (id: number) => request<Raw>(`/api/live/${id}`).then(normalizeLive),
  create: (body: { title: string; category: string; tags: string[]; coverUrl?: string | null; saveReplay: boolean }) =>
    request<Raw>('/api/live', { method: 'POST', body }).then(normalizeLive),
  end: (id: number) => request<Raw>(`/api/live/${id}/end`, { method: 'POST', body: {} }),
  join: (id: number) => request<Raw>(`/api/live/${id}/join`, { method: 'POST', body: {} }),
  leave: (id: number) => request<Raw>(`/api/live/${id}/leave`, { method: 'POST', body: {} }),
  like: (id: number, count = 1) => request<Raw>(`/api/live/${id}/like`, { method: 'POST', body: { count } }),
  chatHistory: (id: number) =>
    request<Raw>(`/api/live/${id}/chat`).then((d) => {
      const rows: Raw[] = Array.isArray(d) ? d : d?.messages ?? d?.items ?? d?.chat ?? []
      return rows.map(normalizeChatMessage).filter((m) => m.body)
    }),
  sendChat: (id: number, body: string) =>
    request<Raw>(`/api/live/${id}/chat`, { method: 'POST', body: { body } }).then((d) =>
      d && typeof d === 'object' && (d.message || d.body || d.id) ? normalizeChatMessage(d) : null,
    ),
  moderate: (id: number, body: { userId?: number; action: ModerateAction; messageId?: string; message?: string; seconds?: number }) =>
    request<Raw>(`/api/live/${id}/moderate`, { method: 'POST', body }),
  guestRequest: (id: number) => request<Raw>(`/api/live/${id}/guest-request`, { method: 'POST', body: {} }),
  guestAccept: (id: number, userId: number) =>
    request<Raw>(`/api/live/${id}/guest/${userId}/accept`, { method: 'POST', body: {} }),
  guestReject: (id: number, userId: number) =>
    request<Raw>(`/api/live/${id}/guest/${userId}/reject`, { method: 'POST', body: {} }),
  guestEnd: (id: number, userId: number) =>
    request<Raw>(`/api/live/${id}/guest/${userId}/end`, { method: 'POST', body: {} }),
  analytics: (id: number) => request<Raw>(`/api/live/${id}/analytics`).then(normalizeAnalytics),
  report: (id: number, reason: string) =>
    request<Raw>(`/api/live/${id}/report`, { method: 'POST', body: { reason } }),
}
