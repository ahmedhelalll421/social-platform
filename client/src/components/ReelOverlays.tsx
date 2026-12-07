import type { ReelOverlay } from '../lib/types'

/** Text/sticker overlays rendered over a reel (studio edit_meta). */
export default function ReelOverlays({ overlays }: { overlays?: ReelOverlay[] | null }) {
  if (!overlays?.length) return null
  return (
    <div className="pointer-events-none absolute inset-0 z-[5] overflow-hidden">
      {overlays.map((o, i) => (
        <span
          key={i}
          className="absolute -translate-x-1/2 -translate-y-1/2 whitespace-pre-wrap break-words text-center font-extrabold leading-tight"
          style={{
            left: `${o.x}%`,
            top: `${o.y}%`,
            fontSize: o.type === 'sticker' ? o.size * 1.6 : o.size,
            color: o.color,
            maxWidth: '88%',
            textShadow: o.type === 'text' ? '0 2px 10px rgb(0 0 0 / 0.65), 0 0 2px rgb(0 0 0 / 0.8)' : undefined,
          }}
        >
          {o.text}
        </span>
      ))}
    </div>
  )
}
