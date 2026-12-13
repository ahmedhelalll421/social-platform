import type { Socket } from 'socket.io-client'
import { getToken, api } from './api'
import type { AppNotification, Comment, User } from './types'

export type SocketEventMap = {
  connect: () => void
  'message:new': (msg: unknown) => void
  'message:updated': (msg: unknown) => void
  'message:deleted': (payload: { id: number; conversationId: number }) => void
  typing: (payload: { conversationId: number; userId: number; typing: boolean }) => void
  presence: (payload: { userId: number; online: boolean; lastSeenAt?: string | null }) => void
  'message:read': (payload: { conversationId: number; userId: number; readAt: string }) => void
  'comment:like': (payload: { commentId: number; postId: number; like_count: number; userId: number; liked: boolean }) => void
  'comment:typing': (payload: { postId: number; typing: boolean; user: User }) => void
  'comment:new': (payload: { postId: number; comment: Comment }) => void
  'comment:updated': (payload: { postId: number; comment: Comment }) => void
  'comment:deleted': (payload: { postId: number; commentId: number }) => void
  'post:counts': (payload: { postId: number; like_count: number; comment_count: number; share_count: number; save_count: number; reactions?: Record<string, number>; reaction_count?: number; actorId: number; kind: string; at?: number }) => void
  'user:follow': (payload: { followerId: number; followingId: number; status: string }) => void
  'message:reaction': (payload: { messageId: number; conversationId: number; userId: number; reactions: { type: string; count: number }[]; reactionUsers?: { user_id: number; type: string; user?: import('./types').User }[] }) => void
  'notification:new': (notif: AppNotification) => void
  'notification:count': (payload: { userId: number; unreadCount: number | null }) => void
  'story:new': (payload: { storyId: number; authorId: number }) => void
  'call:incoming': (payload: unknown) => void
  'call:accepted': (payload: { callId: number; userId: number }) => void
  'call:rejected': (payload: { callId: number; userId: number }) => void
  'call:ended': (payload: { callId: number; reason?: string; endedBy?: number }) => void
  'call:signal': (payload: { callId: number; from: number; data: unknown }) => void
  'call:participant-joined': (payload: { callId: number; userId: number }) => void
  'call:participant-left': (payload: { callId: number; userId: number }) => void
  'call:error': (payload: { code: string; message: string }) => void
  // LIVE (payloads normalized in lib/live.ts; kept loose here because
  // the server contract is still settling — handlers must be defensive)
  'live:viewer-count': (payload: { liveId?: number; count?: number; viewerCount?: number }) => void
  'live:viewer-joined': (payload: { liveId?: number; userId: number; user?: unknown }) => void
  'live:viewer-left': (payload: { liveId?: number; userId: number }) => void
  'live:signal': (payload: { liveId?: number; fromUserId: number; data: unknown }) => void
  'live:chat': (payload: { liveId?: number; message: unknown }) => void
  'live:like': (payload: { liveId?: number; count?: number; likesCount?: number; userId?: number }) => void
  'live:gift': (payload: { liveId?: number; gift: unknown; sender: unknown; coins?: number }) => void
  'live:ended': (payload: { liveId?: number }) => void
  'live:kicked': (payload: { liveId?: number; reason?: string }) => void
  'live:full': (payload: { liveId?: number; cap?: number }) => void
  'live:guest-request': (payload: { liveId?: number; user: unknown }) => void
  'live:guest-accepted': (payload: { liveId?: number; userId?: number; user?: unknown }) => void
  'live:guest-ended': (payload: { liveId?: number; userId?: number }) => void
  'live:pinned': (payload: { liveId?: number; message: unknown; pinnedMessage?: string | null }) => void
  'live:joined': (payload: { liveId?: number; role?: string; viewerCount?: number }) => void
  'live:slow-mode': (payload: { liveId?: number; slowModeSec?: number; slowmodeSeconds?: number }) => void
  'live:moderation': (payload: { liveId?: number; userId?: number; type?: string }) => void
  'live:guest-rejected': (payload: { liveId?: number; userId?: number }) => void
  'live:error': (payload: { code?: string; message?: string }) => void
  disconnect: () => void
}

