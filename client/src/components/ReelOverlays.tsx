import type { ReelDrawingPath, ReelOverlay } from '../lib/types'

const FONT_CSS: Record<string, string> = {
  sans: 'Inter, system-ui, sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  rounded: '"Arial Rounded MT Bold", Inter, system-ui, sans-serif',
  bold: 'Impact, Inter, system-ui, sans-serif',
}

function overlayText(o: ReelOverlay, currentTime: number): string {
  if (o.animation !== 'typewriter' || o.type !== 'text') return o.text
  const elapsed = Math.max(0, currentTime - (o.start || 0))
  const chars = Math.max(1, Math.floor(elapsed * 14))
  return o.text.slice(0, chars)
}

/** Text/sticker/GIF overlays, drawing and effects rendered over a reel. */
export default function ReelOverlays({
  overlays,
  drawing,
  effect,
  coverText,
  currentTime = 0,
}: {
  overlays?: ReelOverlay[] | null
  drawing?: ReelDrawingPath[] | null
  effect?: string | null
  coverText?: string | null
  currentTime?: number
}) {
  const visible = (overlays || []).filter((o) => {
    if (currentTime < (o.start || 0)) return false
    if (o.end != null && currentTime > o.end) return false
    return true
  })
  return (
    <div className="pointer-events-none absolute inset-0 z-[5] overflow-hidden">
      {effect === 'vignette' && <div className="absolute inset-0" style={{ boxShadow: 'inset 0 0 140px 45px rgb(0 0 0 / .72)' }} />}
      {effect === 'neon' && <div className="absolute inset-2 rounded-[28px] border-2 border-fuchsia-400/80 shadow-[0_0_24px_rgb(232_121_249/.75),inset_0_0_24px_rgb(34_211_238/.45)]" />}
      {effect === 'grain' && (
        <div className="absolute inset-0 opacity-20 mix-blend-overlay"
          style={{ backgroundImage: 'radial-gradient(circle, white 0.6px, transparent 0.7px)', backgroundSize: '4px 4px' }} />
      )}
      {(effect === 'sparkle' || effect === 'hearts' || effect === 'confetti') && (
        <div className="absolute inset-0" aria-hidden>
          {Array.from({ length: 18 }).map((_, i) => (
            <span key={i} className="absolute animate-pulse"
              style={{
                left: `${(i * 37) % 96}%`,
                top: `${(i * 53) % 92}%`,
                fontSize: 14 + (i % 4) * 7,
                animationDelay: `${(i % 6) * 0.22}s`,
                color: effect === 'confetti' ? ['#f43f5e', '#f59e0b', '#22c55e', '#3b82f6'][i % 4] : undefined,
              }}>
              {effect === 'hearts' ? '❤️' : effect === 'confetti' ? '●' : '✨'}
            </span>
          ))}
        </div>
      )}
      {!!drawing?.length && (
        <svg className="absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
          {drawing.map((path, i) => (
            <polyline key={i}
              points={path.points.map((pt) => `${pt.x},${pt.y}`).join(' ')}
              fill="none" stroke={path.color} strokeWidth={path.width / 8}
              strokeLinecap="round" strokeLinejoin="round" />
          ))}
        </svg>
      )}
      {visible.map((o, i) => {
        const animationClass = o.animation === 'pop'
          ? 'animate-[reel-pop_.45s_ease-out]'
          : o.animation === 'bounce'
            ? 'animate-bounce'
            : o.animation === 'fade'
              ? 'animate-[reel-fade_.6s_ease-out]'
              : ''
        if (o.type === 'gif' && o.url) {
          return (
            <img key={i} src={o.url} alt={o.text || 'GIF overlay'}
              className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-2xl ${animationClass}`}
              style={{ left: `${o.x}%`, top: `${o.y}%`, width: o.size * 3.2, maxWidth: '70%' }} />
          )
        }
        return (
          <span key={i}
            className={`absolute -translate-x-1/2 -translate-y-1/2 whitespace-pre-wrap break-words rounded-2xl text-center font-extrabold leading-tight ${animationClass}`}
            style={{
              left: `${o.x}%`,
              top: `${o.y}%`,
              fontSize: o.type === 'sticker' ? o.size * 1.6 : o.size,
              color: o.color,
              background: o.background || undefined,
              padding: o.background ? '0.18em 0.42em' : undefined,
              fontFamily: FONT_CSS[o.font || 'sans'],
              maxWidth: '88%',
              textShadow: o.type === 'text' && !o.background
                ? '0 2px 10px rgb(0 0 0 / 0.65), 0 0 2px rgb(0 0 0 / 0.8)' : undefined,
            }}>
            {overlayText(o, currentTime)}
          </span>
        )
      })}
      {coverText && currentTime < 1.6 && (
        <div className="absolute inset-x-5 top-[16%] text-center text-3xl font-black leading-tight text-white drop-shadow-[0_3px_14px_rgb(0_0_0/.8)]">
          {coverText}
        </div>
      )}
      <style>{`
        @keyframes reel-pop { from { transform: translate(-50%,-50%) scale(.45); opacity: 0 } to { transform: translate(-50%,-50%) scale(1); opacity: 1 } }
        @keyframes reel-fade { from { opacity: 0 } to { opacity: 1 } }
      `}</style>
    </div>
  )
}
