import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api, mediaUrl } from '../lib/api'
import type { ReelEditMeta, ReelOverlay, Sound } from '../lib/types'
import { FILTER_CSS, FILTERS, defaultEditMeta } from '../lib/reelEdit'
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
type Tool = 'trim' | 'text' | 'stickers' | 'filters' | 'sound' | 'cover'

interface Draft {
  id: string
  created: number
  blob: Blob
  name: string
  type: string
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
  const [file, setFile] = useState<File | null>(null)
  const [fileUrl, setFileUrl] = useState('')
  const [duration, setDuration] = useState(0)
  const [meta, setMeta] = useState<ReelEditMeta>(defaultEditMeta())
  const [sound, setSound] = useState<Sound | null>(null)
  const [caption, setCaption] = useState('')
  const [visibility, setVisibility] = useState('public')
  const [allowComments, setAllowComments] = useState(true)
  const [allowDuet, setAllowDuet] = useState(true)
  const [tool, setTool] = useState<Tool>('trim')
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

  // camera
  const [cameraOn, setCameraOn] = useState(false)
  const [facing, setFacing] = useState<'user' | 'environment'>('user')
  const [timerOpt, setTimerOpt] = useState(60)
  const [recording, setRecording] = useState(false)
  const [recSeconds, setRecSeconds] = useState(0)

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
    if (fileUrl) URL.revokeObjectURL(fileUrl)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* ---------------- capture ---------------- */
  const stopCamera = () => {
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

  const pickFile = (f: File | null | undefined) => {
    if (!f) return
    if (!f.type.startsWith('video/')) { toast('Choose a video · اختار فيديو', 'error'); return }
    if (f.size > 50 * 1024 * 1024) { toast('Video is over 50 MB · الفيديو أكبر من 50 ميجا', 'error'); return }
    stopCamera()
    if (fileUrl) URL.revokeObjectURL(fileUrl)
    setFile(f)
    setFileUrl(URL.createObjectURL(f))
    setMeta((m) => ({ ...defaultEditMeta(), speed: m.speed, sound_volume: m.sound_volume, original_volume: sound ? m.original_volume : 0 }))
    setSelected(null)
    setStep('edit')
  }

  const startRecording = () => {
    const stream = streamRef.current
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
      pickFile(new File([blob], `reel-${Date.now()}.${ext}`, { type }))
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

  const stopRecording = () => {
    if (recTimerRef.current) window.clearInterval(recTimerRef.current)
    recTimerRef.current = null
    setRecording(false)
    recorderRef.current?.stop()
  }

  /* ---------------- edit preview sync ---------------- */
  const trimEnd = meta.trim_end ?? duration
  useEffect(() => {
    const v = videoRef.current
    if (!v || step === 'capture') return
    v.playbackRate = meta.speed
    v.volume = sound ? meta.original_volume : 1
    v.muted = sound ? meta.original_volume === 0 : false
  }, [meta.speed, meta.original_volume, sound, step, fileUrl])

  const syncAudio = (playing: boolean) => {
    const a = audioRef.current
    const v = videoRef.current
    if (!a || !sound) return
    a.volume = meta.sound_volume
    if (playing && v) {
      const pos = Math.max(0, v.currentTime - meta.trim_start)
      if (a.duration && Math.abs(a.currentTime - (pos % a.duration)) > 0.6) {
        a.currentTime = pos % a.duration
      }
      a.play().catch(() => {})
    } else {
      a.pause()
    }
  }

  const onPreviewTime = () => {
    const v = videoRef.current
    if (!v) return
    if (trimEnd && v.currentTime >= trimEnd) {
      v.currentTime = meta.trim_start
      if (audioRef.current) audioRef.current.currentTime = 0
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
  const searchSounds = async (q: string) => {
    setSoundQuery(q)
    try {
      const d = q.trim() ? await api.soundsSearch(q.trim()) : await api.soundsTrending()
      setSounds(d.items || [])
    } catch { /* keep current list */ }
  }

  const previewSound = (s: Sound) => {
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
    if (s) setMeta((m) => ({ ...m, original_volume: m.original_volume || 0, sound_volume: 1 }))
  }

  /* ---------------- drafts / publish ---------------- */
  const saveDraft = async () => {
    if (!file) return
    await putDraft({
      id: `d${Date.now()}`, created: Date.now(), blob: file, name: file.name, type: file.type,
      caption, visibility, allowComments, allowDuet, meta, sound,
    })
    refreshDrafts()
    toast('Draft saved · اتحفظت المسودة', 'success')
  }

  const resumeDraft = (d: Draft) => {
    stopCamera()
    if (fileUrl) URL.revokeObjectURL(fileUrl)
    const f = new File([d.blob], d.name, { type: d.type })
    setFile(f)
    setFileUrl(URL.createObjectURL(f))
    setMeta(d.meta)
    setSound(d.sound)
    setCaption(d.caption)
    setVisibility(d.visibility)
    setAllowComments(d.allowComments)
    setAllowDuet(d.allowDuet)
    setStep('edit')
  }

  const publish = async () => {
    if (!file || publishing) return
    setPublishing(true)
    const fd = new FormData()
    fd.append('media', file)
    fd.append('caption', caption.trim())
    fd.append('visibility', visibility)
    fd.append('allow_comments', String(allowComments))
    fd.append('allow_duet', String(allowDuet))
    if (sound) fd.append('sound_id', String(sound.id))
    fd.append('edit_meta', JSON.stringify(meta))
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
        <p className="truncate text-sm font-semibold text-white">{s.title}</p>
        <p className="text-xs text-white/60">@{s.creator?.username} · {fmtCount(s.usage_count)} videos · فيديو</p>
      </div>
      {sound?.id === s.id
        ? <button onClick={() => attachSound(null)} className="rounded-full bg-rose-500 px-3 py-1.5 text-xs font-bold text-white">Remove · شيل</button>
        : <button onClick={() => attachSound(s)} className="rounded-full bg-white px-3 py-1.5 text-xs font-bold text-black">Use · استخدم</button>}
    </div>
  )

  const previewBox = (interactive: boolean) => (
    <div ref={boxRef} className="relative mx-auto aspect-[9/16] max-h-[62dvh] w-full max-w-[360px] overflow-hidden rounded-3xl bg-black shadow-pop">
      <video ref={videoRef} src={fileUrl} loop playsInline autoPlay
        className="h-full w-full object-cover"
        style={{ filter: FILTER_CSS[meta.filter] || 'none' }}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration || 0
          setDuration(d)
          e.currentTarget.currentTime = meta.trim_start || 0
        }}
        onTimeUpdate={onPreviewTime}
        onPlay={() => syncAudio(true)}
        onPause={() => syncAudio(false)}
        onClick={(e) => { const v = e.currentTarget; if (v.paused) v.play().catch(() => {}); else v.pause() }} />
      {sound && <audio ref={audioRef} src={mediaUrl(sound.audio_url)} loop preload="auto" />}
      {interactive ? (
        <div className="absolute inset-0 z-[5]">
          {meta.overlays.map((o, i) => (
            <span key={i} {...overlayPointer(i)}
              className={`absolute -translate-x-1/2 -translate-y-1/2 cursor-move touch-none select-none whitespace-pre-wrap break-words text-center font-extrabold leading-tight ${selected === i ? 'outline outline-2 outline-dashed outline-white/80 rounded-lg px-1' : ''}`}
              style={{
                left: `${o.x}%`, top: `${o.y}%`,
                fontSize: o.type === 'sticker' ? o.size * 1.6 : o.size,
                color: o.color, maxWidth: '88%',
                textShadow: o.type === 'text' ? '0 2px 10px rgb(0 0 0 / 0.65)' : undefined,
              }}>
              {o.text}
            </span>
          ))}
        </div>
      ) : <ReelOverlays overlays={meta.overlays} />}
      {sound && (
        <p className="absolute bottom-3 left-3 right-16 z-[6] truncate text-xs font-medium text-white [text-shadow:0_1px_6px_rgb(0_0_0/0.6)]">
          ♪ {sound.title}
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
          <div className="relative mx-auto aspect-[9/16] max-h-[58dvh] w-full max-w-[360px] overflow-hidden rounded-3xl bg-zinc-950 shadow-pop">
            {cameraOn
              ? <video ref={cameraRef} playsInline muted className="h-full w-full object-cover" style={{ transform: facing === 'user' ? 'scaleX(-1)' : undefined }} />
              : (
                <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-white">
                  <IconVideo size={44} />
                  <p className="text-sm text-white/70">Record with your camera or upload a video · صوّر بالكاميرا أو ارفع فيديو</p>
                  <button onClick={() => startCamera()} className="rounded-full bg-rose-500 px-5 py-2.5 text-sm font-bold">Open camera · افتح الكاميرا</button>
                </div>
              )}
            {cameraOn && (
              <>
                <div className="absolute right-3 top-3 flex flex-col gap-2">
                  <button onClick={flipCamera} className="rounded-full bg-black/45 px-3 py-2 text-xs font-bold text-white backdrop-blur">⟲ Flip · اقلب</button>
                  {[15, 60, 180].map((t) => (
                    <button key={t} onClick={() => setTimerOpt(t)}
                      className={`rounded-full px-3 py-1.5 text-xs font-bold backdrop-blur ${timerOpt === t ? 'bg-white text-black' : 'bg-black/45 text-white'}`}>
                      {t === 180 ? '3m' : `${t}s`}
                    </button>
                  ))}
                  {[0.5, 1, 2].map((sp) => (
                    <button key={sp} onClick={() => setMeta((m) => ({ ...m, speed: sp }))}
                      className={`rounded-full px-3 py-1.5 text-xs font-bold backdrop-blur ${meta.speed === sp ? 'bg-white text-black' : 'bg-black/45 text-white'}`}>
                      {sp}×
                    </button>
                  ))}
                </div>
                {recording && (
                  <p className="absolute left-1/2 top-3 -translate-x-1/2 rounded-full bg-rose-600 px-3 py-1 text-xs font-bold text-white">
                    ● {fmtTime(recSeconds)} / {fmtTime(timerOpt)}
                  </p>
                )}
                <button onClick={recording ? stopRecording : startRecording} aria-label={recording ? 'Stop recording' : 'Start recording'}
                  className="absolute bottom-5 left-1/2 flex h-[72px] w-[72px] -translate-x-1/2 items-center justify-center rounded-full border-4 border-white bg-black/30 backdrop-blur transition-transform active:scale-95">
                  <span className={recording ? 'h-7 w-7 rounded-md bg-rose-500' : 'h-14 w-14 rounded-full bg-rose-500'} />
                </button>
              </>
            )}
          </div>

          <label className="flex cursor-pointer items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-zinc-300 py-4 text-sm font-bold dark:border-zinc-700">
            <IconPlus size={18} /> Upload from device · ارفع من جهازك (حتى 50MB)
            <input type="file" accept="video/*" className="hidden" onChange={(e) => pickFile(e.target.files?.[0])} />
          </label>

          {drafts.length > 0 && (
            <section>
              <h2 className="text-sm font-bold">Drafts · مسودات ({drafts.length})</h2>
              <div className="mt-2 space-y-2">
                {drafts.map((d) => (
                  <div key={d.id} className="card flex items-center gap-3 p-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold">{d.caption || d.name}</p>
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
            <p className="mt-0.5 text-xs text-white/50">Original audio from creators here · صوت أصلي من صنّاع المحتوى هنا</p>
            <div className="mt-3 space-y-2">
              {sounds.length === 0 && <p className="text-sm text-white/60">No sounds yet — publish a reel and its audio becomes reusable · لسه مفيش أصوات</p>}
              {sounds.slice(0, 8).map(soundRow)}
            </div>
          </section>
        </div>
      )}

      {/* ---------------- EDIT ---------------- */}
      {step === 'edit' && file && (
        <div className="mt-4 space-y-4">
          {previewBox(true)}
          <div className="flex flex-wrap justify-center gap-1.5">
            {([
              ['trim', '✂️ Trim · قص'], ['text', 'T Text · نص'], ['stickers', '😀 Stickers · ملصقات'],
              ['filters', '✨ Filters · فلاتر'], ['sound', '♪ Sound · صوت'], ['cover', '🖼 Cover · غلاف'],
            ] as [Tool, string][]).map(([t, label]) => (
              <button key={t} onClick={() => setTool(t)}
                className={`rounded-full px-3.5 py-2 text-[13px] font-bold transition-all active:scale-95 ${tool === t ? 'bg-gradient-to-b from-brand-500 to-brand-600 text-white shadow-brand' : 'bg-surface-2 muted dark:bg-zinc-800'}`}>
                {label}
              </button>
            ))}
          </div>

          <div className="card p-4">
            {tool === 'trim' && (
              <div className="space-y-3">
                <div>
                  <label className="label">Start · البداية {fmtTime(meta.trim_start)}</label>
                  <input type="range" min={0} max={Math.max(0, duration - 0.5)} step={0.1} value={meta.trim_start} className="w-full accent-rose-500"
                    onChange={(e) => {
                      const v = Number(e.target.value)
                      setMeta((m) => ({ ...m, trim_start: v, trim_end: m.trim_end != null && m.trim_end <= v ? null : m.trim_end }))
                      if (videoRef.current) videoRef.current.currentTime = v
                    }} />
                </div>
                <div>
                  <label className="label">End · النهاية {fmtTime(trimEnd)}</label>
                  <input type="range" min={0.5} max={duration || 0.5} step={0.1} value={trimEnd} className="w-full accent-rose-500"
                    onChange={(e) => setMeta((m) => ({ ...m, trim_end: Number(e.target.value) >= duration ? null : Number(e.target.value) }))} />
                </div>
                <div className="flex items-center gap-2">
                  <span className="label">Speed · السرعة</span>
                  {[0.5, 1, 1.5, 2].map((sp) => (
                    <button key={sp} onClick={() => setMeta((m) => ({ ...m, speed: sp }))}
                      className={`rounded-full px-3 py-1.5 text-xs font-bold ${meta.speed === sp ? 'bg-brand-600 text-white' : 'bg-surface-2 muted dark:bg-zinc-800'}`}>{sp}×</button>
                  ))}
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
                    addOverlay({ type: 'text', text: textInput.trim(), x: 50, y: 30, size: 32, color: textColor })
                    setTextInput('')
                  }}>Add · ضيف</button>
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
              <div className="grid grid-cols-6 gap-2">
                {STICKERS.map((s) => (
                  <button key={s.id} aria-label={s.label}
                    onClick={() => addOverlay({ type: 'sticker', text: s.emoji, x: 50, y: 40, size: 36, color: '#ffffff' })}
                    className="rounded-2xl bg-surface-2 py-2.5 text-3xl transition-transform hover:scale-110 active:scale-95 dark:bg-zinc-800">
                    {s.emoji}
                  </button>
                ))}
              </div>
            )}

            {tool === 'filters' && (
              <div className="flex gap-2 overflow-x-auto pb-1">
                {FILTERS.map((f) => (
                  <button key={f} onClick={() => setMeta((m) => ({ ...m, filter: f }))}
                    className={`shrink-0 rounded-2xl px-4 py-3 text-sm font-bold capitalize ${meta.filter === f ? 'bg-brand-600 text-white' : 'bg-surface-2 muted dark:bg-zinc-800'}`}>
                    {f}
                  </button>
                ))}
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
      {step === 'publish' && file && (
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
            </div>
          </div>

          {sound && (
            <p className="rounded-2xl bg-zinc-950 px-4 py-3 text-sm font-semibold text-white">♪ {sound.title}
              <span className="block text-xs font-normal text-white/55">by @{sound.creator?.username} · {fmtCount(sound.usage_count)} videos</span>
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
