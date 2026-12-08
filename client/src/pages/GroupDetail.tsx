import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api, displayName, mediaUrl } from '../lib/api'
import { compressImage } from '../lib/image'
import type { Group, GroupEvent, GroupMember, GroupRule, Post } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { NameWithBadge, Avatar, EmptyState, ErrorState, Modal, Spinner, fmtCount, normalizePage, timeAgo } from '../components/ui'
import PostCard from '../components/PostCard'
import ComposerForm from '../components/ComposerForm'
import { usePhotoViewer } from '../components/PhotoViewer'
import ReportDialog from '../components/ReportDialog'

type Tab = 'posts' | 'about' | 'events' | 'members' | 'rules'

export default function GroupDetail() {
  const { id } = useParams<{ id: string }>()
  const gid = Number(id)
  const [group, setGroup] = useState<Group | null>(null)
  const [tab, setTab] = useState<Tab>('posts')
  const [posts, setPosts] = useState<Post[]>([])
  const [events, setEvents] = useState<GroupEvent[]>([])
  const [members, setMembers] = useState<GroupMember[]>([])
  const [pending, setPending] = useState<GroupMember[]>([])
  const [rules, setRules] = useState<GroupRule[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [announceBody, setAnnounceBody] = useState('')
  const [eventForm, setEventForm] = useState({ title: '', description: '', starts_at: '', location: '' })
  const [ruleForm, setRuleForm] = useState({ title: '', body: '' })
  const [showEvent, setShowEvent] = useState(false)
  const [showRule, setShowRule] = useState(false)
  const [showEdit, setShowEdit] = useState(false)
  const [showReport, setShowReport] = useState(false)
  const [busy, setBusy] = useState(false)
  const { user } = useAuth()
  const { toast } = useToast()
  const openPhotoViewer = usePhotoViewer()

  const isMember = !!group?.membership && group.membership.status === 'active'
  const myRole = isMember ? group!.membership!.role : null
  // Admins and moderators can moderate content (pin/remove posts, approve
  // members); only the owner and admins can edit the group itself.
  const isAdmin = isMember && ['admin', 'moderator'].includes(myRole!)
  const canEdit = isMember && (group?.owner_id === user?.id || myRole === 'admin')
  const isOwner = group?.owner_id === user?.id

  const load = async () => {
    setLoading(true)
    try { setGroup(await api.getGroup(gid)); setError('') }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not load group') }
    finally { setLoading(false) }
  }
  useEffect(() => { load() }, [gid])

  const loadTab = async (t: Tab) => {
    try {
      if (t === 'posts') setPosts(normalizePage<Post>(await api.groupPosts(gid)).items)
      if (t === 'about') {
        setMembers(normalizePage<GroupMember>(await api.groupMembers(gid)).items)
        setRules(normalizePage<GroupRule>(await api.groupRules(gid)).items)
      }
      if (t === 'events') {
        const d = await api.groupEvents(gid)
        setEvents(Array.isArray(d) ? d : normalizePage<GroupEvent>(d).items)
      }
      if (t === 'members') {
        setMembers(normalizePage<GroupMember>(await api.groupMembers(gid)).items)
        // Pending join requests (admins only — the endpoint 403s otherwise).
        if (isAdmin) {
          try { setPending(normalizePage<GroupMember>(await api.groupMembers(gid, 1, 'pending')).items) }
          catch { setPending([]) }
        }
      }
      if (t === 'rules') {
        const d = await api.groupRules(gid)
        setRules(Array.isArray(d) ? d : normalizePage<GroupRule>(d).items)
      }
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not load tab', 'error') }
  }
  useEffect(() => { if (group) loadTab(tab) }, [tab, group])

  const join = async () => {
    try {
      // The server answers 200 with { alreadyMember: true } when the user
      // is already in (instead of a 409 error toast) — show the state,
      // not an error.
      const res = await api.joinGroup(gid) as { alreadyMember?: boolean; alreadyRequested?: boolean; status?: string }
      if (res?.alreadyMember) toast("You're already a member", 'success')
      else if (res?.alreadyRequested) toast('Join request already pending', 'success')
      else toast(res?.status === 'pending' ? 'Join request sent' : 'Joined group', 'success')
      load()
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not join', 'error') }
  }
  const leave = async () => {
    try { await api.leaveGroup(gid); toast('Left group', 'success'); load() }
    catch (e) { toast(e instanceof Error ? e.message : 'Could not leave', 'error') }
  }

  const submitAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!announceBody.trim()) return
    setBusy(true)
    try {
      const p = await api.createAnnouncement(gid, { caption: announceBody.trim() })
      setPosts((ps) => [p, ...ps])
      setAnnounceBody('')
      toast('Announcement posted', 'success')
    } catch (err) { toast(err instanceof Error ? err.message : 'Could not post', 'error') }
    finally { setBusy(false) }
  }

  const togglePin = async (p: Post) => {
    try {
      const updated = await api.pinGroupPost(gid, p.id, !p.is_pinned)
      setPosts((ps) => {
        const next = ps.map((x) => (x.id === p.id ? updated : x))
        next.sort((a, b) => Number(b.is_pinned ?? false) - Number(a.is_pinned ?? false)
          || new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
        return next
      })
      toast(updated.is_pinned ? 'Post pinned to top' : 'Post unpinned', 'success')
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not pin post', 'error') }
  }

  const removePost = async (p: Post) => {
    if (!confirm('Remove this post from the group?')) return
    try {
      await api.deleteGroupPost(gid, p.id)
      setPosts((ps) => ps.filter((x) => x.id !== p.id))
      toast('Post removed', 'success')
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not remove post', 'error') }
  }

  const memberAction = async (uid: number, action: 'role' | 'approve' | 'remove' | 'ban', role?: string) => {
    try {
      if (action === 'role') await api.setMemberRole(gid, uid, role!)
      if (action === 'approve') await api.approveMember(gid, uid)
      if (action === 'remove') await api.removeMember(gid, uid)
      if (action === 'ban') await api.banMember(gid, uid)
      toast('Member updated', 'success')
      loadTab('members')
    } catch (e) { toast(e instanceof Error ? e.message : 'Action failed', 'error') }
  }

  if (loading) return <div className="mx-auto max-w-3xl px-4 py-6"><Spinner label="Loading group…" /></div>
  if (error || !group) return <div className="mx-auto max-w-3xl px-4 py-6"><ErrorState message={error || 'Group not found'} onRetry={load} /></div>

  const roleLabel = myRole === 'admin' ? 'Admin' : myRole === 'moderator' ? 'Moderator' : 'Member'
  const admins = members.filter((m) => m.role === 'admin' && m.user_id !== group.owner_id)

  return (
    <div className="mx-auto max-w-3xl animate-fade-in px-3 py-4 sm:px-4 sm:py-6">
      <div className="card overflow-hidden">
        <div className="relative h-40 bg-gradient-to-br from-brand-500 via-brand-600 to-accent-500 sm:h-48">
          {group.cover_url && (
            <button type="button" aria-label="View group cover full screen"
              onClick={() => openPhotoViewer({ photos: [{ src: mediaUrl(group.cover_url) ?? '' }], author: group.owner, caption: group.name })}
              className="block h-full w-full cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500">
              <img src={mediaUrl(group.cover_url)} alt="" className="h-full w-full object-cover" draggable={false} />
            </button>
          )}
          <span className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/25 via-transparent to-transparent" />
        </div>
        <div className="p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <h1 className="break-words text-2xl font-bold tracking-tight">{group.name}</h1>
              <p className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-sm muted">
                <span className="inline-flex items-center rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-semibold text-brand-700 ring-1 ring-inset ring-brand-100 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20">
                  {group.privacy === 'public' ? 'Public' : group.privacy === 'private' ? 'Private' : 'Hidden'} group
                </span>
                <span><strong className="font-semibold tabular-nums text-ink dark:text-zinc-100">{fmtCount(group.member_count)}</strong> members</span>
                {typeof group.post_count === 'number' ? (
                  <span>· <strong className="font-semibold tabular-nums text-ink dark:text-zinc-100">{fmtCount(group.post_count)}</strong> posts</span>
                ) : ''}
              </p>
              <p className="mt-2.5 text-[15px] leading-relaxed text-ink-2 dark:text-zinc-300">{group.description}</p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-2">
              {isMember ? (
                <>
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-500/10 px-4 py-2 text-sm font-semibold text-brand-700 ring-1 ring-inset ring-brand-500/20 dark:text-brand-300">
                    Joined · {roleLabel}
                  </span>
                  {!isOwner && <button onClick={leave} className="btn-secondary !py-1.5">Leave</button>}
                </>
              ) : group.membership?.status === 'pending' ? (
                <span className="inline-flex items-center rounded-full bg-surface-2 px-4 py-2 text-sm font-semibold text-ink-2 ring-1 ring-inset ring-line dark:bg-zinc-800 dark:text-zinc-300 dark:ring-zinc-700">Request pending</span>
              ) : (
                <button onClick={join} className="btn-primary !px-5">
                  {group.privacy === 'public' ? 'Join group' : 'Request to join'}
                </button>
              )}
              {canEdit && <button onClick={() => setShowEdit(true)} className="link text-sm">Edit group</button>}
              {!isOwner && (
                <button onClick={() => setShowReport(true)} className="text-sm font-medium text-ink-3 transition-colors hover:text-rose-600 hover:underline hover:underline-offset-2 dark:text-zinc-400 dark:hover:text-rose-400">
                  🚩 Report group
                </button>
              )}
              {isOwner && (
                <button onClick={async () => {
                  if (!confirm('Delete this group permanently?')) return
                  try { await api.deleteGroup(gid); toast('Group deleted', 'success'); window.location.href = '/groups' }
                  catch (e) { toast(e instanceof Error ? e.message : 'Delete failed', 'error') }
                }} className="text-sm font-medium text-rose-600 transition-colors hover:text-rose-700 hover:underline hover:underline-offset-2 dark:text-rose-400 dark:hover:text-rose-300">Delete group</button>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="card no-scrollbar mt-4 flex gap-1 overflow-x-auto p-1.5">
        {(['posts', 'about', 'events', 'members', 'rules'] as Tab[]).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`tab-btn whitespace-nowrap capitalize ${tab === t ? 'tab-btn-active' : ''}`}>{t}</button>
        ))}
      </div>

      {tab === 'posts' && (
        <div className="mt-4 space-y-4">
          {isMember && (
            <div className="card p-4">
              <ComposerForm
                groupId={gid}
                groupName={group.name}
                groupPrivacy={group.privacy}
                onPosted={(p) => { setPosts((ps) => [p, ...ps]); toast('Post published in the group', 'success') }}
              />
            </div>
          )}
          {isAdmin && (
            <form onSubmit={submitAnnouncement} className="flex gap-2 rounded-card border border-amber-200 bg-amber-50 p-3 shadow-card dark:border-amber-900/60 dark:bg-amber-950/30">
              <input value={announceBody} onChange={(e) => setAnnounceBody(e.target.value)} placeholder="Post an announcement…"
                className="min-w-0 flex-1 rounded-full border border-amber-200/70 bg-surface px-4 py-2.5 text-sm outline-none transition-all placeholder:text-zinc-400 focus:border-brand-500 focus:ring-4 focus:ring-brand-500/15 dark:border-amber-900/50 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500" />
              <button disabled={busy || !announceBody.trim()} className="shrink-0 rounded-full bg-gradient-to-b from-amber-500 to-amber-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition-all hover:from-amber-600 hover:to-amber-700 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50">Announce</button>
            </form>
          )}
          {posts.length === 0 ? <EmptyState title="No posts yet" body="Start the conversation." />
            : posts.map((p) => (
              <div key={p.id}>
                {p.is_pinned && (
                  <p className="mb-2 inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider text-brand-700 ring-1 ring-inset ring-brand-100 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20">
                    📌 Pinned
                  </p>
                )}
                {p.is_announcement && (
                  <p className="mb-2 inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider text-amber-700 ring-1 ring-inset ring-amber-100 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-900/60">
                    📣 Announcement
                  </p>
                )}
                <PostCard
                  post={p}
                  queue={posts}
                  onDeleted={(id) => setPosts((ps) => ps.filter((x) => x.id !== id))}
                  disableRepost={group.privacy !== 'public'}
                  groupAdmin={isAdmin ? {
                    isPinned: !!p.is_pinned,
                    onPinToggle: () => void togglePin(p),
                    onRemove: () => void removePost(p),
                  } : undefined}
                />
              </div>
            ))}
        </div>
      )}

      {tab === 'about' && (
        <div className="mt-4 space-y-4">
          <div className="card p-5 sm:p-6">
            <h2 className="text-lg font-bold tracking-tight">About this group</h2>
            <p className="mt-2 whitespace-pre-wrap break-words text-[15px] leading-relaxed">{group.description || 'No description yet.'}</p>
            <dl className="mt-4 divide-y divide-line/70 text-sm dark:divide-zinc-800">
              <div className="flex gap-2 py-2.5 first:pt-1 last:pb-0"><dt className="w-28 shrink-0 font-medium faint">Privacy</dt><dd className="font-semibold capitalize">{group.privacy}</dd></div>
              <div className="flex gap-2 py-2.5 first:pt-1 last:pb-0"><dt className="w-28 shrink-0 font-medium faint">Created</dt><dd className="font-semibold tabular-nums">{new Date(group.created_at).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}</dd></div>
              <div className="flex gap-2 py-2.5 first:pt-1 last:pb-0"><dt className="w-28 shrink-0 font-medium faint">Members</dt><dd className="font-semibold tabular-nums">{fmtCount(group.member_count)}</dd></div>
              <div className="flex gap-2 py-2.5 first:pt-1 last:pb-0"><dt className="w-28 shrink-0 font-medium faint">Posts</dt><dd className="font-semibold tabular-nums">{typeof group.post_count === 'number' ? fmtCount(group.post_count) : '—'}</dd></div>
            </dl>
          </div>
          <div className="card p-5 sm:p-6">
            <h2 className="text-lg font-bold tracking-tight">Admins</h2>
            <div className="mt-2 space-y-1">
              <div className="flex items-center gap-3 rounded-2xl px-2 py-2 transition-colors hover:bg-surface-2/70 dark:hover:bg-zinc-800/60">
                <Avatar user={group.owner} size={40} link />
                <div>
                  <Link to={group.owner?.username ? `/profile/${group.owner.username}` : '.'} className="text-sm font-semibold hover:underline hover:underline-offset-2"><NameWithBadge user={group.owner} /></Link>
                  <p className="mt-1"><span className="inline-flex items-center rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700 ring-1 ring-inset ring-amber-100 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-900/60">Group owner</span></p>
                </div>
              </div>
              {admins.map((m) => (
                <div key={m.id} className="flex items-center gap-3 rounded-2xl px-2 py-2 transition-colors hover:bg-surface-2/70 dark:hover:bg-zinc-800/60">
                  <Avatar user={m.user} size={40} link />
                  <div>
                    <Link to={m.user?.username ? `/profile/${m.user.username}` : '.'} className="text-sm font-semibold hover:underline hover:underline-offset-2"><NameWithBadge user={m.user} /></Link>
                    <p className="mt-1"><span className="inline-flex items-center rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-semibold text-brand-700 ring-1 ring-inset ring-brand-100 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20">Admin</span></p>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="card p-5 sm:p-6">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold tracking-tight">Rules</h2>
              <button onClick={() => setTab('rules')} className="link shrink-0 text-sm">See all</button>
            </div>
            {rules.length === 0 ? <p className="mt-2 text-sm muted">No rules yet.</p>
              : <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-relaxed marker:font-bold marker:text-brand-600 dark:marker:text-brand-400">{rules.slice(0, 3).map((r) => <li key={r.id}><strong className="font-semibold">{r.title}</strong>{r.body ? ` — ${r.body}` : ''}</li>)}</ol>}
          </div>
        </div>
      )}

      {tab === 'events' && (
        <div className="mt-4 space-y-4">
          {isAdmin && <button onClick={() => setShowEvent(true)} className="btn-primary">+ Create event</button>}
          {events.length === 0 ? <EmptyState title="No events scheduled" /> : events.map((ev) => (
            <div key={ev.id} className="card p-4 transition-colors hover:border-brand-200 dark:hover:border-zinc-700 sm:p-5">
              <h3 className="font-bold tracking-tight">{ev.title}</h3>
              <p className="mt-1 text-sm font-medium tabular-nums faint">{new Date(ev.starts_at).toLocaleString()}{ev.location ? ` · ${ev.location}` : ''}</p>
              {ev.description && <p className="mt-2 text-sm leading-relaxed text-ink-2 dark:text-zinc-300">{ev.description}</p>}
            </div>
          ))}
        </div>
      )}

      {tab === 'members' && (
        <div className="mt-4 space-y-4">
          {isAdmin && pending.length > 0 && (
            <div>
              <h2 className="mb-2.5 flex items-center gap-2 px-1 text-sm font-bold uppercase tracking-wider text-ink-2 dark:text-zinc-300">Join requests <span className="badge-count tabular-nums">{pending.length}</span></h2>
              <div className="space-y-2">
                {pending.map((m) => (
                  <div key={m.id} className="card flex flex-wrap items-center justify-between gap-3 p-3 transition-colors hover:border-brand-200 dark:hover:border-zinc-700">
                    <div className="flex min-w-0 items-center gap-3">
                      <Avatar user={m.user} size={40} link />
                      <div>
                        <Link to={m.user?.username ? `/profile/${m.user.username}` : '.'} className="text-sm font-semibold hover:underline hover:underline-offset-2"><NameWithBadge user={m.user} /></Link>
                        <p className="mt-0.5 text-xs font-medium faint">Requested to join</p>
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
                      <button onClick={() => memberAction(m.user_id, 'approve')} className="rounded-full bg-gradient-to-b from-emerald-500 to-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition-all hover:from-emerald-600 hover:to-emerald-700 active:scale-[0.97]">Approve</button>
                      <button onClick={() => memberAction(m.user_id, 'remove')} className="btn-secondary !px-3.5 !py-1.5 !text-xs">Decline</button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className="space-y-2">
            {members.length === 0 ? <EmptyState title="No members yet" /> : members.map((m) => (
              <div key={m.id} className="card flex flex-wrap items-center justify-between gap-3 p-3 transition-colors hover:border-brand-200 dark:hover:border-zinc-700">
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar user={m.user} size={40} link />
                  <div>
                    <Link to={m.user?.username ? `/profile/${m.user.username}` : '.'} className="text-sm font-semibold hover:underline hover:underline-offset-2"><NameWithBadge user={m.user} /></Link>
                    <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                      <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${m.role === 'admin' ? 'bg-brand-50 text-brand-700 ring-brand-100 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20' : m.role === 'moderator' ? 'bg-accent-500/10 text-accent-600 ring-accent-500/20 dark:text-accent-300' : 'bg-surface-2 text-ink-2 ring-line dark:bg-zinc-800 dark:text-zinc-300 dark:ring-zinc-700'}`}>
                        {m.role === 'admin' ? 'Admin' : m.role === 'moderator' ? 'Moderator' : 'Member'}
                      </span>
                      {m.user_id === group.owner_id && (
                        <span className="inline-flex items-center rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700 ring-1 ring-inset ring-amber-100 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-900/60">Owner</span>
                      )}
                      <span className="font-medium faint">· {m.status}</span>
                    </p>
                  </div>
                </div>
                {isAdmin && m.user_id !== user?.id && (
                  <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
                    {m.status === 'pending' && <button onClick={() => memberAction(m.user_id, 'approve')} className="rounded-full bg-gradient-to-b from-emerald-500 to-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition-all hover:from-emerald-600 hover:to-emerald-700 active:scale-[0.97]">Approve</button>}
                    <select value={m.role} onChange={(e) => memberAction(m.user_id, 'role', e.target.value)}
                      className="cursor-pointer rounded-full border border-line bg-surface px-2.5 py-1.5 text-xs font-medium outline-none transition-colors hover:border-zinc-300 focus:border-brand-500 focus:ring-4 focus:ring-brand-500/15 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:border-zinc-600">
                      <option value="member">Member</option>
                      <option value="moderator">Moderator</option>
                      <option value="admin">Admin</option>
                    </select>
                    <button onClick={() => memberAction(m.user_id, 'remove')} className="btn-secondary !px-3.5 !py-1.5 !text-xs">Remove</button>
                    <button onClick={() => memberAction(m.user_id, 'ban')} className="btn-danger-soft !px-3.5 !py-1.5 !text-xs">Ban</button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'rules' && (
        <div className="mt-4 space-y-3">
          {isAdmin && <button onClick={() => setShowRule(true)} className="btn-primary">+ Add rule</button>}
          {rules.length === 0 ? <EmptyState title="No rules yet" body="Group rules help keep the community friendly." />
            : rules.map((r, i) => (
              <div key={r.id} className="card flex items-start gap-3.5 p-4 transition-colors hover:border-brand-200 dark:hover:border-zinc-700 sm:p-5">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-50 text-[13px] font-bold tabular-nums text-brand-700 ring-1 ring-inset ring-brand-100 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20">{i + 1}</span>
                <div className="min-w-0">
                  <h3 className="font-bold tracking-tight">{r.title}</h3>
                  {r.body && <p className="mt-1 text-sm leading-relaxed muted">{r.body}</p>}
                </div>
              </div>
            ))}
        </div>
      )}

      {showEvent && (
        <Modal title="Create event" onClose={() => setShowEvent(false)}>
          <form onSubmit={async (e) => {
            e.preventDefault()
            try {
              const ev = await api.createGroupEvent(gid, { ...eventForm, starts_at: new Date(eventForm.starts_at).toISOString() })
              setEvents((es) => [ev, ...es]); setShowEvent(false); toast('Event created', 'success')
            } catch (err) { toast(err instanceof Error ? err.message : 'Could not create event', 'error') }
          }} className="space-y-4">
            <input required placeholder="Event title" value={eventForm.title} onChange={(e) => setEventForm({ ...eventForm, title: e.target.value })} className="w-full input" />
            <textarea placeholder="Description" value={eventForm.description} onChange={(e) => setEventForm({ ...eventForm, description: e.target.value })} rows={3} className="w-full input" />
            <input required type="datetime-local" value={eventForm.starts_at} onChange={(e) => setEventForm({ ...eventForm, starts_at: e.target.value })} className="w-full input" />
            <input placeholder="Location" value={eventForm.location} onChange={(e) => setEventForm({ ...eventForm, location: e.target.value })} className="w-full input" />
            <button className="btn-primary w-full !py-2.5">Create event</button>
          </form>
        </Modal>
      )}
      {showRule && (
        <Modal title="Add rule" onClose={() => setShowRule(false)}>
          <form onSubmit={async (e) => {
            e.preventDefault()
            try {
              const r = await api.createGroupRule(gid, ruleForm)
              setRules((rs) => [...rs, r]); setShowRule(false); toast('Rule added', 'success')
            } catch (err) { toast(err instanceof Error ? err.message : 'Could not create rule', 'error') }
          }} className="space-y-4">
            <input required placeholder="Rule title" value={ruleForm.title} onChange={(e) => setRuleForm({ ...ruleForm, title: e.target.value })} className="w-full input" />
            <textarea placeholder="Details" value={ruleForm.body} onChange={(e) => setRuleForm({ ...ruleForm, body: e.target.value })} rows={3} className="w-full input" />
            <button className="btn-primary w-full !py-2.5">Add rule</button>
          </form>
        </Modal>
      )}
      {showReport && group && (
        <ReportDialog targetType="group" targetId={group.id} ownerId={group.owner_id}
          ownerName={displayName(group.owner)} onClose={() => setShowReport(false)} />
      )}
      {showEdit && group && <EditGroupModal group={group} onClose={() => setShowEdit(false)} onSaved={(g) => { setGroup(g); setShowEdit(false); toast('Group updated', 'success') }} />}
    </div>
  )
}

function EditGroupModal({ group, onClose, onSaved }: { group: Group; onClose: () => void; onSaved: (g: Group) => void }) {
  const [name, setName] = useState(group.name)
  const [description, setDescription] = useState(group.description || '')
  const [privacy, setPrivacy] = useState<'public' | 'private' | 'hidden'>(group.privacy)
  const [coverFile, setCoverFile] = useState<File | null>(null)
  const [coverPreview, setCoverPreview] = useState<string | null>(group.cover_url ? mediaUrl(group.cover_url) ?? null : null)
  const [coverStatus, setCoverStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const coverInput = useRef<HTMLInputElement | null>(null)
  const { toast } = useToast()

  const pickCover = async (file: File) => {
    setCoverStatus('Compressing photo…')
    const compressed = await compressImage(file, { maxDim: 1200, quality: 0.82 })
    setCoverStatus('')
    setCoverFile(compressed)
    setCoverPreview(URL.createObjectURL(compressed))
  }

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
      const updated = await api.updateGroup(group.id, {
        name: name.trim(),
        description: description.trim(),
        privacy,
        ...(coverUrl ? { cover_url: coverUrl } : {}),
      })
      onSaved(updated)
    } catch (err) { toast(err instanceof Error ? err.message : 'Could not update group', 'error') }
    finally { setBusy(false); setCoverStatus('') }
  }

  return (
    <Modal title="Edit group" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className="label">Cover photo</label>
          <input ref={coverInput} type="file" accept="image/*" className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) void pickCover(f); e.target.value = '' }} />
          {coverPreview ? (
            <div className="relative mt-1 overflow-hidden rounded-2xl ring-1 ring-black/[0.06] dark:ring-white/10">
              <img src={coverPreview} alt="Group cover preview" className="h-36 w-full object-cover" />
              <button type="button" onClick={() => { setCoverFile(null); setCoverPreview(group.cover_url ? mediaUrl(group.cover_url) ?? null : null) }}
                className="absolute right-3 top-3 rounded-full bg-black/55 px-3 py-1.5 text-xs font-semibold text-white ring-1 ring-inset ring-white/25 backdrop-blur-md transition-all hover:bg-black/70 active:scale-95">Remove</button>
            </div>
          ) : (
            <button type="button" onClick={() => coverInput.current?.click()}
              className="mt-1 flex h-36 w-full items-center justify-center rounded-2xl border-2 border-dashed border-zinc-300 bg-surface-2/50 text-sm font-semibold text-ink-2 transition-all hover:border-brand-400 hover:bg-brand-50/60 hover:text-brand-700 active:scale-[0.99] dark:border-zinc-700 dark:bg-zinc-800/40 dark:text-zinc-400 dark:hover:border-brand-500/60 dark:hover:bg-brand-500/10 dark:hover:text-brand-300">
              Upload a cover photo
            </button>
          )}
          {coverStatus && <p className="mt-1.5 text-xs font-medium text-brand-600 dark:text-brand-400">{coverStatus}</p>}
        </div>
        <div>
          <label className="label">Group name</label>
          <input required value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className="mt-1 w-full input" />
        </div>
        <div>
          <label className="label">Description</label>
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} className="mt-1 w-full input" />
        </div>
        <div>
          <label className="label">Privacy</label>
          <select value={privacy} onChange={(e) => setPrivacy(e.target.value as 'public' | 'private' | 'hidden')} className="mt-1 w-full input">
            <option value="public">Public — anyone can see the group and join</option>
            <option value="private">Private — anyone can find it, only members see posts</option>
            <option value="hidden">Hidden — only members can find it</option>
          </select>
        </div>
        <button disabled={busy} className="btn-primary w-full !py-2.5">
          {busy ? 'Saving…' : 'Save changes'}
        </button>
      </form>
    </Modal>
  )
}
