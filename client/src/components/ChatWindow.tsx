import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, ApiError, displayName, mediaUrl, UploadTimeoutError } from '../lib/api'
import type { Conversation, Message } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { getSocket, onSocket, sendMessage, sendTyping, markRead } from '../lib/socket'
import { useCall } from '../context/CallContext'
import { NameWithBadge, Avatar, Spinner, timeAgo, normalizePage } from './ui'
import { useMentionAutocomplete } from './MentionAutocomplete'
import { IconArchive, IconBellOff, IconPaperclip, IconPhone, IconPin, IconVideo } from './icons'

const REACTIONS = ['❤️', '👍', '😂', '😮', '😢', '😡']

export default function ChatWindow({ conversation }: { conversation: Conversation }) {
  const [messages, setMessages] = useState<Message[]>([])
  const [loading, setLoading] = useState(true)
  const [body, setBody] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [typingUsers, setTypingUsers] = useState<number[]>([])
  const [replyTo, setReplyTo] = useState<Message | null>(null)
  const [editing, setEditing] = useState<Message | null>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const typingTimer = useRef<number | null>(null)
  const { user } = useAuth()
  const { toast } = useToast()
  const { startCall } = useCall()

  const other = conversation.other_user
    ?? conversation.members?.find((m) => m.id !== user?.id)

  const load = async () => {
    setLoading(true)
    try {
      const data = await api.messages(conversation.id)
      const { items } = normalizePage<Message>(data)
      setMessages([...items].reverse())
      await api.markRead(conversation.id).catch(() => {})
      markRead(conversation.id)
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not load messages', 'error') }
    finally { setLoading(false) }
  }

  useEffect(() => { load(); setTypingUsers([]); setReplyTo(null) }, [conversation.id])
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages])

  useEffect(() => {
    const offNew = onSocket('message:new', (raw) => {
      const m = raw as Message
      if (m.conversation_id === conversation.id) {
        setMessages((ms) => (ms.some((x) => x.id === m.id) ? ms : [...ms, m]))
        markRead(conversation.id)
      }
    })
    const offUpd = onSocket('message:updated', (raw) => {
      const m = raw as Message
      if (m.conversation_id === conversation.id) setMessages((ms) => ms.map((x) => x.id === m.id ? m : x))
    })
    const offDel = onSocket('message:deleted', (p) => {
      if (p.conversationId === conversation.id) setMessages((ms) => ms.filter((x) => x.id !== p.id))
    })
    const offTyping = onSocket('typing', (p) => {
      if (p.conversationId !== conversation.id || p.userId === user?.id) return
      setTypingUsers((ts) => p.typing ? [...new Set([...ts, p.userId])] : ts.filter((id) => id !== p.userId))
    })
    return () => { offNew(); offUpd(); offDel(); offTyping() }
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
      sendMessage({ conversationId: conversation.id, body: snapBody, replyToId: snapReply?.id })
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
          const items = [...page.items].reverse()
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

  const react = async (m: Message, type: string) => {
    try {
      await api.reactMessage(m.id, type)
      setMessages((ms) => ms.map((x) => x.id === m.id
        ? { ...x, reactions: [...(x.reactions ?? []), { type, count: 1, mine: true }] } : x))
    } catch (err) { toast(err instanceof Error ? err.message : 'Reaction failed', 'error') }
  }

  const remove = async (m: Message) => {
    try { await api.deleteMessage(m.id); setMessages((ms) => ms.filter((x) => x.id !== m.id)) }
    catch (err) { toast(err instanceof Error ? err.message : 'Could not delete message', 'error') }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="glass flex items-center gap-3 border-b border-line px-4 py-3 dark:border-zinc-800">
        <Avatar user={other} size={40} link />
        <div className="min-w-0 flex-1">
          {other?.username && conversation.type !== 'group' ? (
            <Link to={`/profile/${other.username}`} className="block truncate text-[15px] font-semibold tracking-tight hover:underline hover:underline-offset-2">{conversation.title || <NameWithBadge user={other} />}</Link>
          ) : (
            <p className="truncate text-[15px] font-semibold tracking-tight">{conversation.title || <NameWithBadge user={other} />}</p>
          )}
          <p className={`text-xs ${typingUsers.length > 0 ? 'font-medium text-brand-600 dark:text-brand-400' : 'muted'}`}>
            {typingUsers.length > 0 ? 'typing…' : conversation.type === 'group' ? `${conversation.members?.length ?? 0} members` : 'Direct message'}
          </p>
        </div>
        <button onClick={() => startCall({ conversationId: conversation.id, kind: 'voice' })}
          title="Voice call"
          className="btn-ghost !px-3 !py-1.5 !text-xs text-brand-600 hover:bg-brand-50 hover:text-brand-700 dark:text-brand-400 dark:hover:bg-brand-500/10 dark:hover:text-brand-300"><IconPhone size={15} /> <span className="hidden sm:inline">Voice</span></button>
        <button onClick={() => startCall({ conversationId: conversation.id, kind: 'video' })}
          title="Video call"
          className="btn-ghost !px-3 !py-1.5 !text-xs text-brand-600 hover:bg-brand-50 hover:text-brand-700 dark:text-brand-400 dark:hover:bg-brand-500/10 dark:hover:text-brand-300"><IconVideo size={15} /> <span className="hidden sm:inline">Video</span></button>
        <button onClick={() => api.pinConversation(conversation.id).then(() => toast('Conversation pinned', 'success')).catch((e) => toast(e.message, 'error'))}
          className="btn-ghost !px-3 !py-1.5 !text-xs"><IconPin size={15} /> <span className="hidden sm:inline">Pin</span></button>
        <button onClick={() => api.muteConversation(conversation.id).then(() => toast('Conversation muted', 'success')).catch((e) => toast(e.message, 'error'))}
          className="btn-ghost !px-3 !py-1.5 !text-xs"><IconBellOff size={15} /> <span className="hidden sm:inline">Mute</span></button>
        <button onClick={() => api.archiveConversation(conversation.id).then(() => toast('Conversation archived', 'success')).catch((e) => toast(e.message, 'error'))}
          className="btn-ghost !px-3 !py-1.5 !text-xs"><IconArchive size={15} /> <span className="hidden sm:inline">Archive</span></button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto bg-surface-2/50 px-4 py-4 dark:bg-black/20">
        {loading ? <Spinner /> : messages.length === 0 ? (
          <p className="py-14 text-center text-sm muted animate-fade-in">No messages yet — say hello.</p>
        ) : messages.map((m) => {
          const mine = m.sender_id === user?.id
          return (
            <div key={m.id} className={`group flex ${mine ? 'justify-end' : 'justify-start'}`}>
              {!mine && <Avatar user={m.sender} size={28} className="mr-2 mt-1" link />}
              <div className={`max-w-[70%]`}>
                {m.deleted_at ? (
                  <p className={`rounded-2xl border border-dashed border-line px-3.5 py-2.5 text-sm italic faint dark:border-zinc-700 ${mine ? 'rounded-br-md' : 'rounded-bl-md'}`}>Message deleted</p>
                ) : (
                  <div className={`break-words rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${mine ? 'rounded-br-md bg-gradient-to-br from-brand-500 to-brand-600 text-white shadow-brand' : 'rounded-bl-md bg-surface text-ink shadow-sm ring-1 ring-inset ring-line dark:bg-zinc-800 dark:text-zinc-100 dark:ring-zinc-700/60'}`}>
                    {m.reply_to_id && <p className="mb-1.5 rounded-lg bg-black/10 px-2 py-1 text-xs opacity-90 dark:bg-white/10">↩ Replying to a message</p>}
                    {m.media_url && (m.media_kind === 'image'
                      ? <img src={mediaUrl(m.media_url)} alt="" className="mb-1.5 max-h-64 rounded-xl ring-1 ring-black/5 dark:ring-white/10" />
                      : m.media_kind === 'video'
                        ? <video src={mediaUrl(m.media_url)} controls className="mb-1.5 max-h-64 rounded-xl ring-1 ring-black/5 dark:ring-white/10" />
                        : <a href={mediaUrl(m.media_url)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 font-medium underline underline-offset-2"><IconPaperclip size={14} /> Attachment</a>)}
                    {m.body && <p>{m.body}</p>}
                    {m.edited_at && <span className="text-[10px] opacity-70"> (edited)</span>}
                  </div>
                )}
                {(m.reactions ?? []).length > 0 && (
                  <div className={`mt-1.5 flex flex-wrap gap-1 text-xs ${mine ? 'justify-end' : ''}`}>{m.reactions!.map((r, i) => <span key={i} className="rounded-full bg-surface px-1.5 py-0.5 shadow-sm ring-1 ring-inset ring-line dark:bg-zinc-800 dark:ring-zinc-700/60">{r.type}</span>)}</div>
                )}
                <div className={`mt-1 flex items-center gap-2 text-[11px] tabular-nums faint ${mine ? 'justify-end' : ''}`}>
                  <span>{timeAgo(m.created_at)}</span>
                  {!m.deleted_at && (
                    <>
                      <span className="hidden items-center gap-1.5 rounded-full bg-surface px-2 py-0.5 shadow-sm ring-1 ring-inset ring-line group-hover:inline-flex dark:bg-zinc-800 dark:ring-zinc-700/60">
                        {REACTIONS.slice(0, 3).map((r) => (
                          <button key={r} onClick={() => react(m, r)} className="transition-transform hover:scale-125 active:scale-95">{r}</button>
                        ))}
                        <button onClick={() => setReplyTo(m)} className="font-medium transition-colors hover:text-brand-600 dark:hover:text-brand-400">Reply</button>
                        {mine && <button onClick={() => { setEditing(m); setBody(m.body ?? '') }} className="font-medium transition-colors hover:text-brand-600 dark:hover:text-brand-400">Edit</button>}
                        {mine && <button onClick={() => remove(m)} className="font-medium transition-colors hover:text-rose-600 dark:hover:text-rose-400">Delete</button>}
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>
          )
        })}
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
      <form onSubmit={submit} className="glass flex items-center gap-2 border-t border-line p-3 dark:border-zinc-800">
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
    </div>
  )
}
