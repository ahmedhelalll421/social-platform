import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, ApiError, displayName, mediaUrl, UploadTimeoutError } from '../lib/api'
import type { Conversation, GifItem, Message, Post, User } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { getSocket, onSocket, sendMessage, sendTyping, markRead, joinConversation, leaveConversation } from '../lib/socket'
import { useCall } from '../context/CallContext'
import { NameWithBadge, Avatar, PresenceDot, activeLabel, Spinner, timeAgo, normalizePage } from './ui'
import { useMentionAutocomplete } from './MentionAutocomplete'
import { IconArchive, IconBellOff, IconDots, IconPaperclip, IconPhone, IconPin, IconPlay, IconVideo } from './icons'
import { useReelViewer } from './ReelViewer'
import { EMOJIS, STICKERS, stickerEmoji } from '../lib/stickers'
import GifPicker from './GifPicker'
import ReportDialog from './ReportDialog'
import { usePhotoViewer } from './PhotoViewer'

const REACTIONS = ['❤️', '👍', '😂', '😮', '😢', '😡']

export default function ChatWindow({ conversation }: { conversation: Conversation }) {
  const [messages, setMessages] = useState<Message[]>([])
  const [loading, setLoading] = useState(true)
  const [body, setBody] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [typingUsers, setTypingUsers] = useState<number[]>([])
  const [replyTo, setReplyTo] = useState<Message | null>(null)
  const [editing, setEditing] = useState<Message | null>(null)
  const [presence, setPresence] = useState<Record<number, { online: boolean; last_seen_at?: string | null }>>({})
  const [menuOpen, setMenuOpen] = useState(false)
  const [panel, setPanel] = useState<'emoji' | 'stickers' | 'gif' | 'reels' | null>(null)
  const [pickerReels, setPickerReels] = useState<Post[] | null>(null)
  const [gifUrl, setGifUrl] = useState('')
  const [reportMsg, setReportMsg] = useState<Message | null>(null)
  const knownIds = useRef<Set<number>>(new Set())
  const scrollRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const typingTimer = useRef<number | null>(null)
  const { user } = useAuth()
  const { toast } = useToast()
  const { startCall } = useCall()
  const openPhotoViewer = usePhotoViewer()
  const openReelViewer = useReelViewer()
  const navigate = useNavigate()

  /** Instagram-style reel/post card inside a chat message. */
  const renderSharedCard = (m: Message) => {
    const shared = m.shared_post
    if (!shared || shared.unavailable) {
      return (
        <div className="w-56 max-w-full rounded-3xl bg-surface px-4 py-6 text-center shadow-sm ring-1 ring-inset ring-line dark:bg-zinc-800 dark:ring-zinc-700/60">
          <p className="text-sm font-semibold text-ink dark:text-zinc-100">Post unavailable</p>
          <p className="mt-1 text-xs muted">This post was deleted or is private.</p>
        </div>
      )
    }
    const media = shared.media?.[0]
    const isReel = !!shared.is_reel
    const open = () => {
      if (isReel) openReelViewer({ posts: [shared as Post], index: 0 })
      else navigate(`/post/${shared.id}`)
    }
    return (
      <div className="w-56 max-w-full">
        <button type="button" onClick={open} aria-label={isReel ? 'Open reel' : 'Open post'}
          className="group relative block w-full overflow-hidden rounded-3xl bg-zinc-900 text-left shadow-sm ring-1 ring-black/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 dark:ring-white/10">
          {media?.kind === 'video' ? (
            media.thumbnail_url
              ? <img src={mediaUrl(media.thumbnail_url)} alt="" className="aspect-[3/4] w-full object-cover" loading="lazy" draggable={false} />
              : <video src={mediaUrl(media.url)} muted playsInline preload="metadata" className="aspect-[3/4] w-full object-cover" />
          ) : media ? (
            <img src={mediaUrl(media.url)} alt="" className="aspect-[4/5] w-full object-cover" loading="lazy" draggable={false} />
          ) : (
            <div className="grid aspect-[4/5] w-full place-items-center bg-gradient-to-br from-brand-500/30 to-accent-500/30 px-4 text-center text-sm font-medium text-white">{shared.caption?.slice(0, 120) || 'Post'}</div>
          )}
          <span className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-2 bg-gradient-to-b from-black/60 to-transparent px-3 pb-6 pt-3">
            <Avatar user={shared.author} size={26} />
            <span className="min-w-0 truncate text-[13px] font-semibold text-white"><NameWithBadge user={shared.author} /></span>
          </span>
          {isReel && (
            <span className="pointer-events-none absolute inset-0 grid place-items-center">
              <span className="grid h-12 w-12 place-items-center rounded-full bg-black/45 text-white backdrop-blur-sm transition-transform group-hover:scale-110"><IconPlay size={22} /></span>
            </span>
          )}
          {shared.caption && media && (
            <span className="pointer-events-none absolute inset-x-0 bottom-0 line-clamp-2 bg-gradient-to-t from-black/65 to-transparent px-3 pb-3 pt-8 text-[13px] leading-snug text-white">{shared.caption}</span>
          )}
        </button>
        {m.body && (
          <p className={`mt-1.5 inline-block break-words rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${m.sender_id === user?.id ? 'rounded-br-md bg-gradient-to-br from-brand-500 to-brand-600 text-white shadow-brand' : 'rounded-bl-md bg-surface text-ink shadow-sm ring-1 ring-inset ring-line dark:bg-zinc-800 dark:text-zinc-100 dark:ring-zinc-700/60'}`}>{m.body}</p>
        )}
      </div>
    )
  }

  const sendSharedPost = async (post: Post) => {
    setPanel(null)
    const fd = new FormData()
    fd.append('kind', 'post_share')
    fd.append('shared_post_id', String(post.id))
    try {
      const m = await api.sendMessage(conversation.id, fd)
      setMessages((ms) => (ms.some((x) => x.id === m.id) ? ms : [...ms, m]))
    } catch (err) { toast(err instanceof Error ? err.message : 'Could not send reel', 'error') }
  }

  useEffect(() => {
    if (panel !== 'reels' || pickerReels) return
    Promise.allSettled([api.saved(), api.liked()]).then(([a, b]) => {
      const all = [
        ...(a.status === 'fulfilled' ? a.value.items ?? [] : []),
        ...(b.status === 'fulfilled' ? b.value.items ?? [] : []),
      ]
      const seen = new Set<number>()
      setPickerReels(all.filter((post) =>
        (post.media ?? []).some((md) => md.kind === 'video') && !seen.has(post.id) && seen.add(post.id)))
    })
  }, [panel, pickerReels])

  /** Tap a chat photo/GIF: full-screen viewer, swipe through every photo
   * shared in this conversation (Messenger-style). */
  const openChatPhoto = (msg: Message) => {
    const photoMsgs = messages.filter((x) =>
      !x.deleted_at && x.media_url && (x.media_kind === 'image' || x.media_kind === 'gif' || x.kind === 'gif'))
    const idx = photoMsgs.findIndex((x) => x.id === msg.id)
    openPhotoViewer({
      photos: photoMsgs.map((x) => ({ src: mediaUrl(x.media_url) ?? '' })).filter((p) => p.src),
      index: Math.max(0, idx),
      author: msg.sender ?? memberById(msg.sender_id),
      caption: msg.body,
      createdAt: msg.created_at,
    })
  }

  const other = conversation.other_user
    ?? conversation.members?.find((m) => m.id !== user?.id)
  const memberById = (id: number): User | undefined =>
    conversation.members?.find((m) => m.id === id) ?? (other?.id === id ? other : undefined)
  const withPresence = (u?: User | null): User | undefined => {
    if (!u) return undefined
    const p = presence[u.id]
    return p ? { ...u, online: p.online, last_seen_at: p.last_seen_at } : u
  }
  const otherLive = withPresence(other)

  const load = async () => {
    setLoading(true)
    try {
      const data = await api.messages(conversation.id)
      const { items, hasMore } = normalizePage<Message>(data)
      // API returns chronological (oldest first) — render as-is:
      // oldest at top, newest at bottom, like Messenger.
      const ordered = [...items].sort((a, b) => a.id - b.id)
      knownIds.current = new Set(ordered.map((m) => m.id))
      setMessages(ordered)
      pageRef.current = 1
      hasMoreRef.current = hasMore
      await api.markRead(conversation.id).catch(() => {})
      markRead(conversation.id)
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not load messages', 'error') }
    finally { setLoading(false) }
  }

  // Load older history when scrolled to the top, preserving position.
  const pageRef = useRef(1)
  const hasMoreRef = useRef(false)
  const loadingOlderRef = useRef(false)
  const suppressScrollRef = useRef(false)
  const loadOlder = async () => {
    const el = scrollRef.current
    if (!el || loadingOlderRef.current || !hasMoreRef.current) return
    loadingOlderRef.current = true
    const prevHeight = el.scrollHeight
    const prevTop = el.scrollTop
    try {
      const data = await api.messages(conversation.id, pageRef.current + 1)
      const { items, hasMore } = normalizePage<Message>(data)
      pageRef.current += 1
      hasMoreRef.current = hasMore
      const older = [...items].sort((a, b) => a.id - b.id)
      older.forEach((m) => knownIds.current.add(m.id))
      suppressScrollRef.current = true
      setMessages((ms) => {
        const ids = new Set(ms.map((x) => x.id))
        return [...older.filter((m) => !ids.has(m.id)), ...ms]
      })
      requestAnimationFrame(() => {
        el.scrollTop = prevTop + (el.scrollHeight - prevHeight)
      })
    } catch { /* keep current view; user can scroll again to retry */ }
    finally { loadingOlderRef.current = false }
  }

  useEffect(() => { load(); setTypingUsers([]); setReplyTo(null) }, [conversation.id])
  // Safety net: if the socket is down (carrier/proxy blocking realtime),
  // merge new messages by polling while the chat is visible, so messages
  // still appear without a manual refresh. Deduped by id; optimistic
  // pending messages are preserved.
  useEffect(() => {
    const tick = async () => {
      if (document.visibilityState !== 'visible') return
      try {
        const data = await api.messages(conversation.id)
        const { items } = normalizePage<Message>(data)
        setMessages((ms) => {
          const ids = new Set(ms.map((x) => x.id))
          const fresh = items.filter((m) => !ids.has(m.id))
          if (!fresh.length) return ms
          const merged = [...ms, ...fresh].sort((a, b) => a.id - b.id)
          if (fresh.some((m) => m.sender_id !== user?.id)) markRead(conversation.id)
          return merged
        })
      } catch { /* next tick retries */ }
    }
    const iv = window.setInterval(tick, 4000)
    return () => window.clearInterval(iv)
  }, [conversation.id, user?.id])
  // Join the conversation room so live messages/typing reach us.
  useEffect(() => {
    joinConversation(conversation.id)
    return () => leaveConversation(conversation.id)
  }, [conversation.id])
  const firstScroll = useRef(true)
  useEffect(() => { firstScroll.current = true }, [conversation.id])
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (suppressScrollRef.current) { suppressScrollRef.current = false; return }
    if (firstScroll.current) {
      el.scrollTop = el.scrollHeight
      firstScroll.current = false
      return
    }
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 240
    const last = messages[messages.length - 1]
    if (nearBottom || last?.sender_id === user?.id) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
    }
  }, [messages, typingUsers.length])

  useEffect(() => {
    const offNew = onSocket('message:new', (raw) => {
      const m = raw as Message
      if (m.conversation_id === conversation.id) {
        setMessages((ms) => {
          if (ms.some((x) => x.id === m.id)) return ms
          // Replace my optimistic echo with the confirmed message.
          if (m.clientTempId && ms.some((x) => x.clientTempId === m.clientTempId)) {
            return ms.map((x) => (x.clientTempId === m.clientTempId ? m : x))
          }
          return [...ms, m]
        })
        if (m.sender_id !== user?.id) markRead(conversation.id)
      }
    })
    const offUpd = onSocket('message:updated', (raw) => {
      const m = raw as Message
      if (m.conversation_id === conversation.id) setMessages((ms) => ms.map((x) => x.id === m.id ? m : x))
    })
    const offDel = onSocket('message:deleted', (p) => {
      if (p.conversationId === conversation.id) setMessages((ms) => ms.filter((x) => x.id !== p.id))
    })
    const offRead = onSocket('message:read', (p) => {
      if (p.conversationId !== conversation.id || p.userId === user?.id) return
      setMessages((ms) => ms.map((m) => (
        m.sender_id === user?.id && !(m.readBy ?? []).some((r) => r.user_id === p.userId)
          ? { ...m, readBy: [...(m.readBy ?? []), { user_id: p.userId, read_at: p.readAt }] }
          : m
      )))
    })
    const offReaction = onSocket('message:reaction', (p) => {
      if (p.conversationId !== conversation.id) return
      setMessages((ms) => ms.map((m) => (m.id === p.messageId ? { ...m, reactions: p.reactions } : m)))
    })
    const offPresence = onSocket('presence', (p) => {
      setPresence((cur) => ({ ...cur, [p.userId]: { online: p.online, last_seen_at: p.lastSeenAt ?? null } }))
    })
    const typingExpiry = new Map<number, number>()
    const offTyping = onSocket('typing', (p) => {
      if (p.conversationId !== conversation.id || p.userId === user?.id) return
      setTypingUsers((ts) => p.typing ? [...new Set([...ts, p.userId])] : ts.filter((id) => id !== p.userId))
      window.clearTimeout(typingExpiry.get(p.userId))
      if (p.typing) {
        // Safety expiry if typing:stop is lost.
        typingExpiry.set(p.userId, window.setTimeout(
          () => setTypingUsers((ts) => ts.filter((id) => id !== p.userId)), 4000))
      }
    })
    return () => { offNew(); offUpd(); offDel(); offTyping(); offRead(); offReaction(); offPresence() }
  }, [conversation.id, user?.id])

  const onType = (v: string) => {
    setBody(v)
    sendTyping(conversation.id, true)
    if (typingTimer.current) window.clearTimeout(typingTimer.current)
    typingTimer.current = window.setTimeout(() => sendTyping(conversation.id, false), 2000)
  }

  // @mention autocomplete: conversation members first, then following/search.
  const mention = useMentionAutocomplete({
    value: body,
    setValue: onType,
    inputRef,
    contextUsers: conversation.members ?? [other],
  })

  /** Optimistic send: show my message instantly, swap in the server
   * copy on ack/echo (deduped by clientTempId), drop + toast on error. */
  const sendOptimistic = (payload: { body?: string; mediaUrl?: string; replyToId?: number; kind?: 'text' | 'sticker' | 'gif' }) => {
    const clientTempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const temp: Message = {
      id: -Date.now(),
      conversation_id: conversation.id,
      sender_id: user?.id ?? 0,
      sender: user ?? undefined,
      body: payload.body ?? null,
      kind: payload.kind ?? 'text',
      media_url: payload.mediaUrl ?? null,
      media_kind: payload.kind === 'gif' ? 'gif' : null,
      reply_to_id: payload.replyToId ?? null,
      reactions: [], myReactions: [], readBy: [],
      created_at: new Date().toISOString(),
      pending: true,
      clientTempId,
    }
    setMessages((ms) => [...ms, temp])
    sendMessage({ conversationId: conversation.id, ...payload, clientTempId }, (res) => {
      if (res?.error) {
        setMessages((ms) => ms.filter((x) => x.clientTempId !== clientTempId))
        toast(res.error.message || 'Could not send message', 'error')
      } else if (res?.message) {
        const m = res.message as Message
        setMessages((ms) => (ms.some((x) => x.id === m.id)
          ? ms.filter((x) => x.clientTempId !== clientTempId)
          : ms.map((x) => (x.clientTempId === clientTempId ? m : x))))
      }
    })
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!body.trim() && !file) return
    sendTyping(conversation.id, false)
    if (editing) {
      try {
        const updated = await api.updateMessage(editing.id, body.trim())
        setMessages((ms) => ms.map((x) => x.id === editing.id ? updated : x))
        setEditing(null); setBody('')
      } catch (err) { toast(err instanceof Error ? err.message : 'Could not edit message', 'error') }
      return
    }
    // Clear the composer immediately; an attachment uploads in the
    // background (top progress bar) instead of blocking the chat.
    const snapBody = body.trim()
    const snapFile = file
    const snapReply = replyTo
    setBody(''); setFile(null); setReplyTo(null)
    // Socket path is the live route; fall back to REST if socket is down.
    const s = getSocket()
    if (s?.connected && !snapFile) {
      sendOptimistic({ body: snapBody, replyToId: snapReply?.id })
      return
    }
    const fd = new FormData()
    if (snapBody) fd.append('body', snapBody)
    if (snapFile) fd.append('media', snapFile)
    if (snapReply) fd.append('reply_to_id', String(snapReply.id))
    try {
      const m = await api.sendMessage(conversation.id, fd)
      setMessages((ms) => (ms.some((x) => x.id === m.id) ? ms : [...ms, m]))
    } catch (err) {
      const lost =
        err instanceof UploadTimeoutError || err instanceof TypeError ||
        (err instanceof ApiError && [502, 503, 504].includes(err.status))
      // The reply may have been lost after the message landed — re-fetch
      // and merge before reporting failure.
      let landed = false
      if (lost) {
        try {
          const page = await api.messages(conversation.id)
          const items = [...page.items].sort((a, b) => a.id - b.id)
          const cutoff = Date.now() - 5 * 60_000
          landed = items.some((m) =>
            m.sender_id === user?.id &&
            new Date(m.created_at).getTime() >= cutoff &&
            (m.body ?? '') === snapBody)
          if (landed) {
            setMessages((ms) => {
              const ids = new Set(ms.map((x) => x.id))
              return [...ms, ...items.filter((m) => !ids.has(m.id))].sort((a, b) => a.id - b.id)
            })
          }
        } catch { /* verify failed — report below */ }
      }
      if (!landed) {
        toast(lost ? 'Message failed — connection dropped. Please try again.' : err instanceof Error ? err.message : 'Could not send message', 'error')
      }
    }
  }

  const sendSticker = async (stickerId: string) => {
    setPanel(null)
    const s = getSocket()
    if (s?.connected) {
      sendOptimistic({ body: stickerId, kind: 'sticker' })
      return
    }
    const fd = new FormData()
    fd.append('body', stickerId)
    fd.append('kind', 'sticker')
    try {
      const m = await api.sendMessage(conversation.id, fd)
      setMessages((ms) => (ms.some((x) => x.id === m.id) ? ms : [...ms, m]))
    } catch (err) { toast(err instanceof Error ? err.message : 'Could not send sticker', 'error') }
  }

  const sendGifUrl = async (rawUrl?: string) => {
    const url = (rawUrl ?? gifUrl).trim()
    if (!url) return
    setGifUrl('')
    setPanel(null)
    const s = getSocket()
    if (s?.connected) {
      sendOptimistic({ mediaUrl: url, kind: 'gif' })
      return
    }
    const fd = new FormData()
    fd.append('media_url', url)
    fd.append('kind', 'gif')
    try {
      const m = await api.sendMessage(conversation.id, fd)
      setMessages((ms) => (ms.some((x) => x.id === m.id) ? ms : [...ms, m]))
    } catch (err) { toast(err instanceof Error ? err.message : 'Could not send GIF', 'error') }
  }

  const sendGifFile = async (f: File) => {
    setPanel(null)
    const fd = new FormData()
    fd.append('media', f)
    fd.append('kind', 'gif')
    try {
      const m = await api.sendMessage(conversation.id, fd)
      setMessages((ms) => (ms.some((x) => x.id === m.id) ? ms : [...ms, m]))
    } catch (err) { toast(err instanceof Error ? err.message : 'Could not send GIF', 'error') }
  }

  const react = async (m: Message, type: string) => {
    try {
      const res = await api.reactMessage(m.id, type) as { reactions?: Message['reactions']; myReactions?: string[] }
      setMessages((ms) => ms.map((x) => x.id === m.id
        ? { ...x, reactions: res.reactions ?? x.reactions, myReactions: res.myReactions ?? x.myReactions } : x))
    } catch (err) { toast(err instanceof Error ? err.message : 'Reaction failed', 'error') }
  }

  const remove = async (m: Message) => {
    try { await api.deleteMessage(m.id); setMessages((ms) => ms.filter((x) => x.id !== m.id)) }
    catch (err) { toast(err instanceof Error ? err.message : 'Could not delete message', 'error') }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="glass relative flex items-center gap-2.5 border-b border-line px-3 py-2.5 dark:border-zinc-800 sm:gap-3 sm:px-4 sm:py-3">
        <span className="relative shrink-0">
          <Avatar user={otherLive} size={40} link />
          {conversation.type !== 'group' && <PresenceDot online={otherLive?.online} />}
        </span>
        <div className="min-w-0 flex-1">
          {other?.username && conversation.type !== 'group' ? (
            <Link to={`/profile/${other.username}`} className="block truncate text-[15px] font-semibold leading-tight tracking-tight hover:underline hover:underline-offset-2">{conversation.title || <NameWithBadge user={other} />}</Link>
          ) : (
            <p className="truncate text-[15px] font-semibold leading-tight tracking-tight">{conversation.title || <NameWithBadge user={other} />}</p>
          )}
          {typingUsers.length > 0 ? (
            <p className="flex items-center gap-1.5 truncate text-xs font-medium leading-tight text-brand-600 dark:text-brand-400" aria-live="polite">
              <span className="truncate">{conversation.type === 'group' ? `${typingUsers.map((id) => displayName(memberById(id))).join(', ')} typing` : 'typing'}</span>
              <span className="flex shrink-0 items-center gap-0.5" aria-hidden="true">
                <span className="h-1 w-1 rounded-full bg-brand-500 animate-typing" />
                <span className="h-1 w-1 rounded-full bg-brand-500 animate-typing [animation-delay:0.15s]" />
                <span className="h-1 w-1 rounded-full bg-brand-500 animate-typing [animation-delay:0.3s]" />
              </span>
            </p>
          ) : (
            <p className="truncate text-xs leading-tight muted">
              {conversation.type === 'group'
                ? `${conversation.members?.length ?? 0} members`
                : activeLabel(otherLive) || 'Direct message'}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
          <button onClick={() => startCall({ conversationId: conversation.id, kind: 'voice', peerName: conversation.title || displayName(other), peerAvatar: other?.avatar_url })}
            title="Voice call" aria-label="Voice call"
            className="grid h-10 w-10 place-items-center rounded-full text-brand-600 transition-colors hover:bg-brand-50 active:scale-95 dark:text-brand-400 dark:hover:bg-brand-500/10"><IconPhone size={19} /></button>
          <button onClick={() => startCall({ conversationId: conversation.id, kind: 'video', peerName: conversation.title || displayName(other), peerAvatar: other?.avatar_url })}
            title="Video call" aria-label="Video call"
            className="grid h-10 w-10 place-items-center rounded-full text-brand-600 transition-colors hover:bg-brand-50 active:scale-95 dark:text-brand-400 dark:hover:bg-brand-500/10"><IconVideo size={20} /></button>
          <button onClick={() => setMenuOpen((o) => !o)}
            title="More" aria-label="More options" aria-expanded={menuOpen}
            className="grid h-10 w-10 place-items-center rounded-full text-ink-2 transition-colors hover:bg-surface-2 active:scale-95 dark:text-zinc-300 dark:hover:bg-zinc-800"><IconDots size={19} /></button>
        </div>
        {menuOpen && (
          <>
            <button aria-hidden="true" tabIndex={-1} onClick={() => setMenuOpen(false)} className="fixed inset-0 z-30 cursor-default" />
            <div className="absolute end-3 top-full z-40 mt-1 w-52 overflow-hidden rounded-2xl border border-line bg-surface py-1.5 shadow-pop animate-fade-in dark:border-zinc-700 dark:bg-zinc-900">
              <button onClick={() => { setMenuOpen(false); api.pinConversation(conversation.id).then(() => toast('Conversation pinned', 'success')).catch((e) => toast(e.message, 'error')) }}
                className="flex w-full items-center gap-2.5 px-4 py-2.5 text-start text-sm transition-colors hover:bg-surface-2 dark:hover:bg-zinc-800"><IconPin size={16} /> Pin</button>
              <button onClick={() => { setMenuOpen(false); api.muteConversation(conversation.id).then(() => toast('Conversation muted', 'success')).catch((e) => toast(e.message, 'error')) }}
                className="flex w-full items-center gap-2.5 px-4 py-2.5 text-start text-sm transition-colors hover:bg-surface-2 dark:hover:bg-zinc-800"><IconBellOff size={16} /> Mute</button>
              <button onClick={() => { setMenuOpen(false); api.archiveConversation(conversation.id).then(() => toast('Conversation archived', 'success')).catch((e) => toast(e.message, 'error')) }}
                className="flex w-full items-center gap-2.5 px-4 py-2.5 text-start text-sm transition-colors hover:bg-surface-2 dark:hover:bg-zinc-800"><IconArchive size={16} /> Archive</button>
            </div>
          </>
        )}
      </div>

      <div ref={scrollRef} onScroll={(e) => { if (e.currentTarget.scrollTop < 80) void loadOlder() }}
        className="min-h-0 flex-1 space-y-3 overflow-y-auto scroll-smooth bg-surface-2/50 px-4 py-4 dark:bg-black/20">
        {loading ? <Spinner /> : messages.length === 0 ? (
          <p className="py-14 text-center text-sm muted animate-fade-in">No messages yet — say hello.</p>
        ) : (() => {
          // Messenger seen receipt: tiny avatar(s) under the last of my
          // messages that the other side has seen.
          const myMessages = messages.filter((m) => m.sender_id === user?.id && m.kind !== 'call')
          const lastMine = myMessages[myMessages.length - 1]
          const seenBy = (m: Message) => (m.readBy ?? []).filter((r) => r.user_id !== user?.id)
          const lastSeenMine = [...myMessages].reverse().find((m) => seenBy(m).length > 0)
          const fmtDuration = (sec?: number | null) => {
            if (sec == null) return ''
            const mm = Math.floor(sec / 60); const ss = sec % 60
            return mm ? `${mm}m ${ss}s` : `${ss}s`
          }
          const dayLabel = (iso: string) => {
            const d = new Date(iso); const now = new Date()
            const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
            if (sameDay(d, now)) return 'Today'
            const y = new Date(now); y.setDate(now.getDate() - 1)
            if (sameDay(d, y)) return 'Yesterday'
            return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' })
          }
          return messages.map((m, idx) => {
          const mine = m.sender_id === user?.id
          const isNew = !knownIds.current.has(m.id)
          if (isNew) knownIds.current.add(m.id)
          const prev = messages[idx - 1]
          const showDay = !prev || new Date(prev.created_at).toDateString() !== new Date(m.created_at).toDateString()
          const separator = showDay ? (
            <div key={`day-${m.id}`} className="flex justify-center pt-1">
              <span className="rounded-full bg-surface px-3 py-1 text-[11px] font-medium faint shadow-sm ring-1 ring-inset ring-line dark:bg-zinc-800 dark:ring-zinc-700/60">{dayLabel(m.created_at)}</span>
            </div>
          ) : null
          if (m.kind === 'call' && m.call) {
            const c = m.call
            const outgoing = c.initiatorId === user?.id
            const missed = c.status === 'missed' && !outgoing
            const label = c.status === 'missed'
              ? (outgoing ? 'No answer' : 'Missed call')
              : c.status === 'rejected'
                ? (outgoing ? 'Call declined' : 'You declined')
                : `${outgoing ? 'Outgoing' : 'Incoming'} ${c.kind} call${c.durationSec != null ? ` · ${fmtDuration(c.durationSec)}` : ''}`
            return [separator, (
              <div key={m.id} className={`flex justify-center ${isNew ? 'animate-msg-in' : ''}`}>
                <button
                  onClick={() => startCall({ conversationId: conversation.id, kind: c.kind, peerName: conversation.title || displayName(other), peerAvatar: other?.avatar_url })}
                  title="Call back"
                  className={`inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-medium shadow-sm ring-1 ring-inset transition-transform hover:scale-[1.03] active:scale-95 ${missed ? 'bg-rose-50 text-rose-600 ring-rose-100 dark:bg-rose-500/10 dark:text-rose-400 dark:ring-rose-500/20' : 'bg-surface text-ink-2 ring-line dark:bg-zinc-800 dark:text-zinc-300 dark:ring-zinc-700/60'}`}>
                  {c.kind === 'video' ? <IconVideo size={14} /> : <IconPhone size={14} className={missed ? 'rotate-[135deg]' : ''} />}
                  <span>{label}</span>
                  <span className="tabular-nums opacity-60">{timeAgo(m.created_at)}</span>
                </button>
              </div>
            )]
          }
          const seers = m === lastSeenMine ? seenBy(m) : []
          return [separator, (
            <div key={m.id} className={`group flex ${mine ? 'justify-end' : 'justify-start'} ${isNew ? (mine ? 'animate-msg-in-mine' : 'animate-msg-in') : ''}`}>
              {!mine && <Avatar user={m.sender} size={28} className="mr-2 mt-1" link />}
              <div className={`max-w-[70%]`}>
                {m.deleted_at ? (
                  <p className={`rounded-2xl border border-dashed border-line px-3.5 py-2.5 text-sm italic faint dark:border-zinc-700 ${mine ? 'rounded-br-md' : 'rounded-bl-md'}`}>Message deleted</p>
                ) : m.kind === 'post_share' ? renderSharedCard(m) : m.kind === 'sticker' ? (
                  <div className="grid h-28 w-28 place-items-center rounded-[2rem] bg-gradient-to-br from-brand-500/15 via-accent-500/15 to-transparent text-7xl leading-none animate-reaction-pop" title={m.body ?? ''} aria-label="Sticker">
                    {stickerEmoji(m.body)}
                  </div>
                ) : m.kind === 'gif' && m.media_url ? (
                  <button type="button" onClick={() => openChatPhoto(m)} aria-label="View GIF full screen"
                    className="block cursor-zoom-in overflow-hidden rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                    <img src={mediaUrl(m.media_url)} alt="GIF" className="max-h-64 w-56 max-w-full rounded-2xl object-cover ring-1 ring-black/5 dark:ring-white/10" loading="lazy" draggable={false} />
                  </button>
                ) : (
                  <div className={`break-words rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${mine ? 'rounded-br-md bg-gradient-to-br from-brand-500 to-brand-600 text-white shadow-brand' : 'rounded-bl-md bg-surface text-ink shadow-sm ring-1 ring-inset ring-line dark:bg-zinc-800 dark:text-zinc-100 dark:ring-zinc-700/60'}`}>
                    {m.reply_to_id && (
                      <p className="mb-1.5 rounded-lg bg-black/10 px-2 py-1 text-xs opacity-90 dark:bg-white/10">
                        ↩ {m.replyTo ? `${displayName(m.replyTo.sender)}: ${m.replyTo.body?.slice(0, 80) || 'Attachment'}` : 'Replying to a message'}
                      </p>
                    )}
                    {m.media_url && (m.media_kind === 'image' || m.media_kind === 'gif'
                      ? <button type="button" onClick={() => openChatPhoto(m)} aria-label="View photo full screen"
                          className="mb-1.5 block cursor-zoom-in overflow-hidden rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70">
                          <img src={mediaUrl(m.media_url)} alt="" className="max-h-64 rounded-xl ring-1 ring-black/5 dark:ring-white/10" draggable={false} />
                        </button>
                      : m.media_kind === 'video'
                        ? <video src={mediaUrl(m.media_url)} controls className="mb-1.5 max-h-64 rounded-xl ring-1 ring-black/5 dark:ring-white/10" />
                        : <a href={mediaUrl(m.media_url)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 font-medium underline underline-offset-2"><IconPaperclip size={14} /> Attachment</a>)}
                    {m.body && <p>{m.body}</p>}
                    {m.edited_at && <span className="text-[10px] opacity-70"> (edited)</span>}
                  </div>
                )}
                {(m.reactions ?? []).length > 0 && (
                  <div className={`mt-1.5 flex flex-wrap gap-1 text-xs ${mine ? 'justify-end' : ''}`}>
                    {m.reactions!.map((r, i) => (
                      <button key={`${r.type}-${i}`} onClick={() => react(m, r.type)}
                        className={`rounded-full px-1.5 py-0.5 shadow-sm ring-1 ring-inset transition-transform hover:scale-110 active:scale-95 animate-reaction-pop ${(m.myReactions ?? []).includes(r.type) ? 'bg-brand-50 ring-brand-200 dark:bg-brand-500/15 dark:ring-brand-500/30' : 'bg-surface ring-line dark:bg-zinc-800 dark:ring-zinc-700/60'}`}>
                        {r.type}{(r.count ?? r.c ?? 1) > 1 ? ` ${(r.count ?? r.c)}` : ''}
                      </button>
                    ))}
                  </div>
                )}
                <div className={`mt-1 flex items-center gap-2 text-[11px] tabular-nums faint ${mine ? 'justify-end' : ''}`}>
                  <span>{timeAgo(m.created_at)}</span>
                  {mine && m === lastMine && (
                    m.pending ? (
                      <span title="Sending" className="text-ink-3 dark:text-zinc-500">◷ Sending</span>
                    ) : seers.length > 0 ? (
                      <span title="Seen" className="font-semibold text-sky-500">✓✓ Seen</span>
                    ) : otherLive?.online ? (
                      <span title="Delivered" className="text-ink-3 dark:text-zinc-500">✓✓ Delivered</span>
                    ) : (
                      <span title="Sent" className="text-ink-3 dark:text-zinc-500">✓ Sent</span>
                    )
                  )}
                  {!m.deleted_at && (
                    <span className="hidden items-center gap-1.5 rounded-full bg-surface px-2 py-0.5 shadow-sm ring-1 ring-inset ring-line group-hover:inline-flex dark:bg-zinc-800 dark:ring-zinc-700/60">
                      {REACTIONS.map((r) => (
                        <button key={r} onClick={() => react(m, r)} className="transition-transform hover:scale-125 active:scale-95">{r}</button>
                      ))}
                      <button onClick={() => setReplyTo(m)} className="font-medium transition-colors hover:text-brand-600 dark:hover:text-brand-400">Reply</button>
                      {mine && <button onClick={() => { setEditing(m); setBody(m.body ?? '') }} className="font-medium transition-colors hover:text-brand-600 dark:hover:text-brand-400">Edit</button>}
                      {mine && <button onClick={() => remove(m)} className="font-medium transition-colors hover:text-rose-600 dark:hover:text-rose-400">Delete</button>}
                      {!mine && <button onClick={() => setReportMsg(m)} className="font-medium transition-colors hover:text-rose-600 dark:hover:text-rose-400">Report</button>}
                    </span>
                  )}
                </div>
                {seers.length > 0 && (
                  <div className="mt-0.5 flex items-center justify-end gap-1 animate-seen-in"
                    title={`Seen by ${seers.map((r) => displayName(memberById(r.user_id))).join(', ')}`}>
                    <span className="text-[10px] faint">Seen</span>
                    <span className="flex -space-x-1.5">
                      {seers.slice(0, 5).map((r) => (
                        <Avatar key={r.user_id} user={memberById(r.user_id)} size={14} className="ring-1 ring-surface dark:ring-zinc-900" />
                      ))}
                    </span>
                    <span className="text-[10px] tabular-nums faint">{timeAgo(seers[seers.length - 1].read_at)}</span>
                  </div>
                )}
              </div>
            </div>
          )]
          })
        })()}
        {typingUsers.length > 0 && (
          <div className="flex items-center animate-fade-in" aria-hidden="true">
            <div className="flex items-center gap-1 rounded-2xl rounded-bl-md bg-surface px-3.5 py-3 shadow-sm ring-1 ring-inset ring-line dark:bg-zinc-800 dark:ring-zinc-700/60">
              <span className="h-1.5 w-1.5 rounded-full bg-ink-3 animate-typing dark:bg-zinc-400" />
              <span className="h-1.5 w-1.5 rounded-full bg-ink-3 animate-typing [animation-delay:0.15s] dark:bg-zinc-400" />
              <span className="h-1.5 w-1.5 rounded-full bg-ink-3 animate-typing [animation-delay:0.3s] dark:bg-zinc-400" />
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {replyTo && (
        <div className="flex items-center justify-between gap-3 border-t border-line bg-brand-50/70 px-4 py-2 text-xs dark:border-zinc-800 dark:bg-brand-500/10">
          <span className="min-w-0 truncate">Replying to {displayName(replyTo.sender)}: {replyTo.body?.slice(0, 60)}</span>
          <button onClick={() => setReplyTo(null)} className="shrink-0 rounded-full px-1.5 text-sm leading-none opacity-60 transition-opacity hover:opacity-100">×</button>
        </div>
      )}
      {editing && (
        <div className="flex items-center justify-between gap-3 border-t border-amber-200/70 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-800 dark:border-amber-900/40 dark:bg-amber-950/30 dark:text-amber-200">
          <span>Editing message</span>
          <button onClick={() => { setEditing(null); setBody('') }} className="shrink-0 font-semibold transition-opacity hover:opacity-70">Cancel</button>
        </div>
      )}
      {file && (
        <div className="flex items-center justify-between gap-3 border-t border-line bg-surface-2/70 px-4 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-800/60">
          <span className="inline-flex min-w-0 items-center gap-1.5 truncate"><IconPaperclip size={13} /> {file.name} ({Math.round(file.size / 1024)} KB)</span>
          <button onClick={() => setFile(null)} className="shrink-0 rounded-full px-1.5 text-sm leading-none opacity-60 transition-opacity hover:opacity-100">×</button>
        </div>
      )}
      {panel && (
        <div className="border-t border-line bg-surface px-3 pb-3 pt-2 animate-slide-up dark:border-zinc-800 dark:bg-zinc-900">
          <div className="mb-2 flex gap-1 rounded-full bg-surface-2 p-1 dark:bg-zinc-800/70">
            {([['emoji', '😀 Emoji'], ['stickers', '🎨 Stickers'], ['gif', 'GIF'], ['reels', '🎬 Reels']] as const).map(([key, label]) => (
              <button key={key} type="button" onClick={() => setPanel(key)}
                className={`tab-btn flex-1 ${panel === key ? 'tab-btn-active' : ''}`}>{label}</button>
            ))}
            <button type="button" onClick={() => setPanel(null)} aria-label="Close panel"
              className="ml-auto grid h-8 w-8 shrink-0 place-items-center rounded-full text-lg leading-none opacity-60 transition-opacity hover:opacity-100">×</button>
          </div>
          {panel === 'emoji' && (
            <div className="grid max-h-44 grid-cols-8 gap-1 overflow-y-auto sm:grid-cols-10">
              {EMOJIS.map((e) => (
                <button key={e} type="button" onClick={() => { onType(body + e); inputRef.current?.focus() }}
                  className="grid h-10 place-items-center rounded-xl text-2xl transition-transform hover:scale-125 hover:bg-surface-2 active:scale-95 dark:hover:bg-zinc-800">{e}</button>
              ))}
            </div>
          )}
          {panel === 'stickers' && (
            <div className="grid max-h-52 grid-cols-4 gap-2 overflow-y-auto sm:grid-cols-6">
              {STICKERS.map((s) => (
                <button key={s.id} type="button" title={s.label} aria-label={s.label}
                  onClick={() => sendSticker(s.id)}
                  className="grid aspect-square place-items-center rounded-3xl bg-gradient-to-br from-brand-500/10 via-accent-500/10 to-transparent text-5xl transition-transform hover:scale-110 active:scale-95">
                  {s.emoji}
                </button>
              ))}
            </div>
          )}
          {panel === 'reels' && (
            pickerReels === null ? <Spinner /> : pickerReels.length === 0 ? (
              <p className="py-8 text-center text-sm muted">No saved or liked reels yet — save or like a reel, then send it here.</p>
            ) : (
              <div className="grid max-h-64 grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4">
                {pickerReels.map((post) => {
                  const media = post.media?.find((md) => md.kind === 'video')
                  return (
                    <button key={post.id} type="button" onClick={() => void sendSharedPost(post)}
                      aria-label={`Send reel by @${post.author?.username ?? ''}`}
                      className="group relative overflow-hidden rounded-2xl bg-zinc-900 ring-1 ring-black/10 transition-transform hover:scale-[1.03] active:scale-95 dark:ring-white/10">
                      {media?.thumbnail_url
                        ? <img src={mediaUrl(media.thumbnail_url)} alt="" className="aspect-[3/4] w-full object-cover" loading="lazy" draggable={false} />
                        : <video src={mediaUrl(media?.url)} muted playsInline preload="metadata" className="aspect-[3/4] w-full object-cover" />}
                      <span className="absolute inset-0 grid place-items-center text-white"><span className="grid h-9 w-9 place-items-center rounded-full bg-black/45 backdrop-blur-sm"><IconPlay size={16} /></span></span>
                      <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/65 to-transparent px-2 pb-1.5 pt-5 text-left text-[11px] font-medium text-white">@{post.author?.username}</span>
                    </button>
                  )
                })}
              </div>
            )
          )}
          {panel === 'gif' && (
            <div className="space-y-2.5">
              <GifPicker onPick={(gif: GifItem) => void sendGifUrl(gif.url)} />
              <div className="flex gap-2">
                <input value={gifUrl} onChange={(e) => setGifUrl(e.target.value)}
                  placeholder="Or paste a Tenor/Giphy GIF link…"
                  className="min-w-0 flex-1 rounded-full border border-transparent bg-surface-2 px-4 py-2.5 text-sm outline-none focus:border-brand-500 focus:ring-4 focus:ring-brand-500/15 dark:bg-zinc-800" />
                <button type="button" onClick={() => void sendGifUrl()} disabled={!gifUrl.trim()} className="btn-primary shrink-0 !px-4 !py-2.5">Send GIF</button>
              </div>
              <label className="btn-secondary flex w-full cursor-pointer items-center justify-center !py-2.5">
                Upload a GIF from your device
                <input type="file" className="hidden" accept="image/gif"
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) void sendGifFile(f); e.target.value = '' }} />
              </label>
            </div>
          )}
        </div>
      )}
      <form onSubmit={submit} className="glass flex shrink-0 items-center gap-1.5 border-t border-line p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-zinc-800 sm:gap-2">
        <button type="button" onClick={() => setPanel(panel ? null : 'emoji')}
          title="Emoji, stickers & GIFs" aria-label="Emoji, stickers and GIFs"
          className={`grid h-10 w-10 shrink-0 place-items-center rounded-full text-xl transition-all hover:bg-brand-50 active:scale-95 dark:hover:bg-brand-500/10 ${panel ? 'bg-brand-50 dark:bg-brand-500/10' : ''}`}>😀</button>
        <label className="icon-btn shrink-0 cursor-pointer hover:bg-brand-50 hover:text-brand-600 dark:hover:bg-brand-500/10 dark:hover:text-brand-400" title="Attach media">
          <IconPaperclip size={20} />
          <input type="file" className="hidden" accept="image/*,video/*,audio/*,.pdf,.txt,.zip"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <div className="relative min-w-0 flex-1">
          <input ref={inputRef} value={body} onChange={mention.onChange}
            onKeyDown={mention.onKeyDown} onBlur={mention.onBlur} placeholder="Type a message…"
            className="w-full rounded-full border border-transparent bg-surface-2 px-4 py-2.5 text-sm text-ink placeholder:text-ink-3 outline-none transition-all duration-150 focus:border-brand-500 focus:bg-surface focus:ring-4 focus:ring-brand-500/15 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:bg-zinc-900" />
          {mention.dropdown}
        </div>
        <button className="btn-primary shrink-0 !px-5 !py-2.5"
          disabled={!body.trim() && !file}>{editing ? 'Save' : 'Send'}</button>
      </form>
      {reportMsg && (
        <ReportDialog targetType="message" targetId={reportMsg.id}
          ownerId={reportMsg.sender_id}
          ownerName={displayName(memberById(reportMsg.sender_id))}
          onClose={() => setReportMsg(null)} />
      )}
    </div>
  )
}
