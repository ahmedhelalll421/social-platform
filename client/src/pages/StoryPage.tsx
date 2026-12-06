// Deep link for story notifications: /story/:id opens that story in the
// viewer. Expired/deleted stories get a friendly message instead of a 404.
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api } from '../lib/api'
import type { Story } from '../lib/types'
import StoryViewer from '../components/StoryViewer'
import { Spinner } from '../components/ui'

export default function StoryPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [story, setStory] = useState<Story | null>(null)
  const [gone, setGone] = useState(false)

  useEffect(() => {
    let alive = true
    api.getStory(Number(id))
      .then((s) => { if (alive) setStory(s) })
      .catch(() => { if (alive) setGone(true) })
    return () => { alive = false }
  }, [id])

  if (gone) {
    return (
      <div className="mx-auto max-w-md px-4 py-20 text-center animate-fade-in">
        <p className="text-5xl" aria-hidden="true">⏳</p>
        <h1 className="mt-4 text-xl font-bold tracking-tight">This story has expired</h1>
        <p className="mt-2 text-sm muted">انتهت مدة هذه القصة — stories disappear after 24 hours.</p>
        <Link to="/" className="btn-primary mt-6 inline-flex">Back home · الرئيسية</Link>
      </div>
    )
  }
  if (!story) return <div className="px-4 py-20"><Spinner label="Loading story…" /></div>
  return (
    <StoryViewer
      stories={[story]}
      index={0}
      onClose={() => navigate(-1)}
      onNavigate={() => navigate(-1)}
    />
  )
}
