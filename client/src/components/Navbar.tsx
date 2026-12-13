import { useEffect, useState } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { api } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { useTheme } from '../context/ThemeContext'
import { useSite } from '../context/SiteContext'
import { onSocket } from '../lib/socket'
import { useToast } from '../context/ToastContext'
import { Avatar } from './ui'
import {
  IconBell, IconBookmark, IconChat, IconCompass, IconFilm, IconHome, IconLive, IconLogout, IconMoon,
  IconPlus, IconSearch, IconSettings, IconShield, IconSun, IconUsers, IconWallet, Logo,
} from './icons'
import { useLives } from './LiveBits'

const NAV = [
  { to: '/', label: 'Home', Icon: IconHome },
  { to: '/explore', label: 'Explore', Icon: IconCompass },
  { to: '/notifications', label: 'Notifications', Icon: IconBell },
  { to: '/messages', label: 'Messages', Icon: IconChat },
  { to: '/bookmarks', label: 'Bookmarks', Icon: IconBookmark },
  { to: '/reels', label: 'Reels', Icon: IconFilm },
  { to: '/live', label: 'Live', Icon: IconLive },
  { to: '/groups', label: 'Groups', Icon: IconUsers },
  { to: '/earn', label: 'Earn', Icon: IconWallet },
]

const MOBILE_TABS = [
  { to: '/', label: 'Home', Icon: IconHome },
  { to: '/reels', label: 'Reels', Icon: IconFilm },
  { to: '/messages', label: 'Messages', Icon: IconChat },
  { to: '/notifications', label: 'Notifications', Icon: IconBell },
]

