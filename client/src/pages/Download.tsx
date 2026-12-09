import { useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import QRCode from 'qrcode'
import { APK_SIZE, APK_URL, ANDROID_MIN, APP_VERSION, DOWNLOAD_PAGE_URL } from '../lib/downloadApp'
import { useInstall } from '../lib/install'
import {
  IconBell, IconChat, IconCheck, IconDownload, IconPlayCircle,
  IconShare, IconStory, IconUsers, IconVideo,
} from '../components/icons'

const FEATURES = [
  { icon: IconPlayCircle, title: 'Reels', body: 'Short videos with sound on, comments and reactions — swipe and watch.' },
  { icon: IconStory, title: 'Stories', body: 'Share moments that last 24 hours, with reactions from your people.' },
  { icon: IconChat, title: 'Chat', body: 'Real-time messages, reactions, stickers, GIFs and seen receipts.' },
  { icon: IconVideo, title: 'Calls', body: 'Voice and video calls with friends, right inside the app.' },
  { icon: IconUsers, title: 'Groups', body: 'Communities for your interests, with posts, members and events.' },
  { icon: IconBell, title: 'Notifications', body: 'Likes, comments, mentions and messages — never miss a moment.' },
]

const FAQ = [
  {
    q: 'Is the app free?',
    a: 'Yes — Social is free, always. No card, no subscription to download or use the app.',
  },
  {
    q: 'Why does Android ask me to allow installs from my browser?',
    a: 'The Android app is distributed directly from this page (not Google Play yet), so Android asks once for permission to install apps from your browser. It is the standard Android prompt for direct downloads — tap Allow, then Install.',
  },
  {
    q: 'How do I get updates?',
    a: 'Most improvements arrive automatically because the app always loads the latest Social. When a new app version is released, download it again from this page and install it over the old one — your account and data stay.',
  },
  {
    q: 'Will I get notifications?',
    a: 'Honest answer: the installed web app (Add to Home Screen) receives push notifications today. The Android APK does not receive push notifications yet — messages and alerts appear when you open the app. Native push for the APK is on the roadmap.',
  },
  {
    q: 'Is there an iPhone app on the App Store?',
    a: 'Not yet. On iPhone, add Social to your home screen from Safari (steps above) — it opens full-screen like an app and supports notifications on iOS 16.4 and newer.',
  },
]

function QrCode() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (ref.current) {
      QRCode.toCanvas(ref.current, DOWNLOAD_PAGE_URL, {
        width: 168, margin: 1, color: { dark: '#18181b', light: '#ffffff' },
      }).catch(() => { /* QR is a convenience; the URL is printed below */ })
    }
  }, [])
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="rounded-3xl bg-white p-3 shadow-pop ring-1 ring-line dark:ring-zinc-800">
        <canvas ref={ref} width={168} height={168} aria-label="QR code to open the download page" />
      </div>
      <p className="text-center text-xs muted">
        Scan with your phone camera<br />to open this page
      </p>
    </div>
  )
}

