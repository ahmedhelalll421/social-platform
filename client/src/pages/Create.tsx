import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api, ApiError, mediaUrl, UploadTimeoutError } from '../lib/api'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { compressImage } from '../lib/image'
import ComposerForm from '../components/ComposerForm'
import { useMentionAutocomplete } from '../components/MentionAutocomplete'
import { IconClapperboard, IconImage, IconMic, IconPenSquare, IconStory } from '../components/icons'

/**
 * /create — post mode renders the Facebook-style ComposerForm (audience,
 * @mentions, media grid with reorder + compression, drafts, progress).
 * Story mode (?story=1) keeps its own small form: one photo/video + caption.
 */
export default function Create() {
  const [params] = useSearchParams()
  const storyMode = params.get('story') === '1'
  const [caption, setCaption] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [previews, setPreviews] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const { toast } = useToast()
  const { user } = useAuth()
  const navigate = useNavigate()
  const captionRef = useRef<HTMLTextAreaElement>(null)
  // @mention autocomplete in the story caption.
  const mention = useMentionAutocomplete({
    value: caption,
    setValue: setCaption,
    inputRef: captionRef,
  })

  useEffect(() => () => { previews.forEach(URL.revokeObjectURL) }, [previews])

  const addFiles = async (list: FileList | null) => {
    if (!list) return
    const picked = Array.from(list).slice(0, 1)
    const processed = await Promise.all(picked.map((f) => compressImage(f, { maxDim: 1600, quality: 0.82 })))
    setFiles(processed)
    setPreviews(processed.map((f) => URL.createObjectURL(f)))
  }

  const publishStory = async (e: React.FormEvent) => {
    e.preventDefault()
    if (files.length === 0) { toast('Choose a photo or video for your story', 'error'); return }
    if (busy) return
    setBusy(true)
    const fd = new FormData()
    fd.append('media', files[0])
    if (caption.trim()) fd.append('caption', caption.trim())
    // Background upload: go home right away, the top progress bar tracks
    // it and a toast confirms when it lands. No stuck loading screen.
    navigate('/')
    try {
      await api.createStory(fd)
      toast('Story published', 'success')
    } catch (err) {
      const lost =
        err instanceof UploadTimeoutError || err instanceof TypeError ||
        (err instanceof ApiError && [502, 503, 504].includes(err.status))
      // The reply may have been lost after the story landed — check.
      let landed = false
      if (lost && user) {
        try {
          const data = await api.storiesFeed()
          const list = Array.isArray(data) ? data : 'items' in data ? data.items : Object.values(data).flat()
          const cutoff = Date.now() - 5 * 60_000
          landed = list.some((s) => s.user_id === user.id && new Date(s.created_at).getTime() >= cutoff)
        } catch { /* verify failed — report the upload failure below */ }
      }
      if (landed) toast('Story published', 'success')
      else toast(lost ? 'Story upload failed — connection dropped. Please try again.' : err instanceof Error ? err.message : 'Could not publish story', 'error')
    } finally { setBusy(false) }
  }

  const activeIndex = storyMode ? 2 : 0
  const tabClass = (active: boolean) =>
    `relative z-10 flex min-h-11 min-w-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-2 text-sm font-bold transition-colors duration-200 active:scale-[0.97] ${
      active ? 'text-white' : 'text-ink-2 hover:text-ink dark:text-zinc-400 dark:hover:text-zinc-100'
    }`
  const createTabs = (
    <nav aria-label="Create · إنشاء" className="relative mt-4 grid grid-cols-3 rounded-full bg-surface-2 p-1 ring-1 ring-inset ring-line dark:bg-zinc-800/80 dark:ring-zinc-700/60">
      <span aria-hidden className="absolute inset-y-1 left-1 w-[calc((100%-0.5rem)/3)] rounded-full bg-gradient-to-b from-brand-500 to-brand-600 shadow-brand transition-transform duration-300 ease-out"
        style={{ transform: `translateX(${activeIndex * 100}%)` }} />
      <Link to="/create" aria-label="Post · بوست" aria-current={!storyMode ? 'page' : undefined} className={tabClass(!storyMode)}>
        <IconPenSquare size={18} className="shrink-0" />
        <span>بوست</span>
        <span className={`hidden text-[11px] font-semibold min-[420px]:inline ${!storyMode ? 'text-white/75' : 'text-ink-3 dark:text-zinc-500'}`}>Post</span>
      </Link>
      <Link to="/studio" aria-label="Reel studio · استديو الريلز" className={tabClass(false)}>
        <IconClapperboard size={19} className="shrink-0 text-rose-500" />
        <span>ريلز</span>
        <span className="hidden text-[11px] font-semibold text-ink-3 min-[420px]:inline dark:text-zinc-500">Studio</span>
      </Link>
      <Link to="/create?story=1" aria-label="Story · ستوري" aria-current={storyMode ? 'page' : undefined} className={tabClass(storyMode)}>
        <IconStory size={19} className="shrink-0" />
        <span>ستوري</span>
        <span className={`hidden text-[11px] font-semibold min-[420px]:inline ${storyMode ? 'text-white/75' : 'text-ink-3 dark:text-zinc-500'}`}>Story</span>
      </Link>
    </nav>
  )

  if (!storyMode) {
    return (
      <div className="mx-auto max-w-2xl px-3 py-4 animate-fade-in sm:px-4 sm:py-5">
        <h1 className="page-title">Create a post</h1>
        {createTabs}
        <div className="card mt-4 p-5 sm:p-6">
          <ComposerForm showDraftTools
            onSubmitStart={(publish) => { if (publish) navigate('/') }}
            onPosted={() => navigate('/')} />
        </div>
        <p className="mt-3 text-xs leading-relaxed faint">Uploaded files are served from {mediaUrl('/uploads') ?? '/uploads'} — images, videos, audio and documents up to the contract limits.</p>
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-2xl px-3 py-4 animate-fade-in sm:px-4 sm:py-5">
      <h1 className="page-title">Create a story</h1>
      {createTabs}
      <form className="card mt-4 space-y-4 p-5 sm:p-6" onSubmit={publishStory}>
        <div>
          <label className="label">Story caption (optional)</label>
          <div className="relative mt-2">
            <textarea ref={captionRef} value={caption} onChange={mention.onChange}
              onKeyDown={mention.onKeyDown} onBlur={mention.onBlur} rows={3}
              placeholder="Add a caption…" className="input w-full resize-none leading-relaxed" maxLength={5050} />
            {mention.dropdown}
          </div>
        </div>
        <div>
          <label className="group block cursor-pointer rounded-card border-2 border-dashed border-zinc-300 bg-surface-2/40 p-8 text-center transition-all duration-200 hover:border-brand-400 hover:bg-brand-50/60 dark:border-zinc-700 dark:bg-zinc-800/30 dark:hover:border-brand-500/60 dark:hover:bg-brand-500/5">
            <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-brand-50 text-brand-600 shadow-sm ring-1 ring-inset ring-brand-100 transition-transform duration-200 group-hover:scale-105 dark:bg-brand-500/10 dark:text-brand-400 dark:ring-brand-500/20"><IconImage size={24} /></span>
            <span className="mt-3 block text-sm font-semibold">Click to add a photo or video</span>
            <span className="mt-1 block text-xs tabular-nums faint">Images up to 10 MB · Videos up to 50 MB</span>
            <input type="file" accept="image/*,video/*" className="hidden" onChange={(e) => addFiles(e.target.files)} />
          </label>
        </div>
        {previews.length > 0 && (
          <div>
            {files[0]?.type.startsWith('video') ? (
              <video src={previews[0]} className="h-64 w-full rounded-2xl object-cover shadow-card ring-1 ring-line dark:ring-zinc-800" />
            ) : files[0]?.type.startsWith('audio') ? (
              <div className="flex h-32 items-center justify-center gap-2 rounded-2xl bg-surface-2 px-2 text-center text-sm ring-1 ring-inset ring-line dark:bg-zinc-800 dark:ring-zinc-700/60"><IconMic size={16} className="shrink-0" /> <span className="truncate">{files[0]?.name}</span></div>
            ) : (
              <img src={previews[0]} alt="" className="h-64 w-full rounded-2xl object-cover shadow-card ring-1 ring-line dark:ring-zinc-800" />
            )}
            <p className="mt-2 text-xs faint">Photos are compressed in your browser before upload.</p>
          </div>
        )}
        <button disabled={busy} className="btn-primary w-full !py-2.5">
          {busy ? 'Publishing…' : 'Publish story'}
        </button>
      </form>
    </div>
  )
}
