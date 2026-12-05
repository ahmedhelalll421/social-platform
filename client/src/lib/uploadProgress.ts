/**
 * Global upload center store — Facebook-style per-upload cards plus the
 * thin top progress bar. Every upload registers itself here via
 * uploadWithProgress in lib/api.ts, so posts, stories, profile/cover
 * photos, group media and chat attachments all show real progress with a
 * thumbnail, file name and status, and the user can keep using the app
 * while uploads run.
 */
export type UploadStatus = 'uploading' | 'processing' | 'done' | 'error'

export interface ActiveUpload {
  id: number
  label: string
  pct: number
  status: UploadStatus
  fileName?: string
  fileKind?: 'image' | 'video' | 'file'
  thumbUrl?: string
  error?: string
  retry?: () => void
}

let uploads: ActiveUpload[] = []
let nextId = 1
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach((l) => l())
}

function patch(id: number, changes: Partial<ActiveUpload>) {
  uploads = uploads.map((u) => (u.id === id ? { ...u, ...changes } : u))
  emit()
}

export interface UploadMeta {
  fileName?: string
  fileKind?: 'image' | 'video' | 'file'
  thumbUrl?: string
}

export function startUpload(label: string, meta: UploadMeta = {}) {
  const id = nextId++
  uploads = [...uploads, { id, label, pct: 0, status: 'uploading', ...meta }]
  emit()
  let dismissTimer: number | undefined
  return {
    set(pct: number) {
      const clamped = Math.max(0, Math.min(99, Math.round(pct)))
      const current = uploads.find((u) => u.id === id)
      if (!current || current.status === 'done' || current.status === 'error') return
      patch(id, {
        pct: Math.max(current.pct, clamped),
        status: clamped >= 99 ? 'processing' : 'uploading',
      })
    },
    processing() {
      patch(id, { pct: 99, status: 'processing' })
    },
    done() {
      patch(id, { pct: 100, status: 'done', error: undefined, retry: undefined })
      window.clearTimeout(dismissTimer)
      dismissTimer = window.setTimeout(() => dismissUpload(id), 3500)
    },
    fail(message: string, retry?: () => void) {
      patch(id, { status: 'error', error: message, retry })
    },
    /** Re-arm the same card for a retry attempt. */
    restart() {
      window.clearTimeout(dismissTimer)
      patch(id, { pct: 0, status: 'uploading', error: undefined, retry: undefined })
    },
    remove() {
      dismissUpload(id)
    },
  }
}

export function dismissUpload(id: number) {
  const entry = uploads.find((u) => u.id === id)
  if (entry?.thumbUrl?.startsWith('blob:')) URL.revokeObjectURL(entry.thumbUrl)
  uploads = uploads.filter((u) => u.id !== id)
  emit()
}

export function subscribeUploads(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function getUploads(): ActiveUpload[] {
  return uploads
}