function PhoneMock() {
  return (
    <div className="relative mx-auto w-56 shrink-0 sm:w-64" aria-hidden>
      <div className="rounded-[2.6rem] border border-zinc-800 bg-zinc-950 p-2.5 shadow-pop dark:border-zinc-700">
        <div className="overflow-hidden rounded-[2.1rem] bg-gradient-to-b from-brand-600 via-brand-500 to-accent-600">
          <div className="flex flex-col items-center px-5 pb-6 pt-10 text-center text-white">
            <img src="/icons/icon-512.png" alt="" className="h-20 w-20 rounded-[1.4rem] shadow-pop" />
            <p className="mt-4 text-2xl font-extrabold tracking-tight">Social</p>
            <p className="mt-1 text-sm text-indigo-100">Connect, share, belong.</p>
            <div className="mt-6 w-full space-y-2 text-left">
              {['Reels & stories', 'Chat & calls', 'Groups & friends'].map((t) => (
                <div key={t} className="flex items-center gap-2 rounded-2xl bg-white/15 px-3 py-2 text-sm font-semibold ring-1 ring-inset ring-white/20 backdrop-blur">
                  <IconCheck size={15} /> {t}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export default function Download() {
  const { standalone, canPrompt, promptInstall } = useInstall()

  return (
    <div className="mx-auto max-w-5xl px-4 pb-20 pt-10 sm:pt-14">
      {/* Hero */}
      <section className="grid items-center gap-10 lg:grid-cols-[1fr_auto]">
        <div className="animate-fade-in text-center lg:text-left">
          <img src="/icons/icon-512.png" alt="Social app icon" className="mx-auto h-24 w-24 rounded-[1.7rem] shadow-pop lg:mx-0" />
          <h1 className="mt-5 text-4xl font-extrabold tracking-tight sm:text-5xl">
            Get the <span className="text-gradient">Social</span> app
          </h1>
          <p className="mx-auto mt-3 max-w-xl text-lg leading-relaxed muted lg:mx-0">
            Reels, stories, chat, calls and groups — full-screen on your home
            screen, faster than the browser. Free, always.
          </p>
          <div className="mt-7 flex flex-wrap items-center justify-center gap-3 lg:justify-start">
            <a href={APK_URL} className="btn-primary !px-6 !py-3 !text-base" download>
              <IconDownload size={20} /> Download for Android
            </a>
            {canPrompt && !standalone && (
              <button className="btn-secondary !px-6 !py-3 !text-base" onClick={() => promptInstall()}>
                Install web app instead
              </button>
            )}
          </div>
          <p className="mt-3 text-sm muted">
            Version {APP_VERSION} · {APK_SIZE} · {ANDROID_MIN} · Free
          </p>
          <div className="mt-8 hidden justify-start lg:flex">
            <QrCode />
          </div>
        </div>
        <PhoneMock />
      </section>

      {/* Features */}
      <section className="mt-16">
        <h2 className="text-center text-2xl font-extrabold tracking-tight">Everything you love, in one app</h2>
        <div className="mt-7 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map(({ icon: Icon, title, body }) => (
            <div key={title} className="card card-hover p-5">
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-brand-500/10 text-brand-600 dark:bg-brand-500/15 dark:text-brand-300">
                <Icon size={22} />
              </span>
              <h3 className="mt-3 font-bold">{title}</h3>
              <p className="mt-1 text-sm leading-relaxed muted">{body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Android steps */}
      <section className="card mt-12 p-6 sm:p-8">
        <h2 className="text-xl font-extrabold tracking-tight">Install on Android</h2>
        <ol className="mt-4 space-y-3 text-sm leading-relaxed">
          {[
            <>Tap <strong>Download for Android</strong> above — the file is tiny ({APK_SIZE}).</>,
            <>Open the downloaded file. If Android asks, tap <strong>Allow</strong> to let your browser install apps — this is the standard prompt for apps downloaded outside Google Play.</>,
            <>Tap <strong>Install</strong>, then open Social and sign in with your account.</>,
          ].map((step, i) => (
            <li key={i} className="flex gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-500/10 text-xs font-bold text-brand-600 dark:text-brand-300">{i + 1}</span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
        <a href={APK_URL} className="btn-primary mt-6 !px-6 !py-3" download>
          <IconDownload size={19} /> Download Social {APP_VERSION}
        </a>
      </section>

      {/* iPhone */}
      <section className="card mt-6 p-6 sm:p-8">
        <h2 className="text-xl font-extrabold tracking-tight">On iPhone</h2>
        <p className="mt-2 text-sm leading-relaxed muted">
          Social is not on the App Store yet — but you can still install it like
          an app, free, in under a minute:
        </p>
        <ol className="mt-4 space-y-3 text-sm leading-relaxed">
          <li className="flex gap-3">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-500/10 text-xs font-bold text-brand-600 dark:text-brand-300">1</span>
            <span>Open this site in <strong>Safari</strong> and tap the <strong>Share</strong> button <IconShare size={16} className="inline -mt-0.5" />.</span>
          </li>
          <li className="flex gap-3">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-500/10 text-xs font-bold text-brand-600 dark:text-brand-300">2</span>
            <span>Scroll down and tap <strong>Add to Home Screen</strong>.</span>
          </li>
          <li className="flex gap-3">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-500/10 text-xs font-bold text-brand-600 dark:text-brand-300">3</span>
            <span>Tap <strong>Add</strong> — Social opens full-screen from your home screen, with notifications on iOS 16.4+.</span>
          </li>
        </ol>
      </section>

      {/* FAQ */}
      <section className="mt-12">
        <h2 className="text-center text-2xl font-extrabold tracking-tight">Questions</h2>
        <div className="mx-auto mt-6 max-w-3xl space-y-3">
          {FAQ.map(({ q, a }) => (
            <details key={q} className="card group p-5">
              <summary className="cursor-pointer list-none font-bold marker:hidden">{q}</summary>
              <p className="mt-2 text-sm leading-relaxed muted">{a}</p>
            </details>
          ))}
        </div>
      </section>

      <p className="mt-12 text-center text-sm muted">
        Already have the app? <Link to="/login" className="link">Sign in</Link>
        {' · '}<Link to="/privacy" className="link">Privacy Policy</Link>
      </p>
    </div>
  )
}
