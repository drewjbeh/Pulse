import type { ClickLevels } from '../click/render'
import type { ClickSamples } from '../click/sounds'
import { CLICK_KINDS, clicksBetween, countInBetween, NO_CLICKS, type PackedClicks } from './clicks'
import { FADE_SEC, SongReader } from './reader'
import type { Stretcher } from './stretcher'
import { sourceAt, startInLoop, unrolledAt, type LoopFrames, type Timeline } from './timeline'

/**
 * Practice playback (SPEC §4.4, §6.5): the song at 50–125% speed with the click on the same frame
 * count, a loop and a count-in. It runs inside the AudioWorklet (playback/practice.worklet.ts)
 * and has no Web Audio in it, so the tests run it as it is.
 *
 * Every start or change (speed, loop, position) is a new run on its own timeline, prepared while
 * the old one goes on playing: Rubber Band is primed in paced steps during a short lead (all at
 * once took the Pixel up to 121 ms, longer than its audio buffer lasts), then the two runs are
 * crossfaded. At 100% the song plays unprocessed.
 */

/** Lead before a stretched run: long enough to pace the priming on the Pixel (spike S2). */
export const STRETCH_LEAD_SEC = 0.37
/** Lead before an unstretched run, and before the first click of a count-in. */
export const DIRECT_LEAD_SEC = 0.1
/** The lead is divided into this many slots, one priming step each; a start needs up to 6. */
const PRIMING_SLOTS = 20
/** How long the engine runs on after the song's end, for the last click to ring out. */
const TAIL_SEC = 0.3
/** What is heard lags behind the engine by up to about this (a phone's output latency). */
const LATE_SEC = 0.3
/** Clicks that can ring at the same time. */
const MAX_VOICES = 8

export interface RunSettings {
  speed: number
  loop: LoopFrames | null
}

export interface PlayRequest extends RunSettings {
  id: number
  /** Source frame, an integer. */
  from: number
  /** Clicks leading into the start; source frames, which may lie before `from` or below zero. */
  countIn?: PackedClicks
}

/** A new speed or loop, and without `from` the position stays. */
export interface ChangeRequest extends RunSettings {
  id: number
  from?: number
}

/** Rubber Band's priming for one run. */
export interface PrimingStats {
  steps: number
  /** Audio-thread time of the longest step, ms (`Date.now()`: 1 ms steps). */
  maxStepMs: number
  /** It wasn't finished by the start, and the rest ran at once. */
  late: boolean
}

export type EngineEvent =
  /**
   * At frame `at`, the run asked for by `id` was planned: it sounds from `timeline.start` on, in
   * place of any other that had not begun by `at`.
   */
  | { type: 'run'; id: number; at: number; timeline: Timeline }
  | ({ type: 'primed' } & PrimingStats)
  | { type: 'ended'; id: number }
  /** Rubber Band gave too little output (once per run); should never happen. */
  | { type: 'starved' }

interface Run {
  request: PlayRequest | ChangeRequest
  timeline: Timeline
  countIn: PackedClicks
  reader: SongReader
  /** Null at 100% speed. */
  stretcher: Stretcher | null
  primeEvery: number
  quanta: number
  priming: PrimingStats
  starved: boolean
}

interface Voice {
  sound: Float32Array
  position: number
  gain: number
}

const gain = (db: number) => 10 ** (db / 20)

export class PracticeEngine {
  private song: readonly Int16Array[] = []
  private clicks = NO_CLICKS
  private samples: ClickSamples | null = null
  private gains = [1, 1, 1]
  /** What sounds now, what takes over at its timeline's start, and what is fading out. */
  private current: Run | null = null
  private next: Run | null = null
  private fading: { run: Run; at: number } | null = null
  /** Waits until a stretcher is free, a few milliseconds at most. */
  private pending: PlayRequest | ChangeRequest | null = null
  /** The clicks fade out from this frame on after a stop. */
  private clicksEnd: number | null = null
  private voices: Voice[] = []
  /** Clicks that start in the block being rendered, with their frames. */
  private due: { voice: Voice; at: number }[] = []
  private readonly mix: Float32Array[]
  private readonly fadeFrames: number
  private readonly rate: number
  private readonly stretchers: readonly [Stretcher, Stretcher]
  private readonly report: (event: EngineEvent) => void

  constructor(
    rate: number,
    channels: number,
    stretchers: readonly [Stretcher, Stretcher],
    report: (event: EngineEvent) => void,
  ) {
    this.rate = rate
    this.stretchers = stretchers
    this.report = report
    this.fadeFrames = Math.round(FADE_SEC * rate)
    this.mix = Array.from({ length: channels }, () => new Float32Array(1024))
  }

