import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, ApiError, displayName, mediaUrl, UploadTimeoutError } from '../lib/api'
import { compressImage, fmtBytes } from '../lib/image'
import type { Page, Post, Story, User } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { useCall } from '../context/CallContext'
import PostCard from '../components/PostCard'
import StoryViewer from '../components/StoryViewer'
import { usePhotoViewer } from '../components/PhotoViewer'
import { useReelViewer, hasVideo } from '../components/ReelViewer'
import { coverPoster } from '../lib/reelEdit'
import { Avatar, EmptyState, ErrorState, Modal, NameWithBadge, Spinner, VerifiedBadge, fmtCount, normalizePage } from '../components/ui'
import { IconBan, IconBookmark, IconBriefcase, IconChat, IconCheck, IconCrown, IconEdit, IconFlag, IconGift, IconGraduation, IconGrid, IconHeart, IconHome, IconImage, IconLink, IconLogout, IconMoreHorizontal, IconPauseCircle, IconPhone, IconPin, IconPlay, IconPlayCircle, IconSettings, IconShare, IconShield, IconTarget, IconUser, IconUserPlus, IconUsers, IconVideo, IconX } from '../components/icons'
import ReportDialog from '../components/ReportDialog'
import GiftButton from '../components/GiftButton'
import CreatorSupport from '../components/CreatorSupport'

type Tab = 'posts' | 'videos' | 'saved' | 'liked'

/** The profile endpoint nests counts under `counts`; older shapes were flat. */
const RELATIONSHIP_LABELS: Record<string, string> = {
  single: 'Single',
  in_relationship: 'In a relationship',
  engaged: 'Engaged',
  married: 'Married',
  complicated: "It's complicated",
  prefer_not_to_say: 'Prefers not to say',
}

/** Only http(s) profile websites may render as links (stored-XSS guard). */
function safeWebsiteUrl(value?: string | null): string | undefined {
  if (!value) return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : undefined
  } catch {
    return undefined
  }
}

function getCounts(u: User) {
  return {
    posts: u.counts?.posts ?? u.posts_count ?? 0,
    followers: u.counts?.followers ?? u.followers_count ?? 0,
    following: u.counts?.following ?? u.following_count ?? 0,
  }
}

