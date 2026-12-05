/**
 * Global upload progress store — feeds the thin progress bar pinned to the
 * very top of the screen (YouTube-style). Every upload registers itself
 * here via uploadWithProgress in lib/api.ts, so the bar shows real
 * progress for profile photos, stories, posts, group covers and message
 * media alike, and the user can keep using the app while it runs.
 */
export interface ActiveUpload {
  id: number
  label: string
  pct: number
}

let uploads: ActiveUpload[] = []
let nextId = 1
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach((l) => l())
}

export function startUpload(label: string) {
  const id = nextId++
  uploads = [...uploads, { id, label, pct: 0 }]
  emit()
  return {
    set(pct: number) {
      const clamped = Math.max(0, Math.min(100, Math.round(pct)))
      uploads = uploads.map((u) => (u.id === id ? { ...u, pct: Math.max(u.pct, clamped) } : u))
      emit()
    },
    done() {
      uploads = uploads.filter((u) => u.id !== id)
      emit()
    },
  }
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
