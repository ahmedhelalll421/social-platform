import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { adsApi, type Ad, type AdPlacement } from '../lib/ads'
import { mediaUrl } from '../lib/api'
import { useToast } from '../context/ToastContext'
import { LiveBadge } from './LiveBits'
import { IconDots, IconLive, IconX } from './icons'

/**
 * Sponsored slot. Fetches one ad for the placement, reports exactly
 * one impression when it is actually viewed (IntersectionObserver,
 * >=50% visible), tracks CTA clicks, and renders nothing at all when
 * the server has no ad — the feed never shows a fake/placeholder ad.
 */
export function useAd(placement: AdPlacement, contextCreatorId?: number) {
  const [ad, setAd] = useState<Ad | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  useEffect(() => {
    let alive = true
    adsApi.next(placement, contextCreatorId)
      .then((a) => { if (alive) setAd(a) })
      .catch(() => { /* no ad slot — feed continues untouched */ })
      .finally(() => { if (alive) setLoaded(true) })
    return () => { alive = false }
    // One fetch per mounted slot; context is fixed at mount on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placement])
  return { ad: dismissed ? null : ad, loaded, dismiss: () => setDismissed(true) }
}

function useImpression(ad: Ad | null, placement: AdPlacement, contextCreatorId?: number, active?: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  const sent = useRef(false)
  useEffect(() => {
    if (!ad || sent.current) return
    const send = () => {
      if (sent.current) return
      sent.current = true
      void adsApi.impression(ad.id, placement, contextCreatorId)
    }
    // Reels slides know exactly when they are on screen.
    if (active !== undefined) {
      if (active) send()
      return
    }
    const el = ref.current
    if (!el) return
    const obs = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting && e.intersectionRatio >= 0.5)) {
        send()
        obs.disconnect()
      }
    }, { threshold: [0.5] })
    obs.observe(el)
    return () => obs.disconnect()
  }, [ad, placement, contextCreatorId, active])
  return ref
}

function useAdClick(ad: Ad | null) {
  const navigate = useNavigate()
  return () => {
    if (!ad) return
    void adsApi.click(ad.id)
    if (ad.liveId) { navigate(`/live/${ad.liveId}`); return }
    if (ad.ctaUrl) {
      if (ad.ctaUrl.startsWith('/')) { navigate(ad.ctaUrl); return }
      const url = /^https?:\/\//i.test(ad.ctaUrl) ? ad.ctaUrl : `https://${ad.ctaUrl}`
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }
}

function WhyThisAd({ ad, dark }: { ad: Ad; dark?: boolean }) {
  const [open, setOpen] = useState(false)
  const { toast } = useToast()
  return (
    <span className="relative">
      <button type="button" aria-label="Why this ad?" title="Why this ad?"
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v) }}
        className={`flex h-8 w-8 items-center justify-center rounded-full transition-colors active:scale-90 ${dark ? 'text-white/90 hover:bg-white/15' : 'text-ink-3 hover:bg-zinc-900/5 dark:text-zinc-400 dark:hover:bg-white/10'}`}>
        <IconDots size={18} />
      </button>
      {open && (
        <span className="menu right-0 top-9 block w-64 p-3.5" role="dialog" aria-label="Why this ad">
          <span className="block text-sm font-bold">Why this ad?</span>
          <span className="mt-1 block text-[13px] leading-relaxed muted">
            {ad.why ?? 'This is a paid promotion. Ads help creators earn and keep the platform free.'}
          </span>
          {ad.advertiserName && (
            <span className="mt-1.5 block text-[13px] muted">Advertiser: <strong className="text-ink dark:text-zinc-100">{ad.advertiserName}</strong></span>
          )}
          <button type="button" className="link mt-2 text-[13px]"
            onClick={() => { setOpen(false); toast('Thanks — we will show you fewer ads like this', 'info') }}>
            See fewer ads like this
          </button>
        </span>
      )}
    </span>
  )
}

function AdMedia({ ad, className }: { ad: Ad; className: string }) {
  const src = mediaUrl(ad.mediaUrl)
  if (!src) {
    return (
      <div className={`flex items-center justify-center bg-gradient-to-br from-brand-600 via-accent-600 to-rose-500 ${className}`} aria-hidden>
        {ad.liveId ? <IconLive size={56} className="text-white/90" /> : <span className="px-6 text-center text-2xl font-extrabold tracking-tight text-white">{ad.title}</span>}
      </div>
    )
  }
  if (ad.mediaKind === 'video') {
    return <video src={src} className={className} autoPlay muted loop playsInline preload="metadata" />
  }
  return <img src={src} alt="" loading="lazy" className={className} />
}

