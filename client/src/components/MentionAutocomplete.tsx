import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import type { User } from '../lib/types'
import { useAuth } from '../context/AuthContext'
import { Avatar, NameWithBadge } from './ui'

/**
 * Facebook-style @mention autocomplete, shared by every composer
 * (post/group via ComposerForm, comments/replies, chat, story reply,
 * story caption).
 *
 * Typing "@" — even with no letters yet — opens a suggestion list:
 * people relevant to the context first (thread participants, the person
 * being replied to, conversation members, story author…), then people
 * you follow; as you keep typing it filters live against the real user
 * search API. Tapping a suggestion (or ↑/↓ + Enter/Tab) inserts the
 * exact "@username " shape the backend parses into mentions, so the
 * mention notification fires. Escape or blur closes the list.
 *
 * Usage: wrap the input/textarea in a `relative` container, spread
 * onChange/onKeyDown/onBlur from the hook, and render `dropdown`
 * inside that container.
 */

type Field = HTMLInputElement | HTMLTextAreaElement

const MENTION_AT_CARET = /(^|\s)@([a-zA-Z0-9_]{0,30})$/

function matches(u: User, q: string): boolean {
  if (!q) return true
  const needle = q.toLowerCase()
  return (
    u.username.toLowerCase().includes(needle) ||
    (u.display_name ?? '').toLowerCase().includes(needle)
  )
}

/** Bold the matched part of the username while filtering. */
function highlight(text: string, q: string): React.ReactNode {
  if (!q) return text
  const i = text.toLowerCase().indexOf(q.toLowerCase())
  if (i < 0) return text
  return (
    <>
      {text.slice(0, i)}
      <strong className="font-extrabold text-brand-600 dark:text-brand-400">{text.slice(i, i + q.length)}</strong>
      {text.slice(i + q.length)}
    </>
  )
}

