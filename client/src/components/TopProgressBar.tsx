import { useSyncExternalStore } from 'react'
import { dismissUpload, getUploads, subscribeUploads, type ActiveUpload } from '../lib/uploadProgress'
import { IconCheck, IconImage, IconVideo, IconX } from './icons'

/**
 * Facebook-style upload center: a subtle overall bar at the very top plus
 * a stack of per-upload cards (bottom corner on desktop, above the bottom
 * nav on mobile) with thumbnail, file name, real % progress and status —
 * uploading → finishing → done (auto-dismiss) or error with retry.
 * Every upload path (posts, stories, avatar/cover, group media, chat
 * attachments, reels) feeds this through uploadWithProgress.
 */
export default function TopProgressBar() {
  const uploads = useSyncExternalStore(subscribeUploads, getUploads)
  const active = uploads.filter((u) => u.status === 'uploading' || u.status === 'processing')
  const overall = active.length
    ? Math.max(4, Math.min(99, Math.round(active.reduce((s, u) => s + u.pct, 0) / active.length)))
    : uploads.length
      ? 100
      : 0

  if (!uploads.length) return null
  return (
    <>
      {/* Overall indicator */}
      <div className="pointer-events-none fixed inset-x-0 top-0 z-[110]" role="progressbar"
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={overall} aria-label="Uploads">
        <div
          className="h-[3px] bg-gradient-to-r from-brand-500 via-brand-600 to-accent-500 shadow-[0_0_10px_rgb(99_102_241/0.65)] transition-[width] duration-300 ease-out"
          style={{ width: `${overall}%` }}
        />
      </div>

      {/* Per-upload cards */}
      <div className="fixed bottom-20 right-3 z-[110] flex w-[min(340px,calc(100vw-24px))] flex-col gap-2 sm:bottom-6 sm:right-6">
        {uploads.length > 2 && (
          <div className="self-end rounded-full bg-zinc-900/90 px-3 py-1 text-xs font-semibold text-white shadow-pop ring-1 ring-white/10 backdrop-blur-md dark:bg-white/95 dark:text-zinc-900">
            {active.length} uploading · {overall}%
          </div>
        )}
        {uploads.slice(-4).map((u) => (
          <UploadCard key={u.id} upload={u} />
        ))}
      </div>
    </>
  )
}

function UploadCard({ upload: u }: { upload: ActiveUpload }) {
  const statusText =
    u.status === 'done'
      ? 'Done'
      : u.status === 'error'
        ? u.error || 'Upload failed'
        : u.status === 'processing'
          ? 'Finishing…'
          : `Uploading… ${u.pct}%`
  return (
    <div className="animate-pop-in rounded-2xl bg-surface p-3 shadow-pop ring-1 ring-black/[0.06] dark:bg-zinc-900 dark:ring-white/10"
      role="status" aria-label={`${u.label} ${statusText}`}>
      <div className="flex items-center gap-3">
        <div className="relative h-11 w-11 shrink-0 overflow-hidden rounded-xl bg-surface-2 dark:bg-zinc-800">
          {u.thumbUrl && u.fileKind === 'image' ? (
            <img src={u.thumbUrl} alt="" className="h-full w-full object-cover" />
          ) : u.thumbUrl && u.fileKind === 'video' ? (
            <video src={u.thumbUrl} muted playsInline preload="metadata" className="h-full w-full object-cover" />
          ) : (
            <span className="flex h-full w-full items-center justify-center muted">
              {u.fileKind === 'video' ? <IconVideo size={20} /> : <IconImage size={20} />}
            </span>
          )}
          {u.status === 'done' && (
            <span className="absolute inset-0 flex items-center justify-center bg-emerald-500/85 text-white">
              <IconCheck size={20} />
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{u.fileName || u.label}</p>
          <p className={`truncate text-xs ${u.status === 'error' ? 'font-medium text-rose-600 dark:text-rose-400' : u.status === 'done' ? 'font-medium text-emerald-600 dark:text-emerald-400' : 'muted'}`}>
            {u.fileName ? `${u.label.replace(/…$/, '')} · ` : ''}{statusText}
          </p>
        </div>
        {u.status === 'error' && u.retry && (
          <button type="button" onClick={u.retry}
            className="shrink-0 rounded-full bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-brand-700 active:scale-95">
            Retry
          </button>
        )}
        {(u.status === 'done' || u.status === 'error') && (
          <button type="button" onClick={() => dismissUpload(u.id)} aria-label="Dismiss"
            className="shrink-0 rounded-full p-1.5 muted transition hover:bg-zinc-900/5 dark:hover:bg-white/10">
            <IconX size={15} />
          </button>
        )}
        {(u.status === 'uploading' || u.status === 'processing') && (
          <span className="shrink-0 text-sm font-bold tabular-nums text-brand-600 dark:text-brand-400">{u.pct}%</span>
        )}
      </div>
      <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-surface-2 dark:bg-zinc-800">
        <div
          className={`h-full rounded-full transition-[width] duration-300 ease-out ${
            u.status === 'error'
              ? 'bg-rose-500'
              : u.status === 'done'
                ? 'bg-emerald-500'
                : 'bg-gradient-to-r from-brand-500 to-accent-500'
          } ${u.status === 'processing' ? 'animate-pulse' : ''}`}
          style={{ width: `${u.status === 'done' ? 100 : u.pct}%` }}
        />
      </div>
    </div>
  )
}
