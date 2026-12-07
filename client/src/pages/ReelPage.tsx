import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api } from '../lib/api'
import type { Post } from '../lib/types'
import { ErrorState, Spinner } from '../components/ui'
import { ReelQueueView, hasVideo } from '../components/ReelViewer'

/** Deep link /reel/:id — opens the video in the full-screen reel player
 * and keeps swiping into the For You queue. Close goes back. */
export default function ReelPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [post, setPost] = useState<Post | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    setPost(null)
    setError('')
    api.getPost(Number(id))
      .then((p) => {
        if (!alive) return
        if (!hasVideo(p)) { navigate(`/post/${p.id}`, { replace: true }); return }
        setPost(p)
      })
      .catch((e) => { if (alive) setError(e instanceof Error ? e.message : 'Could not load reel') })
    return () => { alive = false }
  }, [id, navigate])

  if (error) return <div className="mx-auto max-w-md px-4 py-10"><ErrorState message={error} /></div>
  if (!post) return <div className="flex h-[70dvh] items-center justify-center"><Spinner label="Loading reel…" /></div>

  return (
    <div className="fixed inset-0 z-40 bg-black">
      <div className="mx-auto h-full w-full max-w-md">
        <ReelQueueView initialPosts={[post]} appendForYou
          onClose={() => (window.history.length > 1 ? navigate(-1) : navigate('/reels'))} />
      </div>
    </div>
  )
}
