import { useEffect, useRef, useState } from 'react'
import { mediaUrl } from '../lib/api'
import { IconPlay, IconVolume, IconVolumeOff } from './icons'

export default function VideoPlayer({ src, poster, autoPlay, muted, loop, onEnded, onProgress, className = '' }: {
  src: string; poster?: string; autoPlay?: boolean; muted?: boolean; loop?: boolean;
  onEnded?: () => void; onProgress?: (t: number, d: number) => void; className?: string
}) {
  const ref = useRef<HTMLVideoElement>(null)
  const [isMuted, setIsMuted] = useState(muted ?? true)
  const [progress, setProgress] = useState(0)
  const [playing, setPlaying] = useState(false)

  useEffect(() => {
    const v = ref.current
    if (!v) return
    v.muted = isMuted
    if (autoPlay) v.play().catch(() => {})
    else v.pause()
  }, [autoPlay, isMuted])

  return (
    <div className={`relative overflow-hidden bg-black ${className}`}>
      <video ref={ref} src={mediaUrl(src)} poster={mediaUrl(poster)} loop={loop} playsInline
        className="h-full w-full object-contain"
        onClick={() => { const v = ref.current; if (!v) return; v.paused ? v.play() : v.pause() }}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
        onEnded={onEnded}
        onTimeUpdate={(e) => {
          const v = e.currentTarget
          if (v.duration) { setProgress(v.currentTime / v.duration); onProgress?.(v.currentTime, v.duration) }
        }} />
      {!playing && (
        <button aria-label="Play" onClick={() => ref.current?.play()}
          className="absolute inset-0 flex items-center justify-center text-white/80 transition-colors hover:bg-black/20">
          <span className="flex h-[68px] w-[68px] items-center justify-center rounded-full border border-white/20 bg-black/45 shadow-pop backdrop-blur-md transition-all duration-200 hover:scale-105 hover:bg-brand-600/80 active:scale-95"><IconPlay size={30} className="ml-1 text-white" /></span>
        </button>
      )}
      <button aria-label={isMuted ? 'Unmute' : 'Mute'} onClick={() => setIsMuted((m) => !m)}
        className="absolute bottom-10 right-3 inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-black/40 px-3 py-1.5 text-xs font-medium text-white shadow-lg backdrop-blur-md transition-all hover:bg-black/55 active:scale-95">
        {isMuted ? <><IconVolumeOff size={14} /> Muted</> : <><IconVolume size={14} /> Sound</>}
      </button>
      <div className="absolute bottom-0 left-0 right-0 h-[3px] bg-white/25">
        <div className="h-full bg-gradient-to-r from-brand-500 to-accent-500 transition-[width] duration-150 ease-linear" style={{ width: `${progress * 100}%` }} />
      </div>
    </div>
  )
}