  setSong(channels: readonly Int16Array[]) {
    this.song = channels
  }

  setClicks(clicks: PackedClicks) {
    this.clicks = clicks
  }

  setSound(samples: ClickSamples, levels: ClickLevels) {
    this.samples = samples
    this.gains = CLICK_KINDS.map((kind) => gain(levels[kind]))
  }

  /** Starts from silence, or takes over from what plays. */
  play(request: PlayRequest) {
    this.pending = request
  }

  /** Changes what plays (or is about to), without a gap. */
  change(request: ChangeRequest) {
    // One that doesn't sound yet still counts: its start position and count-in are kept.
    const before = this.pending ?? this.next?.request
    if (before && request.from === undefined) this.pending = { ...before, ...request }
    // A new position also starts from silence: the song may just have ended.
    else if (before || this.current || request.from !== undefined) this.pending = request
  }

  stop(frame: number) {
    this.pending = null
    this.next = null
    if (this.current) this.fading = { run: this.current, at: frame }
    this.current = null
    this.clicksEnd = frame
  }

  /** Drops everything at once, after an error. */
  reset() {
    this.pending = this.next = this.current = this.fading = this.clicksEnd = null
    this.voices = []
    this.due = []
  }

  /** Whether anything sounds or is about to. */
  get active() {
    return Boolean(this.current || this.next || this.pending || this.fading || this.voices.length)
  }

  /**
   * Renders output frames [frame, frame + click.length): adds the music to `music` (one array per
   * channel) and the clicks to `click`, all of them silent on entry.
   */
  render(music: readonly Float32Array[], click: Float32Array, frame: number) {
    const count = click.length
    if (this.mix[0]!.length < count)
      this.mix.forEach((_, c) => (this.mix[c] = new Float32Array(count)))
    if (this.pending) this.plan(frame)
    if (this.next) this.prepare(this.next, frame, count)

    const switchAt = this.next ? this.next.timeline.start : Infinity
    if (switchAt < frame + count) {
      if (this.current) this.fading = { run: this.current, at: switchAt }
      const previous = this.current
      this.current = this.next
      this.next = null
      this.clicksOf(previous, frame, switchAt)
      this.clicksOf(this.current, previous ? switchAt : frame, frame + count)
    } else {
      this.clicksOf(this.current, frame, frame + count)
      if (!this.current) this.clicksOf(this.next, frame, frame + count)
    }

    if (this.current) this.music(this.current, music, frame, count, null)
    if (this.fading) {
      const { run, at } = this.fading
      this.music(run, music, frame, count, at)
      if (frame + count >= at + this.fadeFrames) this.fading = null
    }
    this.mixClicks(click, frame)
    this.finish(frame + count)
  }

  private clicksOf(run: Run | null, begin: number, end: number) {
    if (!run) return
    const emit = (frame: number, kind: number) => {
      const { samples } = this
      if (!samples) return
      const sound = CLICK_KINDS[kind] === 'downbeat' ? samples.accent : samples.normal
      this.due.push({ voice: { sound, position: 0, gain: this.gains[kind]! }, at: frame })
    }
    countInBetween(run.timeline, run.countIn, begin, end, emit)
    clicksBetween(run.timeline, this.clicks, begin, end, emit)
  }

  private mixClicks(click: Float32Array, frame: number) {
    const mix = (voice: Voice, offset: number) => {
      const { sound, gain: level } = voice
      const count = Math.min(click.length - offset, sound.length - voice.position)
      for (let i = 0; i < count; i++) click[offset + i]! += level * sound[voice.position + i]!
      voice.position += count
    }
    for (const voice of this.voices) mix(voice, 0)
    // A stop silences what rings; a count-in that starts later is not affected.
    if (this.clicksEnd !== null) {
      for (let i = 0; i < click.length; i++)
        click[i]! *= Math.max(0, 1 - (frame + i - this.clicksEnd) / this.fadeFrames)
      if (frame + click.length >= this.clicksEnd + this.fadeFrames) {
        this.clicksEnd = null
        this.voices = []
      }
    }
    for (const { voice, at } of this.due) {
      mix(voice, at - frame)
      this.voices.push(voice)
    }
    this.due = []
    this.voices = this.voices.filter((voice) => voice.position < voice.sound.length)
    if (this.voices.length > MAX_VOICES) this.voices = this.voices.slice(-MAX_VOICES)
  }

