import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import type { GifItem } from '../lib/types'
import { Spinner } from './ui'

/**
 * Messenger-style GIF picker: trending grid by default, live debounced
 * search, tap a GIF to send it. Data comes from the server GIPHY proxy
 * (/api/gifs/*) so the API key never reaches the client.
 */
export default function GifPicker({ onPick }: { onPick: (gif: GifItem) => void }) {
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<GifItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [searched, setSearched] = useState(false)
  const seqRef = useRef(0)

  useEffect(() => {
    const q = query.trim()
    const seq = ++seqRef.current
    setLoading(true)
    const timer = window.setTimeout(() => {
      const load = q ? api.gifSearch(q) : api.gifTrending()
      load
        .then((page) => {
          if (seqRef.current !== seq) return
          setItems(page.items)
          setError(null)
          setSearched(!!q)
        })
        .catch((e) => {
          if (seqRef.current !== seq) return
          setItems([])
          setError(e instanceof Error ? e.message : 'GIF search failed · بحث الـ GIF فشل')
        })
        .finally(() => {
          if (seqRef.current === seq) setLoading(false)
        })
    }, q ? 350 : 0)
    return () => window.clearTimeout(timer)
  }, [query])

  return (
    <div className="space-y-2.5">
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search GIFs… · دوّر على GIF"
        aria-label="Search GIFs · بحث GIF"
        className="w-full rounded-full border border-transparent bg-surface-2 px-4 py-2.5 text-sm outline-none focus:border-brand-500 focus:ring-4 focus:ring-brand-500/15 dark:bg-zinc-800"
      />
      {!searched && !error && (
        <p className="px-1 text-xs font-medium muted">Trending · الرائج دلوقتي</p>
      )}
      <div className="max-h-64 overflow-y-auto pr-0.5">
        {loading && items.length === 0 ? (
          <div className="py-8"><Spinner /></div>
        ) : error ? (
          <p className="py-6 text-center text-sm text-rose-600 dark:text-rose-400">{error}</p>
        ) : items.length === 0 ? (
          <p className="py-6 text-center text-sm muted">
            No GIFs found · مفيش نتائج — جرّب كلمة تانية
          </p>
        ) : (
          <div className="columns-2 gap-2 sm:columns-3">
            {items.map((gif) => (
              <button
                key={gif.id}
                type="button"
                title={gif.title || 'GIF'}
                aria-label={gif.title || 'Send GIF'}
                onClick={() => onPick(gif)}
                className="mb-2 block w-full overflow-hidden rounded-xl ring-1 ring-black/5 transition-transform hover:scale-[1.02] active:scale-95 dark:ring-white/10"
              >
                <img
                  src={gif.preview_url}
                  alt={gif.title || 'GIF'}
                  width={gif.preview_width ?? undefined}
                  height={gif.preview_height ?? undefined}
                  loading="lazy"
                  className="w-full object-cover"
                />
              </button>
            ))}
          </div>
        )}
        {loading && items.length > 0 && (
          <p className="py-1 text-center text-xs muted">Searching… · بدوّر…</p>
        )}
      </div>
      <p className="text-end text-[10px] font-semibold uppercase tracking-wide faint">
        Powered by GIPHY
      </p>
    </div>
  )
}
