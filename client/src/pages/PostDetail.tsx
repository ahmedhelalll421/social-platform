import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { api } from '../lib/api'
import type { Post } from '../lib/types'
import PostCard from '../components/PostCard'
import { ErrorState } from '../components/ui'

export default function PostDetail() {
  const { id } = useParams<{ id: string }>()
  const [post, setPost] = useState<Post | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = async () => {
    if (!id) return
    setLoading(true)
    try { setPost(await api.getPost(Number(id))); setError('') }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not load post') }
    finally { setLoading(false) }
  }
  useEffect(() => { load() }, [id])

  return (
    <div className="mx-auto w-full max-w-2xl animate-fade-in px-3 py-4 sm:px-4 sm:py-6">
      {loading ? (
        <div className="card-flat p-5 shadow-card">
          <span className="sr-only">Loading post…</span>
          <div className="flex gap-3">
            <div className="skeleton h-[42px] w-[42px] shrink-0 !rounded-full" />
            <div className="min-w-0 flex-1">
              <div className="skeleton h-3.5 w-44 max-w-full" />
              <div className="skeleton mt-2.5 h-3.5 w-full" />
              <div className="skeleton mt-2 h-3.5 w-3/4" />
              <div className="skeleton mt-3.5 h-56 w-full !rounded-2xl" />
              <div className="skeleton mt-4 h-3.5 w-1/2" />
            </div>
          </div>
        </div>
      )
        : error ? <ErrorState message={error} onRetry={load} />
        : post ? (
          <div className="card-flat shadow-card [&>article]:rounded-card [&>article]:border-b-0">
            <PostCard post={post} />
          </div>
        ) : <ErrorState message="Post not found" />}
    </div>
  )
}
