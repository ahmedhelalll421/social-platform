import { useEffect, useRef, useState } from 'react'
import { api, displayName, mediaUrl } from '../lib/api'
import type { Conversation, Post, User } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { NameWithBadge, Avatar, Modal } from './ui'
import { IconChat, IconCheck, IconComment, IconLink, IconRepeat, IconSearch, IconShare } from './icons'

type View = 'main' | 'send' | 'quote'

function postUrl(post: Post) {
  return `${window.location.origin}/post/${post.id}`
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      document.body.removeChild(ta)
      return true
    } catch {
      return false
    }
  }
}

export default function ShareSheet({
  post, onClose, onChanged, onReposted,
}: {
  post: Post
  onClose: () => void
  /** Called when this post's own state changes (repost / unrepost). */
  onChanged?: (p: Post) => void
  /** Called with the new repost post after a quote repost (feed prepends it). */
  onReposted?: (p: Post) => void
}) {
  const [view, setView] = useState<View>('main')
  const [busy, setBusy] = useState(false)
  const [quote, setQuote] = useState('')
  const [query, setQuery] = useState('')
  const [users, setUsers] = useState<User[]>([])
  const [convs, setConvs] = useState<Conversation[]>([])
  const [sendingTo, setSendingTo] = useState<string | null>(null)
  const { toast } = useToast()
  const { user: me } = useAuth()
  const searchTimer = useRef<number | null>(null)

  useEffect(() => {
    if (view !== 'send') return
    api.conversations(1).then((d) => setConvs(d.items ?? [])).catch(() => {})
  }, [view])

  useEffect(() => {
    if (view !== 'send') return
    if (searchTimer.current) window.clearTimeout(searchTimer.current)
    if (!query.trim()) { setUsers([]); return }
    searchTimer.current = window.setTimeout(async () => {
      try {
        const d = await api.searchUsers(query.trim())
        setUsers(d.items ?? [])
      } catch { setUsers([]) }
    }, 350)
    return () => { if (searchTimer.current) window.clearTimeout(searchTimer.current) }
  }, [query, view])

  const doRepost = async () => {
    setBusy(true)
    try {
      if (post.my_repost) {
        const res = await api.unrepostPost(post.id) as { share_count?: number }
        onChanged?.({ ...post, my_repost: false, share_count: res.share_count ?? Math.max(0, (post.share_count || 1) - 1) })
        toast('Repost removed', 'success')
        onClose()
      } else {
        await api.repostPost(post.id)
        onChanged?.({ ...post, my_repost: true, share_count: (post.share_count || 0) + 1 })
        toast('Reposted', 'success')
        onClose()
      }
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not repost', 'error') }
    finally { setBusy(false) }
  }

  const doQuote = async () => {
    setBusy(true)
    try {
      const repost = await api.repostPost(post.id, quote.trim())
      onReposted?.(repost)
      onChanged?.({ ...post, my_repost: true, share_count: (post.share_count || 0) + 1 })
      toast('Quote repost published', 'success')
      onClose()
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not post quote', 'error') }
    finally { setBusy(false) }
  }

  const sendToConversation = async (convId: number, label: string) => {
    setSendingTo(label)
    try {
      const fd = new FormData()
      fd.append('body', `Check out this post: ${postUrl(post)}`)
      await api.sendMessage(convId, fd)
      toast(`Post sent to ${label}`, 'success')
      onClose()
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not send', 'error') }
    finally { setSendingTo(null) }
  }

  const sendToUser = async (u: User) => {
    setSendingTo(displayName(u))
    try {
      const conv = await api.createConversation({ userId: u.id })
      const fd = new FormData()
      fd.append('body', `Check out this post: ${postUrl(post)}`)
      await api.sendMessage(conv.id, fd)
      toast(`Post sent to ${displayName(u)}`, 'success')
      onClose()
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not send', 'error') }
    finally { setSendingTo(null) }
  }

  const doCopyLink = async () => {
    const ok = await copyText(postUrl(post))
    toast(ok ? 'Link copied to clipboard' : 'Could not copy link', ok ? 'success' : 'error')
    if (ok) onClose()
  }

  const doSystemShare = async () => {
    const url = postUrl(post)
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Social', text: post.caption || 'Check out this post', url })
        onClose()
        return
      } catch (e) {
        // User dismissed the sheet — not an error.
        if (e instanceof Error && e.name === 'AbortError') { onClose(); return }
      }
    }
    await doCopyLink()
  }

  const rowCls = 'group flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left transition-all duration-150 hover:bg-zinc-900/[0.04] active:scale-[0.99] disabled:pointer-events-none disabled:opacity-50 dark:hover:bg-white/[0.06]'

  return (
    <Modal title={view === 'send' ? 'Send in a message' : view === 'quote' ? 'Quote post' : 'Share post'} onClose={onClose}>
      {view === 'main' && (
        <div className="-mx-1 flex flex-col gap-0.5">
          <button disabled={busy} onClick={doRepost} className={rowCls}>
            <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ring-1 ring-inset transition-transform duration-150 group-hover:scale-105 ${post.my_repost ? 'bg-brand-50 text-brand-600 ring-brand-100 dark:bg-brand-500/15 dark:text-brand-300 dark:ring-brand-500/25' : 'bg-surface-2/80 text-emerald-600 ring-zinc-900/[0.04] dark:bg-white/[0.07] dark:text-emerald-400 dark:ring-white/[0.06]'}`}>
              <IconRepeat size={20} />
            </span>
            <span className="min-w-0">
              <span className="block text-[15px] font-semibold tracking-tight text-ink dark:text-zinc-50">{post.my_repost ? 'Remove repost' : 'Repost'}</span>
              <span className="mt-0.5 block truncate text-[13px] leading-snug muted">{post.my_repost ? 'Take this repost off your timeline' : 'Share this post with your followers'}</span>
            </span>
            {post.my_repost && <IconCheck size={18} className="ml-auto shrink-0 text-brand-600 dark:text-brand-400" />}
          </button>

          <button disabled={busy} onClick={() => setView('quote')} className={rowCls}>
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-surface-2/80 text-brand-600 ring-1 ring-inset ring-zinc-900/[0.04] transition-transform duration-150 group-hover:scale-105 dark:bg-white/[0.07] dark:text-brand-400 dark:ring-white/[0.06]">
              <IconComment size={20} />
            </span>
            <span className="min-w-0">
              <span className="block text-[15px] font-semibold tracking-tight text-ink dark:text-zinc-50">Quote post</span>
              <span className="mt-0.5 block truncate text-[13px] leading-snug muted">Repost with your own comment</span>
            </span>
          </button>

          <button disabled={busy} onClick={() => setView('send')} className={rowCls}>
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-surface-2/80 text-sky-600 ring-1 ring-inset ring-zinc-900/[0.04] transition-transform duration-150 group-hover:scale-105 dark:bg-white/[0.07] dark:text-sky-400 dark:ring-white/[0.06]">
              <IconChat size={20} />
            </span>
            <span className="min-w-0">
              <span className="block text-[15px] font-semibold tracking-tight text-ink dark:text-zinc-50">Send in a message</span>
              <span className="mt-0.5 block truncate text-[13px] leading-snug muted">Share privately with someone</span>
            </span>
          </button>

          <button disabled={busy} onClick={doCopyLink} className={rowCls}>
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-surface-2/80 text-amber-600 ring-1 ring-inset ring-zinc-900/[0.04] transition-transform duration-150 group-hover:scale-105 dark:bg-white/[0.07] dark:text-amber-400 dark:ring-white/[0.06]">
              <IconLink size={20} />
            </span>
            <span className="min-w-0">
              <span className="block text-[15px] font-semibold tracking-tight text-ink dark:text-zinc-50">Copy link</span>
              <span className="mt-0.5 block truncate text-[13px] leading-snug muted">{postUrl(post)}</span>
            </span>
          </button>

          <button disabled={busy} onClick={doSystemShare} className={rowCls}>
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-surface-2/80 text-accent-600 ring-1 ring-inset ring-zinc-900/[0.04] transition-transform duration-150 group-hover:scale-105 dark:bg-white/[0.07] dark:text-accent-400 dark:ring-white/[0.06]">
              <IconShare size={20} />
            </span>
            <span className="min-w-0">
              <span className="block text-[15px] font-semibold tracking-tight text-ink dark:text-zinc-50">Share via…</span>
              <span className="mt-0.5 block truncate text-[13px] leading-snug muted">System share sheet or copy link</span>
            </span>
          </button>
        </div>
      )}

      {view === 'quote' && (
        <div>
          <textarea value={quote} onChange={(e) => setQuote(e.target.value)} rows={3} maxLength={5050}
            placeholder="Add your comment…"
            className="w-full resize-none rounded-2xl border border-line bg-surface-2/50 px-3.5 py-3 text-[15px] leading-relaxed text-ink outline-none transition-all duration-150 placeholder:text-zinc-400 hover:border-zinc-300 focus:border-brand-500 focus:bg-surface focus:ring-4 focus:ring-brand-500/15 dark:border-zinc-700 dark:bg-zinc-800/50 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:hover:border-zinc-600 dark:focus:bg-zinc-900" />
          <div className="mt-3 rounded-2xl border border-line/90 bg-zinc-900/[0.015] p-3.5 dark:border-zinc-800 dark:bg-white/[0.02]">
            <div className="flex items-center gap-2.5">
              <Avatar user={post.author} size={28} link />
              <span className="min-w-0 truncate text-sm"><strong className="tracking-tight text-ink dark:text-zinc-50"><NameWithBadge user={post.author} /></strong> <span className="muted">@{post.author?.username}</span></span>
            </div>
            {post.caption && <p className="mt-2 text-sm leading-relaxed whitespace-pre-wrap break-words text-ink/90 dark:text-zinc-200">{post.caption}</p>}
            {post.media?.[0] && (
              post.media[0].kind === 'video'
                ? <video src={mediaUrl(post.media[0].url)} className="mt-2.5 max-h-40 w-full rounded-xl object-cover ring-1 ring-black/5 dark:ring-white/10" />
                : <img src={mediaUrl(post.media[0].url)} alt="" className="mt-2.5 max-h-40 w-full rounded-xl object-cover ring-1 ring-black/5 dark:ring-white/10" />
            )}
          </div>
          <div className="mt-5 flex items-center justify-end gap-2">
            <button onClick={() => setView('main')} className="btn-secondary">Back</button>
            <button disabled={busy} onClick={doQuote} className="btn-primary px-6">{busy ? 'Posting…' : 'Repost'}</button>
          </div>
        </div>
      )}

      {view === 'send' && (
        <div>
          <div className="relative">
            <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-3 dark:text-zinc-500">
              <IconSearch size={17} />
            </span>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search people…"
              className="w-full rounded-full border border-transparent bg-surface-2/80 py-2.5 pl-10 pr-4 text-sm text-ink outline-none transition-all duration-150 placeholder:text-zinc-400 hover:bg-surface-2 focus:border-brand-500 focus:bg-surface focus:ring-4 focus:ring-brand-500/15 dark:bg-zinc-800/70 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:hover:bg-zinc-800 dark:focus:bg-zinc-900" />
          </div>

          {query.trim() ? (
            <div className="-mx-1 mt-3 flex animate-fade-in flex-col gap-0.5">
              {users.length === 0 ? (
                <p className="py-8 text-center text-sm muted">No people found</p>
              ) : users.map((u) => (
                <button key={u.id} disabled={!!sendingTo} onClick={() => sendToUser(u)} className={rowCls}>
                  <Avatar user={u} size={38} />
                  <span className="min-w-0 text-left">
                    <span className="block truncate text-[15px] font-semibold tracking-tight text-ink dark:text-zinc-50"><NameWithBadge user={u} /></span>
                    <span className="mt-0.5 block truncate text-[13px] muted">@{u.username}</span>
                  </span>
                  {sendingTo === displayName(u) && <span className="ml-auto shrink-0 animate-pulse text-xs font-semibold text-brand-600 dark:text-brand-400">Sending…</span>}
                </button>
              ))}
            </div>
          ) : (
            <div className="-mx-1 mt-3 flex animate-fade-in flex-col gap-0.5">
              <p className="px-3 pb-1.5 pt-1 text-[11px] font-bold uppercase tracking-wider faint">Recent chats</p>
              {convs.length === 0 ? (
                <p className="py-8 text-center text-sm muted">No conversations yet — search for someone above</p>
              ) : convs.map((c) => {
                const other = c.other_user ?? c.members?.find((m) => m.id !== me?.id)
                const label = displayName(other) || c.title || 'Conversation'
                return (
                  <button key={c.id} disabled={!!sendingTo} onClick={() => sendToConversation(c.id, label)} className={rowCls}>
                    <Avatar user={other} size={38} />
                    <span className="min-w-0 text-left">
                      <span className="block truncate text-[15px] font-semibold tracking-tight text-ink dark:text-zinc-50">{label}</span>
                      <span className="mt-0.5 block truncate text-[13px] muted">{c.last_message?.body ? c.last_message.body.slice(0, 60) : 'No messages yet'}</span>
                    </span>
                    {sendingTo === label && <span className="ml-auto shrink-0 animate-pulse text-xs font-semibold text-brand-600 dark:text-brand-400">Sending…</span>}
                  </button>
                )
              })}
            </div>
          )}
          <div className="mt-5 flex justify-end">
            <button onClick={() => setView('main')} className="btn-secondary">Back</button>
          </div>
        </div>
      )}
    </Modal>
  )
}
