import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api'
import type { PersonSuggestion } from '../lib/types'
import { PersonSuggestionCard } from '../components/Suggestions'
import { EmptyState, ErrorState, Spinner } from '../components/ui'
import { IconUsers } from '../components/icons'

/** "See all" page for People you may know. */
export default function PeopleSuggestions() {
  const [items, setItems] = useState<PersonSuggestion[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const data = await api.peopleSuggestions(50)
      setItems(data.items || [])
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load suggestions')
    } finally { setLoading(false) }
  }, [])

  useEffect(() => { load() }, [load])

  return (
    <div className="mx-auto w-full max-w-[760px] px-4 py-5 sm:px-6">
      <h1 className="flex items-center gap-2 text-xl font-extrabold tracking-tight text-ink dark:text-zinc-50">
        <IconUsers size={22} /> People you may know
      </h1>
      <p className="mt-1 text-sm muted">
        Suggested from mutual connections, shared groups and your interests.
      </p>
      {loading ? (
        <div className="py-10"><Spinner label="Loading suggestions…" /></div>
      ) : error ? (
        <div className="py-8"><ErrorState message={error} onRetry={load} /></div>
      ) : items.length === 0 ? (
        <div className="py-8">
          <EmptyState title="No suggestions right now"
            body="Follow more people and join groups, and suggestions will appear here."
            action={<Link to="/explore" className="btn-primary">Explore posts</Link>} />
        </div>
      ) : (
        <div className="mt-5 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3">
          {items.map((p) => (
            <PersonSuggestionCard key={p.id} person={p}
              onRemove={(id) => setItems((prev) => prev.filter((x) => x.id !== id))} />
          ))}
        </div>
      )}
    </div>
  )
}
