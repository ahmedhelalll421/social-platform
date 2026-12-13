import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, ApiError, displayName, mediaUrl, UploadTimeoutError } from '../lib/api'
import type { Post } from '../lib/types'
import { compressImage, fmtBytes } from '../lib/image'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { NameWithBadge, Avatar } from './ui'
import { useMentionAutocomplete } from './MentionAutocomplete'
import { IconCrown, IconFilm, IconGlobe, IconImage, IconLock, IconPin, IconUsers } from './icons'

export const CAPTION_MAX = 5000
const DRAFT_KEY = 'social_post_draft'

const AUDIENCE = [
  { value: 'public', label: 'Everyone', Icon: IconGlobe, hint: 'Anyone can see this post' },
  { value: 'followers', label: 'Followers', Icon: IconUsers, hint: 'Only people who follow you' },
  { value: 'subscribers', label: 'Subscribers only', Icon: IconCrown, hint: 'Only your paying subscribers' },
  { value: 'private', label: 'Only me', Icon: IconLock, hint: 'Only you can see this post' },
] as const

interface Draft { caption: string; location: string; visibility: string; savedAt: string }

/**
 * Facebook-style composer: big auto-growing text area, audience picker,
 * @mention suggestions (real — the backend parses @usernames into mentions),
 * photo/video grid with add-more / remove / reorder, location, live counter,
 * and an upload progress bar. Everything here calls a real API.
 * No feeling/activity picker: the post model has no field for it.
 */