export default function Navbar() {
  const { user, logout } = useAuth()
  const { dark, toggle } = useTheme()
  const { site } = useSite()
  const [unread, setUnread] = useState(0)
  const [msgUnread, setMsgUnread] = useState(0)
  const [adminPending, setAdminPending] = useState(0)
  const isAdmin = !!user && ['admin', 'super_admin'].includes(user.role ?? '')
  const [query, setQuery] = useState('')
  const navigate = useNavigate()
  const location = useLocation()
  const onSavedTab = location.pathname === `/profile/${user?.username}` && new URLSearchParams(location.search).get('tab') === 'saved'
  const { toast } = useToast()
  const { lives } = useLives(60_000)
  const liveCount = lives.length

  useEffect(() => {
    if (!user) return
    const load = () => api.unreadCount().then((d) => {
      const n = typeof d === 'number' ? d : (d.unreadCount ?? d.count ?? d.unread ?? 0)
      setUnread(n)
    }).catch(() => {})
    const loadMsg = () => api.messagesUnreadCount()
      .then((d) => setMsgUnread(d.unreadCount ?? d.count ?? 0)).catch(() => {})
    const loadAdmin = () => {
      if (!isAdmin) return
      api.adminVerificationPendingCount()
        .then((d) => setAdminPending(d.pending || 0)).catch(() => {})
    }
    load()
    loadMsg()
    loadAdmin()
    const off1 = onSocket('notification:count', (p) => {
      if (typeof p.unreadCount === 'number') setUnread(p.unreadCount)
    })
    const off2 = onSocket('notification:new', (n) => {
      const name = n.actor?.display_name || n.actor?.username
      toast(name && n.body ? `${name} ${n.body}` : (n.body || 'New notification'), 'info')
      load()
      if (typeof n.type === 'string' && n.type.startsWith('verification_')) loadAdmin()
    })
    // Messages nav indicator: live on incoming messages, cleared on read.
    const off3 = onSocket('message:new', (raw) => {
      const m = raw as { sender_id?: number }
      if (m.sender_id && m.sender_id !== user.id) {
        setMsgUnread((n) => n + 1)
        // Reconcile with the server (covers reading it right away in an
        // open conversation, where mark-read fires moments later).
        window.setTimeout(loadMsg, 1200)
      }
    })
    const off4 = onSocket('message:read', (p) => {
      if (p.userId === user.id) loadMsg()
    })
    const t = window.setInterval(() => { load(); loadMsg(); loadAdmin() }, 60000)
    return () => { off1(); off2(); off3(); off4(); window.clearInterval(t) }
  }, [user, toast, isAdmin])

  // Entering/leaving Messages can change the count (mark-read on open).
  useEffect(() => {
    if (!user) return
    const t = window.setTimeout(() => {
      api.messagesUnreadCount().then((d) => setMsgUnread(d.unreadCount ?? d.count ?? 0)).catch(() => {})
    }, 600)
    return () => window.clearTimeout(t)
  }, [user, location.pathname])

  const search = (e: React.FormEvent) => {
    e.preventDefault()
    if (query.trim()) navigate(`/search?q=${encodeURIComponent(query.trim())}`)
  }

  const badge = unread > 0 && (
    <span className="badge-count ml-auto animate-pop-in">
      {unread > 99 ? '99+' : unread}
    </span>
  )

  const topBarBtn = ({ isActive }: { isActive: boolean }) =>
    `relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-colors duration-150 active:scale-90 ${
      isActive
        ? 'text-ink after:absolute after:bottom-1 after:h-1 after:w-1 after:rounded-full after:bg-brand-500 dark:text-white'
        : 'text-zinc-600 hover:bg-zinc-900/[0.06] hover:text-ink dark:text-zinc-300 dark:hover:bg-white/10 dark:hover:text-white'
    }`

  const navItem = ({ isActive }: { isActive: boolean }) =>
    `group relative flex items-center gap-3 rounded-2xl px-3.5 py-2.5 text-[15px] font-medium transition-all duration-150 active:scale-[0.98] ${
      isActive
        ? 'bg-gradient-to-r from-brand-50 to-brand-50/40 font-bold text-brand-700 shadow-[inset_0_0_0_1px_rgb(79_70_229/0.08)] dark:from-brand-500/15 dark:to-brand-500/5 dark:text-brand-300 dark:shadow-[inset_0_0_0_1px_rgb(99_102_241/0.25)]'
        : 'text-ink-2 hover:bg-zinc-900/[0.04] hover:text-ink dark:text-zinc-300 dark:hover:bg-white/5 dark:hover:text-zinc-100'
    }`

  return (
    <>
      {/* ---------- Desktop sidebar ---------- */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-[272px] flex-col border-r border-line/80 bg-surface/90 px-3 py-5 backdrop-blur-xl lg:flex dark:border-zinc-800/80 dark:bg-zinc-950/90">
        <Link to="/" className="group flex items-center gap-2.5 px-2 pb-5">
          <span className="transition-transform duration-200 group-hover:scale-105 group-hover:-rotate-3"><Logo size={40} /></span>
          <span className="leading-none">
            <span className="block text-[22px] font-extrabold tracking-tight">{site.site_name}</span>
            <span className="mt-0.5 block text-[11px] font-medium tracking-wide text-ink-3 dark:text-zinc-500">{site.site_tagline}</span>
          </span>
        </Link>

        <form onSubmit={search}>
          <div className="group relative">
            <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-3 transition-colors group-focus-within:text-brand-500">
              <IconSearch size={17} />
            </span>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search people, posts, groups…"
              className="w-full rounded-full border border-transparent bg-surface-2/80 py-2.5 pl-10 pr-4 text-sm outline-none transition-all placeholder:text-zinc-400 hover:bg-surface-2 focus:border-brand-500 focus:bg-surface focus:ring-4 focus:ring-brand-500/15 dark:bg-zinc-800/80 dark:hover:bg-zinc-800 dark:focus:bg-zinc-900" />
          </div>
        </form>

        <nav className="mt-4 flex flex-col gap-0.5">
          {NAV.map(({ to, label, Icon }) => {
            const href = to === '/bookmarks' && user ? `/profile/${user.username}?tab=saved` : to
            const hasUnreadMsg = to === '/messages' && msgUnread > 0
            return (
              <NavLink key={to} to={href}
                aria-label={hasUnreadMsg ? `${label}, ${msgUnread} unread` : label}
                className={({ isActive }) => `${navItem({ isActive: to === '/bookmarks' ? onSavedTab : isActive })} ${hasUnreadMsg && !isActive ? '!font-bold !text-brand-600 dark:!text-brand-400' : ''}`}>
                <span className="relative shrink-0">
                  <Icon size={24} className={to === '/live' && liveCount > 0 ? 'text-rose-500' : undefined} />
                  {hasUnreadMsg && <span className="absolute -right-1 -top-1 h-2.5 w-2.5 animate-pop-in rounded-full bg-brand-500 ring-2 ring-surface dark:ring-zinc-950" />}
                  {to === '/live' && liveCount > 0 && <span className="absolute -right-1 -top-1 h-2.5 w-2.5 animate-live-dot rounded-full bg-rose-500 ring-2 ring-surface dark:ring-zinc-950" />}
                </span>
                <span className="text-xl">{label}</span>
                {to === '/live' && liveCount > 0 && (
                  <span className="ml-auto rounded-md bg-rose-500 px-1.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-white">
                    {liveCount} live
                  </span>
                )}
                {to === '/notifications' && badge}
                {hasUnreadMsg && (
                  <span className="badge-count ml-auto animate-pop-in">
                    {msgUnread > 99 ? '99+' : msgUnread}
                  </span>
                )}
              </NavLink>
            )
          })}
          <NavLink to={user ? `/profile/${user.username}` : '/login'} className={({ isActive }) => navItem({ isActive: isActive && !onSavedTab })}>
            <Avatar user={user} size={24} />
            <span className="text-xl">Profile</span>
          </NavLink>
          {isAdmin && (
            <NavLink to="/admin?tab=verification" className={navItem}>
              <IconShield size={24} />
              <span className="text-xl">Admin</span>
              {adminPending > 0 && (
                <span className="badge-count ml-auto animate-pop-in" title="Pending verification requests">
                  {adminPending > 99 ? '99+' : adminPending}
                </span>
              )}
            </NavLink>
          )}
        </nav>

        <Link to="/create" className="mt-5 flex w-full items-center justify-center gap-2 rounded-full bg-gradient-to-b from-brand-500 to-brand-600 py-3.5 text-[17px] font-bold text-white shadow-brand shadow-inset-top transition-all duration-150 hover:from-brand-600 hover:to-brand-700 hover:shadow-lift active:scale-[0.98]">
          <IconPlus size={20} /> Post
        </Link>

        <div className="mt-auto flex flex-col gap-0.5 border-t border-line/80 pt-3 dark:border-zinc-800/80">
          <Link to="/settings" className="flex items-center gap-3 rounded-2xl px-3.5 py-2.5 text-[15px] font-medium text-ink-2 transition-all duration-150 hover:bg-zinc-900/[0.04] hover:text-ink active:scale-[0.98] dark:text-zinc-300 dark:hover:bg-white/5 dark:hover:text-zinc-100">
            <IconSettings size={22} /> Settings
          </Link>
          <button onClick={toggle} className="flex items-center gap-3 rounded-2xl px-3.5 py-2.5 text-[15px] font-medium text-ink-2 transition-all duration-150 hover:bg-zinc-900/[0.04] hover:text-ink active:scale-[0.98] dark:text-zinc-300 dark:hover:bg-white/5 dark:hover:text-zinc-100">
            {dark ? <IconSun size={22} /> : <IconMoon size={22} />} {dark ? 'Light mode' : 'Dark mode'}
          </button>
          <button onClick={async () => { await logout(); navigate('/login') }} className="flex items-center gap-3 rounded-2xl px-3.5 py-2.5 text-[15px] font-medium text-rose-600 transition-all duration-150 hover:bg-rose-500/10 active:scale-[0.98] dark:text-rose-400 dark:hover:bg-rose-500/10">
            <IconLogout size={22} /> Log out
          </button>
          <div className="mt-2 flex items-center gap-3 rounded-2xl bg-surface-2/80 p-2.5 ring-1 ring-inset ring-zinc-900/[0.03] transition-colors hover:bg-surface-2 dark:bg-zinc-800/70 dark:ring-white/5 dark:hover:bg-zinc-800">
            <Link to={user ? `/profile/${user.username}` : '/login'} className="flex min-w-0 flex-1 items-center gap-2.5">
              <Avatar user={user} size={38} />
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold">{user?.display_name || user?.username}</span>
                <span className="block truncate text-xs faint">@{user?.username}</span>
              </span>
            </Link>
            <button onClick={async () => { await logout(); navigate('/login') }} aria-label="Log out" className="icon-btn !p-2 hover:!bg-rose-500/10 hover:!text-rose-600 dark:hover:!text-rose-400" title="Log out">
              <IconLogout size={19} />
            </button>
          </div>
        </div>
      </aside>

      {/* ---------- Mobile top bar ---------- */}
      <header className="glass sticky top-0 z-40 border-b border-line/70 lg:hidden dark:border-zinc-800/70">
        <div className="flex h-[57px] items-center gap-2 px-3">
          <Link to="/" className="flex shrink-0 items-center gap-2" aria-label={`${site.site_name} home`}>
            <Logo size={34} />
            <span className="hidden text-lg font-extrabold tracking-tight min-[400px]:block">{site.site_name}</span>
          </Link>
          {/* Uniform circular icon buttons: same 40px hit area, 20px icon,
              subtle surface, brand-tinted active state. */}
          <div className="ml-auto flex items-center gap-0.5">
            <NavLink to="/live" aria-label={liveCount > 0 ? `Live — ${liveCount} live now` : 'Live'} title="Live"
              className={({ isActive }) => `${topBarBtn({ isActive })} relative`}>
              <IconLive size={22} className={liveCount > 0 ? 'text-rose-500' : undefined} />
              {liveCount > 0 && (
                <span className="absolute right-1 top-1 h-2 w-2 animate-live-dot rounded-full bg-rose-500 ring-2 ring-surface dark:ring-zinc-950" />
              )}
            </NavLink>
            <NavLink to="/search" aria-label="Search" title="Search" className={topBarBtn}>
              <IconSearch size={22} />
            </NavLink>
            {isAdmin && (
              <NavLink to="/admin?tab=verification" aria-label="Admin — pending verification requests" title="Admin" className={({ isActive }) => `${topBarBtn({ isActive })} relative`}>
                <IconShield size={22} />
                {adminPending > 0 && (
                  <span className="badge-count absolute -right-0.5 -top-0.5 !h-4 !min-w-4 px-1 !text-[10px] animate-pop-in">
                    {adminPending > 99 ? '99+' : adminPending}
                  </span>
                )}
              </NavLink>
            )}
            <NavLink to="/groups" aria-label="Groups" title="Groups" className={topBarBtn}>
              <IconUsers size={22} />
            </NavLink>
            <button onClick={toggle} aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'} title={dark ? 'Light mode' : 'Dark mode'}
              className={topBarBtn({ isActive: false })}>
              {dark ? <IconSun size={22} /> : <IconMoon size={22} />}
            </button>
            <NavLink to="/settings" aria-label="Settings" title="Settings" className={topBarBtn}>
              <IconSettings size={22} />
            </NavLink>
            <NavLink to={user ? `/profile/${user.username}` : '/login'} aria-label="My profile" title="My profile"
              className={({ isActive }) => `ml-1 shrink-0 rounded-full transition-all duration-150 hover:opacity-90 active:scale-95 ${isActive ? 'ring-2 ring-ink ring-offset-2 ring-offset-surface dark:ring-white dark:ring-offset-zinc-950' : ''}`}>
              <Avatar user={user} size={34} />
            </NavLink>
          </div>
        </div>
      </header>

      {/* ---------- Mobile bottom tab bar: 5 equal slots, + docked in the middle ---------- */}
      <nav className="glass fixed inset-x-0 bottom-0 z-40 flex h-16 items-stretch border-t border-line/70 pb-[env(safe-area-inset-bottom)] shadow-[0_-8px_24px_-12px_rgb(16_24_40/0.12)] lg:hidden dark:border-zinc-800/70">
        {MOBILE_TABS.slice(0, 2).map(({ to, label, Icon }) => (
          <NavLink key={to} to={to} aria-label={label}
            className={({ isActive }) => `flex flex-1 flex-col items-center justify-center gap-0.5 py-1.5 text-[11px] font-medium transition-all duration-150 active:scale-95 ${isActive ? 'font-bold text-brand-600 dark:text-brand-400' : 'text-ink-3 dark:text-zinc-500'}`}>
            {({ isActive }) => (
              <>
                <span className={`flex items-center justify-center rounded-full px-3.5 py-1 transition-colors duration-150 ${isActive ? 'bg-brand-500/10 ring-1 ring-inset ring-brand-500/15' : ''}`}>
                  <Icon size={23} />
                </span>
                {label}
              </>
            )}
          </NavLink>
        ))}
        <Link to="/create" aria-label="Create post"
          className="group flex flex-1 flex-col items-center justify-center gap-0.5">
          <span className="flex h-[52px] w-[52px] -translate-y-2.5 items-center justify-center rounded-full bg-gradient-to-b from-brand-500 to-brand-600 text-white shadow-brand shadow-inset-top ring-4 ring-canvas transition-all duration-150 group-hover:scale-105 group-active:scale-95 dark:ring-zinc-950">
            <IconPlus size={26} />
          </span>
          <span className="-mt-2 text-[11px] font-medium text-ink-3 dark:text-zinc-500">Create</span>
        </Link>
        {MOBILE_TABS.slice(2).map(({ to, label, Icon }) => {
          const hasUnreadMsg = to === '/messages' && msgUnread > 0
          return (
          <NavLink key={to} to={to} aria-label={hasUnreadMsg ? `${label}, ${msgUnread} unread` : label}
            className={({ isActive }) => `relative flex flex-1 flex-col items-center justify-center gap-0.5 py-1.5 text-[11px] font-medium transition-all duration-150 active:scale-95 ${isActive || hasUnreadMsg ? 'font-bold text-brand-600 dark:text-brand-400' : 'text-ink-3 dark:text-zinc-500'}`}>
            {({ isActive }) => (
              <>
                <span className={`relative flex items-center justify-center rounded-full px-3.5 py-1 transition-colors duration-150 ${isActive ? 'bg-brand-500/10 ring-1 ring-inset ring-brand-500/15' : hasUnreadMsg ? 'bg-brand-500/10' : ''}`}>
                  <Icon size={23} />
                  {to === '/notifications' && unread > 0 && (
                    <span className="badge-count absolute -right-1.5 -top-1.5 !h-4 !min-w-4 px-1 !text-[10px] animate-pop-in">
                      {unread > 99 ? '99+' : unread}
                    </span>
                  )}
                  {hasUnreadMsg && (
                    <span className="badge-count absolute -right-1.5 -top-1.5 !h-4 !min-w-4 px-1 !text-[10px] animate-pop-in">
                      {msgUnread > 99 ? '99+' : msgUnread}
                    </span>
                  )}
                </span>
                {label}
              </>
            )}
          </NavLink>
          )
        })}
      </nav>
    </>
  )
}
