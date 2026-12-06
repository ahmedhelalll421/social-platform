import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, displayName } from '../lib/api'
import type { Comment, User } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { NameWithBadge, Avatar, EmptyState, timeAgo, normalizePage } from './ui'
import { useMentionAutocomplete } from './MentionAutocomplete'
import { IconHeart, IconHeartFilled } from './icons'
import { onSocket } from '../lib/socket'

interface ReplyTarget { id: number; username?: string; name: string }
interface CommentNode { comment: Comment; children: CommentNode[] }

/** Server returns `liked`; the UI reads `is_liked`. Normalize on the way in. */
function normalizeComment(c: Comment): Comment {
  return { ...c, like_count: c.like_count ?? 0, is_liked: c.is_liked ?? c.liked_by_me ?? c.liked ?? false }
}

/**
 * The API returns comments as a FLAT list (each row carries parent_id);
 * there is no nested `replies` field. Build the tree here — previously the
 * client mapped the flat array and rendered `c.replies ?? []`, so every
 * reply showed up as a top-level comment.
 */
function buildTree(comments: Comment[]): CommentNode[] {
  const nodes = new Map<number, CommentNode>()
  for (const c of comments) nodes.set(c.id, { comment: c, children: [] })
  const roots: CommentNode[] = []
  for (const c of comments) {
    const node = nodes.get(c.id)!
    const parent = c.parent_id != null ? nodes.get(c.parent_id) : undefined
    if (parent && parent !== node) parent.children.push(node)
    else roots.push(node) // top-level, or orphan whose parent is gone
  }
  return roots
}

function countDescendants(node: CommentNode): number {
  return node.children.reduce((n, child) => n + 1 + countDescendants(child), 0)
}

/** Render @mentions as profile links (same username shape the backend parses). */
function renderBody(body: string) {
  const parts = body.split(/(@[a-zA-Z0-9_]{3,30})/g)
  return parts.map((part, i) =>
    /^@[a-zA-Z0-9_]{3,30}$/.test(part) ? (
      <Link
        key={i}
        to={`/profile/${part.slice(1)}`}
        className="font-semibold text-brand-600 hover:underline dark:text-brand-400"
      >
        {part}
      </Link>
    ) : (
      <span key={i}>{part}</span>
    ),
  )
}

