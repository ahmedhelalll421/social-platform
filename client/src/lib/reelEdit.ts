import type { ReelEditMeta } from './types'

/** CSS filter presets shared by the studio preview and reel playback. */
export const FILTER_CSS: Record<string, string> = {
  none: 'none',
  vivid: 'saturate(1.5) contrast(1.1)',
  warm: 'sepia(0.35) saturate(1.3) hue-rotate(-8deg)',
  cool: 'saturate(1.15) hue-rotate(12deg) brightness(1.03)',
  mono: 'grayscale(1) contrast(1.1)',
  sepia: 'sepia(0.7) contrast(1.05)',
  bright: 'brightness(1.18) saturate(1.1)',
  contrast: 'contrast(1.35) saturate(1.05)',
  golden: 'sepia(0.28) saturate(1.45) brightness(1.08) contrast(1.05)',
  rose: 'sepia(0.18) hue-rotate(-18deg) saturate(1.35) brightness(1.06)',
  ocean: 'hue-rotate(18deg) saturate(1.35) contrast(1.08)',
  noir: 'grayscale(1) contrast(1.45) brightness(0.94)',
  pastel: 'saturate(0.72) brightness(1.14) contrast(0.92)',
  dramatic: 'contrast(1.5) saturate(1.25) brightness(0.92)',
}

export const EFFECTS = ['none', 'sparkle', 'hearts', 'vignette', 'grain', 'neon', 'confetti'] as const

export function beautyCss(level = 0): string {
  const b = Math.max(0, Math.min(1, level || 0))
  if (!b) return ''
  return `brightness(${1 + b * 0.08}) contrast(${1 + b * 0.06}) saturate(${1 + b * 0.16})`
}

export function combinedFilter(filter?: string, beauty = 0): string {
  return [FILTER_CSS[filter || 'none'] || 'none', beautyCss(beauty)]
    .filter((x) => x && x !== 'none').join(' ') || 'none'
}

export const FILTERS = Object.keys(FILTER_CSS)

export const defaultEditMeta = (): ReelEditMeta => ({
  trim_start: 0,
  trim_end: null,
  version: 2,
  speed: 1,
  speed_ramp: null,
  filter: 'none',
  effect: 'none',
  beauty: 0,
  zoom: 1,
  overlays: [],
  clips: [],
  drawing: [],
  sound_volume: 1,
  original_volume: 0,
  voiceover_url: null,
  voiceover_volume: 1,
  voice_effect: 'none',
  cover_time: null,
  cover_text: '',
})

/** Cloudinary poster frame at `seconds` (cover picker), else fallback. */
export function coverPoster(url?: string | null, seconds?: number | null, fallback?: string | null): string | undefined {
  if (url && seconds != null && url.includes('res.cloudinary.com') && url.includes('/video/upload/')) {
    return url
      .replace('/video/upload/', `/video/upload/so_${Math.max(0, seconds).toFixed(1)},w_720,c_limit,f_jpg,q_auto/`)
      .replace(/\.[a-z0-9]+$/i, '.jpg')
  }
  return fallback || undefined
}
