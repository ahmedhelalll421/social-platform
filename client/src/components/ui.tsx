import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { avatarUrl, displayName } from '../lib/api'
import type { Page, User } from '../lib/types'
import { IconShield, IconUsers, IconVerified, IconX } from './icons'

export function VerifiedBadge({ size = 16 }: { size?: number }) {
  return (
    <span title="Verified · حساب موثّق" aria-label="Verified" role="img" className="inline-flex shrink-0">
      <IconVerified size={size} className="shrink-0 text-sky-500" />
    </span>
  )
}

/** Display name + blue check when verified — use wherever a name renders. */
export function NameWithBadge({ user, badgeSize = 15 }: {
  user?: { display_name?: string | null; username?: string; is_verified?: boolean | number } | null
  badgeSize?: number
}) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <span className="truncate">{displayName(user as User | null)}</span>
      {user?.is_verified ? <VerifiedBadge size={badgeSize} /> : null}
    </span>
  )
}

export function Avatar({ user, size = 40, className = '', link = false, onClick }: {
  user?: User | null; size?: number; className?: string
  /** Render as a link to the user's profile (same target as clicking their name). */
  link?: boolean
  /** Extra handler run after navigation is triggered (e.g. close a modal). */
  onClick?: () => void
}) {
  const src = avatarUrl(user)
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const initials = (displayName(user).slice(0, 2) || '??').toUpperCase()
  // Platform identity (system notifications): shield on brand gradient.
  // Deleted/missing user: muted people icon — never "UN" initials.
  const inner = user?.is_system ? (
    <div role="img" aria-label={displayName(user)} title={displayName(user)}
      className={`rounded-full bg-gradient-to-br from-brand-500 via-brand-600 to-accent-500 text-white flex items-center justify-center shrink-0 shadow-brand ring-1 ring-black/[0.06] dark:ring-white/10 ${className}`}
      style={{ width: size, height: size }}>
      <IconShield size={Math.round(size * 0.52)} />
    </div>
  ) : !user || user.is_deleted || (!user.username && !user.display_name) ? (
    <div role="img" aria-label={displayName(user)} title={displayName(user)}
      className={`rounded-full bg-zinc-300 text-zinc-500 flex items-center justify-center shrink-0 ring-1 ring-black/[0.06] dark:bg-zinc-700 dark:text-zinc-400 dark:ring-white/10 ${className}`}
      style={{ width: size, height: size }}>
      <IconUsers size={Math.round(size * 0.52)} />
    </div>
  ) : src && failedSrc !== src ? (
    <img src={src} alt={displayName(user)} width={size} height={size} loading="lazy" decoding="async" onError={() => setFailedSrc(src)}
      className={`rounded-full object-cover shrink-0 bg-surface-2 ring-1 ring-black/[0.06] dark:bg-zinc-800 dark:ring-white/10 ${className}`} style={{ width: size, height: size }} />
  ) : (
    <div className={`rounded-full bg-gradient-to-br from-brand-500 via-brand-600 to-accent-500 text-white flex items-center justify-center font-bold shrink-0 shadow-[inset_0_1px_0_rgb(255_255_255/0.25)] ring-1 ring-black/[0.06] dark:ring-white/10 ${className}`}
      style={{ width: size, height: size, fontSize: size * 0.36 }}>{initials}</div>
  )
  if (!link || !user?.username || user.is_system || user.is_deleted) return inner
  return (
    <Link to={`/profile/${user.username}`} aria-label={`View ${displayName(user)}'s profile`} title={displayName(user)}
      onClick={(e) => { e.stopPropagation(); onClick?.() }}
      className="shrink-0 cursor-pointer rounded-full transition-transform duration-150 hover:scale-[1.04] active:scale-95">
      {inner}
    </Link>
  )
}

export function Spinner({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-3 py-10 text-ink-2 dark:text-zinc-400" role="status">
      <span className="relative inline-block h-5 w-5">
        <span className="absolute inset-0 rounded-full border-2 border-brand-500/25" />
        <span className="absolute inset-0 animate-spin rounded-full border-2 border-transparent border-t-brand-500" />
      </span>
      <span className="text-sm font-medium">{label}</span>
    </div>
  )
}