export default function CommentThread({ postId, onCountChange, layout = 'inline', autoFocus = false, sheetHeader }: {
  postId: number
  onCountChange?: (n: number) => void
  /** Sheet mode only: rendered at the top of the scrollable area (post
   * author/caption/reactions) so it scrolls away like Facebook mobile. */
  sheetHeader?: React.ReactNode
  /** 'sheet': Facebook photo-viewer panel — comments scroll, composer pinned
   * at the bottom (above the mobile keyboard). 'inline': composer on top. */
  layout?: 'inline' | 'sheet'
  autoFocus?: boolean
}) {
  const sheet = layout === 'sheet'
  const [comments, setComments] = useState<Comment[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [body, setBody] = useState('')
  const [replyTo, setReplyTo] = useState<ReplyTarget | null>(null)
  const [sending, setSending] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const { user } = useAuth()
  const { toast } = useToast()

  const load = async () => {
    setLoading(true)
    try {
      // Fetch every page (50/page) so replies are never orphaned by
      // pagination — the tree needs the parents present.
      const all: Comment[] = []
      let page = 1
      let totalCount = 0
      for (;;) {
        const data = await api.comments(postId, page, 50)
        const { items } = normalizePage<Comment>(data)
        all.push(...items.map(normalizeComment))
        totalCount = data.total ?? all.length
        if (!data.hasMore || items.length === 0 || page >= 20) break
        page += 1
      }
      setComments(all)
      setTotal(totalCount)
      onCountChange?.(totalCount)
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not load comments', 'error') }
    finally { setLoading(false) }
  }
  useEffect(() => { load() }, [postId])

  const tree = useMemo(() => buildTree(comments), [comments])

  // @mention autocomplete: people already in this thread come first
  // (reply target at the very top), then following / live search.
  const mentionContext = useMemo(() => {
    const seen = new Map<number, User>()
    const replyAuthor = replyTo
      ? comments.find((c) => c.id === replyTo.id)?.author
      : undefined
    if (replyAuthor) seen.set(replyAuthor.id, replyAuthor)
    for (const c of comments) {
      if (c.author && !seen.has(c.author.id)) seen.set(c.author.id, c.author)
    }
    return [...seen.values()]
  }, [comments, replyTo])
  const mention = useMentionAutocomplete({
    value: body,
    setValue: setBody,
    inputRef,
    contextUsers: mentionContext,
    // In the sheet the composer sits at the panel bottom; widen the dropdown
    // to the panel and shift it left so it is never clipped by the sheet edge.
    dropdownClassName: sheet ? '!left-[-42px] !w-[calc(100vw-2rem)] !min-w-0 sm:!w-[380px]' : undefined,
  })

  // "Write a comment" from the photo viewer: focus the composer once the
  // sheet has slid in.
  useEffect(() => {
    if (!autoFocus) return
    const t = window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 380)
    return () => window.clearTimeout(t)
  }, [autoFocus])

  const startReply = (c: Comment) => {
    mention.close()
    const username = c.author?.username
    setReplyTo({ id: c.id, username, name: displayName(c.author) })
    // Prefill @mention of the person being replied to (editable). Replace a
    // previous bare mention; never clobber text the user already typed.
    if (username) {
      setBody((b) => (!b.trim() || /^@[a-zA-Z0-9_]{3,30}\s*$/.test(b) ? `@${username} ` : b))
    }
    // Inline: composer sits at the top — bring it into view. Sheet: the
    // composer is pinned at the panel bottom, already visible; just focus.
    requestAnimationFrame(() => {
      if (!sheet) inputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      inputRef.current?.focus({ preventScroll: true })
    })
  }

  const cancelReply = () => {
    setReplyTo(null)
    setBody((b) => (/^@[a-zA-Z0-9_]{3,30}\s*$/.test(b) ? '' : b))
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!body.trim()) return
    setSending(true)
    try {
      const c = normalizeComment(await api.addComment(postId, body.trim(), replyTo?.id))
      // Flat list is the source of truth; buildTree nests it under its parent.
      setComments((cs) => [...cs, c])
      setTotal((t) => t + 1)
      onCountChange?.(total + 1)
      setBody(''); setReplyTo(null); mention.close()
      if (sheet) {
        // Bring the just-posted comment/reply into view inside the sheet.
        window.setTimeout(() => {
          scrollRef.current
            ?.querySelector(`[data-comment-id="${c.id}"]`)
            ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        }, 60)
      }
    } catch (err) { toast(err instanceof Error ? err.message : 'Could not post comment', 'error') }
    finally { setSending(false) }
  }

  const like = async (c: Comment) => {
    // Optimistic toggle with pop animation; server response reconciles.
    const wasLiked = !!c.is_liked
    setComments((cs) => cs.map((x) => x.id === c.id
      ? { ...x, is_liked: !wasLiked, like_count: Math.max(0, (x.like_count || 0) + (wasLiked ? -1 : 1)) }
      : x))
    try {
      const res = await api.likeComment(c.id)
      setComments((cs) => cs.map((x) => x.id === c.id ? { ...x, like_count: res.like_count, is_liked: res.liked } : x))
    } catch (err) {
      setComments((cs) => cs.map((x) => x.id === c.id ? { ...x, is_liked: wasLiked, like_count: c.like_count || 0 } : x))
      toast(err instanceof Error ? err.message : 'Could not like comment', 'error')
    }
  }

  // Live like counts from other viewers.
  useEffect(() => onSocket('comment:like', (p) => {
    if (p.postId !== postId || p.userId === user?.id) return
    setComments((cs) => cs.map((x) => x.id === p.commentId ? { ...x, like_count: p.like_count } : x))
  }), [postId, user?.id])

  const remove = async (c: Comment) => {
    try {
      await api.deleteComment(c.id)
      // Server cascades to replies — drop the whole subtree locally too.
      const doomed = new Set<number>([c.id])
      let grew = true
      while (grew) {
        grew = false
        for (const x of comments) {
          if (x.parent_id != null && doomed.has(x.parent_id) && !doomed.has(x.id)) {
            doomed.add(x.id); grew = true
          }
        }
      }
      setComments((cs) => cs.filter((x) => !doomed.has(x.id)))
      setTotal((t) => Math.max(0, t - doomed.size))
      onCountChange?.(Math.max(0, total - doomed.size))
      if (replyTo && doomed.has(replyTo.id)) cancelReply()
    } catch (err) { toast(err instanceof Error ? err.message : 'Could not delete comment', 'error') }
  }

  const renderNode = (node: CommentNode, depth: number): React.ReactNode => {
    const c = node.comment
    const replies = countDescendants(node)
    const isTarget = replyTo?.id === c.id
    return (
      <li key={c.id} data-comment-id={c.id}>
        <div className="flex items-start gap-2.5">
          <Avatar user={c.author} size={depth === 0 ? 32 : 28} link />
          <div className={`min-w-0 flex-1 rounded-2xl rounded-tl-md bg-surface-2/70 px-3.5 py-2.5 ring-1 ring-inset dark:bg-zinc-800/70 ${isTarget ? 'ring-brand-500/60 dark:ring-brand-400/50' : 'ring-zinc-900/[0.03] dark:ring-white/[0.04]'}`}>
            <Link to={`/profile/${c.author?.username}`} className="text-sm font-semibold tracking-tight text-ink hover:underline dark:text-zinc-50"><NameWithBadge user={c.author} /></Link>
            <p className="mt-0.5 text-sm leading-relaxed break-words text-ink/90 dark:text-zinc-200">{renderBody(c.body)}</p>
          </div>
        </div>
        <div className={`${depth === 0 ? 'ml-[42px]' : 'ml-[38px]'} mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-medium muted`}>
          <span className="tabular-nums text-ink-3 dark:text-zinc-500">{timeAgo(c.created_at)}</span>
          <button onClick={() => like(c)} aria-label={c.is_liked ? 'Unlike · إلغاء الإعجاب' : 'Like · إعجاب'}
            className={`press inline-flex items-center gap-1 py-0.5 tabular-nums transition-colors ${c.is_liked ? 'font-bold text-rose-600 dark:text-rose-400' : 'hover:text-rose-600 dark:hover:text-rose-400'}`}>
            <span key={String(!!c.is_liked)} className="inline-flex animate-reaction-pop">
              {c.is_liked ? <IconHeartFilled size={14} /> : <IconHeart size={14} />}
            </span>
            Like{c.like_count ? ` · ${c.like_count}` : ''}
          </button>
          <button onClick={() => startReply(c)} className="press py-0.5 transition-colors hover:text-brand-600 dark:hover:text-brand-400">Reply</button>
          {user?.id === c.user_id && <button onClick={() => remove(c)} className="press py-0.5 transition-colors hover:text-rose-600 dark:hover:text-rose-400">Delete</button>}
          {replies > 0 && <span className="tabular-nums text-ink-3 dark:text-zinc-500">{replies} {replies === 1 ? 'reply' : 'replies'}</span>}
        </div>
        {node.children.length > 0 && (
          // Indent each level under its parent with a guide line; past depth 2
          // flatten at a max indent (Facebook/Instagram style) so deep threads
          // still read as replies without squeezing the bubble off-screen.
          <ul className={`mt-3 space-y-3.5 ${depth < 2
            ? 'ml-4 border-l-2 border-line/70 pl-3.5 dark:border-zinc-800/80 sm:ml-6 sm:pl-4'
            : depth === 2
              ? 'ml-2 border-l-2 border-line/70 pl-3 dark:border-zinc-800/80'
              : ''}`}>
            {node.children.map((child) => renderNode(child, depth + 1))}
          </ul>
        )}
      </li>
    )
  }

  const composer = (
      <form onSubmit={submit} className="flex items-start gap-2.5">
        <Avatar user={user} size={32} />
        <div className="flex-1">
          {replyTo && (
            <p className="mb-1.5 flex flex-wrap items-center gap-1.5 text-xs font-medium muted">
              Replying to{' '}
              {replyTo.username
                ? <Link to={`/profile/${replyTo.username}`} className="font-semibold text-brand-600 hover:underline dark:text-brand-400">@{replyTo.username}</Link>
                : <span className="font-semibold">{replyTo.name}</span>}
              <button type="button" className="link text-xs" onClick={cancelReply}>cancel</button>
            </p>
          )}
          <div className="relative">
            <input ref={inputRef} value={body} onChange={mention.onChange}
              onKeyDown={mention.onKeyDown} onBlur={mention.onBlur}
              placeholder={replyTo?.username ? `Reply to @${replyTo.username}…` : 'Write a comment…'}
              className="w-full rounded-full border border-transparent bg-surface-2/80 px-4 py-2.5 text-sm text-ink outline-none transition-all duration-150 placeholder:text-zinc-400 hover:bg-surface-2 focus:border-brand-500 focus:bg-surface focus:ring-4 focus:ring-brand-500/15 dark:bg-zinc-800/70 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:hover:bg-zinc-800 dark:focus:bg-zinc-900" />
            {mention.dropdown}
          </div>
        </div>
        <button disabled={sending || !body.trim()} className="btn-primary shrink-0 px-5 py-2.5">
          {sending ? '…' : replyTo ? 'Reply' : 'Post'}
        </button>
      </form>
  )

  const list = loading ? (
    <div className="animate-fade-in space-y-4">
      <span className="sr-only">Loading comments…</span>
      {[0, 1].map((i) => (
        <div key={i} className="flex items-start gap-2.5">
          <div className="skeleton h-8 w-8 shrink-0 !rounded-full" />
          <div className="min-w-0 flex-1">
            <div className="skeleton h-3.5 w-32 max-w-full" />
            <div className="skeleton mt-2 h-3.5 w-3/4" />
          </div>
        </div>
      ))}
    </div>
  ) : tree.length === 0 ? (
        <div><EmptyState title="No comments yet" body="Be the first to share your thoughts." /></div>
      ) : (
        <ul className="animate-fade-in space-y-4">
          {tree.map((node) => renderNode(node, 0))}
        </ul>
      )

  if (sheet) return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {sheetHeader}
        <div className="px-4 py-3">{list}</div>
      </div>
      <div className="shrink-0 border-t border-line/80 bg-surface px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 dark:border-zinc-800 dark:bg-zinc-900">
        {composer}
      </div>
    </div>
  )

  return (
    <div>
      {composer}
      <div className="mt-5">{list}</div>
    </div>
  )
}
