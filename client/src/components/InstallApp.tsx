import { useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useInstall } from '../lib/install'
import { isSocialApp } from '../lib/appShell'
import { Modal } from './ui'
import { IconDownload, IconShare, IconX } from './icons'

const DISMISS_KEY = 'install-banner-dismissed-at'
const DISMISS_DAYS = 14

function IosInstructions({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Install Social on your iPhone" onClose={onClose}>
      <ol className="space-y-3 text-sm leading-relaxed">
        <li className="flex gap-3">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-500/10 text-xs font-bold text-brand-600 dark:text-brand-300">1</span>
          <span>Tap the <strong>Share</strong> button <IconShare size={16} className="inline -mt-0.5" /> at the bottom of Safari.</span>
        </li>
        <li className="flex gap-3">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-500/10 text-xs font-bold text-brand-600 dark:text-brand-300">2</span>
          <span>Scroll down and tap <strong>Add to Home Screen</strong>.</span>
        </li>
        <li className="flex gap-3">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-500/10 text-xs font-bold text-brand-600 dark:text-brand-300">3</span>
          <span>Tap <strong>Add</strong> — Social opens full-screen from your home screen, like an app.</span>
        </li>
      </ol>
      <button onClick={onClose} className="btn-primary mt-5 w-full !py-2.5">Got it</button>
    </Modal>
  )
}

/** Dismissible install banner (Android prompt / iOS instructions). */
export function InstallBanner() {
  const { standalone, canPrompt, iosSafari, promptInstall } = useInstall()
  const [dismissed, setDismissed] = useState(() => {
    try {
      const at = Number(localStorage.getItem(DISMISS_KEY) || 0)
      return Date.now() - at < DISMISS_DAYS * 24 * 60 * 60 * 1000
    } catch { return false }
  })
  const [showIos, setShowIos] = useState(false)

  if (standalone || dismissed || (!canPrompt && !iosSafari)) return null

  const dismiss = () => {
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())) } catch { /* private mode */ }
    setDismissed(true)
  }

  return (
    <>
      <div className="fixed inset-x-3 bottom-24 z-40 mx-auto flex max-w-md items-center gap-3 rounded-2xl border border-line bg-surface/95 p-3 shadow-pop backdrop-blur-xl animate-fade-in dark:border-zinc-800 dark:bg-zinc-900/95 lg:bottom-6">
        <img src="/icons/icon-192.png" alt="" className="h-11 w-11 shrink-0 rounded-xl" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold leading-tight">Install the Social app</p>
          <p className="text-xs muted">Full-screen, faster, right on your home screen.</p>
        </div>
        <button
          className="btn-primary shrink-0 !px-4 !py-2 !text-sm"
          onClick={async () => {
            if (canPrompt) { if ((await promptInstall()) === 'dismissed') dismiss() }
            else setShowIos(true)
          }}
        >
          Install
        </button>
        <button onClick={dismiss} aria-label="Dismiss install banner"
          className="shrink-0 rounded-full p-1.5 text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink dark:hover:bg-zinc-800">
          <IconX size={16} />
        </button>
      </div>
      {showIos && <IosInstructions onClose={() => setShowIos(false)} />}
    </>
  )
}

const GET_APP_DISMISS_KEY = 'get-app-banner-dismissed-at'

/**
 * Smart app banner (like global apps): mobile web only, promotes the
 * /download page. Hidden inside the native app, in the installed PWA,
 * on desktop, on /download itself, and for 14 days after dismissal.
 * Shown only where InstallBanner does not already appear, so the two
 * never stack.
 */
export function GetAppBanner() {
  const { standalone, canPrompt, iosSafari } = useInstall()
  const location = useLocation()
  const [dismissed, setDismissed] = useState(() => {
    try {
      const at = Number(localStorage.getItem(GET_APP_DISMISS_KEY) || 0)
      return Date.now() - at < DISMISS_DAYS * 24 * 60 * 60 * 1000
    } catch { return false }
  })

  const isMobile = typeof navigator !== 'undefined' &&
    /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
  if (standalone || isSocialApp || dismissed || !isMobile ||
      canPrompt || iosSafari || location.pathname === '/download') return null

  const dismiss = () => {
    try { localStorage.setItem(GET_APP_DISMISS_KEY, String(Date.now())) } catch { /* private mode */ }
    setDismissed(true)
  }

  return (
    <div className="fixed inset-x-3 bottom-24 z-40 mx-auto flex max-w-md items-center gap-3 rounded-2xl border border-line bg-surface/95 p-3 shadow-pop backdrop-blur-xl animate-fade-in dark:border-zinc-800 dark:bg-zinc-900/95 lg:bottom-6">
      <img src="/icons/icon-192.png" alt="" className="h-11 w-11 shrink-0 rounded-xl" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-bold leading-tight">Get the Social app</p>
        <p className="text-xs muted">Free on Android and iPhone.</p>
      </div>
      <Link to="/download" className="btn-primary shrink-0 !px-4 !py-2 !text-sm">Get app</Link>
      <button onClick={dismiss} aria-label="Dismiss get app banner"
        className="shrink-0 rounded-full p-1.5 text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink dark:hover:bg-zinc-800">
        <IconX size={16} />
      </button>
    </div>
  )
}

/** Settings section: permanent install entry point. */
export function InstallAppSection() {
  const { standalone, canPrompt, iosSafari, promptInstall } = useInstall()
  const [showIos, setShowIos] = useState(false)
  const [result, setResult] = useState<string | null>(null)

  return (
    <section className="card p-5 sm:p-6">
      <div className="flex items-center gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-brand-500/10 text-brand-600 dark:bg-brand-500/15 dark:text-brand-300">
          <IconDownload size={20} />
        </span>
        <span className="min-w-0">
          <h2 className="section-title !text-[17px] leading-tight">Install app</h2>
          <span className="block text-xs muted">Add Social to your home screen — Android and iPhone</span>
        </span>
      </div>
      {standalone ? (
        <p className="mt-3 text-sm muted">You're using the installed app. Everything is up to date automatically.</p>
      ) : (
        <>
          <p className="mt-3 text-sm muted">
            Install Social as an app for a full-screen experience, home-screen icon and faster loading.
          </p>
          <div className="mt-3 flex items-center gap-3">
            <img src="/icons/icon-192.png" alt="" className="h-12 w-12 rounded-2xl" />
            {canPrompt ? (
              <button className="btn-primary" onClick={async () => {
                const outcome = await promptInstall()
                setResult(outcome === 'accepted' ? 'Installing… check your home screen.' : 'Install dismissed — you can try again anytime.')
              }}>
                Install app
              </button>
            ) : iosSafari ? (
              <button className="btn-primary" onClick={() => setShowIos(true)}>How to install on iPhone</button>
            ) : (
              <p className="text-sm muted">
                Open this site in Chrome on Android (or Safari on iPhone), then use
                <strong> Install app</strong> / <strong>Add to Home Screen</strong> from the browser menu.
              </p>
            )}
          </div>
          {result && <p className="mt-2 text-sm muted">{result}</p>}
        </>
      )}
      <p className="mt-4 border-t border-line pt-4 text-sm muted dark:border-zinc-800">
        Prefer the Android app file?{' '}
        <Link to="/download" className="link font-semibold">Download the app</Link>
        {' '}— free, with install steps for Android and iPhone.
      </p>
      {showIos && <IosInstructions onClose={() => setShowIos(false)} />}
    </section>
  )
}
