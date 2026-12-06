import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api, displayName } from '../lib/api'
import type { Conversation, User } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import ChatWindow from '../components/ChatWindow'
import { onSocket } from '../lib/socket'
import { NameWithBadge, Avatar, EmptyState, Modal, Spinner, normalizePage, timeAgo } from '../components/ui'
import { IconBellOff, IconChat, IconCheck, IconPin } from '../components/icons'

export default function Messages() {
  const [params, setParams] = useSearchParams()
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [newChat, setNewChat] = useState(false)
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
    return off
  }, [selectedId])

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

  return (
    <div className="mx-auto flex max-w-6xl gap-4 px-3 py-4 animate-fade-in sm:px-4 sm:py-5">
      <aside className={`w-full md:w-80 shrink-0 ${selected ? 'hidden md:block' : ''}`}>
        <div className="card overflow-hidden">
          <div className="flex items-center justify-between px-4 pb-2 pt-4">
            <h1 className="section-title !text-lg">Messages</h1>
            <button onClick={() => setNewChat(true)} className="btn-primary !px-3.5 !py-1.5 !text-xs">+ New</button>
          </div>
          <div className="px-4 pb-2">
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search conversations…"
              className="w-full rounded-full border border-transparent bg-surface-2 px-4 py-2.5 text-sm text-ink placeholder:text-ink-3 outline-none transition-all duration-150 focus:border-brand-500 focus:bg-surface focus:ring-4 focus:ring-brand-500/15 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:bg-zinc-900" />
          </div>
          {loading ? <Spinner /> : filtered.length === 0 ? (
            <div className="p-4"><EmptyState title="No conversations" body="Start a new chat to get going." /></div>
          ) : (
            <ul className="max-h-[70vh] space-y-0.5 overflow-y-auto pb-2">
              {filtered.map((c) => {
                const other = c.other_user ?? c.members?.find((m) => m.id !== user?.id)
                return (
                  <li key={c.id}>
                    <button onClick={() => select(c.id)}
                      className={`mx-2 flex w-[calc(100%-1rem)] items-center gap-3 rounded-2xl px-3 py-3 text-left transition-colors hover:bg-surface-2 dark:hover:bg-zinc-800/70 ${selectedId === c.id ? 'bg-brand-50 ring-1 ring-inset ring-brand-100 hover:bg-brand-50 dark:bg-brand-500/10 dark:ring-brand-500/20 dark:hover:bg-brand-500/10' : ''}`}>
                      <Avatar user={other} size={44} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-semibold">{c.title || <NameWithBadge user={other} />}</span>
                          <span className="shrink-0 text-[11px] tabular-nums faint">{c.last_message ? timeAgo(c.last_message.created_at) : ''}</span>
                        </span>
                        <span className={`mt-0.5 block truncate text-sm ${(c.unread_count || 0) > 0 ? 'font-semibold text-ink dark:text-zinc-100' : 'muted'}`}>{c.last_message?.body || (c.last_message?.media_url ? 'Attachment' : 'No messages yet')}</span>
                      </span>
                      {(c.unread_count || 0) > 0 && (
                        <span className="badge-count shrink-0 tabular-nums">{c.unread_count}</span>
                      )}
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

      <main className={`flex-1 min-w-0 ${selected ? '' : 'hidden md:block'}`}>
        <div className="card h-[75vh] overflow-hidden">
          {selected ? (
            <>
              <button onClick={() => setSelectedId(null)} className="link px-4 pt-3 text-sm md:hidden">← Back to conversations</button>
              <ChatWindow key={selected.id} conversation={selected} />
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
        <button onClick={() => setGroupMode(false)} className={`tab-btn ${!groupMode ? 'tab-btn-active' : ''}`}>Direct</button>
        <button onClick={() => setGroupMode(true)} className={`tab-btn ${groupMode ? 'tab-btn-active' : ''}`}>Group chat</button>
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
