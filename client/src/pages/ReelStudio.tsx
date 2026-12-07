import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api, mediaUrl } from '../lib/api'
import type { ReelClipMeta, ReelEditMeta, ReelOverlay, Sound } from '../lib/types'
import { EFFECTS, FILTERS, combinedFilter, defaultEditMeta } from '../lib/reelEdit'
import { GeneratedSoundPlayer, isGeneratedSound, stopGeneratedPreview, toggleGeneratedPreview } from '../lib/generatedSound'
import GifPicker from '../components/GifPicker'
import { STICKERS } from '../lib/stickers'
import { useToast } from '../context/ToastContext'
import { Spinner, fmtCount } from '../components/ui'
import { IconChevronLeft, IconPlay, IconPlus, IconTrash, IconVideo, IconX } from '../components/icons'
import { useMentionAutocomplete } from '../components/MentionAutocomplete'
import ReelOverlays from '../components/ReelOverlays'

/**
 * Reels studio (TikTok-style create flow):
 * capture (camera record / upload) → edit (trim, text, stickers,
 * filters, sound + volume mix, cover frame) → publish (caption with
 * @mentions/#hashtags, audience, comments/duet toggles, drafts).
 * Edits are stored as edit_meta and rendered at playback; a reused
 * sound plays as a synced audio track — no heavy re-encode.
 */

type Step = 'capture' | 'edit' | 'publish'
export type Tool = 'timeline' | 'trim' | 'text' | 'stickers' | 'filters' | 'effects' | 'draw' | 'voice' | 'sound' | 'cover'

interface StudioClip {
  id: string
  file: File
  url: string
  duration: number
  trim_start: number
  trim_end: number | null
  speed: number
  transition: string
  filter: string
}

interface Draft {
  id: string
  created: number
  blob?: Blob
  name?: string
  type?: string
  clips?: { blob: Blob; name: string; type: string; duration: number; trim_start: number; trim_end: number | null; speed: number; transition: string; filter: string }[]
  voiceover?: { blob: Blob; name: string; type: string } | null
  caption: string
  visibility: string
  allowComments: boolean
  allowDuet: boolean
  meta: ReelEditMeta
  sound: Sound | null
}

/* ---------------- IndexedDB drafts (video blob survives reload) ---------------- */
function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('reel-studio', 1)
    req.onupgradeneeded = () => { req.result.createObjectStore('drafts', { keyPath: 'id' }) }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}
async function draftStore(mode: IDBTransactionMode) {
  const db = await idb()
  return db.transaction('drafts', mode).objectStore('drafts')
}
async function listDrafts(): Promise<Draft[]> {
  try {
    const store = await draftStore('readonly')
    return await new Promise((resolve, reject) => {
      const req = store.getAll()
      req.onsuccess = () => resolve((req.result as Draft[]).sort((a, b) => b.created - a.created))
      req.onerror = () => reject(req.error)
    })
  } catch { return [] }
}
async function putDraft(d: Draft) {
  const store = await draftStore('readwrite')
  await new Promise<void>((resolve, reject) => {
    const req = store.put(d)
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
  })
}
async function deleteDraft(id: string) {
  const store = await draftStore('readwrite')
  await new Promise<void>((resolve) => {
    const req = store.delete(id)
    req.onsuccess = () => resolve()
    req.onerror = () => resolve()
  })
}

const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

