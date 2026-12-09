import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { IconCheck } from './icons'
import { Logo } from './icons'

const FEATURES = [
  { title: 'Your people, your feed', body: 'Follow friends and creators — see what matters, not noise.' },
  { title: 'Reels, stories & groups', body: 'Short video, 24-hour stories and communities in one place.' },
  { title: 'Real-time chat & calls', body: 'Messages, voice and video with the people you care about.' },
]

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.05fr_1fr]">
      {/* Brand panel */}
      <div className="relative hidden overflow-hidden bg-gradient-to-br from-brand-800 via-brand-600 to-accent-600 lg:flex lg:flex-col lg:justify-between lg:p-12">
        <div className="pointer-events-none absolute -right-24 -top-24 h-96 w-96 rounded-full bg-white/10 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-32 -left-16 h-96 w-96 rounded-full bg-accent-400/30 blur-3xl" />
        <div className="pointer-events-none absolute left-1/3 top-1/2 h-72 w-72 -translate-y-1/2 rounded-full bg-brand-400/20 blur-3xl" />
        {/* faint sparkle grid */}
        <div className="pointer-events-none absolute inset-0 opacity-[0.13]"
          style={{ backgroundImage: 'radial-gradient(circle, white 1px, transparent 1px)', backgroundSize: '26px 26px' }} />
        <div className="relative flex items-center gap-3">
          <span className="inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-white/15 text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.3)] ring-1 ring-white/25 backdrop-blur">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
              <path d="M12 2.5 14.2 9.2l6.7 1.3-6.7 1.3L12 18.5l-2.2-6.7-6.7-1.3 6.7-1.3z" />
              <path d="M18.5 15.5l.8 2.3 2.3.8-2.3.8-.8 2.3-.8-2.3-2.3-.8 2.3-.8z" opacity=".85" />
            </svg>
          </span>
          <span className="text-2xl font-extrabold tracking-tight text-white">Social</span>
        </div>
        <div className="relative max-w-lg">
          <h1 className="text-4xl font-extrabold leading-[1.08] tracking-tight text-white xl:text-5xl">
            Connect, share,<br />belong.
          </h1>
          <p className="mt-4 text-lg leading-relaxed text-indigo-100">
            One place for your people, your moments and your communities — posts, reels, stories, groups and chat.
          </p>
          <ul className="mt-10 space-y-3">
            {FEATURES.map((f) => (
              <li key={f.title} className="flex items-start gap-3.5 rounded-2xl bg-white/[0.07] p-4 ring-1 ring-inset ring-white/10 backdrop-blur-sm transition-colors hover:bg-white/10">
                <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/15 text-white ring-1 ring-white/25">
                  <IconCheck size={15} />
                </span>
                <span>
                  <span className="block font-semibold text-white">{f.title}</span>
                  <span className="mt-0.5 block text-sm leading-relaxed text-indigo-100/90">{f.body}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-sm text-indigo-100/80">
          Join the community — free, always.
        </p>
      </div>

      {/* Form column */}
      <div className="flex flex-col items-center justify-center px-4 py-10 sm:px-8">
        <Link to="/" className="mb-8 flex items-center gap-2.5 lg:hidden">
          <Logo size={38} />
          <span className="text-xl font-extrabold tracking-tight">Social</span>
        </Link>
        <div className="w-full max-w-md animate-slide-up">{children}</div>
        <p className="mt-8 text-center text-xs faint">
          Social — connect, share, belong.
          <span className="mt-2 block">
            <Link to="/download" className="link">Get the app</Link>
            {' · '}
            <Link to="/privacy" className="link">Privacy Policy</Link>
            {' · '}
            <Link to="/terms" className="link">Terms of Service</Link>
          </span>
        </p>
      </div>
    </div>
  )
}
