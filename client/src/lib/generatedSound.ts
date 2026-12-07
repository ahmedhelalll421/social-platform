/**
 * Generated royalty-free loops, synthesized live with WebAudio.
 * There is no external/commercial catalog and no audio file to license:
 * each `generated://<loop>` sound is a deterministic pattern rendered by
 * the browser. The server stores the license/attribution metadata.
 */
interface LoopDef {
  bpm: number
  root: number
  scale: number[]
  chords: number[][]
  kick: number[]
  hat: number[]
  snare: number[]
  wave: OscillatorType
}

const LOOPS: Record<string, LoopDef> = {
  'neon-pop': { bpm: 118, root: 220, scale: [0, 2, 4, 7, 9, 12], chords: [[0, 4, 7], [-3, 0, 4], [5, 9, 12], [7, 11, 14]], kick: [0, 4, 8, 12], hat: [2, 6, 10, 14], snare: [4, 12], wave: 'triangle' },
  'workout-drive': { bpm: 132, root: 196, scale: [0, 3, 5, 7, 10, 12], chords: [[0, 3, 7], [0, 3, 7], [5, 8, 12], [3, 7, 10]], kick: [0, 4, 8, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14], snare: [4, 12], wave: 'sawtooth' },
  'chill-keys': { bpm: 82, root: 261.63, scale: [0, 2, 4, 7, 9, 12], chords: [[0, 4, 7, 11], [-3, 0, 4, 7], [5, 9, 12, 16], [7, 11, 14, 17]], kick: [0, 8], hat: [4, 12], snare: [], wave: 'sine' },
  'comedy-bounce': { bpm: 124, root: 293.66, scale: [0, 2, 4, 7, 9, 12, 14], chords: [[0, 4, 7], [7, 11, 14], [5, 9, 12], [0, 4, 7]], kick: [0, 6, 8, 14], hat: [2, 10], snare: [4, 12], wave: 'square' },
  'cinematic-pulse': { bpm: 92, root: 146.83, scale: [0, 2, 3, 7, 8, 12], chords: [[0, 3, 7], [-2, 2, 5], [3, 7, 10], [5, 8, 12]], kick: [0, 8], hat: [], snare: [12], wave: 'triangle' },
  'oriental-groove': { bpm: 104, root: 220, scale: [0, 1, 4, 5, 7, 8, 11, 12], chords: [[0, 4, 7], [1, 5, 8], [0, 4, 7], [5, 8, 12]], kick: [0, 3, 8, 11], hat: [2, 6, 10, 14], snare: [4, 12], wave: 'triangle' },
  'focus-flow': { bpm: 76, root: 246.94, scale: [0, 2, 4, 7, 9, 12], chords: [[0, 4, 7], [5, 9, 12], [-3, 0, 4], [7, 11, 14]], kick: [0], hat: [8], snare: [], wave: 'sine' },
  'happy-synth': { bpm: 112, root: 329.63, scale: [0, 2, 4, 7, 9, 12], chords: [[0, 4, 7], [5, 9, 12], [7, 11, 14], [0, 4, 7]], kick: [0, 8], hat: [4, 12], snare: [4, 12], wave: 'triangle' },
}

export function isGeneratedSound(url?: string | null): boolean {
  return !!url && url.startsWith('generated://')
}

export class GeneratedSoundPlayer {
  private ctx: AudioContext | null = null
  private master: GainNode | null = null
  private timer: number | null = null
  private step = 0
  private nextTime = 0
  private def: LoopDef
  private volume = 1

  constructor(audioUrl: string) {
    const key = audioUrl.replace('generated://', '')
    this.def = LOOPS[key] || LOOPS['neon-pop']
  }