// socket.io-client is a large chunk of the main bundle, and the site is
// reached through a ~1-4 KB/s tunnel — so it is loaded lazily (dynamic
// import) AFTER first paint instead of blocking it. Handlers/emits
// registered before the library arrives are queued and attached on load.
let socket: Socket | null = null
let loading: Promise<Socket> | null = null
let socketToken: string | null = null
type PendingHandler = { event: string; handler: (...args: never[]) => void; active: boolean }
// Every live subscription, kept across socket recreations. The socket is
// rebuilt when the access token rotates (15-min expiry / account switch);
// handlers registered once by long-lived components (comment typing,
// notifications, calls) must be re-attached to the new socket or realtime
// silently dies until page reload.
const activeHandlers = new Set<PendingHandler>()
const pendingEmits: Array<[string, unknown]> = []

function attach(s: Socket, p: PendingHandler) {
  ;(s as unknown as { on: (e: string, h: (...args: never[]) => void) => void }).on(p.event, p.handler)
}
function detach(s: Socket, p: PendingHandler) {
  ;(s as unknown as { off: (e: string, h: (...args: never[]) => void) => void }).off(p.event, p.handler)
}

export function connectSocket(): Socket | null {
  const token = getToken()
  if (socket) {
    // Account switch / token refresh: a socket authenticated as the
    // previous user must never be reused (incoming calls went to the
    // wrong account and could not be answered).
    if (token !== socketToken) {
      socket.disconnect()
      socket = null
      loading = null
    } else {
      if (!socket.connected) {
        socket.auth = { token: token || undefined }
        socket.connect()
      }
      return socket
    }
  }
  if (!loading) {
    loading = import('socket.io-client').then(({ io }) => {
      const s = io(import.meta.env.VITE_API_URL || '', {
        auth: { token: getToken() || undefined },
        reconnection: true,
        // Never give up permanently: a dead socket buffers call emits
        // forever and Accept silently does nothing.
        reconnectionAttempts: Infinity,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 5000,
        // Polling first, then upgrade to WebSocket. WebSocket-first can
        // hang/fail silently on some mobile carriers and proxies, and
        // engine.io does not reliably fall back — realtime (chat,
        // typing, calls) then never connects until a page refresh.
        transports: ['polling', 'websocket'],
      })
      socketToken = token
      let refreshing = false
      s.on('connect_error', () => {
        // Access token expired: refresh once and reconnect with the new
        // token instead of silently staying offline (no calls/messages).
        if (refreshing) return
        refreshing = true
        api.refresh().then((ok) => {
          refreshing = false
          if (ok) {
            socketToken = getToken()
            s.auth = { token: socketToken || undefined }
            if (!s.connected) s.connect()
          }
        }).catch(() => { refreshing = false })
      })
      socket = s
      // Post comment rooms don't survive a reconnect — rejoin them all.
      s.on('connect', () => {
        for (const postId of postCommentRooms.keys()) s.emit('post:join', { postId })
        for (const conversationId of conversationRooms.keys()) s.emit('conversation:join', { conversationId })
        for (const liveId of liveRooms.keys()) s.emit('live:join', { liveId })
      })
      for (const p of activeHandlers) if (p.active) attach(s, p)
      for (const [event, payload] of pendingEmits) s.emit(event, payload)
      pendingEmits.length = 0
      return s
    })
  }
  return null
}

export function disconnectSocket() {
  socket?.disconnect()
  socket = null
  socketToken = null
  // If the lazy import is still in flight (logout within the first
  // second), disconnect as soon as it lands instead of leaking a socket.
  if (loading) {
    const p = loading
    loading = null
    p.then((s) => { s.disconnect(); if (socket === s) socket = null }).catch(() => {})
  }
  // activeHandlers survive on purpose: long-lived subscribers re-attach
  // to the next socket (logout -> login, token rotation).
  pendingEmits.length = 0
}

export function getSocket(): Socket | null { return socket }

function emit(event: string, payload: unknown) {
  const s = connectSocket()
  if (s) s.emit(event, payload)
  else pendingEmits.push([event, payload])
}

