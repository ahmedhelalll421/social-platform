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
  const [suggested, setSuggested] = useState<User[]>([])
  const [note, setNote] = useState('')
  // Instagram-style multi-select: recent chats + people, send to all.
  const [selected, setSelected] = useState<Map<string, { convId?: number; user?: User; label: string }>>(new Map())
  const isReel = (post.media ?? []).some((m) => m.kind === 'video')
  const shareNoun = isReel ? 'reel' : 'post'
  const toggleSelect = (key: string, value: { convId?: number; user?: User; label: string }) =>
    setSelected((cur) => {
      const next = new Map(cur)
      if (next.has(key)) next.delete(key); else next.set(key, value)
      return next
    })
  const { toast } = useToast()
  const { user: me } = useAuth()
  const searchTimer = useRef<number | null>(null)

  useEffect(() => {
    if (view !== 'send') return
    api.conversations(1).then((d) => setConvs(d.items ?? [])).catch(() => {})
    if (me?.id) {
      Promise.allSettled([api.following(me.id), api.followers(me.id)]).then(([a, b]) => {
        const all = [
          ...(a.status === 'fulfilled' ? a.value.items ?? [] : []),
          ...(b.status === 'fulfilled' ? b.value.items ?? [] : []),
        ]
        const seen = new Set<number>()
        setSuggested(all.filter((u) => u.id !== me.id && !seen.has(u.id) && seen.add(u.id)))
      })
    }
  }, [view, me?.id])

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

  const sendSelected = async () => {
    if (!selected.size || sendingTo) return
    setSendingTo('sending')
    try {
      for (const target of selected.values()) {
        const convId = target.convId ?? (await api.createConversation({ userId: target.user!.id })).id
        const fd = new FormData()
        fd.append('kind', 'post_share')
        fd.append('shared_post_id', String(post.id))
        if (note.trim()) fd.append('body', note.trim())
        await api.sendMessage(convId, fd)
      }
      toast(selected.size === 1
        ? `${isReel ? 'Reel' : 'Post'} sent to ${[...selected.values()][0].label}`
        : `${isReel ? 'Reel' : 'Post'} sent to ${selected.size} people`, 'success')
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
    <Modal title={view === 'send' ? `Send ${shareNoun}` : view === 'quote' ? 'Quote post' : `Share ${shareNoun}`} onClose={onClose}>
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

          <div className="mt-3 max-h-[46vh] overflow-y-auto">
          {query.trim() ? (
            <div className="-mx-1 flex animate-fade-in flex-col gap-0.5">
              {users.length === 0 ? (
                <p className="py-8 text-center text-sm muted">No people found</p>
              ) : users.filter((u) => u.id !== me?.id).map((u) => {
                const key = `user:${u.id}`
                const active = selected.has(key)
                return (
                <button key={u.id} onClick={() => toggleSelect(key, { user: u, label: displayName(u) })} className={rowCls} aria-pressed={active}>
                  <Avatar user={u} size={38} />
                  <span className="min-w-0 text-left">
                    <span className="block truncate text-[15px] font-semibold tracking-tight text-ink dark:text-zinc-50"><NameWithBadge user={u} /></span>
                    <span className="mt-0.5 block truncate text-[13px] muted">@{u.username}</span>
                  </span>
                  <span className={`ml-auto grid h-6 w-6 shrink-0 place-items-center rounded-full ring-2 transition-all ${active ? 'bg-brand-500 text-white ring-brand-500' : 'text-transparent ring-zinc-300 dark:ring-zinc-600'}`}><IconCheck size={14} /></span>
                </button>
                )
              })}
            </div>
          ) : (
            <div className="-mx-1 flex animate-fade-in flex-col gap-0.5">
              <p className="px-3 pb-1.5 pt-1 text-[11px] font-bold uppercase tracking-wider faint">Recent chats</p>
              {convs.length === 0 ? (
                <p className="py-4 text-center text-sm muted">No conversations yet</p>
              ) : convs.map((c) => {
                const other = c.other_user ?? c.members?.find((m) => m.id !== me?.id)
                const label = displayName(other) || c.title || 'Conversation'
                const key = `conv:${c.id}`
                const active = selected.has(key)
                return (
                  <button key={c.id} onClick={() => toggleSelect(key, { convId: c.id, label })} className={rowCls} aria-pressed={active}>
                    <Avatar user={other} size={38} />
                    <span className="min-w-0 text-left">
                      <span className="block truncate text-[15px] font-semibold tracking-tight text-ink dark:text-zinc-50">{label}</span>
                      <span className="mt-0.5 block truncate text-[13px] muted">{c.last_message?.kind === 'post_share' ? 'Sent a reel' : c.last_message?.body ? c.last_message.body.slice(0, 60) : 'No messages yet'}</span>
                    </span>
                    <span className={`ml-auto grid h-6 w-6 shrink-0 place-items-center rounded-full ring-2 transition-all ${active ? 'bg-brand-500 text-white ring-brand-500' : 'text-transparent ring-zinc-300 dark:ring-zinc-600'}`}><IconCheck size={14} /></span>
                  </button>
                )
              })}
              {suggested.length > 0 && (
                <>
                  <p className="px-3 pb-1.5 pt-3 text-[11px] font-bold uppercase tracking-wider faint">People you follow & followers</p>
                  {suggested.map((u) => {
                    const key = `user:${u.id}`
                    const active = selected.has(key)
                    return (
                    <button key={u.id} onClick={() => toggleSelect(key, { user: u, label: displayName(u) })} className={rowCls} aria-pressed={active}>
                      <Avatar user={u} size={38} />
                      <span className="min-w-0 text-left">
                        <span className="block truncate text-[15px] font-semibold tracking-tight text-ink dark:text-zinc-50"><NameWithBadge user={u} /></span>
                        <span className="mt-0.5 block truncate text-[13px] muted">@{u.username}</span>
                      </span>
                      <span className={`ml-auto grid h-6 w-6 shrink-0 place-items-center rounded-full ring-2 transition-all ${active ? 'bg-brand-500 text-white ring-brand-500' : 'text-transparent ring-zinc-300 dark:ring-zinc-600'}`}><IconCheck size={14} /></span>
                    </button>
                    )
                  })}
                </>
              )}
            </div>
          )}
          </div>

          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500}
            placeholder="Write a message… (optional)"
            className="mt-3 w-full rounded-full border border-transparent bg-surface-2/80 px-4 py-2.5 text-sm text-ink outline-none transition-all placeholder:text-zinc-400 focus:border-brand-500 focus:bg-surface focus:ring-4 focus:ring-brand-500/15 dark:bg-zinc-800/70 dark:text-zinc-100 dark:placeholder:text-zinc-500" />
          <div className="mt-4 flex items-center justify-between gap-2">
            <button onClick={() => setView('main')} className="btn-secondary">Back</button>
            <button onClick={sendSelected} disabled={!selected.size || !!sendingTo} className="btn-primary px-6 disabled:opacity-50">
              {sendingTo ? 'Sending…' : selected.size ? `Send to ${selected.size}` : 'Send'}
            </button>
          </div>
        </div>
      )}
    </Modal>
  )
}
