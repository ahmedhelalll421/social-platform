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
}

export const FILTERS = Object.keys(FILTER_CSS)

export const defaultEditMeta = (): ReelEditMeta => ({
  trim_start: 0,
  trim_end: null,
  speed: 1,
  filter: 'none',
  overlays: [],
  sound_volume: 1,
  original_volume: 0,
  cover_time: null,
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