export default function ReelStudio() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const { toast } = useToast()
  const [step, setStep] = useState<Step>('capture')
  const [clips, setClips] = useState<StudioClip[]>([])
  const [activeClipIndex, setActiveClipIndex] = useState(0)
  const activeClip = clips[Math.min(activeClipIndex, Math.max(0, clips.length - 1))]
  const file = activeClip?.file || null
  const fileUrl = activeClip?.url || ''
  const duration = activeClip?.duration || 0
  const [previewTime, setPreviewTime] = useState(0)
  const [meta, setMeta] = useState<ReelEditMeta>(defaultEditMeta())
  const [sound, setSound] = useState<Sound | null>(null)
  const [caption, setCaption] = useState('')
  const [visibility, setVisibility] = useState('public')
  const [allowComments, setAllowComments] = useState(true)
  const [allowDuet, setAllowDuet] = useState(true)
  const [tool, setTool] = useState<Tool>('timeline')
  const [textInput, setTextInput] = useState('')
  const [textColor, setTextColor] = useState('#ffffff')
  const [selected, setSelected] = useState<number | null>(null)
  const [sounds, setSounds] = useState<Sound[]>([])
  const [soundQuery, setSoundQuery] = useState('')
  const [playingSoundId, setPlayingSoundId] = useState<number | null>(null)
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [publishing, setPublishing] = useState(false)
  const [hashtagPool, setHashtagPool] = useState<string[]>([])
  const [hashtagQuery, setHashtagQuery] = useState<string | null>(null)
  const [textFont, setTextFont] = useState('sans')
  const [textBackground, setTextBackground] = useState('')
  const [textAnimation, setTextAnimation] = useState('pop')
  const [showGifPicker, setShowGifPicker] = useState(false)
  const [soundTab, setSoundTab] = useState<'trending' | 'generated' | 'favorites'>('trending')
  const [soundCategory, setSoundCategory] = useState('')
  const [soundMood, setSoundMood] = useState('')
  const [voiceFile, setVoiceFile] = useState<File | null>(null)
  const [voiceUrl, setVoiceUrl] = useState('')
  const [voiceRecording, setVoiceRecording] = useState(false)
  const [drawColor, setDrawColor] = useState('#ff2d55')
  const [drawWidth, setDrawWidth] = useState(5)

  // camera
  const [cameraOn, setCameraOn] = useState(false)
  const [facing, setFacing] = useState<'user' | 'environment'>('user')
  const [timerOpt, setTimerOpt] = useState(60)
  const [recording, setRecording] = useState(false)
  const [recSeconds, setRecSeconds] = useState(0)
  const [grid, setGrid] = useState(true)
  const [torch, setTorch] = useState(false)
  const [countdownOpt, setCountdownOpt] = useState(0)
  const [countdown, setCountdown] = useState(0)
  const [greenScreen, setGreenScreen] = useState(false)
  const [greenBg, setGreenBg] = useState('sunset')

  const videoRef = useRef<HTMLVideoElement>(null)
  const cameraRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const recTimerRef = useRef<number | null>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  const previewAudioRef = useRef<HTMLAudioElement | null>(null)
  const captionRef = useRef<HTMLTextAreaElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ idx: number } | null>(null)
  const generatedPreviewRef = useRef<GeneratedSoundPlayer | null>(null)
  const voiceRecorderRef = useRef<MediaRecorder | null>(null)
  const voiceChunksRef = useRef<Blob[]>([])
  const voiceStreamRef = useRef<MediaStream | null>(null)
  const voiceAudioRef = useRef<HTMLAudioElement>(null)
  const greenCanvasRef = useRef<HTMLCanvasElement>(null)
  const greenRafRef = useRef<number | null>(null)
  const pinchRef = useRef<{ distance: number; zoom: number } | null>(null)
  const drawingRef = useRef(false)

  const mention = useMentionAutocomplete({ value: caption, setValue: setCaption, inputRef: captionRef })

  const refreshDrafts = useCallback(() => { listDrafts().then(setDrafts) }, [])

  useEffect(() => {
    refreshDrafts()
    api.soundsTrending().then((d) => setSounds(d.items || [])).catch(() => {})
    api.trending().then((d) => setHashtagPool((d.hashtags || []).map((h) => h.tag))).catch(() => {})
    const soundId = Number(params.get('sound'))
    if (soundId) {
      api.getSound(soundId).then((d) => setSound(d.sound)).catch(() => toast('Sound not found · الصوت مش موجود', 'error'))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => () => {
    stopCamera()
    previewAudioRef.current?.pause()
    stopGeneratedPreview()
    generatedPreviewRef.current?.stop()
    voiceStreamRef.current?.getTracks().forEach((t) => t.stop())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const uniqueClipFiles = () => {
    const seen = new Map<File, number>()
    const files: File[] = []
    for (const clip of clips) {
      if (!seen.has(clip.file)) { seen.set(clip.file, files.length); files.push(clip.file) }
    }
    return { files, indexOf: (clip: StudioClip) => seen.get(clip.file) || 0 }
  }
  const metaWithClips = (): ReelEditMeta => {
    const { indexOf } = uniqueClipFiles()
    const clipMeta: ReelClipMeta[] = clips.map((clip) => ({
      media_index: indexOf(clip),
      trim_start: clip.trim_start,
      trim_end: clip.trim_end,
      speed: clip.speed,
      transition: clip.transition,
      filter: clip.filter,
    }))
    return {
      ...meta,
      clips: clipMeta,
      trim_start: activeClip?.trim_start || 0,
      trim_end: activeClip?.trim_end ?? null,
      speed: activeClip?.speed || meta.speed,
      filter: activeClip?.filter || meta.filter,
    }
  }
  const updateActiveClip = (patch: Partial<StudioClip>) => {
    setClips((prev) => prev.map((clip, i) => (i === activeClipIndex ? { ...clip, ...patch } : clip)))
    setMeta((m) => ({
      ...m,
      ...(patch.trim_start != null ? { trim_start: patch.trim_start } : {}),
      ...(patch.trim_end !== undefined ? { trim_end: patch.trim_end } : {}),
      ...(patch.speed != null ? { speed: patch.speed } : {}),
      ...(patch.filter ? { filter: patch.filter } : {}),
    }))
  }

  /* ---------------- capture ---------------- */
  const stopCamera = () => {
    if (greenRafRef.current) cancelAnimationFrame(greenRafRef.current)
    greenRafRef.current = null
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    setCameraOn(false)
  }

  const startCamera = async (mode: 'user' | 'environment' = facing) => {
    try {
      stopCamera()
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: mode, width: { ideal: 720 }, height: { ideal: 1280 } },
        audio: true,
      })
      streamRef.current = stream
      setCameraOn(true)
      requestAnimationFrame(() => {
        if (cameraRef.current) {
          cameraRef.current.srcObject = stream
          cameraRef.current.play().catch(() => {})
        }
      })
    } catch {
      toast('Camera/mic permission needed · اسمح بإذن الكاميرا والميكروفون', 'error')
    }
  }

  const flipCamera = () => {
    const next = facing === 'user' ? 'environment' : 'user'
    setFacing(next)
    if (cameraOn) startCamera(next)
  }

  const probeDuration = (url: string) => new Promise<number>((resolve) => {
    const v = document.createElement('video')
    v.preload = 'metadata'
    v.onloadedmetadata = () => resolve(Number.isFinite(v.duration) ? v.duration : 0)
    v.onerror = () => resolve(0)
    v.src = url
  })

  const addClipFile = async (f: File, goEdit = true) => {
    if (!f.type.startsWith('video/')) { toast('Choose a video · اختار فيديو', 'error'); return }
    if (f.size > 50 * 1024 * 1024) { toast('Video is over 50 MB · الفيديو أكبر من 50 ميجا', 'error'); return }
    const url = URL.createObjectURL(f)
    const clipDuration = await probeDuration(url)
    const clip: StudioClip = {
      id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      file: f, url, duration: clipDuration,
      trim_start: 0, trim_end: null, speed: meta.speed || 1,
      transition: clips.length ? 'fade' : 'none', filter: meta.filter || 'none',
    }
    setClips((prev) => {
      const next = [...prev, clip].slice(0, 10)
      setActiveClipIndex(next.length - 1)
      return next
    })
    setSelected(null)
    if (goEdit) { stopCamera(); setStep('edit') }
  }

  const pickFile = (f: File | null | undefined) => { if (f) void addClipFile(f, true) }
  const pickFiles = (files: FileList | null) => {
    if (!files?.length) return
    stopCamera()
    Array.from(files).slice(0, 10).forEach((f) => { void addClipFile(f, true) })
  }

  const deleteLastSegment = () => {
    setClips((prev) => {
      const next = prev.slice(0, -1)
      setActiveClipIndex(Math.max(0, next.length - 1))
      return next
    })
  }

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0] as (MediaStreamTrack & {
      getCapabilities?: () => Record<string, unknown>
      applyConstraints?: (c: MediaTrackConstraints) => Promise<void>
    }) | undefined
    const caps = track?.getCapabilities?.() || {}
    if (!track || !('torch' in caps)) {
      toast('Flash/torch is not supported on this camera · الفلاش مش مدعوم على الكاميرا دي', 'error')
      return
    }
    try {
      const next = !torch
      await track.applyConstraints?.({ advanced: [{ torch: next } as MediaTrackConstraintSet] })
      setTorch(next)
    } catch {
      toast('Could not toggle flash · مقدرتش أشغّل الفلاش', 'error')
    }
  }

  const applyZoom = async (zoom: number) => {
    const next = Math.max(1, Math.min(3, zoom))
    setMeta((m) => ({ ...m, zoom: next }))
    const track = streamRef.current?.getVideoTracks()[0] as (MediaStreamTrack & {
      getCapabilities?: () => { zoom?: { min: number; max: number } }
      applyConstraints?: (c: MediaTrackConstraints) => Promise<void>
    }) | undefined
    const cap = (track?.getCapabilities?.() as { zoom?: { min: number; max: number } } | undefined)?.zoom
    if (track && cap) {
      const value = cap.min + (next - 1) / 2 * (cap.max - cap.min)
      await track.applyConstraints?.({ advanced: [{ zoom: value } as MediaTrackConstraintSet] }).catch(() => {})
    }
  }

  const cameraPointerDown = (e: React.PointerEvent) => {
    const pointers = (e.currentTarget as HTMLElement).dataset.pointers
    void pointers
  }
  const cameraTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length !== 2) return
    const dx = e.touches[0].clientX - e.touches[1].clientX
    const dy = e.touches[0].clientY - e.touches[1].clientY
    const distance = Math.hypot(dx, dy)
    if (!pinchRef.current) pinchRef.current = { distance, zoom: meta.zoom || 1 }
    void applyZoom(pinchRef.current.zoom * (distance / Math.max(1, pinchRef.current.distance)))
  }
  const cameraTouchEnd = () => { pinchRef.current = null }

  // Green screen: chroma-key the camera on a canvas and record that
  // processed stream (real pixels, not a fake overlay button).
  useEffect(() => {
    if (!greenScreen || !cameraOn) return
    const canvas = greenCanvasRef.current
    const video = cameraRef.current
    if (!canvas || !video) return
    const ctx = canvas.getContext('2d')
    const temp = document.createElement('canvas')
    temp.width = canvas.width; temp.height = canvas.height
    const tctx = temp.getContext('2d')
    if (!ctx || !tctx) return
    const draw = () => {
      if (video.readyState >= 2) {
        const gradient = ctx.createLinearGradient(0, 0, 0, canvas.height)
        if (greenBg === 'ocean') { gradient.addColorStop(0, '#0ea5e9'); gradient.addColorStop(1, '#1e3a8a') }
        else if (greenBg === 'studio') { gradient.addColorStop(0, '#312e81'); gradient.addColorStop(1, '#111827') }
        else { gradient.addColorStop(0, '#f97316'); gradient.addColorStop(0.55, '#ec4899'); gradient.addColorStop(1, '#7c3aed') }
        ctx.fillStyle = gradient
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        tctx.drawImage(video, 0, 0, canvas.width, canvas.height)
        const frame = tctx.getImageData(0, 0, canvas.width, canvas.height)
        const data = frame.data
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i]; const g = data[i + 1]; const b = data[i + 2]
          if (g > 80 && g > r * 1.22 && g > b * 1.22) data[i + 3] = 0
        }
        tctx.putImageData(frame, 0, 0)
        ctx.drawImage(temp, 0, 0)
      }
      greenRafRef.current = requestAnimationFrame(draw)
    }
    draw()
    return () => { if (greenRafRef.current) cancelAnimationFrame(greenRafRef.current) }
  }, [greenScreen, greenBg, cameraOn])

  const recordingStream = (): MediaStream | null => {
    if (greenScreen && greenCanvasRef.current) {
      const canvasStream = greenCanvasRef.current.captureStream(30)
      streamRef.current?.getAudioTracks().forEach((t) => canvasStream.addTrack(t))
      return canvasStream
    }
    return streamRef.current
  }

  const startRecordingNow = () => {
    const stream = recordingStream()
    if (!stream) return
    const mime = ['video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm']
      .find((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m))
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
    chunksRef.current = []
    rec.ondataavailable = (e) => { if (e.data.size) chunksRef.current.push(e.data) }
    rec.onstop = () => {
      const type = rec.mimeType || 'video/webm'
      const blob = new Blob(chunksRef.current, { type })
      const ext = type.includes('mp4') ? 'mp4' : 'webm'
      void addClipFile(new File([blob], `reel-${Date.now()}.${ext}`, { type }), false)
      toast('Segment added · اتضافت لقطة — صوّر كمان أو ادخل التعديل', 'success')
    }
    recorderRef.current = rec
    rec.start(250)
    setRecording(true)
    setRecSeconds(0)
    recTimerRef.current = window.setInterval(() => {
      setRecSeconds((s) => {
        if (s + 1 >= timerOpt) stopRecording()
        return s + 1
      })
    }, 1000)
  }

  const startRecording = () => {
    if (!countdownOpt) { startRecordingNow(); return }
    setCountdown(countdownOpt)
    let left = countdownOpt
    const timer = window.setInterval(() => {
      left -= 1
      setCountdown(left)
      if (left <= 0) {
        window.clearInterval(timer)
        startRecordingNow()
      }
    }, 1000)
  }

  const stopRecording = () => {
    if (recTimerRef.current) window.clearInterval(recTimerRef.current)
    recTimerRef.current = null
    setRecording(false)
    recorderRef.current?.stop()
  }

  /* ---------------- edit preview sync ---------------- */
  const trimEnd = activeClip?.trim_end ?? duration
  useEffect(() => {
    const v = videoRef.current
    if (!v || step === 'capture') return
    v.playbackRate = activeClip?.speed || meta.speed
    v.volume = sound || voiceFile ? meta.original_volume : 1
    v.muted = sound || voiceFile ? meta.original_volume === 0 : false
  }, [activeClip?.speed, meta.speed, meta.original_volume, sound, voiceFile, step, fileUrl])

  const syncAudio = (playing: boolean) => {
    const v = videoRef.current
    if (sound && isGeneratedSound(sound.audio_url)) {
      if (playing) {
        if (!generatedPreviewRef.current) generatedPreviewRef.current = new GeneratedSoundPlayer(sound.audio_url)
        generatedPreviewRef.current.start(meta.sound_volume)
      } else generatedPreviewRef.current?.stop()
    } else {
      const a = audioRef.current
      if (a && sound) {
        a.volume = meta.sound_volume
        if (playing && v) {
          const pos = Math.max(0, v.currentTime - (activeClip?.trim_start || 0))
          if (a.duration && Math.abs(a.currentTime - (pos % a.duration)) > 0.6) a.currentTime = pos % a.duration
          a.play().catch(() => {})
        } else a.pause()
      }
    }
    const voice = voiceAudioRef.current
    if (voice && voiceFile) {
      voice.volume = meta.voiceover_volume ?? 1
      voice.playbackRate = meta.voice_effect === 'deep' ? 0.75
        : meta.voice_effect === 'chipmunk' ? 1.45
          : meta.voice_effect === 'robot' ? 0.9 : 1
      ;(voice as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = false
      if (playing) voice.play().catch(() => {})
      else voice.pause()
    }
  }

  const onPreviewTime = () => {
    const v = videoRef.current
    if (!v) return
    setPreviewTime(v.currentTime)
    const start = activeClip?.trim_start || 0
    const end = activeClip?.trim_end ?? v.duration
    const span = Math.max(0.1, (end || v.duration || 0) - start)
    if (meta.speed_ramp) {
      const ratio = Math.min(1, Math.max(0, (v.currentTime - start) / span))
      v.playbackRate = meta.speed_ramp.from + (meta.speed_ramp.to - meta.speed_ramp.from) * ratio
    }
    if (end && v.currentTime >= end - 0.04) {
      if (activeClipIndex < clips.length - 1) {
        setActiveClipIndex(activeClipIndex + 1)
      } else {
        setActiveClipIndex(0)
        v.currentTime = clips[0]?.trim_start || 0
        if (audioRef.current) audioRef.current.currentTime = 0
        if (voiceAudioRef.current) voiceAudioRef.current.currentTime = 0
        v.play().catch(() => {})
      }
    }
  }

  const addOverlay = (o: ReelOverlay) => {
    setMeta((m) => ({ ...m, overlays: [...m.overlays, o] }))
    setSelected(meta.overlays.length)
  }

  const overlayPointer = (idx: number) => ({
    onPointerDown: (e: React.PointerEvent) => {
      e.stopPropagation()
      dragRef.current = { idx }
      setSelected(idx)
      ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (dragRef.current?.idx !== idx || !boxRef.current) return
      const rect = boxRef.current.getBoundingClientRect()
      const x = Math.min(96, Math.max(4, ((e.clientX - rect.left) / rect.width) * 100))
      const y = Math.min(96, Math.max(4, ((e.clientY - rect.top) / rect.height) * 100))
      setMeta((m) => ({ ...m, overlays: m.overlays.map((o, i) => (i === idx ? { ...o, x, y } : o)) }))
    },
    onPointerUp: () => { dragRef.current = null },
  })

  /* ---------------- sounds ---------------- */
  const loadSounds = async (tab = soundTab, q = soundQuery, category = soundCategory, mood = soundMood) => {
    try {
      const filters = { category: category || undefined, mood: mood || undefined }
      const d = tab === 'favorites'
        ? await api.soundsFavorites()
        : tab === 'generated'
          ? await api.soundsTrending(1, { ...filters, source_type: 'generated' })
          : q.trim()
            ? await api.soundsSearch(q.trim(), 1, filters)
            : await api.soundsTrending(1, filters)
      setSounds(d.items || [])
    } catch { /* keep current list */ }
  }
  const searchSounds = async (q: string) => {
    setSoundQuery(q)
    await loadSounds(soundTab, q)
  }

  const previewSound = (s: Sound) => {
    if (isGeneratedSound(s.audio_url)) {
      const playing = toggleGeneratedPreview(s.audio_url)
      setPlayingSoundId(playing ? s.id : null)
      return
    }
    stopGeneratedPreview()
    if (playingSoundId === s.id) {
      previewAudioRef.current?.pause()
      setPlayingSoundId(null)
      return
    }
    previewAudioRef.current?.pause()
    const a = new Audio(mediaUrl(s.audio_url))
    previewAudioRef.current = a
    a.onended = () => setPlayingSoundId(null)
    a.play().then(() => setPlayingSoundId(s.id)).catch(() => toast('Could not play sound · مش قادر أشغّل الصوت', 'error'))
  }

  const attachSound = (s: Sound | null) => {
    setSound(s)
    generatedPreviewRef.current?.stop()
    generatedPreviewRef.current = null
    if (s) setMeta((m) => ({ ...m, original_volume: m.original_volume || 0, sound_volume: 1 }))
  }

  const toggleFavoriteSound = async (s: Sound) => {
    const next = !s.is_favorited
    setSounds((prev) => prev.map((x) => x.id === s.id
      ? { ...x, is_favorited: next, favorite_count: Math.max(0, (x.favorite_count || 0) + (next ? 1 : -1)) }
      : x))
    try {
      if (next) await api.favoriteSound(s.id)
      else await api.unfavoriteSound(s.id)
      if (soundTab === 'favorites' && !next) void loadSounds()
    } catch {
      toast('Could not update favorites · مقدرتش أحدّث المفضلة', 'error')
      void loadSounds()
    }
  }

  /* ---------------- voiceover ---------------- */
  const setVoice = (f: File | null) => {
    if (voiceUrl) URL.revokeObjectURL(voiceUrl)
    setVoiceFile(f)
    setVoiceUrl(f ? URL.createObjectURL(f) : '')
    if (f) setMeta((m) => ({ ...m, original_volume: m.original_volume || 0 }))
  }
  const toggleVoiceRecording = async () => {
    if (voiceRecording) {
      voiceRecorderRef.current?.stop()
      setVoiceRecording(false)
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      voiceStreamRef.current = stream
      const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm']
        .find((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m))
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
      voiceChunksRef.current = []
      rec.ondataavailable = (e) => { if (e.data.size) voiceChunksRef.current.push(e.data) }
      rec.onstop = () => {
        const type = rec.mimeType || 'audio/webm'
        const ext = type.includes('mp4') ? 'm4a' : 'webm'
        setVoice(new File([new Blob(voiceChunksRef.current, { type })], `voiceover-${Date.now()}.${ext}`, { type }))
        stream.getTracks().forEach((t) => t.stop())
        toast('Voiceover recorded · اتسجل التعليق الصوتي', 'success')
      }
      voiceRecorderRef.current = rec
      rec.start(250)
      setVoiceRecording(true)
    } catch {
      toast('Microphone permission needed · اسمح بإذن الميكروفون', 'error')
    }
  }

  /* ---------------- drafts / publish ---------------- */
  const saveDraft = async () => {
    if (!clips.length) return
    await putDraft({
      id: `d${Date.now()}`, created: Date.now(),
      clips: clips.map((clip) => ({
        blob: clip.file, name: clip.file.name, type: clip.file.type, duration: clip.duration,
        trim_start: clip.trim_start, trim_end: clip.trim_end, speed: clip.speed,
        transition: clip.transition, filter: clip.filter,
      })),
      voiceover: voiceFile ? { blob: voiceFile, name: voiceFile.name, type: voiceFile.type } : null,
      caption, visibility, allowComments, allowDuet, meta: metaWithClips(), sound,
    })
    refreshDrafts()
    toast('Draft saved · اتحفظت المسودة', 'success')
  }

  const resumeDraft = (d: Draft) => {
    stopCamera()
    const draftClips = d.clips?.length
      ? d.clips.map((clip, i) => {
        const f = new File([clip.blob], clip.name, { type: clip.type })
        return {
          id: `draft-${d.id}-${i}`, file: f, url: URL.createObjectURL(f),
          duration: clip.duration || 0, trim_start: clip.trim_start || 0,
          trim_end: clip.trim_end ?? null, speed: clip.speed || 1,
          transition: clip.transition || 'none', filter: clip.filter || 'none',
        } satisfies StudioClip
      })
      : d.blob
        ? [{
          id: `draft-${d.id}`, file: new File([d.blob], d.name || 'reel.webm', { type: d.type || 'video/webm' }),
          url: URL.createObjectURL(d.blob), duration: 0, trim_start: d.meta.trim_start || 0,
          trim_end: d.meta.trim_end ?? null, speed: d.meta.speed || 1,
          transition: 'none', filter: d.meta.filter || 'none',
        } satisfies StudioClip]
        : []
    setClips(draftClips)
    setActiveClipIndex(0)
    setMeta({ ...defaultEditMeta(), ...d.meta })
    setSound(d.sound)
    setCaption(d.caption)
    setVisibility(d.visibility)
    setAllowComments(d.allowComments)
    setAllowDuet(d.allowDuet)
    if (d.voiceover) {
      setVoice(new File([d.voiceover.blob], d.voiceover.name, { type: d.voiceover.type }))
    } else setVoice(null)
    setStep('edit')
  }

  const publish = async () => {
    if (!clips.length || publishing) return
    setPublishing(true)
    const fd = new FormData()
    for (const f of uniqueClipFiles().files) fd.append('media', f)
    if (voiceFile) fd.append('voiceover', voiceFile)
    fd.append('caption', caption.trim())
    fd.append('visibility', visibility)
    fd.append('allow_comments', String(allowComments))
    fd.append('allow_duet', String(allowDuet))
    if (sound) fd.append('sound_id', String(sound.id))
    fd.append('edit_meta', JSON.stringify(metaWithClips()))
    try {
      await api.createPost(fd)
      toast('Reel published · اتنشر الريل 🎉', 'success')
      navigate('/reels')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Publish failed · النشر فشل', 'error')
      setPublishing(false)
    }
  }

  const captionChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    mention.onChange(e)
    const m = e.target.value.slice(0, e.target.selectionStart).match(/#([\p{L}\p{N}_]*)$/u)
    setHashtagQuery(m ? m[1].toLowerCase() : null)
  }
  const insertHashtag = (tag: string) => {
    setCaption((c) => c.replace(/#([\p{L}\p{N}_]*)$/u, `#${tag} `))
    setHashtagQuery(null)
    captionRef.current?.focus()
  }
  const hashtagSuggestions = hashtagQuery != null
    ? hashtagPool.filter((t) => t.toLowerCase().includes(hashtagQuery)).slice(0, 6)
    : []

  const soundRow = (s: Sound) => (
    <div key={s.id} className="flex items-center gap-3 rounded-2xl bg-white/5 px-3 py-2.5">
      <button onClick={() => previewSound(s)} aria-label="Preview sound"
        className="relative h-11 w-11 shrink-0 overflow-hidden rounded-full bg-gradient-to-br from-brand-500 to-fuchsia-600 ring-2 ring-white/20">
        {s.cover_url
          ? <img src={mediaUrl(s.cover_url)} alt="" className="h-full w-full object-cover" />
          : <span className="flex h-full w-full items-center justify-center text-lg text-white">♪</span>}
        <span className="absolute inset-0 flex items-center justify-center bg-black/35 text-white">
          {playingSoundId === s.id ? '❚❚' : <IconPlay size={16} />}
        </span>
      </button>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-white">
          {s.rank ? <span className="mr-1 text-amber-300">#{s.rank}</span> : null}{s.title}
          {s.rising && <span className="ml-2 rounded-full bg-rose-500 px-2 py-0.5 text-[10px] font-black">↗ Rising · صاعد</span>}
          {s.is_generated && <span className="ml-2 rounded-full bg-emerald-500 px-2 py-0.5 text-[10px] font-black">Royalty-free</span>}
        </p>
        <p className="truncate text-xs text-white/60">
          @{s.creator?.username} · {fmtCount(s.usage_count)} videos
          {s.recent_uses_7d ? ` · ${s.recent_uses_7d} this week` : ''}
          {s.category ? ` · ${s.category}` : ''}{s.mood ? ` · ${s.mood}` : ''}
          {s.next_milestone ? ` · next ${fmtCount(s.next_milestone)}` : ''}
        </p>
      </div>
      <button onClick={() => toggleFavoriteSound(s)} aria-label={s.is_favorited ? 'Remove favorite sound' : 'Save sound'}
        className={`shrink-0 text-xl transition-transform active:scale-90 ${s.is_favorited ? 'text-rose-500' : 'text-white/50'}`}>
        {s.is_favorited ? '♥' : '♡'}
      </button>
      {sound?.id === s.id
        ? <button onClick={() => attachSound(null)} className="rounded-full bg-rose-500 px-3 py-1.5 text-xs font-bold text-white">Remove · شيل</button>
        : <button onClick={() => attachSound(s)} className="rounded-full bg-white px-3 py-1.5 text-xs font-bold text-black">Use · استخدم</button>}
    </div>
  )

  const drawPointer = (phase: 'down' | 'move' | 'up') => (e: React.PointerEvent<HTMLDivElement>) => {
    if (tool !== 'draw') return
    e.preventDefault()
    const rect = e.currentTarget.getBoundingClientRect()
    const point = {
      x: Math.min(100, Math.max(0, ((e.clientX - rect.left) / rect.width) * 100)),
      y: Math.min(100, Math.max(0, ((e.clientY - rect.top) / rect.height) * 100)),
    }
    if (phase === 'down') {
      drawingRef.current = true
      setMeta((m) => ({ ...m, drawing: [...(m.drawing || []), { color: drawColor, width: drawWidth, points: [point] }] }))
    } else if (phase === 'move' && drawingRef.current) {
      setMeta((m) => {
        const drawing = [...(m.drawing || [])]
        const last = drawing[drawing.length - 1]
        if (last) drawing[drawing.length - 1] = { ...last, points: [...last.points.slice(-249), point] }
        return { ...m, drawing }
      })
    } else if (phase === 'up') {
      drawingRef.current = false
    }
  }

  const previewBox = (interactive: boolean) => (
    <div ref={boxRef} className="relative mx-auto aspect-[9/16] max-h-[62dvh] w-full max-w-[360px] overflow-hidden rounded-3xl bg-black shadow-pop">
      <video key={activeClip?.id} ref={videoRef} src={fileUrl} playsInline autoPlay
        className="h-full w-full object-cover"
        style={{
          filter: combinedFilter(activeClip?.filter || meta.filter, meta.beauty || 0),
          transform: `scale(${meta.zoom || 1})`,
        }}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration || 0
          if (activeClip && !activeClip.duration && d) updateActiveClip({ duration: d })
          e.currentTarget.currentTime = activeClip?.trim_start || 0
          e.currentTarget.play().catch(() => {})
        }}
        onTimeUpdate={onPreviewTime}
        onEnded={onPreviewTime}
        onPlay={() => syncAudio(true)}
        onPause={() => syncAudio(false)}
        onClick={(e) => {
          if (tool === 'draw') return
          const v = e.currentTarget
          if (v.paused) v.play().catch(() => {}); else v.pause()
        }} />
      {sound && !isGeneratedSound(sound.audio_url) && <audio ref={audioRef} src={mediaUrl(sound.audio_url)} loop preload="auto" />}
      {voiceFile && <audio ref={voiceAudioRef} src={voiceUrl} loop preload="auto" />}
      <ReelOverlays
        overlays={interactive ? [] : meta.overlays}
        drawing={meta.drawing}
        effect={meta.effect}
        coverText={meta.cover_text}
        currentTime={previewTime}
      />
      {interactive && (
        <div className={`absolute inset-0 z-[6] ${tool === 'draw' ? 'cursor-crosshair touch-none' : ''}`}
          onPointerDown={drawPointer('down')}
          onPointerMove={drawPointer('move')}
          onPointerUp={drawPointer('up')}
          onPointerCancel={drawPointer('up')}>
          {meta.overlays.map((o, i) => o.type === 'gif' && o.url ? (
            <img key={i} src={o.url} alt={o.text || 'GIF'} {...overlayPointer(i)}
              className={`absolute -translate-x-1/2 -translate-y-1/2 cursor-move touch-none rounded-2xl ${selected === i ? 'outline outline-2 outline-dashed outline-white/80' : ''}`}
              style={{ left: `${o.x}%`, top: `${o.y}%`, width: o.size * 3.2, maxWidth: '70%' }} />
          ) : (
            <span key={i} {...overlayPointer(i)}
              className={`absolute -translate-x-1/2 -translate-y-1/2 cursor-move touch-none select-none whitespace-pre-wrap break-words rounded-2xl text-center font-extrabold leading-tight ${selected === i ? 'outline outline-2 outline-dashed outline-white/80 px-1' : ''}`}
              style={{
                left: `${o.x}%`, top: `${o.y}%`,
                fontSize: o.type === 'sticker' ? o.size * 1.6 : o.size,
                color: o.color, background: o.background || undefined,
                padding: o.background ? '0.18em 0.42em' : undefined,
                maxWidth: '88%',
                textShadow: o.type === 'text' && !o.background ? '0 2px 10px rgb(0 0 0 / 0.65)' : undefined,
              }}>
              {o.text}
            </span>
          ))}
        </div>
      )}
      {sound && (
        <p className="absolute bottom-3 left-3 right-16 z-[7] truncate text-xs font-medium text-white [text-shadow:0_1px_6px_rgb(0_0_0/0.6)]">
          ♪ {sound.title}
        </p>
      )}
      {clips.length > 1 && (
        <p className="absolute right-3 top-3 z-[7] rounded-full bg-black/55 px-2.5 py-1 text-[11px] font-bold text-white">
          Clip {activeClipIndex + 1}/{clips.length}
        </p>
      )}
    </div>
  )

  return (
    <div className="mx-auto max-w-2xl px-3 py-4 animate-fade-in sm:px-4">
      <div className="flex items-center gap-2">
        <button onClick={() => (step === 'capture' ? navigate(-1) : setStep(step === 'publish' ? 'edit' : 'capture'))}
          aria-label="Back" className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-2 dark:bg-zinc-800">
          <IconChevronLeft size={18} />
        </button>
        <h1 className="page-title flex-1">Reels studio · استديو الريلز</h1>
        <span className="text-xs font-semibold muted">
          {step === 'capture' ? '1/3 · صوّر أو ارفع' : step === 'edit' ? '2/3 · عدّل' : '3/3 · انشر'}
        </span>
      </div>

      {sound && step === 'capture' && (
        <div className="mt-3 flex items-center gap-2 rounded-2xl bg-gradient-to-r from-brand-600 to-fuchsia-600 px-4 py-3 text-white">
          <span className="text-lg">♪</span>
          <p className="min-w-0 flex-1 truncate text-sm font-semibold">{sound.title}</p>
          <button onClick={() => previewSound(sound)} className="rounded-full bg-white/20 px-3 py-1 text-xs font-bold">
            {playingSoundId === sound.id ? '❚❚' : '▶ Preview'}
          </button>
          <button onClick={() => attachSound(null)} aria-label="Remove sound"><IconX size={16} /></button>
        </div>
      )}

      {/* ---------------- CAPTURE ---------------- */}
      {step === 'capture' && (
        <div className="mt-4 space-y-4">
          <div className="relative mx-auto aspect-[9/16] max-h-[58dvh] w-full max-w-[360px] overflow-hidden rounded-3xl bg-zinc-950 shadow-pop"
            onTouchMove={cameraTouchMove} onTouchEnd={cameraTouchEnd} onPointerDown={cameraPointerDown}>
            {cameraOn ? (
              <>
                <video ref={cameraRef} playsInline muted
                  className={`h-full w-full object-cover ${greenScreen ? 'invisible absolute inset-0' : ''}`}
                  style={{
                    transform: `${facing === 'user' ? 'scaleX(-1) ' : ''}scale(${meta.zoom || 1})`,
                    filter: combinedFilter(meta.filter, meta.beauty || 0),
                  }} />
                {greenScreen && <canvas ref={greenCanvasRef} width={360} height={640} className="h-full w-full object-cover" />}
              </>
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-white">
                <IconVideo size={44} />
                <p className="text-sm text-white/70">Record with your camera or upload a video · صوّر بالكاميرا أو ارفع فيديو</p>
                <button onClick={() => startCamera()} className="rounded-full bg-rose-500 px-5 py-2.5 text-sm font-bold">Open camera · افتح الكاميرا</button>
              </div>
            )}
            {cameraOn && grid && (
              <div className="pointer-events-none absolute inset-0 z-[3]" aria-hidden>
                <div className="absolute left-1/3 top-0 h-full w-px bg-white/35" />
                <div className="absolute left-2/3 top-0 h-full w-px bg-white/35" />
                <div className="absolute left-0 top-1/3 h-px w-full bg-white/35" />
                <div className="absolute left-0 top-2/3 h-px w-full bg-white/35" />
              </div>
            )}
            {cameraOn && meta.effect && meta.effect !== 'none' && (
              <ReelOverlays effect={meta.effect} currentTime={1} />
            )}
            {countdown > 0 && (
              <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/25 text-8xl font-black text-white drop-shadow-lg">
                {countdown}
              </div>
            )}
            {cameraOn && (
              <>
                <div className="absolute right-3 top-3 z-10 flex max-h-[70%] flex-col gap-2 overflow-y-auto pb-2">
                  <button onClick={flipCamera} className="rounded-full bg-black/45 px-3 py-2 text-xs font-bold text-white backdrop-blur">⟲ Flip</button>
                  <button onClick={() => setGrid((g) => !g)} className={`rounded-full px-3 py-2 text-xs font-bold backdrop-blur ${grid ? 'bg-white text-black' : 'bg-black/45 text-white'}`}>▦ Grid</button>
                  <button onClick={toggleTorch} className={`rounded-full px-3 py-2 text-xs font-bold backdrop-blur ${torch ? 'bg-amber-300 text-black' : 'bg-black/45 text-white'}`}>⚡ Flash</button>
                  <button onClick={() => setGreenScreen((g) => !g)} className={`rounded-full px-3 py-2 text-xs font-bold backdrop-blur ${greenScreen ? 'bg-emerald-400 text-black' : 'bg-black/45 text-white'}`}>🟩 Green</button>
                  {greenScreen && ['sunset', 'ocean', 'studio'].map((bg) => (
                    <button key={bg} onClick={() => setGreenBg(bg)}
                      className={`rounded-full px-3 py-1.5 text-xs font-bold capitalize backdrop-blur ${greenBg === bg ? 'bg-white text-black' : 'bg-black/45 text-white'}`}>{bg}</button>
                  ))}
                  {[15, 60, 180].map((t) => (
                    <button key={t} onClick={() => setTimerOpt(t)}
                      className={`rounded-full px-3 py-1.5 text-xs font-bold backdrop-blur ${timerOpt === t ? 'bg-white text-black' : 'bg-black/45 text-white'}`}>
                      {t === 180 ? '3m' : `${t}s`}
                    </button>
                  ))}
                  {[0, 3, 10].map((t) => (
                    <button key={t} onClick={() => setCountdownOpt(t)}
                      className={`rounded-full px-3 py-1.5 text-xs font-bold backdrop-blur ${countdownOpt === t ? 'bg-white text-black' : 'bg-black/45 text-white'}`}>
                      {t ? `⏱ ${t}s` : '⏱ Off'}
                    </button>
                  ))}
                  {[0.5, 1, 2].map((sp) => (
                    <button key={sp} onClick={() => setMeta((m) => ({ ...m, speed: sp }))}
                      className={`rounded-full px-3 py-1.5 text-xs font-bold backdrop-blur ${meta.speed === sp ? 'bg-white text-black' : 'bg-black/45 text-white'}`}>
                      {sp}×
                    </button>
                  ))}
                </div>
                <div className="absolute bottom-24 left-3 right-16 z-10 space-y-2 rounded-3xl bg-black/35 p-3 text-white backdrop-blur-md">
                  <label className="flex items-center gap-2 text-xs font-bold">
                    ✨ Beauty · تجميل
                    <input type="range" min={0} max={1} step={0.05} value={meta.beauty || 0}
                      onChange={(e) => setMeta((m) => ({ ...m, beauty: Number(e.target.value) }))}
                      className="min-w-0 flex-1 accent-rose-500" />
                    {Math.round((meta.beauty || 0) * 100)}%
                  </label>
                  <label className="flex items-center gap-2 text-xs font-bold">
                    🔎 Zoom · زوم
                    <input type="range" min={1} max={3} step={0.05} value={meta.zoom || 1}
                      onChange={(e) => void applyZoom(Number(e.target.value))}
                      className="min-w-0 flex-1 accent-rose-500" />
                    {(meta.zoom || 1).toFixed(1)}×
                  </label>
                  <div className="flex gap-1.5 overflow-x-auto pb-1">
                    {FILTERS.map((f) => (
                      <button key={f} onClick={() => setMeta((m) => ({ ...m, filter: f }))}
                        className={`shrink-0 rounded-full px-3 py-1.5 text-[11px] font-bold capitalize ${meta.filter === f ? 'bg-white text-black' : 'bg-white/15 text-white'}`}>{f}</button>
                    ))}
                    {EFFECTS.filter((f) => f !== 'none').map((f) => (
                      <button key={f} onClick={() => setMeta((m) => ({ ...m, effect: m.effect === f ? 'none' : f }))}
                        className={`shrink-0 rounded-full px-3 py-1.5 text-[11px] font-bold capitalize ${meta.effect === f ? 'bg-fuchsia-500 text-white' : 'bg-white/15 text-white'}`}>{f}</button>
                    ))}
                  </div>
                </div>
                {recording && (
                  <p className="absolute left-1/2 top-3 z-10 -translate-x-1/2 rounded-full bg-rose-600 px-3 py-1 text-xs font-bold text-white">
                    ● {fmtTime(recSeconds)} / {fmtTime(timerOpt)}
                  </p>
                )}
                <button onClick={recording ? stopRecording : startRecording} aria-label={recording ? 'Stop recording' : 'Start recording'}
                  className="absolute bottom-5 left-1/2 z-10 flex h-[72px] w-[72px] -translate-x-1/2 items-center justify-center rounded-full border-4 border-white bg-black/30 backdrop-blur transition-transform active:scale-95">
                  <span className={recording ? 'h-7 w-7 rounded-md bg-rose-500' : 'h-14 w-14 rounded-full bg-rose-500'} />
                </button>
              </>
            )}
          </div>

          {clips.length > 0 && (
            <section className="card p-3">
              <div className="flex items-center gap-2">
                <h2 className="flex-1 text-sm font-bold">
                  Segments · اللقطات ({clips.length}) · {fmtTime(clips.reduce((a, c) => a + Math.max(0, (c.trim_end ?? c.duration) - c.trim_start), 0))}
                </h2>
                <button onClick={deleteLastSegment} className="rounded-full bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-600 dark:bg-rose-950/50">
                  Delete last · احذف آخر لقطة
                </button>
                <button onClick={() => { stopCamera(); setStep('edit') }} className="btn-primary px-4 py-1.5 text-xs">
                  Edit · عدّل
                </button>
              </div>
              <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
                {clips.map((clip, i) => (
                  <button key={clip.id} onClick={() => setActiveClipIndex(i)}
                    className={`relative h-24 w-14 shrink-0 overflow-hidden rounded-2xl bg-black ring-2 ${i === activeClipIndex ? 'ring-rose-500' : 'ring-transparent'}`}>
                    <video src={clip.url} muted playsInline preload="metadata" className="h-full w-full object-cover" />
                    <span className="absolute bottom-1 left-1 rounded-full bg-black/65 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      {i + 1} · {fmtTime(clip.duration)}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}

          <label className="flex cursor-pointer items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-zinc-300 py-4 text-sm font-bold dark:border-zinc-700">
            <IconPlus size={18} /> Upload clips · ارفع مقاطع (حتى 10، كل واحد 50MB)
            <input type="file" accept="video/*" multiple className="hidden" onChange={(e) => pickFiles(e.target.files)} />
          </label>

          {drafts.length > 0 && (
            <section>
              <h2 className="text-sm font-bold">Drafts · مسودات ({drafts.length})</h2>
              <div className="mt-2 space-y-2">
                {drafts.map((d) => (
                  <div key={d.id} className="card flex items-center gap-3 p-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold">{d.caption || d.clips?.[0]?.name || d.name || 'Draft'}</p>
                      <p className="text-xs faint">{new Date(d.created).toLocaleString()}</p>
                    </div>
                    <button onClick={() => resumeDraft(d)} className="btn-primary px-4 py-1.5 text-xs">Resume · كمّل</button>
                    <button aria-label="Delete draft" onClick={async () => { await deleteDraft(d.id); refreshDrafts() }}
                      className="text-rose-500"><IconTrash size={18} /></button>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="rounded-3xl bg-zinc-950 p-4">
            <h2 className="text-sm font-bold text-white">Trending sounds · أصوات رائجة ♪</h2>
            <p className="mt-0.5 text-xs text-white/50">Creator originals + generated royalty-free loops · أصوات أصلية وحلقات مولّدة بدون حقوق</p>
            <div className="mt-3 flex gap-1.5 overflow-x-auto pb-1">
              {([['trending', '🔥 Trending'], ['generated', '🎧 Royalty-free'], ['favorites', '♥ Saved']] as const).map(([tab, label]) => (
                <button key={tab} onClick={() => { setSoundTab(tab); void loadSounds(tab) }}
                  className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-bold ${soundTab === tab ? 'bg-white text-black' : 'bg-white/10 text-white'}`}>{label}</button>
              ))}
              {['music', 'fitness', 'comedy', 'education', 'cinematic'].map((cat) => (
                <button key={cat} onClick={() => { const next = soundCategory === cat ? '' : cat; setSoundCategory(next); void loadSounds(soundTab, soundQuery, next, soundMood) }}
                  className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-bold capitalize ${soundCategory === cat ? 'bg-fuchsia-500 text-white' : 'bg-white/10 text-white'}`}>{cat}</button>
              ))}
            </div>
            <div className="mt-3 space-y-2">
              {sounds.length === 0 && <p className="text-sm text-white/60">No sounds yet — publish a reel and its audio becomes reusable · لسه مفيش أصوات</p>}
              {sounds.slice(0, 8).map(soundRow)}
            </div>
          </section>
        </div>
      )}

      {/* ---------------- EDIT ---------------- */}
      {step === 'edit' && clips.length > 0 && (
        <div className="mt-4 space-y-4">
          {previewBox(true)}
          <div className="flex flex-wrap justify-center gap-1.5">
            {([
              ['timeline', '🎞 Timeline · خط زمني'], ['trim', '✂️ Trim · قص'],
              ['text', 'T Text · نص'], ['stickers', '😀 Stickers/GIF'],
              ['filters', '✨ Filters · فلاتر'], ['effects', '🪄 Effects · مؤثرات'],
              ['draw', '✏️ Draw · رسم'], ['voice', '🎙 Voice · تعليق صوتي'],
              ['sound', '♪ Sound · صوت'], ['cover', '🖼 Cover · غلاف'],
            ] as [Tool, string][]).map(([t, label]) => (
              <button key={t} onClick={() => setTool(t)}
                className={`rounded-full px-3.5 py-2 text-[13px] font-bold transition-all active:scale-95 ${tool === t ? 'bg-gradient-to-b from-brand-500 to-brand-600 text-white shadow-brand' : 'bg-surface-2 muted dark:bg-zinc-800'}`}>
                {label}
              </button>
            ))}
          </div>

          <div className="card p-4">
            {tool === 'timeline' && (
              <div className="space-y-3">
                <div className="flex gap-2 overflow-x-auto pb-2">
                  {clips.map((clip, i) => (
                    <div key={clip.id} className={`w-24 shrink-0 rounded-3xl p-2 ring-2 ${i === activeClipIndex ? 'bg-rose-50 ring-rose-500 dark:bg-rose-950/40' : 'bg-surface-2 ring-transparent dark:bg-zinc-800'}`}>
                      <button onClick={() => setActiveClipIndex(i)} className="block w-full overflow-hidden rounded-2xl bg-black">
                        <video src={clip.url} muted playsInline preload="metadata" className="aspect-[9/16] w-full object-cover" />
                      </button>
                      <p className="mt-1 text-center text-[11px] font-bold">{i + 1} · {fmtTime(Math.max(0, (clip.trim_end ?? clip.duration) - clip.trim_start))}</p>
                      <div className="mt-1 grid grid-cols-4 gap-1 text-xs">
                        <button aria-label="Move clip left" disabled={i === 0} onClick={() => {
                          setClips((prev) => { const next = [...prev]; [next[i - 1], next[i]] = [next[i], next[i - 1]]; return next })
                          setActiveClipIndex(i - 1)
                        }} className="rounded-lg bg-white/70 py-1 disabled:opacity-30 dark:bg-zinc-700">←</button>
                        <button aria-label="Move clip right" disabled={i === clips.length - 1} onClick={() => {
                          setClips((prev) => { const next = [...prev]; [next[i], next[i + 1]] = [next[i + 1], next[i]]; return next })
                          setActiveClipIndex(i + 1)
                        }} className="rounded-lg bg-white/70 py-1 disabled:opacity-30 dark:bg-zinc-700">→</button>
                        <button aria-label="Duplicate clip" onClick={() => setClips((prev) => [
                          ...prev.slice(0, i + 1),
                          { ...clip, id: `clip-${Date.now()}-${i}` },
                          ...prev.slice(i + 1),
                        ].slice(0, 10))} className="rounded-lg bg-white/70 py-1 dark:bg-zinc-700">⧉</button>
                        <button aria-label="Delete clip" disabled={clips.length === 1} onClick={() => {
                          setClips((prev) => prev.filter((_, idx) => idx !== i))
                          setActiveClipIndex(Math.max(0, i - 1))
                        }} className="rounded-lg bg-white/70 py-1 text-rose-500 disabled:opacity-30 dark:bg-zinc-700">🗑</button>
                      </div>
                    </div>
                  ))}
                  <label className="flex w-24 shrink-0 cursor-pointer flex-col items-center justify-center gap-2 rounded-3xl border-2 border-dashed border-zinc-300 text-xs font-bold dark:border-zinc-700">
                    <IconPlus size={22} /> Add clip · ضيف مقطع
                    <input type="file" accept="video/*" multiple className="hidden" onChange={(e) => pickFiles(e.target.files)} />
                  </label>
                </div>
                {activeClip && (
                  <div className="grid gap-3 sm:grid-cols-3">
                    <label className="text-xs font-bold">Transition in · انتقال الدخول
                      <select value={activeClip.transition} onChange={(e) => updateActiveClip({ transition: e.target.value })} className="input mt-1 w-full">
                        <option value="none">None · بدون</option>
                        <option value="fade">Fade · تلاشي</option>
                        <option value="zoom">Zoom · زوم</option>
                        <option value="slide">Slide · انزلاق</option>
                        <option value="blur">Blur · ضبابي</option>
                      </select>
                    </label>
                    <label className="text-xs font-bold">Clip speed · سرعة المقطع
                      <select value={activeClip.speed} onChange={(e) => updateActiveClip({ speed: Number(e.target.value) })} className="input mt-1 w-full">
                        {[0.5, 0.75, 1, 1.25, 1.5, 2].map((sp) => <option key={sp} value={sp}>{sp}×</option>)}
                      </select>
                    </label>
                    <button className="btn-secondary self-end" onClick={() => {
                      const at = Math.min(Math.max(previewTime, activeClip.trim_start + 0.2), (activeClip.trim_end ?? activeClip.duration) - 0.2)
                      if (!Number.isFinite(at) || at <= activeClip.trim_start) {
                        toast('Move the playhead inside the clip first · حرّك التشغيل جوه المقطع الأول', 'error')
                        return
                      }
                      setClips((prev) => [
                        ...prev.slice(0, activeClipIndex),
                        { ...activeClip, trim_end: at },
                        { ...activeClip, id: `clip-${Date.now()}-split`, trim_start: at, transition: 'fade' },
                        ...prev.slice(activeClipIndex + 1),
                      ].slice(0, 10))
                      toast('Clip split · اتقسم المقطع ✂️', 'success')
                    }}>✂️ Split here · اقسم هنا</button>
                  </div>
                )}
              </div>
            )}

            {tool === 'trim' && (
              <div className="space-y-3">
                <div>
                  <label className="label">Start · البداية {fmtTime(activeClip?.trim_start || 0)}</label>
                  <input type="range" min={0} max={Math.max(0, duration - 0.5)} step={0.1} value={activeClip?.trim_start || 0} className="w-full accent-rose-500"
                    onChange={(e) => {
                      const v = Number(e.target.value)
                      updateActiveClip({ trim_start: v, trim_end: activeClip?.trim_end != null && activeClip.trim_end <= v ? null : activeClip?.trim_end ?? null })
                      if (videoRef.current) videoRef.current.currentTime = v
                    }} />
                </div>
                <div>
                  <label className="label">End · النهاية {fmtTime(trimEnd)}</label>
                  <input type="range" min={0.5} max={duration || 0.5} step={0.1} value={trimEnd} className="w-full accent-rose-500"
                    onChange={(e) => updateActiveClip({ trim_end: Number(e.target.value) >= duration ? null : Number(e.target.value) })} />
                </div>
                <div className="flex items-center gap-2">
                  <span className="label">Speed · السرعة</span>
                  {[0.5, 0.75, 1, 1.25, 1.5, 2].map((sp) => (
                    <button key={sp} onClick={() => updateActiveClip({ speed: sp })}
                      className={`rounded-full px-3 py-1.5 text-xs font-bold ${activeClip?.speed === sp ? 'bg-brand-600 text-white' : 'bg-surface-2 muted dark:bg-zinc-800'}`}>{sp}×</button>
                  ))}
                </div>
                <div className="rounded-2xl bg-surface-2 p-3 dark:bg-zinc-800">
                  <label className="flex items-center justify-between text-sm font-bold">
                    Speed ramp · تسارع تدريجي
                    <input type="checkbox" checked={!!meta.speed_ramp}
                      onChange={(e) => setMeta((m) => ({ ...m, speed_ramp: e.target.checked ? { from: 0.5, to: 1.5 } : null }))}
                      className="h-5 w-5 accent-rose-500" />
                  </label>
                  {meta.speed_ramp && (
                    <div className="mt-3 grid grid-cols-2 gap-3">
                      {(['from', 'to'] as const).map((key) => (
                        <label key={key} className="text-xs font-bold">{key === 'from' ? 'From · من' : 'To · إلى'} {meta.speed_ramp?.[key]}×
                          <input type="range" min={0.5} max={2} step={0.25} value={meta.speed_ramp?.[key] || 1}
                            onChange={(e) => setMeta((m) => ({ ...m, speed_ramp: { from: m.speed_ramp?.from || 1, to: m.speed_ramp?.to || 1, [key]: Number(e.target.value) } }))}
                            className="w-full accent-rose-500" />
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {tool === 'text' && (
              <div className="space-y-3">
                <div className="flex gap-2">
                  <input value={textInput} onChange={(e) => setTextInput(e.target.value)} maxLength={80}
                    placeholder="Write text · اكتب نص" className="input flex-1" />
                  <input type="color" value={textColor} onChange={(e) => setTextColor(e.target.value)}
                    className="h-11 w-12 cursor-pointer rounded-xl bg-transparent" aria-label="Text color" />
                  <button className="btn-primary px-4" onClick={() => {
                    if (!textInput.trim()) return
                    addOverlay({ type: 'text', text: textInput.trim(), x: 50, y: 30, size: 32, color: textColor, background: textBackground || null, font: textFont, animation: textAnimation, start: 0, end: null })
                    setTextInput('')
                  }}>Add · ضيف</button>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <select value={textFont} onChange={(e) => setTextFont(e.target.value)} className="input" aria-label="Font">
                    <option value="sans">Sans</option><option value="rounded">Rounded</option>
                    <option value="serif">Serif</option><option value="mono">Mono</option><option value="bold">Bold</option>
                  </select>
                  <select value={textAnimation} onChange={(e) => setTextAnimation(e.target.value)} className="input" aria-label="Animation">
                    <option value="none">No animation</option><option value="pop">Pop</option>
                    <option value="typewriter">Typewriter</option><option value="fade">Fade</option><option value="bounce">Bounce</option>
                  </select>
                  <label className="flex items-center gap-2 rounded-2xl bg-surface-2 px-3 text-xs font-bold dark:bg-zinc-800">
                    <input type="checkbox" checked={!!textBackground} onChange={(e) => setTextBackground(e.target.checked ? '#000000' : '')} className="accent-rose-500" />
                    Background · خلفية
                  </label>
                  {textBackground && <input type="color" value={textBackground} onChange={(e) => setTextBackground(e.target.value)} className="h-11 w-full cursor-pointer rounded-xl bg-transparent" aria-label="Background color" />}
                </div>
                {selected != null && meta.overlays[selected] && (
                  <div className="flex items-center gap-3">
                    <span className="label">Size · الحجم</span>
                    <input type="range" min={14} max={72} value={meta.overlays[selected].size} className="flex-1 accent-rose-500"
                      onChange={(e) => setMeta((m) => ({ ...m, overlays: m.overlays.map((o, i) => i === selected ? { ...o, size: Number(e.target.value) } : o) }))} />
                    <button className="text-rose-500" aria-label="Delete overlay"
                      onClick={() => { setMeta((m) => ({ ...m, overlays: m.overlays.filter((_, i) => i !== selected) })); setSelected(null) }}>
                      <IconTrash size={18} />
                    </button>
                  </div>
                )}
                <p className="text-xs faint">Drag text on the video to move it · اسحب النص على الفيديو لتحريكه</p>
              </div>
            )}

            {tool === 'stickers' && (
              <div className="space-y-3">
                <button onClick={() => setShowGifPicker((v) => !v)} className="btn-secondary w-full">
                  {showGifPicker ? 'Hide GIFs · اخفي الـGIF' : 'Add GIF overlay · ضيف GIF'}
                </button>
                {showGifPicker && (
                  <GifPicker onPick={(gif) => {
                    addOverlay({ type: 'gif', text: gif.title || 'GIF', url: gif.url, x: 50, y: 45, size: 42, color: '#ffffff', animation: 'pop', start: 0, end: null })
                    setShowGifPicker(false)
                  }} />
                )}
              <div className="grid grid-cols-6 gap-2">
                {STICKERS.map((s) => (
                  <button key={s.id} aria-label={s.label}
                    onClick={() => addOverlay({ type: 'sticker', text: s.emoji, x: 50, y: 40, size: 36, color: '#ffffff' })}
                    className="rounded-2xl bg-surface-2 py-2.5 text-3xl transition-transform hover:scale-110 active:scale-95 dark:bg-zinc-800">
                    {s.emoji}
                  </button>
                ))}
              </div>
              </div>
            )}

            {tool === 'filters' && (
              <div className="space-y-3">
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {FILTERS.map((f) => (
                    <button key={f} onClick={() => updateActiveClip({ filter: f })}
                      className={`shrink-0 rounded-2xl px-4 py-3 text-sm font-bold capitalize ${activeClip?.filter === f ? 'bg-brand-600 text-white' : 'bg-surface-2 muted dark:bg-zinc-800'}`}>
                      {f}
                    </button>
                  ))}
                </div>
                <label className="label">Beauty / smooth · تجميل وتنعيم {Math.round((meta.beauty || 0) * 100)}%</label>
                <input type="range" min={0} max={1} step={0.05} value={meta.beauty || 0} className="w-full accent-rose-500"
                  onChange={(e) => setMeta((m) => ({ ...m, beauty: Number(e.target.value) }))} />
                <label className="label">Zoom · زوم {(meta.zoom || 1).toFixed(1)}×</label>
                <input type="range" min={1} max={3} step={0.05} value={meta.zoom || 1} className="w-full accent-rose-500"
                  onChange={(e) => setMeta((m) => ({ ...m, zoom: Number(e.target.value) }))} />
              </div>
            )}

            {tool === 'effects' && (
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                {EFFECTS.map((effect) => (
                  <button key={effect} onClick={() => setMeta((m) => ({ ...m, effect }))}
                    className={`rounded-3xl px-3 py-4 text-sm font-black capitalize ${meta.effect === effect ? 'bg-gradient-to-br from-fuchsia-500 to-brand-600 text-white shadow-pop' : 'bg-surface-2 muted dark:bg-zinc-800'}`}>
                    {effect === 'sparkle' ? '✨' : effect === 'hearts' ? '❤️' : effect === 'confetti' ? '🎉' : effect === 'neon' ? '💜' : effect === 'grain' ? '🎞' : effect === 'vignette' ? '🌑' : '∅'}
                    <span className="mt-1 block text-xs">{effect}</span>
                  </button>
                ))}
              </div>
            )}

            {tool === 'draw' && (
              <div className="space-y-3">
                <p className="text-sm muted">Draw directly on the preview · ارسم على المعاينة على طول</p>
                <div className="flex flex-wrap items-center gap-3">
                  <input type="color" value={drawColor} onChange={(e) => setDrawColor(e.target.value)}
                    className="h-11 w-14 cursor-pointer rounded-xl bg-transparent" aria-label="Drawing color" />
                  <label className="flex min-w-40 flex-1 items-center gap-2 text-xs font-bold">
                    Width · السمك
                    <input type="range" min={2} max={16} value={drawWidth} onChange={(e) => setDrawWidth(Number(e.target.value))}
                      className="flex-1 accent-rose-500" />
                  </label>
                  <button className="btn-secondary" onClick={() => setMeta((m) => ({ ...m, drawing: (m.drawing || []).slice(0, -1) }))}>
                    Undo · تراجع
                  </button>
                  <button className="btn-ghost text-rose-500" onClick={() => setMeta((m) => ({ ...m, drawing: [] }))}>
                    Clear · امسح
                  </button>
                </div>
              </div>
            )}

            {tool === 'voice' && (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  <button onClick={toggleVoiceRecording}
                    className={`rounded-full px-5 py-2.5 text-sm font-bold text-white ${voiceRecording ? 'bg-zinc-900' : 'bg-rose-500'}`}>
                    {voiceRecording ? '■ Stop · وقّف' : '🎙 Record voiceover · سجّل تعليق صوتي'}
                  </button>
                  <label className="btn-secondary cursor-pointer">
                    Upload audio · ارفع صوت
                    <input type="file" accept="audio/*" className="hidden"
                      onChange={(e) => { const f = e.target.files?.[0]; if (f) setVoice(f) }} />
                  </label>
                  {voiceFile && (
                    <button onClick={() => setVoice(null)} className="btn-ghost text-rose-500">Remove · شيل</button>
                  )}
                </div>
                {voiceFile && <p className="truncate text-sm font-semibold">🎧 {voiceFile.name}</p>}
                <label className="label">Voice volume · مستوى الصوت {Math.round((meta.voiceover_volume ?? 1) * 100)}%</label>
                <input type="range" min={0} max={1} step={0.05} value={meta.voiceover_volume ?? 1} className="w-full accent-rose-500"
                  onChange={(e) => setMeta((m) => ({ ...m, voiceover_volume: Number(e.target.value) }))} />
                <label className="label">Original video volume · صوت الفيديو {Math.round(meta.original_volume * 100)}%</label>
                <input type="range" min={0} max={1} step={0.05} value={meta.original_volume} className="w-full accent-rose-500"
                  onChange={(e) => setMeta((m) => ({ ...m, original_volume: Number(e.target.value) }))} />
                <div className="flex flex-wrap gap-2">
                  {([['none', 'Natural · طبيعي'], ['deep', 'Deep · عميق'], ['chipmunk', 'Chipmunk · رفيع'], ['robot', 'Robot · روبوت']] as const).map(([effect, label]) => (
                    <button key={effect} onClick={() => setMeta((m) => ({ ...m, voice_effect: effect }))}
                      className={`rounded-full px-3.5 py-2 text-xs font-bold ${meta.voice_effect === effect ? 'bg-brand-600 text-white' : 'bg-surface-2 muted dark:bg-zinc-800'}`}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {tool === 'sound' && (
              <div className="space-y-3">
                {sound ? (
                  <div className="rounded-2xl bg-zinc-950 p-3">{soundRow(sound)}</div>
                ) : (
                  <p className="text-sm muted">Original audio · الصوت الأصلي للفيديو — or attach a sound below · أو ركّب صوت من تحت</p>
                )}
                {sound && (
                  <>
                    <div>
                      <label className="label">Sound volume · صوت الأغنية {Math.round(meta.sound_volume * 100)}%</label>
                      <input type="range" min={0} max={1} step={0.05} value={meta.sound_volume} className="w-full accent-rose-500"
                        onChange={(e) => { const v = Number(e.target.value); setMeta((m) => ({ ...m, sound_volume: v })); if (audioRef.current) audioRef.current.volume = v }} />
                    </div>
                    <div>
                      <label className="label">Original volume · صوت الفيديو الأصلي {Math.round(meta.original_volume * 100)}%</label>
                      <input type="range" min={0} max={1} step={0.05} value={meta.original_volume} className="w-full accent-rose-500"
                        onChange={(e) => setMeta((m) => ({ ...m, original_volume: Number(e.target.value) }))} />
                    </div>
                  </>
                )}
                <div className="flex gap-1.5 overflow-x-auto pb-1">
                  {([['trending', '🔥 Trending · رائج'], ['generated', '🎧 Royalty-free · بدون حقوق'], ['favorites', '♥ Saved · محفوظة']] as const).map(([tab, label]) => (
                    <button key={tab} onClick={() => { setSoundTab(tab); void loadSounds(tab) }}
                      className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-bold ${soundTab === tab ? 'bg-brand-600 text-white' : 'bg-surface-2 muted dark:bg-zinc-800'}`}>{label}</button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <select value={soundCategory} className="input" aria-label="Sound category"
                    onChange={(e) => { setSoundCategory(e.target.value); void loadSounds(soundTab, soundQuery, e.target.value, soundMood) }}>
                    <option value="">All categories · كل التصنيفات</option>
                    {['music', 'fitness', 'comedy', 'education', 'cinematic', 'original'].map((cat) => <option key={cat} value={cat}>{cat}</option>)}
                  </select>
                  <select value={soundMood} className="input" aria-label="Sound mood"
                    onChange={(e) => { setSoundMood(e.target.value); void loadSounds(soundTab, soundQuery, soundCategory, e.target.value) }}>
                    <option value="">All moods · كل الأمزجة</option>
                    {['energetic', 'calm', 'funny', 'dramatic', 'groovy', 'focus', 'happy'].map((mood) => <option key={mood} value={mood}>{mood}</option>)}
                  </select>
                </div>
                <input value={soundQuery} onChange={(e) => searchSounds(e.target.value)}
                  placeholder="Search sounds · دوّر على صوت" className="input w-full" />
                <div className="max-h-64 space-y-2 overflow-y-auto rounded-2xl bg-zinc-950 p-2">
                  {sounds.length === 0 && <p className="px-2 py-3 text-sm text-white/60">No sounds found · مفيش أصوات</p>}
                  {sounds.map(soundRow)}
                </div>
              </div>
            )}

            {tool === 'cover' && (
              <div className="space-y-2">
                <label className="label">Cover frame · لقطة الغلاف {fmtTime(meta.cover_time ?? 0)}</label>
                <input type="range" min={0} max={duration || 0} step={0.1} value={meta.cover_time ?? 0} className="w-full accent-rose-500"
                  onChange={(e) => {
                    const v = Number(e.target.value)
                    setMeta((m) => ({ ...m, cover_time: v }))
                    if (videoRef.current) { videoRef.current.pause(); videoRef.current.currentTime = v }
                  }} />
                <p className="text-xs faint">Scrub to pick the cover frame · حرّك لاختيار لقطة الغلاف</p>
                <label className="label">Cover text · نص الغلاف</label>
                <input value={meta.cover_text || ''} maxLength={80} className="input w-full"
                  placeholder="Big title on the cover · عنوان كبير على الغلاف"
                  onChange={(e) => setMeta((m) => ({ ...m, cover_text: e.target.value }))} />
              </div>
            )}
          </div>

          <div className="flex gap-2">
            <button onClick={saveDraft} className="btn-ghost flex-1 !py-3">Save draft · احفظ مسودة</button>
            <button onClick={() => setStep('publish')} className="btn-primary flex-1 !py-3">Next · التالي</button>
          </div>
        </div>
      )}

      {/* ---------------- PUBLISH ---------------- */}
      {step === 'publish' && clips.length > 0 && (
        <div className="mt-4 space-y-4">
          <div className="flex gap-4">
            <div className="w-28 shrink-0">{previewBox(false)}</div>
            <div className="relative min-w-0 flex-1">
              <textarea ref={captionRef} value={caption} rows={5} maxLength={2200}
                onChange={captionChange} onKeyDown={mention.onKeyDown} onBlur={mention.onBlur}
                placeholder="Describe your reel… @mention #hashtag · اوصف الريل"
                className="input w-full resize-none leading-relaxed" />
              {mention.dropdown}
              {hashtagSuggestions.length > 0 && (
                <div className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-2xl bg-surface shadow-pop ring-1 ring-line dark:bg-zinc-900 dark:ring-zinc-800">
                  {hashtagSuggestions.map((t) => (
                    <button key={t} onMouseDown={(e) => { e.preventDefault(); insertHashtag(t) }}
                      className="block w-full px-4 py-2.5 text-left text-sm font-semibold hover:bg-surface-2 dark:hover:bg-zinc-800">
                      #{t}
                    </button>
                  ))}
                </div>
              )}
              <p className="mt-1 text-right text-xs tabular-nums faint">{caption.length}/2200</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {[
                  ...hashtagPool.slice(0, 5).map((tag) => `#${tag}`),
                  ...(caption.toLowerCase().includes('gym') || caption.includes('جيم') ? ['#fitness', '#workout'] : []),
                  ...(caption.includes('تمريض') || caption.toLowerCase().includes('nursing') ? ['#nursing', '#تمريض'] : []),
                  '#reels', '#viral',
                ].filter((tag, i, arr) => arr.indexOf(tag) === i && !caption.includes(tag)).slice(0, 8).map((tag) => (
                  <button key={tag} onClick={() => setCaption((c) => `${c.trim()} ${tag}`.trim())}
                    className="rounded-full bg-surface-2 px-3 py-1.5 text-xs font-bold text-brand-600 dark:bg-zinc-800 dark:text-brand-300">
                    {tag}
                  </button>
                ))}
                {!caption.trim() && (
                  <button onClick={() => setCaption('شوف للآخر 👀🔥 #reels')}
                    className="rounded-full bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-600 dark:bg-rose-950/50">
                    ✨ Caption idea · فكرة كابشن
                  </button>
                )}
              </div>
            </div>
          </div>

          {sound && (
            <p className="rounded-2xl bg-zinc-950 px-4 py-3 text-sm font-semibold text-white">♪ {sound.title}
              <span className="block text-xs font-normal text-white/55">by @{sound.creator?.username} · {fmtCount(sound.usage_count)} videos{sound.license ? ` · ${sound.license}` : ''}</span>
            </p>
          )}

          <div className="card divide-y divide-line dark:divide-zinc-800">
            <label className="flex items-center justify-between gap-3 p-4">
              <span className="text-sm font-semibold">Who can watch · مين يشوفه</span>
              <select value={visibility} onChange={(e) => setVisibility(e.target.value)} className="input w-auto">
                <option value="public">Everyone · الكل</option>
                <option value="followers">Followers · المتابعين</option>
                <option value="private">Only me · أنا بس</option>
              </select>
            </label>
            {([
              ['Allow comments · السماح بالتعليقات', allowComments, setAllowComments],
              ['Allow duet · السماح بالدويتو', allowDuet, setAllowDuet],
            ] as [string, boolean, (v: boolean) => void][]).map(([label, val, set]) => (
              <div key={label} className="flex items-center justify-between gap-3 p-4">
                <span className="text-sm font-semibold">{label}</span>
                <button role="switch" aria-checked={val} aria-label={label} onClick={() => set(!val)}
                  className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${val ? 'bg-emerald-500' : 'bg-zinc-300 dark:bg-zinc-700'}`}>
                  <span className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all ${val ? 'left-[22px]' : 'left-0.5'}`} />
                </button>
              </div>
            ))}
          </div>

          <div className="flex gap-2">
            <button onClick={saveDraft} disabled={publishing} className="btn-ghost flex-1 !py-3">Drafts · مسودة</button>
            <button onClick={publish} disabled={publishing} className="flex-1 rounded-full bg-rose-500 py-3 text-[15px] font-bold text-white shadow-lg transition-all hover:bg-rose-600 active:scale-[0.98] disabled:opacity-60">
              {publishing ? 'Publishing… · بينشر' : 'Post · انشر'}
            </button>
          </div>
          {publishing && <Spinner label="Uploading reel · بيرفع الريل" />}
          <p className="text-center text-xs faint">
            <Link to="/reels" className="font-semibold text-brand-600 dark:text-brand-400">Back to reels · ارجع للريلز</Link>
          </p>
        </div>
      )}
    </div>
  )
}