export function sendMessage(
  payload: { conversationId: number; body?: string; mediaUrl?: string; replyToId?: number; kind?: 'text' | 'sticker' | 'gif'; clientTempId?: string },
  ack?: (res: { message?: unknown; error?: { message: string } }) => void,
) {
  const s = connectSocket()
  if (s) s.emit('message:send', payload, ack)
  else pendingEmits.push(['message:send', payload])
}
/** Join/leave a conversation room (live messages + typing). Refcounted,
 * rejoined automatically on reconnect. */
const conversationRooms = new Map<number, number>()
export function joinConversation(conversationId: number) {
  const n = (conversationRooms.get(conversationId) ?? 0) + 1
  conversationRooms.set(conversationId, n)
  if (n === 1) emit('conversation:join', { conversationId })
}
export function leaveConversation(conversationId: number) {
  const n = (conversationRooms.get(conversationId) ?? 0) - 1
  if (n <= 0) {
    conversationRooms.delete(conversationId)
    emit('conversation:leave', { conversationId })
  } else {
    conversationRooms.set(conversationId, n)
  }
}
export function markRead(conversationId: number) {
  emit('message:read', { conversationId })
}
export function sendTyping(conversationId: number, start: boolean) {
  // Typing is ephemeral: never queue it for later delivery, a stale
  // typing:start arriving minutes later is worse than none.
  const s = getSocket()
  if (s?.connected) s.emit(start ? 'typing:start' : 'typing:stop', { conversationId })
}
/** Join/leave a post's comment room (typing + live comment events).
 * Refcounted: the feed thread and the photo-viewer panel can both be
 * open on the same post; the room is left only when the last closes. */
const postCommentRooms = new Map<number, number>()
export function joinPostComments(postId: number) {
  const n = (postCommentRooms.get(postId) ?? 0) + 1
  postCommentRooms.set(postId, n)
  if (n === 1) emit('post:join', { postId })
}
export function leavePostComments(postId: number) {
  const n = (postCommentRooms.get(postId) ?? 0) - 1
  if (n <= 0) {
    postCommentRooms.delete(postId)
    emit('post:leave', { postId })
  } else {
    postCommentRooms.set(postId, n)
  }
}
export function sendCommentTyping(postId: number, typing: boolean) {
  emit('comment:typing', { postId, typing })
}
export function announceOnline() {
  emit('presence:online', undefined)
}

/** Join/leave a LIVE room. Refcounted + rejoined on reconnect, exactly
 * like conversation rooms — a dropped socket must not silently eject
 * the viewer/host from the room (signaling, chat, gifts all stop). */
const liveRooms = new Map<number, number>()
export function joinLiveRoom(liveId: number) {
  const n = (liveRooms.get(liveId) ?? 0) + 1
  liveRooms.set(liveId, n)
  emit('live:join', { liveId }) // re-assert presence on every join/reconnect
}
export function leaveLiveRoom(liveId: number) {
  const n = (liveRooms.get(liveId) ?? 0) - 1
  if (n <= 0) {
    liveRooms.delete(liveId)
    emit('live:leave', { liveId })
  } else {
    liveRooms.set(liveId, n)
  }
}
export function emitLiveSignal(liveId: number, toUserId: number, data: unknown) {
  // Signaling is ephemeral: never queue a stale offer/candidate.
  const s = getSocket()
  if (s?.connected) s.emit('live:signal', { liveId, toUserId, data })
}
export function emitLiveLike(liveId: number, count = 1) {
  const s = getSocket()
  if (s?.connected) s.emit('live:like', { liveId, count })
}
export function isSocketConnected(): boolean {
  return !!getSocket()?.connected
}

export function onSocket<K extends keyof SocketEventMap>(event: K, handler: SocketEventMap[K]): () => void {
  const p: PendingHandler = {
    event: event as string,
    handler: handler as unknown as (...args: never[]) => void,
    active: true,
  }
  activeHandlers.add(p)
  const s = connectSocket()
  if (s) attach(s, p)
  // else: attached when the lazy socket lands (see connectSocket).
  return () => {
    p.active = false
    activeHandlers.delete(p)
    if (socket) detach(socket, p)
  }
}
