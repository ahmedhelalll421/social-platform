import { Component, type ReactNode } from 'react'

type State = { failed: boolean }

// A stale lazy-chunk hash after a deploy (or any render crash) must never
// leave a blank white screen: show a friendly recovery card instead.
export default class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  componentDidCatch(error: unknown) {
    const msg = String((error as Error)?.message ?? error)
    // Chunk-load failures fix themselves with one fresh load.
    if (/dynamically imported module|Loading chunk|Importing a module script failed/i.test(msg)) {
      const key = 'chunk-reload-at'
      const last = Number(sessionStorage.getItem(key) ?? 0)
      if (Date.now() - last > 30_000) {
        sessionStorage.setItem(key, String(Date.now()))
        window.location.reload()
      }
    }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="flex min-h-dvh items-center justify-center px-4">
        <div className="card max-w-md p-8 text-center animate-fade-in">
          <h1 className="text-2xl font-extrabold tracking-tight">Something went wrong</h1>
          <p className="mt-2 text-sm leading-relaxed muted">
            The page hit an unexpected error. Reloading usually fixes it.
          </p>
          <button type="button" className="btn-primary mt-5 px-6 !py-2.5" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </div>
    )
  }
}
