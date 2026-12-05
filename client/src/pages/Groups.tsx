import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import { compressImage } from '../lib/image'
import type { Group, Page, User } from '../lib/types'
import GroupCard from '../components/GroupCard'
import { Avatar, EmptyState, ErrorState, Modal, Spinner, normalizePage } from '../components/ui'
import { useToast } from '../context/ToastContext'

export default function Groups() {
  const [groups, setGroups] = useState<Group[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [creating, setCreating] = useState(false)
  const { toast } = useToast()

  const load = async () => {
    setLoading(true)
    try { setGroups(normalizePage<Group>(await api.listGroups()).items); setError('') }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not load groups') }
    finally { setLoading(false) }
  }
  useEffect(() => { load() }, [])

  return (
    <div className="mx-auto max-w-5xl animate-fade-in px-3 py-4 sm:px-4 sm:py-6">
      <div className="mb-5 flex items-center justify-between gap-3">
        <h1 className="page-title">Groups</h1>
        <button onClick={() => setCreating(true)} className="btn-primary">+ Create group</button>
      </div>
      {loading ? <Spinner label="Loading groups…" />
        : error ? <ErrorState message={error} onRetry={load} />
        : groups.length === 0 ? <EmptyState title="No groups yet" body="Create the first group and invite your friends." action={<button onClick={() => setCreating(true)} className="btn-primary">Create group</button>} />
        : <div className="grid gap-4 sm:grid-cols-2 sm:gap-5 lg:grid-cols-3">{groups.map((g) => <GroupCard key={g.id} group={g} />)}</div>}
      {creating && <CreateGroupModal onClose={() => setCreating(false)} onCreated={(g) => { setGroups((gs) => [g, ...gs]); setCreating(false); toast('Group created', 'success') }} />}
    </div>
  )
}

export function CreateGroupModal({ onClose, onCreated }: { onClose: () => void; onCreated: (g: Group) => void }) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [privacy, setPrivacy] = useState<'public' | 'private' | 'hidden'>('public')
  const [coverFile, setCoverFile] = useState<File | null>(null)
  const [coverPreview, setCoverPreview] = useState<string | null>(null)
  const [coverStatus, setCoverStatus] = useState('')
  const [rulesText, setRulesText] = useState('')
  const [inviteQuery, setInviteQuery] = useState('')
  const [inviteResults, setInviteResults] = useState<User[]>([])
  const [invites, setInvites] = useState<User[]>([])
  const [busy, setBusy] = useState(false)
  const coverInput = useRef<HTMLInputElement | null>(null)
  const { toast } = useToast()

  const pickCover = async (file: File) => {
    // Compress on-device first (a phone photo is ~6 MB; the tunnel crawls
    // at a few KB/s, so an uncompressed upload effectively never lands).
    setCoverStatus('Compressing photo…')
    const compressed = await compressImage(file, { maxDim: 1200, quality: 0.82 })
    setCoverStatus('')
    setCoverFile(compressed)
    setCoverPreview(URL.createObjectURL(compressed))
  }

  // Invite search (debounced) — only real accounts from the API.
  useEffect(() => {
    const query = inviteQuery.trim()
    if (query.length < 2) { setInviteResults([]); return }
    const t = window.setTimeout(async () => {
      try {
        const data = await api.search(query, 'users')
        const users = normalizePage<User>(data as unknown as Page<User>).items.filter((u) => !invites.some((i) => i.id === u.id))
        setInviteResults(users)
      } catch { setInviteResults([]) }
    }, 300)
    return () => window.clearTimeout(t)
  }, [inviteQuery, invites])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    setBusy(true)
    try {
      let coverUrl: string | undefined
      if (coverFile) {
        setCoverStatus('Uploading cover…')
        const uploaded = await api.uploadMedia(coverFile, (pct) => setCoverStatus(`Uploading cover… ${pct}%`), 'Uploading group cover…')
        coverUrl = uploaded.url
        setCoverStatus('')
      }
      const group = await api.createGroup({ name: name.trim(), description: description.trim() || undefined, privacy, cover_url: coverUrl })
      // Rules: one per line, created through the real rules endpoint.
      const rules = rulesText.split('\n').map((r) => r.trim()).filter(Boolean)
      for (const rule of rules) {
        try { await api.createGroupRule(group.id, { title: rule }) }
        catch { /* one bad rule must not fail the group */ }
      }
      // Invites: the admin adds each picked member directly.
      for (const u of invites) {
        try { await api.addGroupMember(group.id, u.id) }
        catch { /* one failed invite must not fail the group */ }
      }
      onCreated(group)
    } catch (err) { toast(err instanceof Error ? err.message : 'Could not create group', 'error') }
    finally { setBusy(false); setCoverStatus('') }
  }
  return (
    <Modal title="Create a group" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className="label">Cover photo</label>
          <input ref={coverInput} type="file" accept="image/*" className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) void pickCover(f); e.target.value = '' }} />
          {coverPreview ? (
            <div className="relative mt-1 overflow-hidden rounded-2xl ring-1 ring-black/[0.06] dark:ring-white/10">
              <img src={coverPreview} alt="Group cover preview" className="h-36 w-full object-cover" />
              <button type="button" onClick={() => { setCoverFile(null); setCoverPreview(null) }}
                className="absolute right-3 top-3 rounded-full bg-black/55 px-3 py-1.5 text-xs font-semibold text-white ring-1 ring-inset ring-white/25 backdrop-blur-md transition-all hover:bg-black/70 active:scale-95">Remove</button>
            </div>
          ) : (
            <button type="button" onClick={() => coverInput.current?.click()}
              className="mt-1 flex h-36 w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-zinc-300 bg-surface-2/50 text-sm font-medium text-ink-2 transition-all hover:border-brand-400 hover:bg-brand-50/60 hover:text-brand-700 active:scale-[0.99] dark:border-zinc-700 dark:bg-zinc-800/40 dark:text-zinc-400 dark:hover:border-brand-500/60 dark:hover:bg-brand-500/10 dark:hover:text-brand-300">
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-brand-50 text-xl text-brand-600 ring-1 ring-inset ring-brand-100 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20">＋</span> Add a cover photo
            </button>
          )}
          {coverStatus && <p className="mt-1.5 text-xs font-medium text-brand-600 dark:text-brand-400">{coverStatus}</p>}
        </div>
        <div>
          <label className="label">Group name</label>
          <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120}
            placeholder="e.g. Nursing Students — Cairo"
            className="mt-1 w-full input" />
        </div>
        <div>
          <label className="label">Description</label>
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3}
            placeholder="What is this group about?"
            className="mt-1 w-full input" />
        </div>
        <div>
          <label className="label">Privacy</label>
          <select value={privacy} onChange={(e) => setPrivacy(e.target.value as never)}
            className="mt-1 w-full input">
            <option value="public">Public — anyone can join</option>
            <option value="private">Private — request to join</option>
            <option value="hidden">Hidden — invite only</option>
          </select>
          <p className="mt-1 text-xs muted">
            {privacy === 'public' ? 'Anyone can find the group and join instantly.'
              : privacy === 'private' ? 'Anyone can find the group, but an admin approves joins.'
                : 'Only invited members can find or join this group.'}
          </p>
        </div>
        <div>
          <label className="label">Group rules <span className="font-normal muted">(optional — one per line)</span></label>
          <textarea value={rulesText} onChange={(e) => setRulesText(e.target.value)} rows={3}
            placeholder={'Be kind to each other\nNo spam or ads'}
            className="mt-1 w-full input" />
        </div>
        <div>
          <label className="label">Invite members <span className="font-normal muted">(optional)</span></label>
          {invites.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-2">
              {invites.map((u) => (
                <span key={u.id} className="inline-flex items-center gap-1.5 rounded-full bg-brand-500/10 py-1 pl-1 pr-2 text-sm font-medium text-brand-800 ring-1 ring-inset ring-brand-500/15 dark:text-brand-200">
                  <Avatar user={u} size={22} />
                  {u.display_name || u.username}
                  <button type="button" aria-label={`Remove ${u.username}`} onClick={() => setInvites((xs) => xs.filter((x) => x.id !== u.id))}
                    className="flex h-5 w-5 items-center justify-center rounded-full text-base leading-none text-ink-3 transition-colors hover:bg-brand-500/15 hover:text-ink dark:text-zinc-400 dark:hover:text-zinc-100">×</button>
                </span>
              ))}
            </div>
          )}
          <input value={inviteQuery} onChange={(e) => setInviteQuery(e.target.value)}
            placeholder="Search people to invite…"
            className="mt-1 w-full input" />
          {inviteResults.length > 0 && (
            <div className="mt-1.5 origin-top animate-pop-in overflow-hidden rounded-2xl border border-line/90 bg-surface shadow-pop dark:border-zinc-800 dark:bg-zinc-900">
              {inviteResults.slice(0, 5).map((u) => (
                <button key={u.id} type="button"
                  onClick={() => { setInvites((xs) => [...xs, u]); setInviteResults((rs) => rs.filter((r) => r.id !== u.id)); setInviteQuery('') }}
                  className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left text-sm transition-colors hover:bg-brand-50 dark:hover:bg-brand-500/10">
                  <Avatar user={u} size={28} />
                  <span className="truncate font-semibold">{u.display_name || u.username}</span>
                  <span className="truncate text-[13px] faint">@{u.username}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <button disabled={busy} className="btn-primary w-full !py-2.5">
          {busy ? (coverStatus || 'Creating…') : 'Create group'}
        </button>
      </form>
    </Modal>
  )
}