  /** Turns the pending request into the next run, once a stretcher is free for it. */
  private plan(frame: number) {
    const request = this.pending!
    const stretched = request.speed !== 1
    const busy = [this.current?.stretcher, this.fading?.run.stretcher]
    const free = this.stretchers.find((stretcher) => !busy.includes(stretcher))
    if (stretched && !free) return
    this.pending = null

    let countIn = ('countIn' in request && request.countIn) || NO_CLICKS
    let lead = stretched ? STRETCH_LEAD_SEC : DIRECT_LEAD_SEC
    let { from } = request
    if (from !== undefined && countIn.frames.length)
      lead = Math.max(
        lead,
        DIRECT_LEAD_SEC + (from - countIn.frames[0]!) / request.speed / this.rate,
      )
    const start = frame + Math.ceil(lead * this.rate)
    if (from === undefined) {
      if (!this.current) return
      const { timeline } = this.current
      const { loop } = request
      from = sourceAt(timeline, start)
      const now = sourceAt(timeline, frame)
      const heard = LATE_SEC * this.rate * timeline.speed
      if (loop && from >= loop.end && now >= loop.start && now < loop.end + heard)
        // The loop was turned on just before its end: keep the pulse, as if it had been on.
        from = loop.start + ((from - loop.end) % (loop.end - loop.start))
      else if (from === unrolledAt(timeline, start) && startInLoop(from, loop) === from)
        // A count-in over the intro goes on, unless the music moves elsewhere or did (looping).
        countIn = this.current.countIn
    }
    from = startInLoop(from, request.loop)

    const timeline = { start, from, speed: request.speed, loop: request.loop }
    const reader = new SongReader(this.song, this.rate)
    reader.start(from, request.loop)
    const stretcher = stretched ? free! : null
    stretcher?.reset(request.speed)
    this.next = {
      request,
      timeline,
      countIn,
      reader,
      stretcher,
      primeEvery: 0, // from the first block on, when its length is known
      quanta: 0,
      priming: { steps: 0, maxStepMs: 0, late: false },
      starved: false,
    }
    this.report({ type: 'run', id: request.id, at: frame, timeline })
  }

  private get length() {
    return this.song[0]?.length ?? 0
  }

  /** Paces the priming over the lead; what is left at the start runs at once. */
  private prepare(run: Run, frame: number, count: number) {
    const { stretcher, priming } = run
    if (!stretcher || stretcher.primed) return
    const left = run.timeline.start - frame
    run.primeEvery ||= Math.max(1, Math.floor(left / count / PRIMING_SLOTS))
    const late = left < count
    if (!late && run.quanta++ % run.primeEvery !== 0) return
    priming.late ||= late
    do {
      const began = Date.now()
      stretcher.primeStep((into, frames) => run.reader.read(into, 0, frames))
      priming.steps++
      priming.maxStepMs = Math.max(priming.maxStepMs, Date.now() - began)
      if (priming.steps > 1024) throw new Error('Rubber Band produced no output')
    } while (late && !stretcher.primed)
    if (stretcher.primed) this.report({ type: 'primed', ...priming })
  }

  /** Adds a run's music, fading in at its start and, with `fadeAt`, out from there. */
  private music(
    run: Run,
    out: readonly Float32Array[],
    frame: number,
    count: number,
    fadeAt: number | null,
  ) {
    const { start } = run.timeline
    const offset = Math.max(0, start - frame)
    const wanted = count - offset
    if (wanted <= 0) return
    const { mix, fadeFrames } = this
    const { reader, stretcher } = run
    if (!stretcher) reader.read(mix, 0, wanted)
    else if (!stretcher.read(mix, 0, wanted, (into, frames) => reader.read(into, 0, frames))) {
      if (!run.starved) this.report({ type: 'starved' })
      run.starved = true
      return
    }
    const steady = fadeAt === null && frame + offset - start >= fadeFrames
    for (let c = 0; c < out.length; c++) {
      const from = mix[c]!
      const to = out[c]!
      if (steady) {
        for (let i = 0; i < wanted; i++) to[offset + i]! += from[i]!
        continue
      }
      for (let i = 0; i < wanted; i++) {
        const at = frame + offset + i
        const fadeIn = Math.min(1, (at - start) / fadeFrames)
        const fadeOut =
          fadeAt === null ? 1 : 1 - Math.min(1, Math.max(0, (at - fadeAt) / fadeFrames))
        to[offset + i]! += from[i]! * fadeIn * fadeOut
      }
    }
  }

  private finish(frame: number) {
    const run = this.current
    if (!run || run.timeline.loop || this.next || this.pending) return
    if (unrolledAt(run.timeline, frame - TAIL_SEC * this.rate) < this.length) return
    this.current = null
    this.report({ type: 'ended', id: run.request.id })
  }
}
