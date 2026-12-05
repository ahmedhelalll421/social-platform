/**
 * Client-side image compression.
 *
 * Why this exists: the public tunnel runs at ~3 KB/s. A phone camera photo
 * is 3–8 MB, so uploading it raw takes 15–40 minutes and effectively never
 * finishes (no progress, no retry, the user gives up). Downscaling to a
 * JPEG first turns an avatar into ~60–120 KB (~20–30 s) and a post photo
 * into ~150–300 KB. GIFs (animated) and videos are left untouched.
 */

export interface CompressOptions {
  /** Longest side in px after resize. */
  maxDim?: number
  /** JPEG quality 0–1. */
  quality?: number
  /** Only compress when the file is bigger than this (bytes). */
  minSize?: number
}

export async function compressImage(file: File, opts: CompressOptions = {}): Promise<File> {
  const { maxDim = 1600, quality = 0.82, minSize = 250 * 1024 } = opts
  if (!file.type.startsWith('image/') || file.type === 'image/gif') return file
  if (file.size <= minSize) return file
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' as ImageOrientation }).catch(
      () => createImageBitmap(file),
    )
    const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height))
    if (scale >= 1 && file.type === 'image/jpeg') {
      // Already small enough on each side — re-encode only to drop quality weight.
      if (file.size <= minSize * 2) return file
    }
    const w = Math.max(1, Math.round(bmp.width * scale))
    const h = Math.max(1, Math.round(bmp.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return file
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(bmp, 0, 0, w, h)
    bmp.close()
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
    if (!blob) return file
    const name = file.name.replace(/\.[^.]+$/, '') || 'photo'
    return new File([blob], `${name}.jpg`, { type: 'image/jpeg' })
  } catch {
    // Any failure (old browser, odd file) — fall back to the original file.
    return file
  }
}

/** Human-readable file size for upload status text. */
export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}