export default function Profile() {
  const { username } = useParams<{ username: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const { user: me, refreshUser, logout } = useAuth()
  const [profile, setProfile] = useState<User | null>(null)
  const [tab, setTab] = useState<Tab>(() => {
    const t = searchParams.get('tab')
    return t === 'videos' || t === 'saved' || t === 'liked' ? t : 'posts'
  })
  const [posts, setPosts] = useState<Post[]>([])
  const [highlights, setHighlights] = useState<Story[]>([])
  const [loading, setLoading] = useState(true)
  const [tabLoading, setTabLoading] = useState(false)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(false)
  const [followersOpen, setFollowersOpen] = useState<'followers' | 'following' | null>(null)
  const [storyView, setStoryView] = useState<{ stories: Story[]; index: number } | null>(null)
  const [showReport, setShowReport] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [adminOpen, setAdminOpen] = useState(false)
  const [adminConfirm, setAdminConfirm] = useState<{ label: string; run: () => Promise<User> } | null>(null)
  const [adminBusy, setAdminBusy] = useState(false)
  const [isSubscriber, setIsSubscriber] = useState(false)
  const { toast } = useToast()
  const navigate = useNavigate()
  const { startCall } = useCall()
  const openPhotoViewer = usePhotoViewer()
  const openReelViewer = useReelViewer()
  // Own-profile detection by ID first (username compare alone broke when
  // casing differed / auth user had not loaded yet, showing Follow /
  // Message / Call / Report on your own profile).
  const isOwn = !!me && (
    (profile != null && me.id === profile.id)
    || me.username?.toLowerCase() === username?.toLowerCase()
    || (profile != null && me.username?.toLowerCase() === profile.username?.toLowerCase())
  )
  const viewerIsAdmin = !!me && ['admin', 'super_admin'].includes(me.role ?? '')
  const viewerIsSuper = me?.role === 'super_admin'

  const loadProfile = async () => {
    if (!username) return
    setLoading(true)
    try {
      const u = await api.getUser(username)
      setProfile(u)
      api.highlights(username).then(setHighlights).catch(() => {})
      setError('')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load profile') }
    finally { setLoading(false) }
  }
  useEffect(() => { loadProfile(); setTab('posts') }, [username])

  const loadTab = async (t: Tab) => {
    if (!profile) return
    setTabLoading(true)
    try {
      if (t === 'posts' || t === 'videos') {
        // Real endpoint — the old `from:` search never matched anything.
        const data = await api.userPosts(profile.id)
        setPosts(normalizePage<Post>(data as Page<Post>).items)
      } else if (t === 'saved') {
        setPosts(normalizePage<Post>(await api.saved()).items)
      } else {
        setPosts(normalizePage<Post>(await api.liked()).items)
      }
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not load posts', 'error') }
    finally { setTabLoading(false) }
  }
  useEffect(() => { if (profile) loadTab(tab) }, [tab, profile])

  const changeTab = (t: Tab) => {
    setTab(t)
    setSearchParams(t === 'posts' ? {} : { tab: t }, { replace: true })
  }

  const toggleFollow = async () => {
    if (!profile) return
    const following = !profile.is_following
    const bump = (d: number) => {
      const c = getCounts(profile)
      return { ...profile, is_following: following, counts: { ...c, followers: c.followers + d } }
    }
    setProfile(bump(following ? 1 : -1))
    try {
      if (following) await api.follow(profile.id)
      else await api.unfollow(profile.id)
    } catch (e) {
      setProfile(bump(following ? -1 : 1))
      toast(e instanceof Error ? e.message : 'Follow failed', 'error')
    }
  }

  const openStories = async () => {
    if (!profile) return
    try {
      const { items } = await api.userStories(profile.id)
      if (!items.length) { toast('No active story', 'error'); return }
      const firstUnseen = items.findIndex((x) => !x.viewed)
      setStoryView({ stories: items, index: firstUnseen === -1 ? 0 : firstUnseen })
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not load story', 'error') }
  }

  const message = async () => {
    if (!profile) return
    try {
      const c = await api.createConversation({ userId: profile.id })
      navigate(`/messages?c=${c.id}`)
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not start conversation', 'error') }
  }

  const shareProfile = async () => {
    setMoreOpen(false)
    const url = `${window.location.origin}/profile/${profile?.username ?? username}`
    try {
      if (navigator.share) await navigator.share({ title: displayName(profile), url })
      else { await navigator.clipboard.writeText(url); toast('Profile link copied', 'success') }
    } catch { /* user cancelled share sheet */ }
  }

  const runAdminAction = async () => {
    if (!adminConfirm) return
    setAdminBusy(true)
    try {
      const updated = await adminConfirm.run()
      setProfile((prev) => (prev ? { ...prev, ...updated } : prev))
      toast('Done', 'success')
      setAdminConfirm(null)
      setAdminOpen(false)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Admin action failed', 'error')
    } finally { setAdminBusy(false) }
  }

  if (loading) return <div className="mx-auto max-w-3xl px-4 py-6"><Spinner label="Loading profile…" /></div>
  if (error || !profile) return <div className="mx-auto max-w-3xl px-4 py-6"><ErrorState message={error || 'User not found'} onRetry={loadProfile} /></div>

  return (
    <div className="mx-auto max-w-3xl animate-fade-in px-3 py-4 sm:px-4 sm:py-6">
      <div className="card overflow-hidden">
        <div className="relative h-44 bg-gradient-to-br from-brand-500 via-brand-600 to-accent-500 sm:h-56">
          {profile.cover_url && (
            <button type="button" aria-label="View cover photo full screen"
              onClick={() => openPhotoViewer({ photos: [{ src: mediaUrl(profile.cover_url) ?? '' }], author: profile, caption: 'Cover photo' })}
              className="block h-full w-full cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500">
              <img src={mediaUrl(profile.cover_url)} alt="" className="h-full w-full object-cover" draggable={false} />
            </button>
          )}
          <span className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/25 via-transparent to-transparent" />
        </div>
        <div className="px-4 pb-5 sm:px-6 sm:pb-6">
          <div className="relative -mt-12 flex items-end justify-between gap-3">
            {profile.active_story?.has_active ? (
              <button onClick={openStories} title="View story" aria-label="View story"
                className={`${profile.active_story.has_unseen ? 'ring-story' : 'ring-story-seen'} shrink-0 rounded-full p-[3px] shadow-lift transition-transform duration-200 hover:scale-[1.03] active:scale-95`}>
                <Avatar user={profile} size={90} className="border-4 border-surface dark:border-zinc-900" />
              </button>
            ) : profile.avatar_url ? (
              <button type="button" aria-label="View profile photo full screen"
                onClick={() => openPhotoViewer({ photos: [{ src: mediaUrl(profile.avatar_url) ?? '' }], author: profile, caption: 'Profile photo' })}
                className="shrink-0 cursor-zoom-in rounded-full transition-transform duration-200 hover:scale-[1.03] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                <Avatar user={profile} size={96} className="border-4 border-surface shadow-lift dark:border-zinc-900" />
              </button>
            ) : (
              <Avatar user={profile} size={96} className="border-4 border-surface shadow-lift dark:border-zinc-900" />
            )}
            <div className="relative flex items-center justify-end gap-1.5 pb-1 sm:gap-2">
              {isOwn ? (
                <>
                  <button onClick={() => setEditing(true)} className="inline-flex h-9 items-center gap-1.5 rounded-full border border-zinc-300 px-3.5 text-sm font-bold text-ink transition-colors hover:bg-zinc-900/[0.04] active:scale-[0.97] dark:border-zinc-700 dark:text-zinc-100 dark:hover:bg-white/[0.06] sm:px-4">
                    <IconEdit size={16} strokeWidth={2} /> Edit profile
                  </button>
                  <Link to="/settings" aria-label="Settings" title="Settings"
                    className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-zinc-300 text-ink transition-colors hover:bg-zinc-900/[0.04] active:scale-95 dark:border-zinc-700 dark:text-zinc-100 dark:hover:bg-white/[0.06]">
                    <IconSettings size={18} strokeWidth={1.9} />
                  </Link>
                </>
              ) : (
                <>
                  <button onClick={() => startCall({ userId: profile.id, kind: 'voice', peerName: profile.display_name || profile.username, peerAvatar: profile.avatar_url })}
                    aria-label="Voice call" title="Voice call"
                    className="hidden h-9 w-9 items-center justify-center rounded-full border border-zinc-300 text-ink transition-colors hover:bg-zinc-900/[0.04] active:scale-95 dark:border-zinc-700 dark:text-zinc-100 dark:hover:bg-white/[0.06] min-[430px]:inline-flex">
                    <IconPhone size={17} strokeWidth={1.9} />
                  </button>
                  <button onClick={() => startCall({ userId: profile.id, kind: 'video', peerName: profile.display_name || profile.username, peerAvatar: profile.avatar_url })}
                    aria-label="Video call" title="Video call"
                    className="hidden h-9 w-9 items-center justify-center rounded-full border border-zinc-300 text-ink transition-colors hover:bg-zinc-900/[0.04] active:scale-95 dark:border-zinc-700 dark:text-zinc-100 dark:hover:bg-white/[0.06] min-[430px]:inline-flex">
                    <IconVideo size={18} strokeWidth={1.9} />
                  </button>
                  <GiftButton creatorId={profile.id} creatorName={displayName(profile)} variant="pill" />
                  <button onClick={message}
                    className="inline-flex h-9 items-center gap-1.5 rounded-full border border-zinc-300 px-3 text-sm font-bold text-ink transition-colors hover:bg-zinc-900/[0.04] active:scale-[0.97] dark:border-zinc-700 dark:text-zinc-100 dark:hover:bg-white/[0.06] sm:px-4">
                    <IconChat size={16} strokeWidth={2} /><span className="hidden min-[430px]:inline">Message</span>
                  </button>
                  <button onClick={toggleFollow} aria-pressed={!!profile.is_following}
                    className={`inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-sm font-bold transition-all active:scale-[0.97] ${profile.is_following || profile.follow_requested
                      ? 'border border-zinc-300 text-ink hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 dark:border-zinc-700 dark:text-zinc-100 dark:hover:border-rose-800 dark:hover:bg-rose-950/40 dark:hover:text-rose-400'
                      : 'bg-ink text-white hover:opacity-85 dark:bg-zinc-100 dark:text-zinc-900'}`}>
                    {profile.is_following ? <><IconCheck size={15} strokeWidth={2.4} /> Following</> : profile.follow_requested ? 'Requested' : <><IconUserPlus size={16} strokeWidth={2} /> Follow</>}
                  </button>
                </>
              )}
              <button onClick={() => setMoreOpen((v) => !v)} aria-label="More options" aria-haspopup="menu" aria-expanded={moreOpen} title="More"
                className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-zinc-300 text-ink transition-colors hover:bg-zinc-900/[0.04] active:scale-95 dark:border-zinc-700 dark:text-zinc-100 dark:hover:bg-white/[0.06]">
                <IconMoreHorizontal size={19} />
              </button>
              {moreOpen && (
                <>
                  <button type="button" aria-label="Close menu" onClick={() => setMoreOpen(false)} className="fixed inset-0 z-40 cursor-default" />
                  <div role="menu" className="menu absolute right-0 top-11 z-50 w-56">
                    <button role="menuitem" onClick={shareProfile} className="menu-item"><IconShare size={17} /> Share profile</button>
                    {isOwn ? (
                      <>
                        <Link role="menuitem" to="/settings" onClick={() => setMoreOpen(false)} className="menu-item"><IconSettings size={17} /> Settings</Link>
                        <button role="menuitem" onClick={async () => { setMoreOpen(false); await logout(); navigate('/login') }} className="menu-item !text-rose-600 hover:!bg-rose-50 dark:!text-rose-400 dark:hover:!bg-rose-950/40"><IconLogout size={17} /> Log out</button>
                      </>
                    ) : (
                      <>
                        <button role="menuitem" onClick={() => { setMoreOpen(false); startCall({ userId: profile.id, kind: 'voice', peerName: profile.display_name || profile.username, peerAvatar: profile.avatar_url }) }} className="menu-item min-[430px]:hidden"><IconPhone size={17} /> Voice call</button>
                        <button role="menuitem" onClick={() => { setMoreOpen(false); startCall({ userId: profile.id, kind: 'video', peerName: profile.display_name || profile.username, peerAvatar: profile.avatar_url }) }} className="menu-item min-[430px]:hidden"><IconVideo size={17} /> Video call</button>
                        {viewerIsAdmin && (
                          <button role="menuitem" onClick={() => { setMoreOpen(false); setAdminOpen(true) }} className="menu-item"><IconShield size={17} /> Admin actions</button>
                        )}
                        <button role="menuitem" onClick={() => { setMoreOpen(false); setShowReport(true) }} className="menu-item !text-rose-600 hover:!bg-rose-50 dark:!text-rose-400 dark:hover:!bg-rose-950/40"><IconFlag size={17} /> Report account</button>
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
          <h1 className="mt-3 flex min-w-0 items-center gap-1.5 text-[22px] font-extrabold leading-tight tracking-tight sm:text-2xl">
            <span className="truncate">{displayName(profile)}</span>
            {profile.is_verified && <span className="inline-flex shrink-0 translate-y-[1px]"><VerifiedBadge size={20} /></span>}
          </h1>
          <p className="flex flex-wrap items-center gap-2 text-sm font-medium faint">
            @{profile.username}
            {isSubscriber && !isOwn && (
              <span className="inline-flex items-center gap-1 rounded-full bg-gradient-to-b from-amber-400 to-amber-500 px-2.5 py-0.5 text-[11px] font-bold text-white shadow-sm">
                <IconCrown size={12} strokeWidth={2.2} /> Subscriber
              </span>
            )}
          </p>
          {viewerIsAdmin && (!profile.is_active || profile.is_banned) && (
            <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-rose-50 px-3 py-1 text-xs font-bold text-rose-700 ring-1 ring-inset ring-rose-100 dark:bg-rose-950/50 dark:text-rose-300 dark:ring-rose-900/60">
              <IconShield size={13} /> {profile.is_banned ? 'Banned' : 'Suspended'} — visible to admins only
            </p>
          )}
          {viewerIsAdmin && profile.role && profile.role !== 'user' && (
            <p className="ml-2 mt-2 inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-3 py-1 text-xs font-bold capitalize text-brand-700 ring-1 ring-inset ring-brand-100 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20">
              <IconShield size={13} /> {profile.role.replace('_', ' ')}
            </p>
          )}
          {profile.bio && <p className="mt-2.5 whitespace-pre-wrap break-words text-[15px] leading-relaxed">{profile.bio}</p>}
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-sm muted">
            {profile.location && <span className="inline-flex items-center gap-1.5"><IconPin size={16} strokeWidth={1.9} className="shrink-0 text-ink-3 dark:text-zinc-500" /> {profile.location}</span>}
            {safeWebsiteUrl(profile.website) && <a href={safeWebsiteUrl(profile.website)} target="_blank" rel="noreferrer" className="link inline-flex min-w-0 items-center gap-1.5"><IconLink size={16} strokeWidth={1.9} className="shrink-0" /><span className="truncate">{profile.website}</span></a>}
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm sm:gap-x-6">
            <span className="inline-flex items-center gap-1.5"><IconGrid size={15} strokeWidth={2} className="text-ink-3 dark:text-zinc-500" /><strong className="font-bold tabular-nums">{fmtCount(getCounts(profile).posts)}</strong> <span className="muted">posts</span></span>
            <button onClick={() => setFollowersOpen('followers')} className="inline-flex items-center gap-1.5 transition-all hover:underline hover:underline-offset-4 active:scale-[0.97]"><IconUsers size={16} strokeWidth={1.9} className="text-ink-3 dark:text-zinc-500" /><strong className="font-bold tabular-nums">{fmtCount(getCounts(profile).followers)}</strong> <span className="muted">followers</span></button>
            <button onClick={() => setFollowersOpen('following')} className="inline-flex items-center gap-1.5 transition-all hover:underline hover:underline-offset-4 active:scale-[0.97]"><IconUserPlus size={16} strokeWidth={1.9} className="text-ink-3 dark:text-zinc-500" /><strong className="font-bold tabular-nums">{fmtCount(getCounts(profile).following)}</strong> <span className="muted">following</span></button>
          </div>
        </div>
      </div>

      <CreatorSupport creatorId={profile.id} creatorName={displayName(profile)}
        onSubscribedChange={setIsSubscriber} />

      {/* Facebook-style Intro card */}
      {(profile.bio || profile.work || profile.education || profile.hometown || profile.location || profile.relationship || profile.website) && (
        <section className="card mt-4 p-5 sm:p-6">
          <div className="flex items-center justify-between">
            <h2 className="inline-flex items-center gap-2 text-lg font-bold tracking-tight"><IconUser size={19} strokeWidth={1.9} className="text-ink-3 dark:text-zinc-500" /> Intro</h2>
            {isOwn && (
              <button onClick={() => setEditing(true)} className="inline-flex items-center gap-1.5 rounded-full border border-zinc-300 px-3 py-1.5 text-xs font-bold text-ink transition-colors hover:bg-zinc-900/[0.04] active:scale-[0.97] dark:border-zinc-700 dark:text-zinc-100 dark:hover:bg-white/[0.06]">
                <IconEdit size={13} strokeWidth={2} /> Edit details
              </button>
            )}
          </div>
          <ul className="mt-4 space-y-3 text-[15px]">
            {profile.bio && <li className="whitespace-pre-wrap break-words leading-relaxed">{profile.bio}</li>}
            {profile.work && <li className="flex items-center gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-900/[0.04] text-ink-2 ring-1 ring-inset ring-zinc-900/[0.04] dark:bg-white/[0.06] dark:text-zinc-300 dark:ring-white/[0.06]"><IconBriefcase size={17} strokeWidth={1.9} /></span><span>Works at <strong className="font-semibold">{profile.work}</strong></span></li>}
            {profile.education && <li className="flex items-center gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-900/[0.04] text-ink-2 ring-1 ring-inset ring-zinc-900/[0.04] dark:bg-white/[0.06] dark:text-zinc-300 dark:ring-white/[0.06]"><IconGraduation size={17} strokeWidth={1.9} /></span><span>Studied at <strong className="font-semibold">{profile.education}</strong></span></li>}
            {profile.location && <li className="flex items-center gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-900/[0.04] text-ink-2 ring-1 ring-inset ring-zinc-900/[0.04] dark:bg-white/[0.06] dark:text-zinc-300 dark:ring-white/[0.06]"><IconPin size={17} strokeWidth={1.9} /></span><span>Lives in <strong className="font-semibold">{profile.location}</strong></span></li>}
            {profile.hometown && <li className="flex items-center gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-900/[0.04] text-ink-2 ring-1 ring-inset ring-zinc-900/[0.04] dark:bg-white/[0.06] dark:text-zinc-300 dark:ring-white/[0.06]"><IconHome size={17} strokeWidth={1.9} /></span><span>From <strong className="font-semibold">{profile.hometown}</strong></span></li>}
            {profile.relationship && <li className="flex items-center gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-900/[0.04] text-ink-2 ring-1 ring-inset ring-zinc-900/[0.04] dark:bg-white/[0.06] dark:text-zinc-300 dark:ring-white/[0.06]"><IconHeart size={17} strokeWidth={1.9} /></span><span>{RELATIONSHIP_LABELS[profile.relationship] ?? profile.relationship}</span></li>}
            {safeWebsiteUrl(profile.website) && <li className="flex items-center gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-900/[0.04] text-ink-2 ring-1 ring-inset ring-zinc-900/[0.04] dark:bg-white/[0.06] dark:text-zinc-300 dark:ring-white/[0.06]"><IconLink size={17} strokeWidth={1.9} /></span><a href={safeWebsiteUrl(profile.website)} target="_blank" rel="noreferrer" className="link min-w-0 truncate">{profile.website}</a></li>}
          </ul>
        </section>
      )}

      {highlights.length > 0 && (
        <div className="card no-scrollbar mt-4 flex gap-4 overflow-x-auto p-4">
          {highlights.map((h) => (
            <button key={h.id} onClick={() => setStoryView({ stories: highlights, index: highlights.indexOf(h) })}
              className="w-20 shrink-0 text-center transition-transform duration-200 hover:scale-[1.03] active:scale-95">
              <span className="ring-story mx-auto block h-16 w-16 rounded-full p-[2.5px]">
                <img src={mediaUrl(h.media_url)} alt="" className="h-full w-full rounded-full object-cover ring-2 ring-surface dark:ring-zinc-900" />
              </span>
              <p className="mt-1.5 truncate text-xs font-medium muted">{h.caption || 'Highlight'}</p>
            </button>
          ))}
        </div>
      )}

      <div role="tablist" aria-label="Profile content" className="card mt-4 flex overflow-hidden !p-0">
        {([
          ['posts', 'Posts', IconGrid],
          ['videos', 'Videos', IconPlayCircle],
          ['saved', 'Saved', IconBookmark],
          ['liked', 'Liked', IconHeart],
        ] as [Tab, string, typeof IconGrid][]).map(([t, label, Icon]) => (
          <button key={t} role="tab" aria-label={label} aria-selected={tab === t} onClick={() => changeTab(t)}
            className={`relative flex min-h-12 flex-1 items-center justify-center gap-1.5 px-1 text-[13px] transition-colors hover:bg-zinc-900/[0.03] active:scale-[0.98] dark:hover:bg-white/[0.04] sm:gap-2 sm:text-sm ${tab === t ? 'font-extrabold text-ink dark:text-zinc-50' : 'font-semibold text-ink-3 dark:text-zinc-500'}`}>
            <Icon size={18} strokeWidth={tab === t ? 2.2 : 1.9} className={tab === t ? 'text-brand-600 dark:text-brand-400' : ''} />
            <span className="hidden min-[380px]:inline">{label}</span>
            {tab === t && <span className="absolute inset-x-4 bottom-0 h-[3px] rounded-full bg-brand-500 sm:inset-x-6" />}
          </button>
        ))}
      </div>

      <div className="mt-4 space-y-4">
        {tabLoading ? <Spinner />
          : posts.length === 0 ? (
            <EmptyState title={tab === 'posts' ? 'No posts yet' : tab === 'saved' ? 'Nothing saved yet' : 'No liked posts yet'}
              body={tab === 'posts' ? 'Posts will appear here.' : undefined} />
          ) : tab === 'videos' ? (
            (() => {
              const vids = posts.filter(hasVideo)
              if (vids.length === 0) return <EmptyState title="No videos yet" />
              return (
                <div className="grid grid-cols-3 gap-1">
                  {vids.map((p) => {
                    const v = p.media!.find((m) => m.kind === 'video')!
                    return (
                      <button key={p.id} type="button" aria-label="Watch as reel"
                        onClick={() => openReelViewer({ posts: vids, index: vids.findIndex((x) => x.id === p.id) })}
                        className="group relative aspect-[3/4] overflow-hidden rounded-lg bg-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                        <img src={mediaUrl(coverPoster(v.url, p.edit_meta?.cover_time, v.thumbnail_url))} alt={p.caption ?? ''} loading="lazy"
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105" />
                        <span className="absolute bottom-1.5 left-1.5 inline-flex items-center gap-1 text-xs font-semibold tabular-nums text-white [text-shadow:0_1px_6px_rgb(0_0_0/0.7)]">
                          <IconPlay size={12} /> {fmtCount(p.view_count || 0)}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )
            })()
          ) : posts.map((p) => <PostCard key={p.id} post={p} queue={posts} onDeleted={(id) => setPosts((prev) => prev.filter((x) => x.id !== id))} onReposted={(np) => setPosts((prev) => [np, ...prev])} />)}
      </div>

      {showReport && (
        <ReportDialog targetType="user" targetId={profile.id} ownerId={profile.id}
          ownerName={displayName(profile)} onClose={() => setShowReport(false)} />
      )}
      {adminOpen && viewerIsAdmin && !adminConfirm && (
        <Modal title={`Admin — @${profile.username}`} onClose={() => setAdminOpen(false)}>
          <div className="grid gap-2">
            <button className="menu-item !rounded-2xl ring-1 ring-inset ring-line/70 dark:ring-zinc-800"
              onClick={() => navigate(`/admin?tab=audience&user=${profile.id}`)}>
              <IconTarget size={17} /> Audience insights
            </button>
            {!profile.is_verified && (
              <button className="menu-item !rounded-2xl ring-1 ring-inset ring-line/70 dark:ring-zinc-800"
                onClick={() => setAdminConfirm({ label: `Grant verified badge to @${profile.username}?`, run: () => api.grantVerification(profile.id) })}>
                <IconShield size={17} /> Grant verified badge
              </button>
            )}
            {!!profile.is_verified && (
              <button className="menu-item !rounded-2xl ring-1 ring-inset ring-line/70 dark:ring-zinc-800"
                onClick={() => setAdminConfirm({ label: `Revoke verified badge from @${profile.username}?`, run: () => api.revokeVerification(profile.id) })}>
                <IconX size={17} /> Revoke badge
              </button>
            )}
            {!profile.verified_permanent && (
              <button className="menu-item !rounded-2xl ring-1 ring-inset ring-line/70 dark:ring-zinc-800"
                onClick={() => setAdminConfirm({ label: `Activate free verification week for @${profile.username}?`, run: () => api.activateTrialForUser(profile.id) })}>
                <IconGift size={17} /> Activate free week
              </button>
            )}
            {profile.is_active && !profile.is_banned && (
              <button className="menu-item !rounded-2xl !text-amber-700 ring-1 ring-inset ring-line/70 dark:!text-amber-300 dark:ring-zinc-800"
                onClick={() => setAdminConfirm({ label: `Suspend @${profile.username}? They will be logged out.`, run: () => api.suspendUser(profile.id) as Promise<User> })}>
                <IconPauseCircle size={17} /> Suspend account
              </button>
            )}
            {(!profile.is_active || profile.is_banned) && (
              <button className="menu-item !rounded-2xl !text-emerald-700 ring-1 ring-inset ring-line/70 dark:!text-emerald-300 dark:ring-zinc-800"
                onClick={() => setAdminConfirm({ label: `Reactivate @${profile.username}?`, run: () => api.restoreUser(profile.id) as Promise<User> })}>
                <IconPlayCircle size={17} /> Reactivate account
              </button>
            )}
            {!profile.is_banned && (
              <button className="menu-item !rounded-2xl !text-rose-600 ring-1 ring-inset ring-line/70 dark:!text-rose-400 dark:ring-zinc-800"
                onClick={() => setAdminConfirm({ label: `Ban @${profile.username}?`, run: () => api.banUser(profile.id) as Promise<User> })}>
                <IconBan size={17} /> Ban account
              </button>
            )}
            {viewerIsSuper && (
              <label className="mt-1 block text-sm">
                <span className="font-medium">Role</span>
                <select value={profile.role ?? 'user'}
                  onChange={(e) => {
                    const role = e.target.value
                    setAdminConfirm({ label: `Change @${profile.username} role to ${role}?`, run: () => api.setUserRole(profile.id, role) })
                  }}
                  className="input mt-1.5 w-full">
                  {['user', 'support', 'moderator', 'admin', 'super_admin'].map((r) => (
                    <option key={r} value={r}>{r}</option>
                  ))}
                </select>
              </label>
            )}
          </div>
        </Modal>
      )}
      {adminConfirm && (
        <Modal title="Confirm" onClose={() => { if (!adminBusy) setAdminConfirm(null) }}>
          <p className="text-sm leading-relaxed">{adminConfirm.label}</p>
          <div className="mt-5 flex gap-2.5">
            <button onClick={() => setAdminConfirm(null)} disabled={adminBusy} className="btn-secondary flex-1 !py-2.5">Cancel</button>
            <button onClick={runAdminAction} disabled={adminBusy} className="btn-primary flex-1 !py-2.5 disabled:opacity-60">
              {adminBusy ? '…' : 'Confirm'}
            </button>
          </div>
        </Modal>
      )}
      {editing && <EditProfileModal profile={profile} onClose={() => setEditing(false)} onPhotoSaved={(patch) => setProfile((prev) => (prev ? { ...prev, ...patch } : prev))} onSaved={async (u) => { setProfile(u); setEditing(false); await refreshUser() }} />}
      {followersOpen && (
        <FollowListModal userId={profile.id} kind={followersOpen} onClose={() => setFollowersOpen(null)}
          onFollowingDelta={(d) => {
            // Following/unfollowing from the modal changes MY following
            // count, visible when this is my own profile.
            if (!me || me.id !== profile.id) return
            setProfile((cur) => {
              if (!cur) return cur
              const c = getCounts(cur)
              return { ...cur, counts: { ...c, following: Math.max(0, c.following + d) } }
            })
          }} />
      )}
      {storyView && (
        <StoryViewer
          stories={storyView.stories}
          index={storyView.index}
          onClose={() => { setStoryView(null); loadProfile() }}
          onNavigate={(i) => setStoryView((cur) => (cur ? { ...cur, index: i } : cur))}
        />
      )}
    </div>
  )
}

function EditProfileModal({ profile, onClose, onSaved, onPhotoSaved }: { profile: User; onClose: () => void; onSaved: (u: User) => void; onPhotoSaved: (patch: Partial<User>) => void }) {
  const [displayName, setDisplayName] = useState(profile.display_name || '')
  const [username, setUsername] = useState(profile.username)
  const [usernameState, setUsernameState] = useState<'idle' | 'checking' | 'ok' | 'taken' | 'invalid'>('idle')
  const [usernameMsg, setUsernameMsg] = useState('')
  const [bio, setBio] = useState(profile.bio || '')
  const [website, setWebsite] = useState(profile.website || '')
  const [location, setLocation] = useState(profile.location || '')
  const [work, setWork] = useState(profile.work || '')
  const [education, setEducation] = useState(profile.education || '')
  const [hometown, setHometown] = useState(profile.hometown || '')
  const [relationship, setRelationship] = useState(profile.relationship || '')
  const [uploadStatus, setUploadStatus] = useState('')
  const [isPrivate, setIsPrivate] = useState(!!profile.is_private)
  const [allowMessages, setAllowMessages] = useState('everyone')
  const [commentPrivacy, setCommentPrivacy] = useState('everyone')
  const [avatarPreview, setAvatarPreview] = useState<string | undefined>(undefined)
  const [coverPreview, setCoverPreview] = useState<string | undefined>(undefined)
  const [avatarUrl, setAvatarUrl] = useState<string | null>(profile.avatar_url || null)
  const [coverUrl, setCoverUrl] = useState<string | null>(profile.cover_url || null)
  const [photoBusy, setPhotoBusy] = useState<'avatar' | 'cover' | null>(null)
  const { refreshUser } = useAuth()
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const { toast } = useToast()
  const navigate = useNavigate()

  useEffect(() => {
    api.settings().then((s) => {
      if (s.allow_messages_from) setAllowMessages(s.allow_messages_from)
      if (s.comment_privacy) setCommentPrivacy(s.comment_privacy)
    }).catch(() => {})
  }, [])

  useEffect(() => () => { if (avatarPreview) URL.revokeObjectURL(avatarPreview) }, [avatarPreview])
  useEffect(() => () => { if (coverPreview) URL.revokeObjectURL(coverPreview) }, [coverPreview])

  // Debounced username availability check.
  useEffect(() => {
    if (username === profile.username) { setUsernameState('idle'); setUsernameMsg(''); return }
    if (!/^[a-zA-Z0-9_]{3,30}$/.test(username)) {
      setUsernameState('invalid')
      setUsernameMsg('3–30 letters, numbers or _ only')
      return
    }
    setUsernameState('checking'); setUsernameMsg('Checking…')
    const t = window.setTimeout(async () => {
      try {
        const r = await api.checkUsername(username)
        if (r.available) { setUsernameState('ok'); setUsernameMsg(r.current ? 'This is your current username' : 'Username is available') }
        else { setUsernameState('taken'); setUsernameMsg(r.reason || 'Username is already taken') }
      } catch { setUsernameState('idle'); setUsernameMsg('') }
    }, 500)
    return () => window.clearTimeout(t)
  }, [username, profile.username])

  const pickFile = async (kind: 'avatar' | 'cover', file: File | undefined) => {
    if (!file) return
    if (!file.type.startsWith('image/')) { toast('Please choose an image file', 'error'); return }
    // Compress in the browser first: a raw phone photo is 3–8 MB.
    // Avatar 512px / cover 1200px JPEG ≈ 60–150 KB.
    setUploadStatus('Compressing photo…')
    const compressed = await compressImage(file, kind === 'avatar'
      ? { maxDim: 512, quality: 0.82 }
      : { maxDim: 1200, quality: 0.82 })
    const url = URL.createObjectURL(compressed)
    if (kind === 'avatar') setAvatarPreview(url)
    else setCoverPreview(url)
    // Upload immediately on pick (like Facebook) — no need to press Save,
    // and the profile behind the modal updates as soon as it lands.
    setPhotoBusy(kind)
    setUploadStatus(`Uploading ${kind}… (${fmtBytes(compressed.size)})`)
    const onPct = (pct: number) => setUploadStatus(`Uploading ${kind}… ${pct}%`)
    try {
      const res = kind === 'avatar'
        ? await api.uploadAvatar(compressed, onPct)
        : await api.uploadCover(compressed, onPct)
      const landed = (kind === 'avatar' ? res.avatar_url : res.cover_url) || null
      if (kind === 'avatar') { setAvatarUrl(landed); onPhotoSaved({ avatar_url: landed }) }
      else { setCoverUrl(landed); onPhotoSaved({ cover_url: landed }) }
      await refreshUser()
      toast(kind === 'avatar' ? 'Profile photo updated' : 'Cover photo updated', 'success')
    } catch (err) {
      // Lost reply? Verify against the fresh profile before failing.
      const lost =
        err instanceof UploadTimeoutError || err instanceof TypeError ||
        (err instanceof ApiError && [502, 503, 504].includes(err.status))
      const me = lost ? await api.me().catch(() => null) : null
      const landedUrl = kind === 'avatar' ? me?.avatar_url : me?.cover_url
      const previous = kind === 'avatar' ? avatarUrl : coverUrl
      if (landedUrl && landedUrl !== previous) {
        if (kind === 'avatar') { setAvatarUrl(landedUrl); onPhotoSaved({ avatar_url: landedUrl }) }
        else { setCoverUrl(landedUrl); onPhotoSaved({ cover_url: landedUrl }) }
        await refreshUser()
        toast(kind === 'avatar' ? 'Profile photo updated' : 'Cover photo updated', 'success')
      } else {
        if (kind === 'avatar') setAvatarPreview(undefined)
        else setCoverPreview(undefined)
        toast(err instanceof Error ? err.message : 'Upload failed — please try again', 'error')
      }
    } finally {
      setPhotoBusy(null)
      setUploadStatus('')
    }
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    const errs: Record<string, string> = {}
    if (!displayName.trim()) errs.displayName = 'Display name is required'
    if (displayName.length > 80) errs.displayName = 'Display name must be 80 characters or less'
    if (usernameState === 'taken' || usernameState === 'invalid') errs.username = usernameMsg || 'Choose a different username'
    if (bio.length > 500) errs.bio = 'Bio must be 500 characters or less'
    if (website && !/^https?:\/\/.+\..+/.test(website.trim())) errs.website = 'Website must start with http:// or https://'
    if (location.length > 120) errs.location = 'Location must be 120 characters or less'
    if (work.length > 120) errs.work = 'Work must be 120 characters or less'
    if (education.length > 120) errs.education = 'Education must be 120 characters or less'
    if (hometown.length > 120) errs.hometown = 'Hometown must be 120 characters or less'
    setErrors(errs)
    if (Object.keys(errs).length) return
    setBusy(true)
    try {
      setUploadStatus('Saving…')
      const updated = await api.updateMe({
        username: username !== profile.username ? username : undefined,
        display_name: displayName.trim(),
        bio: bio.trim() || null,
        website: website.trim() || null,
        location: location.trim() || null,
        work: work.trim() || null,
        education: education.trim() || null,
        hometown: hometown.trim() || null,
        relationship: (relationship as 'single' | 'in_relationship' | 'engaged' | 'married' | 'complicated' | 'prefer_not_to_say') || null,
        is_private: isPrivate,
      })
      await api.updateSettings({ allow_messages_from: allowMessages, comment_privacy: commentPrivacy })
      const fresh = await api.getUser(updated.username)
      toast('Profile updated', 'success')
      onSaved(fresh)
      if (updated.username !== profile.username) navigate(`/profile/${updated.username}`, { replace: true })
    } catch (err) {
      // A 502/503/504 or a dropped connection is the tunnel flapping, not a
      // problem with the profile — say so plainly instead of flashing the
      // raw status code.
      const transient =
        err instanceof TypeError ||
        (err instanceof ApiError && [502, 503, 504].includes(err.status))
      toast(
        transient ? 'Connection dropped — please try saving again' : err instanceof Error ? err.message : 'Update failed',
        'error',
      )
    }
    finally { setBusy(false); setUploadStatus('') }
  }

  return (
    <Modal title="Edit profile" onClose={onClose} wide>
      <form onSubmit={save} className="space-y-5">
        {/* Photos */}
        <section>
          <h3 className="mb-3 flex items-center gap-2 text-sm font-bold tracking-tight"><span className="h-4 w-1 rounded-full bg-gradient-to-b from-brand-500 to-accent-500" />Photos</h3>
          <div>
          <div className="relative h-32 overflow-hidden rounded-2xl bg-gradient-to-br from-brand-500 via-brand-600 to-accent-500 ring-1 ring-black/[0.06] dark:ring-white/10 sm:h-40">
            {(coverPreview || coverUrl) && (
              <img src={coverPreview ?? mediaUrl(coverUrl)} alt="" className="h-full w-full object-cover" />
            )}
            <span className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-black/30 to-transparent" />
            <label className="absolute right-3 top-3 cursor-pointer rounded-full bg-black/55 px-3 py-1.5 text-xs font-semibold text-white ring-1 ring-inset ring-white/25 backdrop-blur-md transition-all hover:bg-black/70 active:scale-95">
              <span className="inline-flex items-center gap-1.5"><IconImage size={14} /> Change cover</span>
              <input type="file" accept="image/*" className="hidden" disabled={photoBusy !== null} onChange={(e) => { pickFile('cover', e.target.files?.[0]); e.target.value = '' }} />
            </label>
          </div>
          <div className="-mt-9 ml-4 flex items-end gap-3">
            <div className="relative">
              <Avatar user={{ ...profile, avatar_url: avatarPreview ? undefined : avatarUrl }} size={80} className="border-4 border-surface bg-surface shadow-lift dark:border-zinc-900" />
              {avatarPreview && <img src={avatarPreview} alt="" className="absolute inset-0 h-[80px] w-[80px] rounded-full border-4 border-surface object-cover shadow-lift dark:border-zinc-900" />}
              <label className="absolute bottom-0 right-0 cursor-pointer rounded-full bg-gradient-to-b from-brand-500 to-brand-600 p-2.5 text-white shadow-brand ring-2 ring-surface transition-transform hover:scale-105 active:scale-95 dark:ring-zinc-900" title="Change avatar">
                <IconImage size={14} />
                <input type="file" accept="image/*" className="hidden" disabled={photoBusy !== null} onChange={(e) => { pickFile('avatar', e.target.files?.[0]); e.target.value = '' }} />
              </label>
            </div>
            <p className="pb-1 text-xs leading-relaxed muted">Photos upload as soon as you pick them — compressed in your browser first, so a big phone photo uploads in seconds.</p>
          </div>
          </div>
        </section>

        {/* Intro */}
        <section className="space-y-4">
          <h3 className="flex items-center gap-2 text-sm font-bold tracking-tight"><span className="h-4 w-1 rounded-full bg-gradient-to-b from-brand-500 to-accent-500" />Intro</h3>
        <div>
          <div className="flex items-center justify-between">
            <label className="label">Display name</label>
            <span className={`text-xs tabular-nums ${displayName.length > 80 ? 'font-semibold text-rose-600 dark:text-rose-400' : 'muted'}`}>{displayName.length} / 80</span>
          </div>
          <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} className="mt-1 w-full input" maxLength={90} />
          {errors.displayName && <p className="mt-1 text-xs font-medium text-rose-600 dark:text-rose-400">{errors.displayName}</p>}
        </div>

        <div>
          <div className="flex items-center justify-between">
            <label className="label">Username</label>
            {usernameState === 'checking' && <span className="text-xs muted">Checking…</span>}
            {usernameState === 'ok' && <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400"><IconCheck size={13} /> {usernameMsg}</span>}
            {(usernameState === 'taken' || usernameState === 'invalid') && <span className="text-xs font-semibold text-rose-600 dark:text-rose-400">{usernameMsg}</span>}
          </div>
          <div className="relative mt-1">
            <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-medium text-ink-3 dark:text-zinc-500">@</span>
            <input value={username} onChange={(e) => setUsername(e.target.value.trim())} className="w-full input !pl-8" maxLength={30} />
          </div>
          {errors.username && <p className="mt-1 text-xs font-medium text-rose-600 dark:text-rose-400">{errors.username}</p>}
          <p className="mt-1 text-xs muted">Changing your username changes your profile link.</p>
        </div>

        <div>
          <div className="flex items-center justify-between">
            <label className="label">Bio</label>
            <span className={`text-xs tabular-nums ${bio.length > 500 ? 'font-semibold text-rose-600 dark:text-rose-400' : 'muted'}`}>{bio.length} / 500</span>
          </div>
          <textarea value={bio} onChange={(e) => setBio(e.target.value)} rows={3} className="mt-1 w-full input" maxLength={520} placeholder="Tell people about yourself…" />
          {errors.bio && <p className="mt-1 text-xs font-medium text-rose-600 dark:text-rose-400">{errors.bio}</p>}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label">Website</label>
            <input value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://example.com" className="mt-1 w-full input" />
            {errors.website && <p className="mt-1 text-xs font-medium text-rose-600 dark:text-rose-400">{errors.website}</p>}
          </div>
          <div>
            <label className="label">Location</label>
            <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="City, Country" className="mt-1 w-full input" />
            {errors.location && <p className="mt-1 text-xs font-medium text-rose-600 dark:text-rose-400">{errors.location}</p>}
          </div>
          <div>
            <label className="label">Work</label>
            <input value={work} onChange={(e) => setWork(e.target.value)} placeholder="Where do you work?" className="mt-1 w-full input" maxLength={130} />
            {errors.work && <p className="mt-1 text-xs font-medium text-rose-600 dark:text-rose-400">{errors.work}</p>}
          </div>
          <div>
            <label className="label">Education</label>
            <input value={education} onChange={(e) => setEducation(e.target.value)} placeholder="Where did you study?" className="mt-1 w-full input" maxLength={130} />
            {errors.education && <p className="mt-1 text-xs font-medium text-rose-600 dark:text-rose-400">{errors.education}</p>}
          </div>
          <div>
            <label className="label">Hometown</label>
            <input value={hometown} onChange={(e) => setHometown(e.target.value)} placeholder="Where are you from?" className="mt-1 w-full input" maxLength={130} />
            {errors.hometown && <p className="mt-1 text-xs font-medium text-rose-600 dark:text-rose-400">{errors.hometown}</p>}
          </div>
          <div>
            <label className="label">Relationship status</label>
            <select value={relationship} onChange={(e) => setRelationship(e.target.value)} className="mt-1 w-full input">
              <option value="">—</option>
              <option value="single">Single</option>
              <option value="in_relationship">In a relationship</option>
              <option value="engaged">Engaged</option>
              <option value="married">Married</option>
              <option value="complicated">It&apos;s complicated</option>
              <option value="prefer_not_to_say">Prefer not to say</option>
            </select>
          </div>
        </div>
        </section>

        <div className="space-y-4 rounded-2xl border border-line/90 bg-surface-2/40 p-4 dark:border-zinc-800 dark:bg-zinc-800/30">
          <h3 className="flex items-center gap-2 text-sm font-bold tracking-tight"><span className="h-4 w-1 rounded-full bg-gradient-to-b from-brand-500 to-accent-500" />Privacy</h3>
          <label className="flex cursor-pointer items-start justify-between gap-3 text-sm">
            <span>
              <span className="block font-semibold">Private account</span>
              <span className="muted">Only approved followers can see your posts.</span>
            </span>
            <input type="checkbox" checked={isPrivate} onChange={(e) => setIsPrivate(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer accent-brand-600" />
          </label>
          <div>
            <label className="label">Who can message you</label>
            <select value={allowMessages} onChange={(e) => setAllowMessages(e.target.value)} className="mt-1 w-full input">
              <option value="everyone">Everyone</option>
              <option value="followers">Followers only</option>
              <option value="none">No one</option>
            </select>
          </div>
          <div>
            <label className="label">Who can comment on your posts</label>
            <select value={commentPrivacy} onChange={(e) => setCommentPrivacy(e.target.value)} className="mt-1 w-full input">
              <option value="everyone">Everyone</option>
              <option value="followers">Followers only</option>
              <option value="none">No one</option>
            </select>
          </div>
        </div>

        {uploadStatus && (
          <div>
            <div className="h-2 overflow-hidden rounded-full bg-surface-2 dark:bg-zinc-800">
              <div className="h-full animate-pulse bg-gradient-to-r from-brand-500 to-accent-500" style={{ width: '100%' }} />
            </div>
            <p className="mt-1 text-xs font-medium text-brand-600 dark:text-brand-400">{uploadStatus}</p>
          </div>
        )}
        <div className="flex gap-2 border-t border-line/70 pt-4 dark:border-zinc-800">
          <button type="button" onClick={onClose} className="btn-secondary flex-1 !py-2.5">Cancel</button>
          <button disabled={busy || usernameState === 'checking' || usernameState === 'taken' || usernameState === 'invalid'} className="btn-primary flex-1 !py-2.5">
            {busy ? (uploadStatus || 'Saving…') : 'Save changes'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

function FollowListModal({ userId, kind, onClose, onFollowingDelta }: {
  userId: number
  kind: 'followers' | 'following'
  onClose: () => void
  onFollowingDelta?: (delta: number) => void
}) {
  const [users, setUsers] = useState<User[]>([])
  const [loading, setLoading] = useState(true)
  const [confirmId, setConfirmId] = useState<number | null>(null)
  const [busyId, setBusyId] = useState<number | null>(null)
  const { user: me } = useAuth()
  const { toast } = useToast()
  useEffect(() => {
    const fn = kind === 'followers' ? api.followers : api.following
    fn(userId).then((d) => setUsers(normalizePage<User>(d).items)).catch(() => {}).finally(() => setLoading(false))
  }, [userId, kind])

  const patch = (id: number, p: Partial<User>) =>
    setUsers((cur) => cur.map((x) => (x.id === id ? { ...x, ...p } : x)))

  const toggle = async (u: User) => {
    if (busyId) return
    // Following -> first tap arms an inline "Unfollow?" confirmation.
    if (u.is_following && confirmId !== u.id) {
      setConfirmId(u.id)
      window.setTimeout(() => setConfirmId((c) => (c === u.id ? null : c)), 3000)
      return
    }
    setConfirmId(null)
    setBusyId(u.id)
    const wasFollowing = !!u.is_following
    const wasRequested = !!u.follow_requested
    // Optimistic: follow / follow-back / unfollow / cancel request.
    patch(u.id, { is_following: !wasFollowing && !wasRequested, follow_requested: false })
    if (!wasRequested) onFollowingDelta?.(wasFollowing ? -1 : 1)
    try {
      if (wasFollowing || wasRequested) {
        await api.unfollow(u.id)
      } else {
        const res = await api.follow(u.id) as { status?: string }
        if (res?.status === 'requested') {
          patch(u.id, { is_following: false, follow_requested: true })
          onFollowingDelta?.(-1)
        }
      }
    } catch (e) {
      patch(u.id, { is_following: wasFollowing, follow_requested: wasRequested })
      if (!wasRequested) onFollowingDelta?.(wasFollowing ? 1 : -1)
      toast(e instanceof Error ? e.message : 'Follow failed', 'error')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <Modal title={kind === 'followers' ? 'Followers' : 'Following'} onClose={onClose}>
      {loading ? <Spinner /> : users.length === 0 ? <EmptyState title="Nobody here yet" /> : (
        <ul className="space-y-1">
          {users.map((u) => {
            const isMe = !!me && me.id === u.id
            const confirming = confirmId === u.id
            const label = confirming ? 'Unfollow?'
              : u.is_following ? 'Following'
              : u.follow_requested ? 'Requested'
              : u.follows_me ? 'Follow back'
              : 'Follow'
            return (
              <li key={u.id} className="flex items-center justify-between gap-3 rounded-2xl px-2 py-2 transition-colors hover:bg-surface-2/70 dark:hover:bg-zinc-800/60">
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar user={u} size={40} link onClick={onClose} />
                  <span className="min-w-0">
                    <Link to={`/profile/${u.username}`} onClick={onClose} className="block truncate text-sm font-semibold hover:underline hover:underline-offset-2"><NameWithBadge user={u} /></Link>
                    <span className="block truncate text-xs muted">@{u.username}{u.follows_me && !isMe ? ' · Follows you' : ''}</span>
                  </span>
                </div>
                {isMe ? (
                  <span className="shrink-0 px-2 text-xs font-semibold muted">You</span>
                ) : (
                  <button type="button" onClick={() => toggle(u)} disabled={busyId === u.id}
                    aria-pressed={!!u.is_following}
                    aria-label={`${label} ${u.username}`}
                    className={`shrink-0 rounded-full px-4 py-1.5 text-xs font-bold transition-all active:scale-[0.97] disabled:opacity-60 ${
                      confirming
                        ? 'bg-rose-600 text-white hover:bg-rose-700'
                        : u.is_following || u.follow_requested
                          ? 'border border-zinc-300 text-ink hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 dark:border-zinc-700 dark:text-zinc-100 dark:hover:border-rose-800 dark:hover:bg-rose-950/40 dark:hover:text-rose-400'
                          : 'bg-brand-600 text-white shadow-brand hover:bg-brand-700'
                    }`}>
                    {label}
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </Modal>
  )
}