export function useMentionAutocomplete({
  value,
  setValue,
  inputRef,
  contextUsers = [],
  onInsert,
  dropdownClassName,
}: {
  value: string
  setValue: (v: string) => void
  inputRef: React.RefObject<Field | null>
  /** People relevant here (thread authors, reply target, chat members…). Shown first. */
  contextUsers?: (User | null | undefined)[]
  /** Called after a mention is inserted (e.g. textarea autogrow). */
  onInsert?: () => void
  /** Extra dropdown classes (e.g. widen/shift inside a bottom sheet so the
   * list is not clipped by the sheet edge). */
  dropdownClassName?: string
}) {
  const { user: me } = useAuth()
  const [query, setQuery] = useState<string | null>(null)
  const [results, setResults] = useState<User[]>([])
  const [index, setIndex] = useState(0)
  const [searched, setSearched] = useState(false)
  const [above, setAbove] = useState(false)
  const timer = useRef<number | null>(null)
  const blurTimer = useRef<number | null>(null)
  const seq = useRef(0)
  const valueRef = useRef(value)
  valueRef.current = value
  const contextRef = useRef(contextUsers)
  contextRef.current = contextUsers
  const listRef = useRef<HTMLDivElement | null>(null)

  const close = useCallback(() => {
    setQuery(null)
    setResults([])
    setSearched(false)
    if (timer.current) window.clearTimeout(timer.current)
  }, [])

  // Keep the highlighted row visible while arrow-keying.
  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-mention-index="${index}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [index])

  const fetchSuggestions = useCallback(
    (q: string) => {
      const mySeq = ++seq.current
      const context = contextRef.current.filter(
        (u): u is User => !!u && !!u.username && u.id !== me?.id && matches(u, q),
      )
      // Live filtering without flicker: keep the previous list on screen,
      // narrowed locally to the new query, merged with context people —
      // never blank/hide the dropdown while the network search runs.
      setResults((prev) => {
        const kept = prev.filter((u) => matches(u, q))
        return [...new Map([...context, ...kept].map((u) => [u.id, u])).values()].slice(0, 8)
      })
      setIndex(0)
      setSearched(false)
      if (timer.current) window.clearTimeout(timer.current)
      timer.current = window.setTimeout(async () => {
        try {
          // Bare "@": people you follow. With letters: real user search.
          const page = q
            ? await api.searchUsers(q)
            : me
              ? await api.following(me.id)
              : null
          if (seq.current !== mySeq) return // a newer keystroke won
          const fetched = (page?.items ?? []).filter(
            (u) => u.id !== me?.id && matches(u, q),
          )
          const merged = [...context, ...fetched]
          setResults([...new Map(merged.map((u) => [u.id, u])).values()].slice(0, 8))
          setIndex(0)
        } catch {
          /* keep the context suggestions already on screen */
        } finally {
          if (seq.current === mySeq) setSearched(true)
        }
      }, q ? 150 : 0)
    },
    [me],
  )

  const detect = useCallback(
    (el: Field) => {
      const caret = el.selectionStart ?? el.value.length
      const before = el.value.slice(0, caret)
      const m = MENTION_AT_CARET.exec(before)
      if (!m) {
        close()
        return
      }
      // Open above the field when there isn't room below (mobile keyboard).
      const rect = el.getBoundingClientRect()
      const viewportH = window.visualViewport?.height ?? window.innerHeight
      const spaceBelow = viewportH - rect.bottom
      setAbove(spaceBelow < 250 && rect.top > spaceBelow)
      setQuery(m[2])
      fetchSuggestions(m[2])
    },
    [close, fetchSuggestions],
  )

  const onChange = useCallback(
    (e: React.ChangeEvent<Field>) => {
      setValue(e.target.value)
      detect(e.target)
    },
    [setValue, detect],
  )

  const insert = useCallback(
    (u: User) => {
      const el = inputRef.current
      const current = valueRef.current
      const caret = el?.selectionStart ?? current.length
      const before = current.slice(0, caret)
      const after = current.slice(el?.selectionEnd ?? caret)
      const replaced = before.replace(/@[a-zA-Z0-9_]{0,30}$/, `@${u.username} `)
      setValue(replaced + after)
      close()
      requestAnimationFrame(() => {
        el?.focus()
        el?.setSelectionRange(replaced.length, replaced.length)
        onInsert?.()
      })
    },
    [inputRef, setValue, close, onInsert],
  )

  /** Returns true when the key was consumed (caller should not submit etc.). */
  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<Field>): boolean => {
      if (query === null) return false
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
        return true
      }
      if (results.length === 0) return false
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setIndex((i) =>
          e.key === 'ArrowDown'
            ? (i + 1) % results.length
            : (i - 1 + results.length) % results.length,
        )
        return true
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        insert(results[Math.min(index, results.length - 1)])
        return true
      }
      return false
    },
    [query, results, index, close, insert],
  )

  const onBlur = useCallback(() => {
    // Delay so a tap on a suggestion registers first (pointerdown also
    // preventDefaults, this is just belt-and-braces).
    if (blurTimer.current) window.clearTimeout(blurTimer.current)
    blurTimer.current = window.setTimeout(close, 150)
  }, [close])

  const dropdown =
    query !== null ? (
      <div
        ref={listRef}
        role="listbox"
        aria-label="Mention suggestions"
        className={`absolute left-0 z-50 max-h-72 w-full min-w-[min(320px,calc(100vw-1.5rem))] animate-pop-in overflow-y-auto overscroll-contain rounded-2xl border border-line/80 bg-surface p-1.5 shadow-pop dark:border-zinc-700/80 dark:bg-zinc-900 ${
          above ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
        } ${dropdownClassName ?? ''}`}
      >
        {results.length === 0 ? (
          <p className="px-3 py-3 text-sm muted">
            {searched && query.length > 0
              ? <>No people found for “@{query}” · لا توجد نتائج</>
              : 'Searching… · جارٍ البحث…'}
          </p>
        ) : (
          results.map((u, i) => (
            <button
              key={u.id}
              type="button"
              role="option"
              aria-selected={i === index}
              data-mention-index={i}
              // pointerdown (not click) + preventDefault: insert before the
              // field blurs, and never steal focus / dismiss the keyboard.
              onPointerDown={(e) => {
                e.preventDefault()
                insert(u)
              }}
              onMouseEnter={() => setIndex(i)}
              className={`flex min-h-[56px] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors duration-100 hover:bg-zinc-900/[0.04] dark:hover:bg-white/[0.06] ${
                i === index ? 'bg-brand-50 dark:bg-brand-500/10' : ''
              }`}
            >
              <Avatar user={u} size={40} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-semibold tracking-tight text-ink dark:text-zinc-50">
                  <NameWithBadge user={u} />
                </span>
                <span className="mt-0.5 block truncate text-[13px] muted">
                  @{highlight(u.username, query)}
                </span>
              </span>
            </button>
          ))
        )}
      </div>
    ) : null

  return { onChange, onKeyDown, onBlur, dropdown, close, isOpen: query !== null }
}