export function EmptyState({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="card px-6 py-14 text-center animate-fade-in">
      <span className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-50 to-accent-500/10 text-brand-500 ring-1 ring-inset ring-brand-100 dark:from-brand-500/15 dark:to-accent-500/10 dark:ring-brand-500/20">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
          <path d="M12 2.5 14.2 9.2l6.7 1.3-6.7 1.3L12 18.5l-2.2-6.7-6.7-1.3 6.7-1.3z" />
          <path d="M18.5 15.5l.8 2.3 2.3.8-2.3.8-.8 2.3-.8-2.3-2.3-.8 2.3-.8z" opacity=".7" />
        </svg>
      </span>
      <p className="text-base font-bold tracking-tight">{title}</p>
      {body && <p className="mt-1.5 text-sm muted mx-auto max-w-sm leading-relaxed">{body}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  )
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="rounded-card border border-rose-200/80 bg-rose-50/80 dark:bg-rose-950/30 dark:border-rose-900/70 px-6 py-10 text-center animate-fade-in">
      <p className="text-sm font-medium text-rose-700 dark:text-rose-300">{message}</p>
      {onRetry && (
        <button onClick={onRetry} className="btn-danger mt-4">Try again</button>
      )}
    </div>
  )
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-zinc-950/55 backdrop-blur-sm p-0 sm:p-4 animate-fade-in" onClick={onClose}>
      <div className={`w-full ${wide ? 'sm:max-w-2xl' : 'sm:max-w-md'} max-h-[92dvh] overflow-y-auto rounded-t-[1.75rem] sm:rounded-[1.75rem] bg-surface ring-1 ring-black/5 dark:bg-zinc-900 dark:ring-white/10 shadow-pop animate-slide-up`}
        onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-line/80 bg-surface/90 px-5 py-4 backdrop-blur-md dark:border-zinc-800 dark:bg-zinc-900/90">
          <h2 className="text-base font-bold tracking-tight">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="icon-btn !p-1.5 bg-zinc-900/[0.04] hover:bg-zinc-900/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/10"><IconX size={20} /></button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  )
}

export function UserChip({ user }: { user?: User | null }) {
  if (!user) return null
  return (
    <Link to={`/profile/${user.username}`} className="group flex items-center gap-2.5 min-w-0">
      <Avatar user={user} size={40} />
      <span className="min-w-0">
        <span className="flex items-center gap-1 text-sm font-semibold truncate group-hover:underline group-hover:underline-offset-2">
          {displayName(user)}
          {user.is_verified ? <VerifiedBadge size={15} /> : null}
        </span>
        <span className="block text-xs faint truncate">@{user.username}</span>
      </span>
    </Link>
  )
}


/** Messenger green dot, overlaid on an avatar's bottom-right. Parent must be relative. */
export function PresenceDot({ online, size = 12 }: { online?: boolean; size?: number }) {
  if (!online) return null
  return (
    <span aria-label="Active now" title="Active now · نشط الآن"
      className="absolute bottom-0 right-0 block rounded-full bg-emerald-500 ring-2 ring-surface dark:ring-zinc-900 animate-seen-in"
      style={{ width: size, height: size }} />
  )
}

/** "Active now" / "Active 5m ago" label (Arabic + English), '' when unknown/hidden. */
export function activeLabel(user?: { online?: boolean; last_seen_at?: string | null } | null): string {
  if (!user) return ''
  if (user.online) return 'Active now · نشط الآن'
  if (!user.last_seen_at) return ''
  const s = Math.floor((Date.now() - new Date(user.last_seen_at).getTime()) / 1000)
  if (s < 60) return 'Active just now · نشط من لحظات'
  if (s < 3600) return `Active ${Math.floor(s / 60)}m ago · نشط من ${Math.floor(s / 60)} د`
  if (s < 86400) return `Active ${Math.floor(s / 3600)}h ago · نشط من ${Math.floor(s / 3600)} س`
  return `Active ${Math.floor(s / 86400)}d ago · نشط من ${Math.floor(s / 86400)} يوم`
}

export function timeAgo(iso?: string | null): string {
  if (!iso) return ''
  const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  if (s < 604800) return `${Math.floor(s / 86400)}d`
  return new Date(iso).toLocaleDateString()
}

export function fmtCount(n?: number): string {
  if (n === undefined || n === null) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`
  return String(n)
}

export function normalizePage<T>(data: Page<T> | T[] | Record<string, unknown> | undefined | null): { items: T[]; hasMore: boolean } {
  if (!data) return { items: [], hasMore: false }
  if (Array.isArray(data)) return { items: data, hasMore: false }
  if ('items' in data && Array.isArray((data as Page<T>).items)) {
    const p = data as Page<T>
    return { items: p.items, hasMore: p.page * p.limit < p.total }
  }
  return { items: [], hasMore: false }
}
