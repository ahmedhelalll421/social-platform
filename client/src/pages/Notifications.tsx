import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import type { AppNotification } from '../lib/types'
import { useToast } from '../context/ToastContext'
import NotificationItem from '../components/NotificationItem'
import { onSocket } from '../lib/socket'
import { EmptyState, ErrorState, Spinner, normalizePage } from '../components/ui'

export default function Notifications() {
  const [items, setItems] = useState<AppNotification[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const { toast } = useToast()

  const load = async (p: number, append = false) => {
    setLoading(!append)
    try {
      const data = await api.notifications(p)
      const { items: list, hasMore: more } = normalizePage<AppNotification>(data)
      setItems((prev) => append ? [...prev, ...list] : list)
      setHasMore(more)
      setPage(p)
      setError('')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load notifications') }
    finally { setLoading(false) }
  }
  useEffect(() => { load(1) }, [])

  // Live: a notification that arrives while this page is open appears at
  // the top immediately (payload carries the actor summary), no refresh.
  useEffect(() => onSocket('notification:new', (n) => {
    setItems((prev) => (prev.some((x) => x.id === n.id) ? prev : [n, ...prev]))
  }), [])

  const markRead = async (id: number) => {
    setItems((prev) => prev.map((n) => n.id === id ? { ...n, is_read: 1 } : n))
    try { await api.readNotification(id) } catch { /* optimistic */ }
  }
  const markAll = async () => {
    setItems((prev) => prev.map((n) => ({ ...n, is_read: 1 })))
    try { await api.readAllNotifications(); toast('All notifications marked as read', 'success') }
    catch (e) { toast(e instanceof Error ? e.message : 'Could not mark all read', 'error') }
  }

  const unread = items.filter((n) => !n.is_read).length

  return (
    <div className="mx-auto max-w-2xl px-3 py-4 animate-fade-in sm:px-4 sm:py-5">
      <div className="mb-4 flex items-center justify-between">
        <h1 className="page-title flex items-center gap-2.5">Notifications {unread > 0 && <span className="inline-flex items-center rounded-full bg-gradient-to-b from-rose-500 to-rose-600 px-2.5 py-0.5 text-xs font-bold text-white shadow-sm tabular-nums">{unread} new</span>}</h1>
        <button onClick={markAll} disabled={unread === 0} className="btn-secondary shrink-0 !px-4 !py-2">
          Mark all as read
        </button>
      </div>
      {loading ? <Spinner label="Loading notifications…" />
        : error ? <ErrorState message={error} onRetry={() => load(1)} />
        : items.length === 0 ? <EmptyState title="No notifications" body="Likes, follows and comments will show up here." />
        : (
          <div className="card space-y-0.5 p-2">
            {items.map((n) => <NotificationItem key={n.id} n={n} onRead={markRead} />)}
            {hasMore && (
              <button onClick={() => load(page + 1, true)} className="mt-1 w-full rounded-2xl py-2.5 text-sm font-semibold text-brand-600 transition-colors hover:bg-brand-50 active:scale-[0.99] dark:text-brand-400 dark:hover:bg-brand-500/10">
                Load more
              </button>
            )}
          </div>
        )}
    </div>
  )
}
