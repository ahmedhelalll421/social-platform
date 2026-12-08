import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api, displayName } from '../lib/api'
import type { CallHistoryItem, Conversation, User } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import ChatWindow from '../components/ChatWindow'
import { onSocket } from '../lib/socket'
import { NameWithBadge, Avatar, PresenceDot, EmptyState, Modal, Spinner, normalizePage, timeAgo } from '../components/ui'
import { IconBellOff, IconChat, IconCheck, IconPhone, IconPin, IconVideo } from '../components/icons'
import { useCall } from '../context/CallContext'

export default function Messages() {
  const [params, setParams] = useSearchParams()
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [newChat, setNewChat] = useState(false)
  const [tab, setTab] = useState<'chats' | 'calls'>('chats')
  const [calls, setCalls] = useState<CallHistoryItem[]>([])
  const [callsLoading, setCallsLoading] = useState(false)
  const { startCall, openIncomingCall, rejoinActiveCall, incoming, active } = useCall()
  const [typingByConv, setTypingByConv] = useState<Record<number, number[]>>({})
  const [selectedId, setSelectedId] = useState<number | null>(() => {
    const c = params.get('c')
    return c ? Number(c) : null
  })
  const { user } = useAuth()
  const { toast } = useToast()

  const load = async () => {
    setLoading(true)
    try { setConversations(normalizePage<Conversation>(await api.conversations()).items) }
    catch (e) { toast(e instanceof Error ? e.message : 'Could not load conversations', 'error') }
    finally { setLoading(false) }
  }
  useEffect(() => { load() }, [])

  useEffect(() => {
    const off = onSocket('message:new', (raw) => {
      const m = raw as { conversation_id: number; body?: string }
      setConversations((cs) => {
        const idx = cs.findIndex((c) => c.id === m.conversation_id)
        if (idx === -1) { load(); return cs }
        const copy = [...cs]
        const [conv] = copy.splice(idx, 1)
        copy.unshift({ ...conv, last_message: m as never, unread_count: (conv.unread_count || 0) + (selectedId === conv.id ? 0 : 1) })
        return copy
      })
    })
    const offPresence = onSocket('presence', (p) => {
      setConversations((cs) => cs.map((c) => ({
        ...c,
        members: c.members?.map((m) => (m.id === p.userId ? { ...m, online: p.online, last_seen_at: p.lastSeenAt ?? m.last_seen_at } : m)),
        other_user: c.other_user?.id === p.userId
          ? { ...c.other_user, online: p.online, last_seen_at: p.lastSeenAt ?? c.other_user.last_seen_at }
          : c.other_user,
      })))
    })
    const offTyping = onSocket('typing', (p) => {
      if (p.userId === user?.id) return
      setTypingByConv((cur) => {
        const list = cur[p.conversationId] ?? []
        const next = p.typing ? [...new Set([...list, p.userId])] : list.filter((id) => id !== p.userId)
        return { ...cur, [p.conversationId]: next }
      })
    })
    const offRead = onSocket('message:read', (p) => {
      if (p.userId === user?.id) return
      setConversations((cs) => cs.map((c) => {
        if (c.id !== p.conversationId || !c.last_message) return c
        const readBy = c.last_message.readBy ?? []
        if (readBy.some((r) => r.user_id === p.userId)) return c
        return { ...c, last_message: { ...c.last_message, readBy: [...readBy, { user_id: p.userId, read_at: p.readAt }] } }
      }))
    })
    return () => { off(); offPresence(); offRead(); offTyping() }
  }, [selectedId, user?.id])

  const loadCalls = useCallback(async (showSpinner = false) => {
    if (showSpinner) setCallsLoading(true)
    try { setCalls(normalizePage<CallHistoryItem>(await api.callHistory()).items) }
    catch (e) { if (showSpinner) toast(e instanceof Error ? e.message : 'Could not load calls', 'error') }
    finally { if (showSpinner) setCallsLoading(false) }
  }, [toast])

  useEffect(() => {
    if (tab !== 'calls') return
    loadCalls(true)
  }, [tab, loadCalls])

  // Calls list stays live: socket call events, window focus, and tab
  // visibility all refresh it, so a ringing row appears/disappears
  // without a manual reload.
  const tabRef = useRef(tab)
  tabRef.current = tab
  useEffect(() => {
    let timer: number | undefined
    const refresh = () => {
      if (tabRef.current !== 'calls') return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => loadCalls(false), 300)
    }
    const offs = [
      onSocket('call:incoming', refresh),
      onSocket('call:accepted', refresh),
      onSocket('call:rejected', refresh),
      onSocket('call:ended', refresh),
    ]
    const onVis = () => { if (document.visibilityState === 'visible') refresh() }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      offs.forEach((off) => off())
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', onVis)
      window.clearTimeout(timer)
    }
  }, [loadCalls])

  const selected = conversations.find((c) => c.id === selectedId) ?? null
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return conversations
    return conversations.filter((c) => {
      const name = (c.title || displayName(c.other_user ?? c.members?.find((m) => m.id !== user?.id))).toLowerCase()
      return name.includes(q) || (c.last_message?.body ?? '').toLowerCase().includes(q)
    })
  }, [conversations, search, user?.id])

  const select = (id: number) => {
    setSelectedId(id)
    setParams({ c: String(id) }, { replace: true })
    setConversations((cs) => cs.map((c) => c.id === id ? { ...c, unread_count: 0 } : c))
  }

  // Calls-tab row tap (Messenger-like): ringing incoming opens the
  // Accept/Decline overlay, an ongoing call returns to its screen, and
  // past calls open the conversation. Never a silent no-op.
  const onCallRowTap = async (c: CallHistoryItem, otherP?: { userId: number; username: string; displayName?: string | null; avatarUrl?: string | null }) => {
    const peerName = otherP?.displayName || otherP?.username
    try {
      if (c.status === 'ringing' && c.direction === 'incoming') {
        if (incoming?.callId === c.id) return // overlay already up
        // Re-check fresh status: it may have ended since the list loaded.
        const fresh = await api.getCall(c.id).catch(() => null)
        if (!fresh || fresh.status !== 'ringing') {
          toast('This call has already ended', 'info')
          loadCalls(false)
          return
        }
        openIncomingCall({
          callId: c.id,
          conversationId: c.conversationId,
          initiatorId: c.initiatorId,
          kind: c.kind,
          initiator: c.initiator ?? (otherP ? { id: otherP.userId, username: otherP.username, display_name: otherP.displayName, avatar_url: otherP.avatarUrl } : undefined),
        })
        return
      }
      if (c.status === 'active' || c.status === 'ringing') {
        if (active?.callId === c.id) return // in-call screen already up
        rejoinActiveCall({
          callId: c.id, conversationId: c.conversationId, kind: c.kind,
          peerName, peerAvatar: otherP?.avatarUrl,
          isInitiator: c.initiatorId === user?.id,
        })
        return
      }
      // Past call: open the conversation with that person.
      let conversationId = c.conversationId
      if (!conversationId && otherP) {
        const conv = await api.createConversation({ userId: otherP.userId })
        conversationId = conv.id
        setConversations((cs) => (cs.some((x) => x.id === conv.id) ? cs : [conv, ...cs]))
      }
      if (!conversationId) {
        toast('Conversation not found', 'error')
        return
      }
      if (!conversations.some((x) => x.id === conversationId)) await load()
      setTab('chats')
      select(conversationId)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not open this call', 'error')
    }
  }

  return (
    <div className="mx-auto flex h-[calc(100dvh-9.75rem-env(safe-area-inset-bottom))] max-w-6xl gap-4 px-3 py-4 animate-fade-in sm:px-4 lg:h-[calc(100dvh-2.5rem)] lg:py-5">
      <aside className={`h-full min-h-0 w-full md:w-80 shrink-0 ${selected ? 'hidden md:block' : ''}`}>
        <div className="card flex h-full min-h-0 flex-col overflow-hidden">
          <div className="flex items-center justify-between px-4 pb-2 pt-4">
            <h1 className="section-title !text-lg">Messages</h1>
            <button onClick={() => setNewChat(true)} className="btn-primary !px-3.5 !py-1.5 !text-xs">+ New</button>
          </div>
          <div className="px-4 pb-2">
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search conversations…"
              className="w-full rounded-full border border-transparent bg-surface-2 px-4 py-2.5 text-sm text-ink placeholder:text-ink-3 outline-none transition-all duration-150 focus:border-brand-500 focus:bg-surface focus:ring-4 focus:ring-brand-500/15 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:bg-zinc-900" />
          </div>
          <div className="mx-4 mb-2 flex gap-1 rounded-full bg-surface-2 p-1 dark:bg-zinc-800/70">
            <button onClick={() => setTab('chats')} className={`tab-btn flex-1 ${tab === 'chats' ? 'tab-btn-active' : ''}`}>Chats</button>
            <button onClick={() => setTab('calls')} className={`tab-btn flex-1 ${tab === 'calls' ? 'tab-btn-active' : ''}`}>Calls</button>
          </div>
          {tab === 'calls' ? (
            callsLoading ? <Spinner /> : calls.length === 0 ? (
              <div className="p-4"><EmptyState title="No calls yet" body="Voice and video calls will appear here." /></div>
            ) : (
              <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto pb-2">
                {calls.map((c) => {
                  const otherP = c.participants.find((x) => x.userId !== user?.id) ?? (c.initiator && c.initiator.id !== user?.id ? { userId: c.initiator.id, username: c.initiator.username, displayName: c.initiator.display_name, avatarUrl: c.initiator.avatar_url } : undefined)
                  const missed = c.status === 'missed' && c.direction === 'incoming'
                  const ringing = c.status === 'ringing'
                  const ringingIncoming = ringing && c.direction === 'incoming'
                  const label = ringing
                    ? (ringingIncoming ? 'Ringing… Tap to answer' : 'Calling…')
                    : c.status === 'active' ? 'Ongoing call'
                    : c.status === 'missed'
                    ? (c.direction === 'outgoing' ? 'No answer' : 'Missed')
                    : c.status === 'rejected' ? 'Declined'
                    : c.direction === 'outgoing' ? 'Outgoing' : 'Incoming'
                  return (
                    <li key={c.id} className="animate-list-in">
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => onCallRowTap(c, otherP)}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onCallRowTap(c, otherP) } }}
                        className={`mx-2 flex w-[calc(100%-1rem)] cursor-pointer items-center gap-3 rounded-2xl px-3 py-3 text-left transition-colors hover:bg-surface-2 active:scale-[0.99] dark:hover:bg-zinc-800/70 ${ringingIncoming ? 'bg-brand-50 ring-1 ring-inset ring-brand-200 dark:bg-brand-500/10 dark:ring-brand-500/30' : ''}`}>
                        <span className={`relative shrink-0 rounded-full ${ringingIncoming ? 'animate-pulse ring-2 ring-brand-500 ring-offset-2 ring-offset-transparent' : ''}`}>
                          <Avatar user={otherP ? { id: otherP.userId, username: otherP.username, display_name: otherP.displayName, avatar_url: otherP.avatarUrl } : undefined} size={44} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className={`block truncate text-sm font-semibold ${missed ? 'text-rose-600 dark:text-rose-400' : ''}`}>
                            {otherP?.displayName || otherP?.username || 'Unknown'}
                          </span>
                          <span className={`mt-0.5 flex items-center gap-1 text-sm ${missed ? 'font-medium text-rose-600 dark:text-rose-400' : ringingIncoming ? 'font-semibold text-brand-600 dark:text-brand-400' : 'muted'}`}>
                            {c.kind === 'video' ? <IconVideo size={13} /> : <IconPhone size={13} className={missed ? 'rotate-[135deg]' : ''} />}
                            {ringing || c.status === 'active'
                              ? label
                              : `${label} ${c.kind} call${c.durationSec != null ? ` · ${Math.floor(c.durationSec / 60)}m ${c.durationSec % 60}s` : ''} · ${timeAgo(c.startedAt)}`}
                          </span>
                        </span>
                        {!ringing && c.status !== 'active' && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation()
                              if (c.conversationId) startCall({ conversationId: c.conversationId, kind: c.kind, peerName: otherP?.displayName || otherP?.username, peerAvatar: otherP?.avatarUrl })
                              else if (otherP) startCall({ userId: otherP.userId, kind: c.kind, peerName: otherP.displayName || otherP.username, peerAvatar: otherP.avatarUrl })
                              else toast('Cannot call back', 'error')
                            }}
                            title="Call back"
                            className="icon-btn shrink-0 text-brand-600 transition-transform hover:scale-110 active:scale-95 dark:text-brand-400">
                            {c.kind === 'video' ? <IconVideo size={18} /> : <IconPhone size={18} />}
                          </button>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )
          ) : loading ? <Spinner /> : filtered.length === 0 ? (
            <div className="p-4"><EmptyState title="No conversations" body="Start a new chat to get going." /></div>
          ) : (
            <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto pb-2">
              {filtered.map((c) => {
                const other = c.other_user ?? c.members?.find((m) => m.id !== user?.id)
                return (
                  <li key={c.id} className="animate-list-in">
                    <button onClick={() => select(c.id)}
                      className={`mx-2 flex w-[calc(100%-1rem)] items-center gap-3 rounded-2xl px-3 py-3 text-left transition-colors hover:bg-surface-2 dark:hover:bg-zinc-800/70 ${selectedId === c.id ? 'bg-brand-50 ring-1 ring-inset ring-brand-100 hover:bg-brand-50 dark:bg-brand-500/10 dark:ring-brand-500/20 dark:hover:bg-brand-500/10' : ''}`}>
                      <span className="relative shrink-0">
                        <Avatar user={other} size={44} />
                        {c.type !== 'group' && <PresenceDot online={other?.online} size={13} />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-semibold">{c.title || <NameWithBadge user={other} />}</span>
                          <span className="shrink-0 text-[11px] tabular-nums faint">{c.last_message ? timeAgo(c.last_message.created_at) : ''}</span>
                        </span>
                        {(typingByConv[c.id]?.length ?? 0) > 0 ? (
                          <span className="mt-0.5 flex items-center gap-1.5 truncate text-sm font-medium text-brand-600 dark:text-brand-400">
                            typing
                            <span className="flex shrink-0 items-center gap-0.5" aria-hidden="true">
                              <span className="h-1 w-1 rounded-full bg-brand-500 animate-typing" />
                              <span className="h-1 w-1 rounded-full bg-brand-500 animate-typing [animation-delay:0.15s]" />
                              <span className="h-1 w-1 rounded-full bg-brand-500 animate-typing [animation-delay:0.3s]" />
                            </span>
                          </span>
                        ) : (
                        <span className={`mt-0.5 block truncate text-sm ${(c.unread_count || 0) > 0 ? 'font-semibold text-ink dark:text-zinc-100' : 'muted'}`}>
                          {c.last_message?.kind === 'call'
                            ? (c.last_message.call?.status === 'missed' ? '📞 Missed call' : '📞 Call')
                            : c.last_message?.kind === 'sticker' ? '🎨 Sticker'
                            : c.last_message?.kind === 'gif' ? 'GIF'
                            : c.last_message?.kind === 'post_share'
                              ? `${c.last_message.sender_id === user?.id ? 'You sent a reel' : 'Sent a reel'}${c.last_message.body ? `: ${c.last_message.body}` : ''}`
                            : c.last_message
                              ? `${c.last_message.sender_id === user?.id ? 'You: ' : ''}${c.last_message.body || (c.last_message.media_url ? 'Attachment' : '')}`
                              : 'No messages yet'}
                        </span>
                        )}
                      </span>
                      {(c.unread_count || 0) > 0 ? (
                        <span className="badge-count shrink-0 tabular-nums animate-reaction-pop">{c.unread_count}</span>
                      ) : c.last_message?.sender_id === user?.id
                        && (c.last_message?.readBy ?? []).some((r) => r.user_id !== user?.id) ? (
                        <span title="Seen" className="flex shrink-0 items-center gap-1 animate-seen-in">
                          <span className="text-xs font-semibold text-sky-500">✓✓</span>
                          <Avatar user={other} size={16} />
                        </span>
                      ) : null}
                      {c.pinned ? <IconPin size={13} className="shrink-0 faint" /> : null}
                      {c.muted ? <IconBellOff size={13} className="shrink-0 faint" /> : null}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </aside>

      <main className={`h-full min-h-0 flex-1 min-w-0 ${selected ? '' : 'hidden md:block'}`}>
        <div className="card flex h-full min-h-0 flex-col overflow-hidden">
          {selected ? (
            <>
              <button onClick={() => setSelectedId(null)} className="link shrink-0 px-4 pb-1 pt-3 text-start text-sm md:hidden">← Back to conversations</button>
              <div className="min-h-0 flex-1">
                <ChatWindow key={selected.id} conversation={selected} />
              </div>
            </>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
              <p className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-brand-50 text-brand-600 shadow-sm ring-1 ring-inset ring-brand-100 dark:bg-brand-500/10 dark:text-brand-400 dark:ring-brand-500/20"><IconChat size={28} /></p>
              <p className="section-title">Pick a conversation</p>
              <p className="text-sm muted">Or start a new one with someone you follow.</p>
              <button onClick={() => setNewChat(true)} className="mt-2 btn-primary">New message</button>
            </div>
          )}
        </div>
      </main>

      {newChat && <NewChatModal onClose={() => setNewChat(false)} onCreated={(c) => { setNewChat(false); setConversations((cs) => [c, ...cs]); select(c.id) }} />}
    </div>
  )
}

function NewChatModal({ onClose, onCreated }: { onClose: () => void; onCreated: (c: Conversation) => void }) {
  const [q, setQ] = useState('')
  const [results, setResults] = useState<User[]>([])
  const [groupMode, setGroupMode] = useState(false)
  const [picked, setPicked] = useState<User[]>([])
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const { toast } = useToast()

  useEffect(() => {
    if (!q.trim()) { setResults([]); return }
    const t = window.setTimeout(() => {
      api.searchUsers(q.trim()).then((d) => setResults(normalizePage<User>(d).items)).catch(() => {})
    }, 300)
    return () => window.clearTimeout(t)
  }, [q])

  const create = async (u: User) => {
    if (groupMode) {
      setPicked((ps) => ps.some((p) => p.id === u.id) ? ps : [...ps, u])
      return
    }
    setBusy(true)
    try { onCreated(await api.createConversation({ userId: u.id })) }
    catch (e) { toast(e instanceof Error ? e.message : 'Could not start chat', 'error') }
    finally { setBusy(false) }
  }

  const createGroup = async () => {
    if (picked.length < 2) { toast('Pick at least 2 people for a group chat', 'error'); return }
    setBusy(true)
    try { onCreated(await api.createConversation({ userIds: picked.map((p) => p.id), title: title.trim() || undefined })) }
    catch (e) { toast(e instanceof Error ? e.message : 'Could not create group chat', 'error') }
    finally { setBusy(false) }
  }

  return (
    <Modal title="New message" onClose={onClose}>
      <div className="mb-3 flex gap-1 rounded-full bg-surface-2 p-1 dark:bg-zinc-800/70">
        <button onClick={() => setGroupMode(false)} className={`tab-btn flex-1 ${!groupMode ? 'tab-btn-active' : ''}`}>Direct</button>
        <button onClick={() => setGroupMode(true)} className={`tab-btn flex-1 ${groupMode ? 'tab-btn-active' : ''}`}>Group chat</button>
      </div>
      {groupMode && (
        <>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Group name (optional)"
            className="mb-2 w-full input" />
          {picked.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {picked.map((p) => (
                <span key={p.id} className="chip !px-2.5 !py-1 !text-xs">
                  {displayName(p)} <button onClick={() => setPicked(picked.filter((x) => x.id !== p.id))} className="opacity-60 transition-opacity hover:opacity-100">×</button>
                </span>
              ))}
            </div>
          )}
        </>
      )}
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people…"
        className="w-full input" />
      <ul className="mt-3 space-y-1">
        {results.map((u) => (
          <li key={u.id}>
            <button disabled={busy} onClick={() => create(u)} className="flex w-full items-center gap-3 rounded-2xl px-2.5 py-2 text-left transition-colors hover:bg-surface-2 active:scale-[0.99] dark:hover:bg-zinc-800/70">
              <Avatar user={u} size={40} />
              <span>
                <span className="block text-sm font-semibold"><NameWithBadge user={u} /></span>
                <span className="block text-xs muted">@{u.username}</span>
              </span>
              {groupMode && picked.some((p) => p.id === u.id) && <span className="ml-auto flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-gradient-to-b from-brand-500 to-brand-600 text-white shadow-brand"><IconCheck size={13} /></span>}
            </button>
          </li>
        ))}
        {q.trim() && results.length === 0 && <li className="text-sm muted">No people found.</li>}
      </ul>
      {groupMode && (
        <button disabled={busy || picked.length < 2} onClick={createGroup}
          className="mt-4 btn-primary w-full !py-2.5">
          Create group chat ({picked.length} selected)
        </button>
      )}
    </Modal>
  )
}
