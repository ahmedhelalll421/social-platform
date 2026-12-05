import { Link } from 'react-router-dom'
import type { Group } from '../lib/types'
import { mediaUrl } from '../lib/api'
import { fmtCount } from './ui'

export default function GroupCard({ group }: { group: Group }) {
  return (
    <Link to={`/groups/${group.id}`} className="group block overflow-hidden card-hover active:scale-[0.99]">
      <div className="relative h-32 overflow-hidden">
        {group.cover_url ? (
          <img src={mediaUrl(group.cover_url)} alt="" className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-105" />
        ) : (
          <div className="h-full w-full bg-gradient-to-br from-brand-500 via-brand-600 to-accent-500 transition-transform duration-300 ease-out group-hover:scale-105" />
        )}
        <span className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-black/30 to-transparent" />
        <span className="absolute left-3 top-3 inline-flex items-center rounded-full bg-black/45 px-2.5 py-1 text-[11px] font-semibold text-white ring-1 ring-inset ring-white/25 backdrop-blur-md">
          {group.privacy === 'public' ? 'Public' : group.privacy === 'private' ? 'Private' : 'Hidden'}
        </span>
      </div>
      <div className="p-4">
        <h3 className="truncate text-[15px] font-bold tracking-tight transition-colors group-hover:text-brand-700 dark:group-hover:text-brand-300">{group.name}</h3>
        <p className="mt-1 line-clamp-2 min-h-11 text-sm leading-relaxed muted">{group.description || 'No description yet.'}</p>
        <p className="mt-3 border-t border-line/70 pt-3 text-xs font-medium faint dark:border-zinc-800">
          <span className="font-semibold tabular-nums text-ink-2 dark:text-zinc-300">{fmtCount(group.member_count)}</span> members
        </p>
      </div>
    </Link>
  )
}
