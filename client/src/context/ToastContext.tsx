import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'
import { IconCheck, IconX } from '../components/icons'

export type ToastKind = 'success' | 'error' | 'info'
interface Toast { id: number; message: string; kind: ToastKind }
interface ToastCtx { toast: (message: string, kind?: ToastKind) => void }

const Ctx = createContext<ToastCtx>({ toast: () => {} })
export const useToast = () => useContext(Ctx)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const toast = useCallback((message: string, kind: ToastKind = 'info') => {
    // Dedupe identical toasts fired twice for the same event.
    let duplicate = false
    setToasts((t) => { duplicate = t.some((x) => x.message === message && x.kind === kind); return t })
    if (duplicate) return
    const id = Date.now() + Math.random()
    setToasts((t) => [...t, { id, message, kind }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4000)
  }, [])
  return (
    <Ctx.Provider value={{ toast }}>
      {children}
      <div className="pointer-events-none fixed bottom-24 right-4 z-[100] flex w-[calc(100vw-2rem)] max-w-sm flex-col gap-2 lg:bottom-6">
        {toasts.map((t) => (
          <div key={t.id} className="pointer-events-auto flex items-start gap-3 rounded-2xl bg-zinc-900/95 px-4 py-3 text-sm font-medium text-white shadow-pop ring-1 ring-white/10 backdrop-blur-md animate-toast-in dark:bg-white/95 dark:text-zinc-900 dark:ring-black/5">
            <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full shadow-sm ${
              t.kind === 'success' ? 'bg-gradient-to-b from-emerald-400 to-emerald-500 text-white' : t.kind === 'error' ? 'bg-gradient-to-b from-rose-400 to-rose-500 text-white' : 'bg-gradient-to-b from-brand-400 to-brand-600 text-white'}`}>
              {t.kind === 'error' ? <IconX size={12} /> : <IconCheck size={12} />}
            </span>
            <span className="leading-snug">{t.message}</span>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  )
}
