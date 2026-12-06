// Ringtone / ringback tones generated with WebAudio — no audio assets.
// Browsers block audio before a user gesture: we create/resume the
// AudioContext on the first pointer/key interaction anywhere in the app
// (primeRingtone), so by the time a call arrives the context is usually
// allowed to play. If it is still suspended, vibration still fires on
// mobile and the tone starts as soon as the user touches the screen.

let ctx: AudioContext | null = null
let timer: number | null = null
let vibrateTimer: number | null = null
let primed = false

function ensureCtx(): AudioContext | null {
  try {
    if (!ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!AC) return null
      ctx = new AC()
    }
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
    return ctx
  } catch {
    return null
  }
}

/** Call once at app start: unlock audio on first user gesture. */
export function primeRingtone() {
  if (primed || typeof window === 'undefined') return
  primed = true
  const unlock = () => { ensureCtx() }
  window.addEventListener('pointerdown', unlock, { passive: true })
  window.addEventListener('keydown', unlock)
  window.addEventListener('touchstart', unlock, { passive: true })
}

function beep(freq: number, startAt: number, dur: number, gainValue = 0.12) {
  if (!ctx) return
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  osc.type = 'sine'
  osc.frequency.value = freq
  gain.gain.setValueAtTime(0.0001, startAt)
  gain.gain.exponentialRampToValueAtTime(gainValue, startAt + 0.03)
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + dur)
  osc.connect(gain).connect(ctx.destination)
  osc.start(startAt)
  osc.stop(startAt + dur + 0.05)
}

function ringPattern(kind: 'incoming' | 'ringback') {
  const c = ensureCtx()
  if (!c) return
  const t = c.currentTime + 0.02
  if (kind === 'incoming') {
    // Bright two-tone trill, repeated by the interval below.
    beep(880, t, 0.35)
    beep(1174.66, t + 0.18, 0.35)
    beep(880, t + 0.55, 0.35)
    beep(1174.66, t + 0.73, 0.4)
  } else {
    // Classic ringback: single 440Hz tone burst.
    beep(440, t, 1.0, 0.07)
    beep(480, t, 1.0, 0.05)
  }
}

export function startRingtone(kind: 'incoming' | 'ringback') {
  stopRingtone()
  ringPattern(kind)
  timer = window.setInterval(() => ringPattern(kind), kind === 'incoming' ? 2000 : 3000)
  if (kind === 'incoming' && 'vibrate' in navigator) {
    const buzz = () => { try { navigator.vibrate([400, 200, 400]) } catch { /* ignore */ } }
    buzz()
    vibrateTimer = window.setInterval(buzz, 2000)
  }
}

export function stopRingtone() {
  if (timer) { window.clearInterval(timer); timer = null }
  if (vibrateTimer) { window.clearInterval(vibrateTimer); vibrateTimer = null }
  try { navigator.vibrate?.(0) } catch { /* ignore */ }
}
