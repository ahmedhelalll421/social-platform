import { Link } from 'react-router-dom'
import type { AppNotification } from '../lib/types'
import { displayName, notificationActor } from '../lib/api'
import { NameWithBadge, Avatar, timeAgo } from './ui'
import { IconBell, IconChat, IconComment, IconFileText, IconFlag, IconHeartFilled, IconImage, IconShield, IconUserPlus, IconUsers, IconVerified } from './icons'

const ICONS: Record<string, typeof IconBell> = {
  follow: IconUserPlus, follow_request: IconUserPlus, follow_accepted: IconUserPlus,
  like: IconHeartFilled, reaction: IconHeartFilled, comment: IconComment, mention: IconChat,
  message: IconChat, share: IconFileText,
  group: IconUsers, group_join: IconUsers, group_approved: IconUsers, group_announcement: IconUsers,
  story: IconImage, story_reply: IconImage, story_reaction: IconHeartFilled, post: IconFileText, missed_call: IconChat,
  verification_request: IconVerified, verification_approved: IconVerified, verification_rejected: IconVerified,
  verification_revoked: IconVerified, verification_trial_started: IconVerified,
  verification_trial_reminder: IconVerified, verification_trial_expired: IconVerified,
  report_new: IconFlag, report_outcome: IconFlag,
  admin_warning: IconShield, admin_moderation: IconShield, admin_suspend: IconShield,
  admin_ban: IconShield, admin_restore: IconShield, admin_verify: IconVerified, admin_role: IconShield,
  login_approval: IconShield, login_denied: IconShield,
}

// New notification bodies are verb phrases ("liked your post") rendered
// after the actor's bold name. Legacy rows embedded the name in the body
// ("bob liked your post") — strip that prefix so it isn't shown twice.
function cleanBody(n: AppNotification): string {
  const body = (n.body || '').trim()
  if (!body) return defaultBody(n.type)
  for (const name of [n.actor?.username, n.actor?.display_name]) {
    if (name && body.toLowerCase().startsWith(name.toLowerCase())) {
      const rest = body.slice(name.length).replace(/^[:\s]+/, '')
      if (rest) return rest
    }
  }
  return body
}

export default function NotificationItem({ n, onRead }: { n: AppNotification; onRead?: (id: number) => void }) {
  const actor = notificationActor(n)
  const TypeIcon = ICONS[n.type] ?? IconBell
  const target = n.type === 'login_approval' || n.type === 'login_denied' ? '/settings#login-security'
    : n.type === 'report_new' ? '/admin?tab=reports'
    : (n.type === 'verification_request' || n.type === 'verification_trial_started') && n.actor_id !== n.user_id ? '/admin?tab=verification'
    : n.type.startsWith('verification_') ? '/settings#get-verified'
    : (n.entity_type === 'post' || n.entity_type === 'comment') && n.entity_id ? `/post/${n.entity_id}`
    : (n.entity_type === 'group' || n.entity_type === 'group_post') && n.entity_id ? `/groups/${n.entity_id}`
    : n.entity_type === 'conversation' && n.entity_id ? `/messages?c=${n.entity_id}`
    : n.entity_type === 'story' && n.entity_id ? `/story/${n.entity_id}`
    : actor.username && !actor.is_system && !actor.is_deleted ? `/profile/${actor.username}` : '/notifications'
  return (
    // Stretched-link pattern: the whole row opens the notification target,
    // while the actor's avatar (relative + z-10) links to their profile —
    // no nested anchors.
    <div className={`group relative flex items-start gap-3 rounded-2xl px-3 py-3 transition-colors hover:bg-surface-2 dark:hover:bg-zinc-800/70 ${n.is_read ? '' : 'bg-brand-50/80 hover:bg-brand-50 dark:bg-brand-500/10 dark:hover:bg-brand-500/15'}`}>
      <Link to={target} onClick={() => !n.is_read && onRead?.(n.id)} aria-label={`${displayName(actor)} ${cleanBody(n)}`} className="absolute inset-0 rounded-2xl" />
      <div className="relative z-10 shrink-0">
        <Avatar user={actor} size={42} link onClick={() => !n.is_read && onRead?.(n.id)} />
        <span className={`pointer-events-none absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full text-white shadow-sm ring-2 ring-surface dark:ring-zinc-900 ${['like', 'reaction', 'story_reaction'].includes(n.type) ? 'bg-gradient-to-b from-rose-500 to-rose-600' : 'bg-gradient-to-b from-brand-500 to-brand-600'}`}><TypeIcon size={11} /></span>
      </div>
      <div className="pointer-events-none min-w-0 flex-1">
        <p className="text-sm leading-snug">
          <span className="font-semibold"><NameWithBadge user={actor} /></span>{' '}
          <span className="text-ink-2 dark:text-zinc-300">{cleanBody(n)}</span>
        </p>
        <p className="mt-1 text-xs tabular-nums faint">{timeAgo(n.created_at)}</p>
      </div>
      {!n.is_read && <span className="pointer-events-none mt-2 h-2.5 w-2.5 shrink-0 rounded-full bg-gradient-to-b from-brand-500 to-brand-600 shadow-brand" />}
    </div>
  )
}

function defaultBody(type: string): string {
  switch (type) {
    case 'follow': return 'started following you.'
    case 'follow_request': return 'requested to follow you.'
    case 'follow_accepted': return 'accepted your follow request.'
    case 'like': return 'liked your post.'
    case 'reaction': return 'reacted to your post.'
    case 'comment': return 'commented on your post.'
    case 'mention': return 'mentioned you.'
    case 'message': return 'sent you a message.'
    case 'share': return 'shared your post.'
    case 'group': case 'group_join': case 'group_approved': case 'group_announcement':
      return 'activity in your group.'
    case 'story_reply': return 'replied to your story.'
    case 'story_reaction': return 'reacted to your story.'
    case 'missed_call': return 'called you — missed call'
    case 'login_approval': return 'New login attempt — approve or deny it'
    case 'login_denied': return 'A login attempt was denied'
    default: return 'sent you a notification.'
  }
}