/** Home-feed sponsored card (inserted every 6 posts). */
export default function AdCard({ contextCreatorId }: { contextCreatorId?: number }) {
  const { ad, dismiss } = useAd('home', contextCreatorId)
  const ref = useImpression(ad, 'home', contextCreatorId)
  const onCta = useAdClick(ad)
  if (!ad) return null
  return (
    <article ref={ref} className="animate-fade-in border-b border-line/80 px-4 py-4 dark:border-zinc-800/80 sm:px-5" aria-label="Sponsored">
      <div className="flex items-start gap-3">
        {ad.advertiserAvatar
          ? <img src={mediaUrl(ad.advertiserAvatar)} alt="" className="h-[42px] w-[42px] shrink-0 rounded-full object-cover ring-1 ring-black/[0.06]" />
          : <span className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-brand-500 to-accent-500 text-sm font-extrabold text-white">
              {(ad.advertiserName ?? ad.title).slice(0, 1).toUpperCase()}
            </span>}
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="truncate text-[15px] font-bold tracking-tight">{ad.advertiserName ?? ad.title}</span>
            {ad.liveId ? <LiveBadge /> : null}
          </p>
          <p className="text-xs font-medium text-ink-3 dark:text-zinc-500">Sponsored{ad.type === 'boost_live' ? ' · Boosted live' : ''}</p>
        </div>
        <WhyThisAd ad={ad} />
        <button type="button" onClick={dismiss} aria-label="Hide this ad" title="Hide this ad"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-zinc-900/5 active:scale-90 dark:text-zinc-400 dark:hover:bg-white/10">
          <IconX size={17} />
        </button>
      </div>
      <div className="mt-2.5 pl-0 sm:pl-[54px]">
        <h3 className="text-[15px] font-bold leading-snug tracking-tight">{ad.title}</h3>
        {ad.body && <p className="mt-0.5 whitespace-pre-wrap break-words text-[15px] leading-relaxed text-ink-2 dark:text-zinc-300">{ad.body}</p>}
        <button type="button" onClick={onCta} className="group mt-3 block w-full overflow-hidden rounded-2xl ring-1 ring-line dark:ring-zinc-800" aria-label={ad.ctaLabel}>
          <AdMedia ad={ad} className="aspect-[16/9] w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]" />
        </button>
        <div className="mt-3 flex items-center justify-between gap-3">
          <span className="min-w-0 truncate text-xs muted">{ad.ctaUrl ? ad.ctaUrl.replace(/^https?:\/\//, '') : ad.liveId ? 'Tap to join the live room' : ''}</span>
          <button type="button" onClick={onCta} className="btn-primary shrink-0 px-5 !py-2">{ad.ctaLabel}</button>
        </div>
      </div>
    </article>
  )
}

/** Full-screen sponsored slide for the Reels pager (every 6 reels). */
export function ReelAdSlide({ contextCreatorId, active, onSkip }: {
  contextCreatorId?: number
  active: boolean
  onSkip: () => void
}) {
  const { ad, loaded } = useAd('reels', contextCreatorId)
  const ref = useImpression(ad, 'reels', contextCreatorId, active)
  const onCta = useAdClick(ad)
  const skippedRef = useRef(false)
  // No ad available for this slot: auto-advance past the empty slide
  // instead of stranding the viewer on a black screen.
  useEffect(() => {
    if (loaded && !ad && active && !skippedRef.current) {
      skippedRef.current = true
      const t = window.setTimeout(onSkip, 350)
      return () => window.clearTimeout(t)
    }
  }, [loaded, ad, active, onSkip])
  if (!ad) return <div className="h-full bg-black" aria-hidden />
  return (
    <div ref={ref} className="relative h-full overflow-hidden bg-black" aria-label="Sponsored">
      <AdMedia ad={ad} className="absolute inset-0 h-full w-full object-cover opacity-90" />
      <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/10 to-black/45" aria-hidden />
      <div className="absolute right-3 top-16 flex flex-col items-center gap-2">
        <WhyThisAd ad={ad} dark />
        <button type="button" onClick={onSkip} aria-label="Skip ad"
          className="rounded-full bg-black/45 px-3 py-1.5 text-xs font-bold text-white backdrop-blur-md transition-all hover:bg-black/65 active:scale-95">
          Skip
        </button>
      </div>
      <div className="absolute inset-x-0 bottom-0 p-4 pb-6 text-white">
        <p className="flex items-center gap-2">
          <span className="rounded-md bg-white/20 px-1.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wider backdrop-blur-sm">Sponsored</span>
          {ad.liveId ? <LiveBadge /> : null}
          {ad.advertiserName && <span className="truncate text-sm font-bold [text-shadow:0_1px_8px_rgb(0_0_0/0.6)]">{ad.advertiserName}</span>}
        </p>
        <h3 className="mt-2 text-xl font-extrabold leading-tight tracking-tight [text-shadow:0_2px_12px_rgb(0_0_0/0.65)]">{ad.title}</h3>
        {ad.body && <p className="mt-1 line-clamp-3 text-sm leading-relaxed text-white/90 [text-shadow:0_1px_8px_rgb(0_0_0/0.6)]">{ad.body}</p>}
        <button type="button" onClick={onCta}
          className="mt-4 w-full rounded-full bg-gradient-to-b from-rose-500 to-rose-600 py-3 text-[15px] font-extrabold text-white shadow-lg transition-all hover:from-rose-600 hover:to-rose-700 active:scale-[0.98]">
          {ad.ctaLabel}
        </button>
        <p className="mt-2 text-center text-[11px] text-white/70">
          Ad · <Link to="/ads" className="font-semibold underline underline-offset-2">Advertise with us</Link>
        </p>
      </div>
    </div>
  )
}