  setVolume(volume: number) {
    this.volume = Math.max(0, Math.min(1, volume))
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(this.volume * 0.5, this.ctx.currentTime, 0.03)
    }
  }

  start(volume = this.volume) {
    this.setVolume(volume)
    if (this.timer != null) return
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    if (!Ctx) return
    this.ctx = this.ctx || new Ctx()
    if (this.ctx.state === 'suspended') void this.ctx.resume()
    this.master = this.master || this.ctx.createGain()
    this.master.gain.value = this.volume * 0.5
    this.master.connect(this.ctx.destination)
    this.step = 0
    this.nextTime = this.ctx.currentTime + 0.06
    const tick = () => this.schedule()
    tick()
    this.timer = window.setInterval(tick, 90)
  }

  stop() {
    if (this.timer != null) window.clearInterval(this.timer)
    this.timer = null
  }

  private schedule() {
    if (!this.ctx || !this.master) return
    const stepDur = 60 / this.def.bpm / 4
    while (this.nextTime < this.ctx.currentTime + 0.28) {
      this.playStep(this.step, this.nextTime, stepDur)
      this.nextTime += stepDur
      this.step = (this.step + 1) % 64
    }
  }

  private tone(freq: number, at: number, dur: number, type: OscillatorType, gainValue: number, slideTo?: number) {
    if (!this.ctx || !this.master) return
    const osc = this.ctx.createOscillator()
    const gain = this.ctx.createGain()
    osc.type = type
    osc.frequency.setValueAtTime(freq, at)
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), at + dur)
    gain.gain.setValueAtTime(gainValue, at)
    gain.gain.exponentialRampToValueAtTime(0.0001, at + dur)
    osc.connect(gain).connect(this.master)
    osc.start(at)
    osc.stop(at + dur + 0.02)
  }

  private noise(at: number, dur: number, gainValue: number, highpass: number) {
    if (!this.ctx || !this.master) return
    const length = Math.max(1, Math.floor(this.ctx.sampleRate * dur))
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate)
    const data = buffer.getChannelData(0)
    for (let i = 0; i < length; i += 1) data[i] = Math.random() * 2 - 1
    const source = this.ctx.createBufferSource()
    source.buffer = buffer
    const filter = this.ctx.createBiquadFilter()
    filter.type = 'highpass'
    filter.frequency.value = highpass
    const gain = this.ctx.createGain()
    gain.gain.setValueAtTime(gainValue, at)
    gain.gain.exponentialRampToValueAtTime(0.0001, at + dur)
    source.connect(filter).connect(gain).connect(this.master)
    source.start(at)
  }

  private freq(semitones: number, octave = 0) {
    return this.def.root * Math.pow(2, (semitones + octave * 12) / 12)
  }

  private playStep(step: number, at: number, stepDur: number) {
    const barStep = step % 16
    const bar = Math.floor(step / 16) % 4
    if (this.def.kick.includes(barStep)) this.tone(130, at, 0.16, 'sine', 0.55, 42)
    if (this.def.hat.includes(barStep)) this.noise(at, 0.045, 0.08, 6500)
    if (this.def.snare.includes(barStep)) this.noise(at, 0.11, 0.16, 1600)
    if (barStep === 0) {
      for (const note of this.def.chords[bar]) {
        this.tone(this.freq(note), at, stepDur * 15, 'sine', 0.055)
      }
      this.tone(this.freq(this.def.chords[bar][0], -1), at, stepDur * 7, 'triangle', 0.16)
    }
    if (barStep % 2 === 0) {
      const melody = [0, 2, 4, 3, 5, 4, 2, 1]
      const degree = melody[(step / 2 + bar) % melody.length]
      const note = this.def.scale[degree % this.def.scale.length]
      this.tone(this.freq(note, 1), at, stepDur * 1.8, this.def.wave, this.def.wave === 'sawtooth' ? 0.035 : 0.075)
    }
  }
}

let preview: GeneratedSoundPlayer | null = null
let previewUrl = ''

export function toggleGeneratedPreview(audioUrl: string): boolean {
  if (preview && previewUrl === audioUrl) {
    preview.stop()
    preview = null
    previewUrl = ''
    return false
  }
  preview?.stop()
  preview = new GeneratedSoundPlayer(audioUrl)
  previewUrl = audioUrl
  preview.start(0.85)
  return true
}

export function stopGeneratedPreview() {
  preview?.stop()
  preview = null
  previewUrl = ''
}
