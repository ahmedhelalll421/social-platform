import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api, displayName, mediaUrl } from '../lib/api'
import type { PersonSuggestion, SuggestedGroupPost } from '../lib/types'
import { useToast } from '../context/ToastContext'
import PostCard from './PostCard'
import { Avatar, VerifiedBadge } from './ui'
import { IconCheck, IconChevronRight, IconGlobe, IconUserPlus, IconUsers, IconX } from './icons'

/**
 * Facebook-style "People you may know" card: big photo, name, mutual
 * connections with mini avatars, Follow + Remove. The platform is a
 * follow model, so the blue button says Follow (private accounts get a
 * follow request) instead of a fake "Add friend".
 */
export function PersonSuggestionCard({ person, onRemove, className = '' }: {
  person: PersonSuggestion
  onRemove: (id: number) => void
  className?: string
}) {
  const [state, setState] = useState<'idle' | 'busy' | 'following' | 'requested'>('idle')
  const { toast } = useToast()
  const photo = mediaUrl(person.cover_url) || mediaUrl(person.avatar_url)

  const follow = async () => {
    if (state !== 'idle') return
    setState('busy')
    try {
      const r = await api.follow(person.id) as { status?: string }
      setState(r?.status === 'requested' ? 'requested' : 'following')
      toast(r?.status === 'requested' ? 'Follow request sent' : `Following ${displayName(person)}`)
    } catch (e) {
      setState('idle')
      toast(e instanceof Error ? e.message : 'Could not follow', 'error')
    }
  }

  const remove = () => {
    onRemove(person.id)
    api.dismissSuggestion('person', person.id).catch(() => {})
  }

  return (
    <div className={`flex flex-col overflow-hidden rounded-2xl border border-line/90 bg-surface shadow-sm dark:border-zinc-800 dark:bg-zinc-900 ${className}`}>
      <Link to={`/profile/${person.username}`} className="block shrink-0" aria-label={displayName(person)}>
        {photo ? (
          <img src={photo} alt={displayName(person)} loading="lazy"
            className="aspect-[4/3] w-full object-cover bg-zinc-100 dark:bg-zinc-800" />
        ) : (
          <div className="flex aspect-[4/3] w-full items-center justify-center bg-gradient-to-br from-brand-500 via-brand-600 to-accent-600 text-5xl font-extrabold text-white">
            {displayName(person).slice(0, 1).toUpperCase()}
          </div>
        )}
      </Link>
      <div className="flex flex-1 flex-col p-3">
        <Link to={`/profile/${person.username}`} className="flex min-w-0 items-center gap-1 text-[15px] font-bold tracking-tight text-ink hover:underline dark:text-zinc-50">
          <span className="truncate">{displayName(person)}</span>
          {person.is_verified ? <VerifiedBadge size={15} /> : null}
        </Link>
        <div className="mt-1 flex min-h-[20px] items-center gap-1.5 text-[13px] text-ink-3 dark:text-zinc-400">
          {person.mutual_friends.length > 0 && (
            <span className="flex shrink-0 -space-x-1.5">
              {person.mutual_friends.map((m) => (
                <Avatar key={m.id} user={m} size={18} className="ring-2 ring-surface dark:ring-zinc-900" />
              ))}
            </span>
          )}
          <span className="truncate">{person.reason}</span>
        </div>
        <div className="mt-auto flex gap-2 pt-3">
          <button onClick={follow} disabled={state !== 'idle'}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold transition-all active:scale-[0.98] ${
              state === 'following' || state === 'requested'
                ? 'bg-surface-2 text-ink-2 dark:bg-white/10 dark:text-zinc-200'
                : 'bg-brand-600 text-white hover:bg-brand-700 disabled:opacity-60'
            }`}>
            {state === 'following' ? <><IconCheck size={16} /> Following</>
              : state === 'requested' ? <><IconCheck size={16} /> Requested</>
              : <><IconUserPlus size={16} /> Follow</>}
          </button>
          <button onClick={remove}
            className="flex-1 rounded-lg bg-surface-2 px-3 py-2 text-sm font-semibold text-ink transition-colors hover:bg-zinc-200/70 active:scale-[0.98] dark:bg-white/10 dark:text-zinc-100 dark:hover:bg-white/15">
            Remove
          </button>
        </div>
      </div>
    </div>
  )
}

/** Horizontal "People you may know" carousel for the home feed. */
export function PeopleYouMayKnow({ people, onDismissSection }: {
  people: PersonSuggestion[]
  onDismissSection: () => void
}) {
  const [items, setItems] = useState(people)
  if (items.length === 0) return null
  return (
    <section className="border-b border-line/80 py-3.5 dark:border-zinc-800/80" aria-label="People you may know">
      <div className="flex items-center gap-2 px-4 sm:px-5">
        <IconUsers size={20} className="shrink-0 text-ink-2 dark:text-zinc-300" />
        <h2 className="flex-1 text-[17px] font-bold tracking-tight text-ink dark:text-zinc-50">People you may know</h2>
        <button onClick={onDismissSection} aria-label="Hide people you may know"
          className="icon-btn -mr-1.5 !p-1.5 text-ink-3 hover:!text-ink dark:text-zinc-500 dark:hover:!text-zinc-100">
          <IconX size={19} />
        </button>
      </div>
      <div className="no-scrollbar mt-3 flex snap-x gap-3 overflow-x-auto px-4 pb-1 sm:px-5">
        {items.map((p) => (
          <PersonSuggestionCard key={p.id} person={p}
            className="w-[240px] shrink-0 snap-start sm:w-[260px]"
            onRemove={(id) => setItems((prev) => prev.filter((x) => x.id !== id))} />
        ))}
      </div>
      <Link to="/people-you-may-know"
        className="mt-2 flex items-center justify-center gap-0.5 py-1 text-sm font-semibold text-ink-2 transition-colors hover:text-brand-600 dark:text-zinc-300 dark:hover:text-brand-400">
        See all <IconChevronRight size={16} />
      </Link>
    </section>
  )
}

/**
 * Suggested public-group post, Facebook-style: group name/avatar + Join
 * on top, "Suggested" with the reason, then the real post card.
 * X dismisses this post (persisted); Join joins the group for real.
 */
export function SuggestedGroupPostCard({ item, onDismiss }: {
  item: SuggestedGroupPost
  onDismiss: (postId: number) => void
}) {
  const [joined, setJoined] = useState(false)
  const [joining, setJoining] = useState(false)
  const { toast } = useToast()
  const cover = mediaUrl(item.group.cover_url)

  const join = async () => {
    if (joined || joining) return
    setJoining(true)
    try {
      await api.joinGroup(item.group.id)
      setJoined(true)
      toast(`Joined ${item.group.name}`)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not join group', 'error')
    } finally { setJoining(false) }
  }

  const dismiss = () => {
    onDismiss(item.post.id)
    api.dismissSuggestion('group_post', item.post.id).catch(() => {})
  }

  return (
    <section className="border-b border-line/80 dark:border-zinc-800/80" aria-label={`Suggested post from ${item.group.name}`}>
      <div className="flex items-center gap-2.5 px-4 pt-3.5 sm:px-5">
        <Link to={`/groups/${item.group.id}`} className="shrink-0">
          {cover ? (
            <img src={cover} alt="" loading="lazy" className="h-10 w-10 rounded-lg object-cover bg-zinc-100 dark:bg-zinc-800" />
          ) : (
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-gradient-to-br from-brand-500 to-accent-600 text-white">
              <IconUsers size={19} />
            </span>
          )}
        </Link>
        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 items-center gap-1.5 text-[15px] leading-tight">
            <Link to={`/groups/${item.group.id}`} className="truncate font-bold tracking-tight text-ink hover:underline dark:text-zinc-50">
              {item.group.name}
            </Link>
            <span className="shrink-0 text-ink-3 dark:text-zinc-500">·</span>
            {joined ? (
              <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-ink-2 dark:text-zinc-300">
                <IconCheck size={15} /> Joined
              </span>
            ) : (
              <button onClick={join} disabled={joining}
                className="shrink-0 font-semibold text-brand-600 transition-colors hover:text-brand-700 disabled:opacity-60 dark:text-brand-400">
                Join
              </button>
            )}
          </p>
          <p className="mt-0.5 flex items-center gap-1 truncate text-[13px] text-ink-3 dark:text-zinc-500">
            <span className="font-medium">Suggested</span> · {item.reason}
            {item.group.member_count > 0 && <> · {item.group.member_count} member{item.group.member_count === 1 ? '' : 's'}</>}
            <IconGlobe size={13} className="shrink-0" />
          </p>
        </div>
        {item.friend_members.length > 0 && (
          <span className="hidden shrink-0 -space-x-1.5 sm:flex" title={item.reason}>
            {item.friend_members.map((m) => (
              <Avatar key={m.id} user={m} size={22} className="ring-2 ring-surface dark:ring-zinc-950" />
            ))}
          </span>
        )}
        <button onClick={dismiss} aria-label="Hide this suggested post"
          className="icon-btn -mr-1.5 shrink-0 !p-1.5 text-ink-3 hover:!text-ink dark:text-zinc-500 dark:hover:!text-zinc-100">
          <IconX size={19} />
        </button>
      </div>
      <div className="[&>article]:border-b-0">
        <PostCard post={item.post} disableRepost />
      </div>
    </section>
  )
}