export default function ComposerForm({
  onPosted, onSubmitStart, quotePost, initialCaption = '', showDraftTools = false, autoFocus = false,
  groupId, groupName, groupPrivacy,
}: {
  onPosted?: (p: Post) => void
  /** Called the moment an upload starts, so a modal/page can close right
   * away — the top progress bar tracks the upload in the background. */
  onSubmitStart?: (publish: boolean) => void
  quotePost?: Post | null
  initialCaption?: string
  showDraftTools?: boolean
  autoFocus?: boolean
  /** Group mode: posts INTO the group (audience is the group's privacy —
   * the picker is hidden) instead of the public feed. */
  groupId?: number
  groupName?: string
  groupPrivacy?: string
}) {
  const [caption, setCaption] = useState(initialCaption)
  const [visibility, setVisibility] = useState('public')
  const [showAudience, setShowAudience] = useState(false)
  const [location, setLocation] = useState('')
  const [showLocation, setShowLocation] = useState(false)
  const [files, setFiles] = useState<File[]>([])
  const [previews, setPreviews] = useState<string[]>([])
  const [compressing, setCompressing] = useState(false)
  const [progress, setProgress] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(() => {
    try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null') } catch { return null }
  })
  const taRef = useRef<HTMLTextAreaElement | null>(null)
  const { user } = useAuth()
  const { toast } = useToast()
  const navigate = useNavigate()

  useEffect(() => () => { previews.forEach(URL.revokeObjectURL) }, [previews])
  useEffect(() => { if (autoFocus) taRef.current?.focus() }, [autoFocus])

  const autogrow = () => {
    const ta = taRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = `${Math.min(ta.scrollHeight, 320)}px`
  }

  // @mention autocomplete (shared hook — same behavior as comments/chat):
  // "@" opens suggestions, typing filters live, tap or ↑/↓+Enter inserts.
  const mention = useMentionAutocomplete({
    value: caption,
    setValue: setCaption,
    inputRef: taRef,
    contextUsers: [quotePost?.author],
    onInsert: autogrow,
  })

  const onCaptionChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    mention.onChange(e)
    autogrow()
  }

  const addFiles = async (list: FileList | null) => {
    if (!list) return
    const picked = Array.from(list).slice(0, 10 - files.length)
    if (!picked.length) { toast('You can attach up to 10 files', 'error'); return }
    setCompressing(true)
    try {
      // Photos are downscaled in the browser first — a raw phone photo is
      // 3–8 MB and would take 15–40 min through the ~3 KB/s tunnel.
      const processed = await Promise.all(picked.map((f) => compressImage(f, { maxDim: 1600, quality: 0.82 })))
      setFiles((fs) => [...fs, ...processed])
      setPreviews((ps) => [...ps, ...processed.map((f) => URL.createObjectURL(f))])
    } finally {
      setCompressing(false)
    }
  }

  const moveFile = (i: number, dir: -1 | 1) => {
    const j = i + dir
    if (j < 0 || j >= files.length) return
    setFiles((fs) => { const next = [...fs]; [next[i], next[j]] = [next[j], next[i]]; return next })
    setPreviews((ps) => { const next = [...ps]; [next[i], next[j]] = [next[j], next[i]]; return next })
  }

  const removeFile = (i: number) => {
    URL.revokeObjectURL(previews[i])
    setFiles(files.filter((_, j) => j !== i))
    setPreviews(previews.filter((_, j) => j !== i))
  }

  const saveDraft = () => {
    const d: Draft = { caption, location, visibility, savedAt: new Date().toISOString() }
    localStorage.setItem(DRAFT_KEY, JSON.stringify(d))
    setDraft(d)
    toast('Draft saved', 'success')
  }

  const loadDraft = () => {
    if (!draft) return
    setCaption(draft.caption); setLocation(draft.location); setVisibility(draft.visibility)
    toast('Draft restored', 'success')
  }

  // After a lost response the post may still have landed server-side —
  // check before telling the user it failed (and never blindly re-send,
  // which would duplicate it).
  const verifyLanded = async (snapCaption: string, snapFileCount: number): Promise<Post | null> => {
    try {
      const page = groupId ? await api.groupPosts(groupId) : user ? await api.userPosts(user.id) : null
      if (!page) return null
      const cutoff = Date.now() - 5 * 60_000
      return page.items.find((p) =>
        p.user_id === user?.id &&
        new Date(p.created_at).getTime() >= cutoff &&
        (p.caption ?? '').trim() === snapCaption &&
        (p.media?.length ?? 0) === snapFileCount,
      ) ?? null
    } catch { return null }
  }

  const uploadSeq = useRef(0)

  const submit = async (e: React.FormEvent, publish = true) => {
    e.preventDefault()
    if (!caption.trim() && files.length === 0 && !quotePost) { toast('Write something or add media first', 'error'); return }
    if (caption.length > CAPTION_MAX) { toast('Caption is over the 5,000 character limit', 'error'); return }
    if (quotePost) {
      setBusy(true)
      try {
        const repost = await api.repostPost(quotePost.id, caption.trim())
        toast('Quote repost published', 'success')
        onPosted?.(repost)
      } catch (err) { toast(err instanceof Error ? err.message : 'Repost failed', 'error') }
      finally { setBusy(false) }
      return
    }
    // Background upload: snapshot everything, clear the form and let the
    // modal/page close immediately. The top progress bar tracks it; a
    // toast + the new post in the feed confirm it landed. No more sitting
    // on a loading screen that never leaves.
    const snap = { caption: caption.trim(), location: location.trim(), visibility, files }
    const fd = new FormData()
    fd.append('caption', snap.caption)
    if (snap.location) fd.append('location', snap.location)
    fd.append('visibility', snap.visibility)
    if (!publish) fd.append('is_draft', '1')
    snap.files.forEach((f) => fd.append('media', f))
    setCaption(''); setFiles([]); setPreviews([]); setLocation(''); setShowLocation(false)
    if (taRef.current) taRef.current.style.height = 'auto'
    onSubmitStart?.(publish)
    const seq = ++uploadSeq.current
    setProgress(0)
    try {
      const post = groupId
        ? await api.createGroupPost(groupId, fd, setProgress)
        : await api.createPost(fd, setProgress)
      try { localStorage.removeItem(DRAFT_KEY); setDraft(null) } catch { /* ignore */ }
      // GroupDetail toasts its own confirmation in onPosted.
      if (!groupId) toast(publish ? 'Post published' : 'Draft saved on the server', 'success')
      if (publish) onPosted?.(post)
    } catch (err) {
      const lost =
        err instanceof UploadTimeoutError || err instanceof TypeError ||
        (err instanceof ApiError && [502, 503, 504].includes(err.status))
      const landed = lost && publish ? await verifyLanded(snap.caption, snap.files.length) : null
      if (landed) {
        try { localStorage.removeItem(DRAFT_KEY); setDraft(null) } catch { /* ignore */ }
        if (!groupId) toast('Post published', 'success')
        onPosted?.(landed)
        return
      }
      // Really failed: keep the text as a local draft so nothing is lost,
      // and restore it into the inline group composer if it's still empty.
      if (snap.caption) {
        const d: Draft = { caption: snap.caption, location: snap.location, visibility: snap.visibility, savedAt: new Date().toISOString() }
        try { localStorage.setItem(DRAFT_KEY, JSON.stringify(d)); setDraft(d) } catch { /* ignore */ }
        if (groupId) setCaption((cur) => (cur === '' ? snap.caption : cur))
      }
      toast(
        lost
          ? snap.caption
            ? 'Upload failed — connection dropped. Your text was saved as a draft.'
            : 'Upload failed — connection dropped. Please try again.'
          : err instanceof Error ? err.message : 'Upload failed',
        'error',
      )
    } finally {
      if (uploadSeq.current === seq) setProgress(null)
    }
  }

  const audience = AUDIENCE.find((a) => a.value === visibility) ?? AUDIENCE[0]
  const AudienceIcon = audience.Icon
  const overLimit = caption.length > CAPTION_MAX
  const nearLimit = caption.length > CAPTION_MAX - 200
  const canPost = !busy && !overLimit && (!!caption.trim() || files.length > 0 || !!quotePost)

  return (
    <form onSubmit={(e) => submit(e, true)}>
      {/* Header: who is posting + audience */}
      <div className="flex items-center gap-3">
        <Avatar user={user} size={44} />
        <div className="min-w-0">
          <p className="truncate text-[15px] font-bold tracking-tight text-ink dark:text-zinc-50"><NameWithBadge user={user} /></p>
          {groupId ? (
            <p className="mt-1 inline-flex max-w-full items-center gap-1.5 truncate rounded-full bg-zinc-900/5 px-2.5 py-1 text-xs font-semibold text-ink-2 ring-1 ring-inset ring-zinc-900/[0.04] dark:bg-white/10 dark:text-zinc-200 dark:ring-white/[0.06]">
              <IconUsers size={13} /> Posting in {groupName || 'this group'} · {groupPrivacy === 'public' ? 'Public' : groupPrivacy === 'private' ? 'Private' : 'Hidden'}
            </p>
          ) : (
          <div className="relative">
            <button type="button" onClick={() => setShowAudience((s) => !s)}
              className="mt-1 inline-flex items-center gap-1.5 rounded-full bg-zinc-900/5 px-2.5 py-1 text-xs font-semibold text-ink-2 ring-1 ring-inset ring-zinc-900/[0.04] transition-all duration-150 hover:bg-zinc-900/10 hover:text-ink active:scale-[0.97] dark:bg-white/10 dark:text-zinc-200 dark:ring-white/[0.06] dark:hover:bg-white/15 dark:hover:text-white">
              <AudienceIcon size={13} /> {audience.label} ▾
            </button>
            {showAudience && (
              <div className="menu left-0 top-full z-30 mt-1.5 w-[min(18rem,calc(100vw-3rem))]" onClick={(e) => e.stopPropagation()}>
                {AUDIENCE.map(({ value, label, hint, Icon }) => (
                  <button key={value} type="button" onClick={() => { setVisibility(value); setShowAudience(false) }}
                    className={`menu-item ${visibility === value ? 'bg-brand-50/70 dark:bg-brand-500/10' : ''}`}>
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-600 ring-1 ring-inset ring-brand-100 dark:bg-brand-500/10 dark:text-brand-400 dark:ring-brand-500/20">
                      <Icon size={17} />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold tracking-tight">{label}</span>
                      <span className="block truncate text-[13px] muted">{hint}</span>
                    </span>
                    {visibility === value && <span className="ml-auto shrink-0 font-bold text-brand-600 dark:text-brand-400">✓</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
          )}
        </div>
        {showDraftTools && draft && (
          <button type="button" onClick={loadDraft} className="link ml-auto shrink-0 text-xs">
            Restore draft
          </button>
        )}
      </div>

      {/* Text */}
      <div className="relative mt-4">
        <textarea ref={taRef} value={caption} onChange={onCaptionChange}
          onKeyDown={mention.onKeyDown} onBlur={mention.onBlur} rows={4}
          placeholder={quotePost ? 'Add your comment…' : `What's on your mind, ${user?.display_name || user?.username || 'friend'}?`}
          maxLength={CAPTION_MAX + 50}
          className="min-h-[7rem] w-full resize-none bg-transparent px-0.5 py-1 text-lg leading-relaxed text-ink caret-brand-600 outline-none placeholder:text-zinc-400 dark:text-zinc-50 dark:placeholder:text-zinc-500" />
        {mention.dropdown}
      </div>

      {/* Quoted post preview */}
      {quotePost && (
        <div className="mt-3 rounded-2xl border border-line/90 bg-zinc-900/[0.015] p-3.5 dark:border-zinc-800 dark:bg-white/[0.02]">
          <div className="flex items-center gap-2.5">
            <Avatar user={quotePost.author} size={28} link />
            <span className="min-w-0 truncate text-sm"><strong className="tracking-tight text-ink dark:text-zinc-50"><NameWithBadge user={quotePost.author} /></strong> <span className="muted">@{quotePost.author?.username}</span></span>
          </div>
          {quotePost.caption && <p className="mt-2 text-sm leading-relaxed whitespace-pre-wrap break-words text-ink/90 dark:text-zinc-200">{quotePost.caption}</p>}
          {quotePost.media?.[0] && (
            quotePost.media[0].kind === 'video'
              ? <video src={mediaUrl(quotePost.media[0].url)} className="mt-2.5 max-h-40 w-full rounded-xl object-cover ring-1 ring-black/5 dark:ring-white/10" />
              : <img src={mediaUrl(quotePost.media[0].url)} alt="" className="mt-2.5 max-h-40 w-full rounded-xl object-cover ring-1 ring-black/5 dark:ring-white/10" />
          )}
        </div>
      )}

      {/* Media grid */}
      {previews.length > 0 && (
        <div className="mt-3">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {previews.map((src, i) => (
              <div key={i} className="group relative overflow-hidden rounded-2xl bg-surface-2 ring-1 ring-black/5 dark:bg-zinc-800 dark:ring-white/10">
                {files[i]?.type.startsWith('video') ? (
                  <video src={src} className="h-32 w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]" />
                ) : (
                  <img src={src} alt="" className="h-32 w-full select-none object-cover transition-transform duration-300 group-hover:scale-[1.03]" />
                )}
                <button type="button" onClick={() => removeFile(i)} aria-label="Remove media"
                  className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/55 text-sm font-bold leading-none text-white backdrop-blur-sm transition-all duration-150 hover:bg-rose-600 active:scale-90">×</button>
                <span className="absolute bottom-2 left-2 flex gap-1.5 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover:opacity-100">
                  <button type="button" disabled={i === 0} onClick={() => moveFile(i, -1)} aria-label="Move left"
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-black/55 text-xs leading-none text-white backdrop-blur-sm transition-all duration-150 hover:bg-black/75 active:scale-90 disabled:pointer-events-none disabled:opacity-40">←</button>
                  <button type="button" disabled={i === previews.length - 1} onClick={() => moveFile(i, 1)} aria-label="Move right"
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-black/55 text-xs leading-none text-white backdrop-blur-sm transition-all duration-150 hover:bg-black/75 active:scale-90 disabled:pointer-events-none disabled:opacity-40">→</button>
                </span>
              </div>
            ))}
          </div>
          <p className="mt-2 text-xs leading-relaxed muted">Hover a photo to reorder it — the order here is the order in your post. Photos are compressed in your browser before upload.</p>
        </div>
      )}

      {/* Add-ons row */}
      <div className="mt-4 flex flex-wrap items-center gap-1 rounded-2xl border border-line/90 bg-zinc-900/[0.015] px-2.5 py-2 shadow-[inset_0_1px_2px_rgb(16_24_40/0.03)] dark:border-zinc-800 dark:bg-white/[0.02]">
        <span className="px-1.5 text-sm font-semibold text-ink-2 dark:text-zinc-300">Add to your post</span>
        <div className="ml-auto flex items-center gap-0.5">
          <label className="press inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-2 text-sm font-semibold text-emerald-600 transition-colors hover:bg-emerald-500/10 dark:text-emerald-400" title="Add photo or video">
            <IconImage size={20} /> <IconFilm size={20} />
            <input type="file" multiple accept="image/*,video/*" className="hidden" onChange={(e) => addFiles(e.target.files)} />
          </label>
          <button type="button" onClick={() => setShowLocation((s) => !s)} aria-label="Add location"
            className={`press flex items-center gap-1 rounded-full px-3 py-2 text-sm font-semibold transition-colors hover:bg-rose-500/10 hover:text-rose-500 dark:hover:text-rose-400 ${showLocation || location ? 'text-rose-500 dark:text-rose-400' : 'text-ink-3 dark:text-zinc-400'}`}>
            <IconPin size={19} />
          </button>
        </div>
      </div>
      {compressing && <p className="mt-2.5 flex items-center gap-2 text-xs font-medium muted"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-500" />Compressing photos for a faster upload…</p>}
      {showLocation && (
        <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Add a location"
          className="input mt-3 rounded-full px-4" />
      )}

      {/* Upload progress */}
      {progress !== null && (
        <div className="mt-3.5">
          <div className="h-2 overflow-hidden rounded-full bg-surface-2 ring-1 ring-inset ring-zinc-900/[0.04] dark:bg-zinc-800 dark:ring-white/[0.06]">
            <div className="h-full rounded-full bg-gradient-to-r from-brand-500 to-accent-500 transition-all duration-300" style={{ width: `${progress}%` }} />
          </div>
          <p className="mt-1.5 text-xs font-medium tabular-nums muted">Uploading… {progress}%</p>
        </div>
      )}

      {/* Footer: counter + draft + post */}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <span className={`rounded-full px-2.5 py-1 text-xs font-semibold tabular-nums transition-colors ${overLimit ? 'bg-rose-50 text-rose-600 dark:bg-rose-500/10 dark:text-rose-400' : nearLimit ? 'bg-amber-50 text-amber-600 dark:bg-amber-500/10 dark:text-amber-400' : 'bg-surface-2/70 muted dark:bg-white/[0.06]'}`}>
          {caption.length.toLocaleString()} / {CAPTION_MAX.toLocaleString()}
        </span>
        <span className="flex flex-wrap items-center justify-end gap-2">
          {showDraftTools && !quotePost && (
            <>
              <button type="button" onClick={(e) => submit(e, false)} disabled={!canPost} className="btn-secondary disabled:opacity-40">Save as draft</button>
              <button type="button" onClick={saveDraft} disabled={busy} className="btn-secondary">Save draft locally</button>
            </>
          )}
          <button type="submit" disabled={!canPost} className="btn-primary px-7 py-2.5 text-[15px] disabled:opacity-40">
            {busy ? 'Posting…' : quotePost ? 'Repost' : 'Post'}
          </button>
        </span>
      </div>
      {files.length > 0 && (
        <p className="mt-2.5 text-right text-xs tabular-nums muted">
          {files.length} file{files.length === 1 ? '' : 's'} · {fmtBytes(files.reduce((n, f) => n + f.size, 0))} total
        </p>
      )}
    </form>
  )
}
