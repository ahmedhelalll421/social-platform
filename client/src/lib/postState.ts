import type { Post } from './types'

/**
 * Shared viewer state for posts (liked / saved / following / counts).
 *
 * Bug this fixes: like a reel inside the full-screen viewer, close it,
 * reopen the same reel from the feed/profile/sound list — the heart was
 * white again (count correct via socket). The viewer queue is built from
 * snapshot post objects held by the parent list; toggling like inside the
 * viewer only updated ReelCard-local state, so reopening re-initialized
 * from the stale snapshot (is_liked=false).
 *
 * Every toggle writes here, every fresh server payload refreshes here
 * (server stays authoritative on fetch), and ReelCard/PostCard read +
 * subscribe here, so all surfaces agree within the session.
 */
export interface PostViewerState {
  is_liked?: boolean
  is_saved?: boolean
  is_following?: boolean
  my_reaction?: string | null
  like_count?: number
  reaction_count?: number
  reactions?: Record<string, number>
  save_count?: number
  share_count?: number
  comment_count?: number
}

const store = new Map<number, PostViewerState>()
const listeners = new Set<(id: number, state: PostViewerState) => void>()

export function getPostState(id: number): PostViewerState | undefined {
  return store.get(id)
}

export function setPostState(id: number, patch: PostViewerState) {
  if (!id) return
  const next = { ...store.get(id), ...patch }
  store.set(id, next)
  listeners.forEach((fn) => fn(id, next))
}

export function subscribePostState(fn: (id: number, state: PostViewerState) => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function clearPostState() {
  store.clear()
}

/**
 * Record viewer state from a server payload. Only fields actually present
 * in the payload are recorded — an endpoint that omits is_liked must not
 * overwrite a known true with a defaulted false.
 */
export function rememberPostState(p: Post) {
  if (!p?.id) return
  const raw = p as unknown as Record<string, unknown>
  const patch: PostViewerState = {}
  if ('is_liked' in raw || 'liked' in raw) patch.is_liked = !!(p.is_liked ?? p.liked)
  if ('is_saved' in raw || 'saved' in raw) patch.is_saved = !!(p.is_saved ?? p.saved)
  if ('is_following' in raw) patch.is_following = !!p.is_following
  if ('my_reaction' in raw) patch.my_reaction = p.my_reaction ?? null
  if (typeof p.like_count === 'number') patch.like_count = p.like_count
  if (p.reactions && typeof p.reactions === 'object') {
    patch.reactions = p.reactions
    patch.reaction_count = typeof p.reaction_count === 'number'
      ? p.reaction_count
      : Object.values(p.reactions).reduce((n, c) => n + c, 0)
  } else if (typeof p.reaction_count === 'number') {
    patch.reaction_count = p.reaction_count
  }
  if (typeof p.save_count === 'number') patch.save_count = p.save_count
  if (typeof p.share_count === 'number') patch.share_count = p.share_count
  if (typeof p.comment_count === 'number') patch.comment_count = p.comment_count
  if (Object.keys(patch).length) setPostState(p.id, patch)
}
