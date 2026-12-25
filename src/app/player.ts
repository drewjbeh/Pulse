import rubberbandWasmUrl from 'rubberband-wasm/dist/rubberband.wasm?url'
import type { ClickSound } from '../core/beatmap/types'
import type { ClickEvent } from '../core/click/events'
import type { ClickLevels } from '../core/click/render'
import { clickSamples } from '../core/click/sounds'
import type { DecodedSong } from '../core/decode/sink'
import { packClicks } from '../core/practice/clicks'
import { countedAt } from '../core/practice/now'
import { loopFrames, type LoopRegion, type StartPlan } from '../core/practice/loop'
import {
  sourceAt,
  startInLoop,
  unrolledAt,
  withRun,
  type Timeline,
} from '../core/practice/timeline'
import practiceUrl from '../playback/practice.worklet.ts?worker&url'
import { PRACTICE_PROCESSOR, type PracticeMessage, type PracticeReply } from '../playback/protocol'
import { heardTime } from './clock'

/**
 * The page's side of practice playback (SPEC §6.5): the song and the click play in one
 * AudioWorklet (playback/practice.worklet.ts), which reports when each run of the song sounds;
 * the playhead is read from that and the audio clock.
 */

const gain = (db: number) => 10 ** (db / 20)
/** Volume changes glide over about this long, so they don't crackle. */
const GLIDE_SEC = 0.015

export interface ClickSetup {
  events: readonly ClickEvent[]
  sound: ClickSound
  levels: ClickLevels
}

export interface Practice {
  speed: number
  /** Snapped, seconds. */
  loop: LoopRegion | null
}

let rubberband: Promise<WebAssembly.Module> | null = null

function compileRubberBand(): Promise<WebAssembly.Module> {
  // Not compileStreaming: that needs an application/wasm type, which the APK's local server may
  // not send.
  rubberband ??= fetch(rubberbandWasmUrl)
    .then((response) => response.arrayBuffer())
    .then((bytes) => WebAssembly.compile(bytes))
  rubberband.catch(() => (rubberband = null)) // the next song tries again
  return rubberband
}

export class Player {
  private readonly context: AudioContext
  private readonly song: DecodedSong
  private readonly musicGain: GainNode
  private readonly clickGain: GainNode
  /** Loads the worklet; a failure shows when Play is pressed. */
  private readonly setup: Promise<AudioWorkletNode>
  private node: AudioWorkletNode | null = null
  /** Whether the worklet has its copy of the song: from the first play until `releaseAudio`. */
  private loaded = false
  private click: ClickSetup | null = null
  private practice: Practice = { speed: 1, loop: null }
  /** What sounds and what is planned since the last play or seek, in order. */
  private runs: Timeline[] = []
  private startPosition = 0
  private started = false
  /** The start is from pressing Play, maybe with a count-in, rather than from a seek. */
  private fromPlay = false
  /** The count-in of the last play: the song's frames at which it clicks, in order. */
  private countIn: Float64Array | null = null
  private lastCounted = 0
  /** Counts requests to the worklet; reports about ones before `since` are out of date. */
  private request = 0
  private since = 0
  /** Counts plays and stops, so a play that waited for the context can tell it is out of date. */
  private turn = 0
  private closed = false
  onEnded: (() => void) | null = null
  /** Playback stopped by itself because of an error. */
  onFailed: ((message: string) => void) | null = null

  constructor(song: DecodedSong) {
    this.song = song
    // 'playback': with smaller buffers the audio drops out on the Pixel (spike S2).
    this.context = new AudioContext({ latencyHint: 'playback', sampleRate: song.sourceRate })
    this.musicGain = this.context.createGain()
    this.clickGain = this.context.createGain()
    this.musicGain.connect(this.context.destination)
    this.clickGain.connect(this.context.destination)
    this.setup = this.load()
    this.setup.catch(() => {})
  }

  /**
   * On the Pixel, the audio drops out once or twice (21 ms each) when a worklet first runs: up to
   * 4 s later if it was added to a running context, mostly within a second if it was added
   * before. So it is added first, and the audio then starts here, in silence, and not with the
   * first Play (where the browser allows that).
   */
  private async load(): Promise<AudioWorkletNode> {
    this.context.suspend().catch(() => {})
    const [module] = await Promise.all([
      compileRubberBand(),
      this.context.audioWorklet.addModule(practiceUrl),
    ])
    const channels = Math.max(1, this.song.playback.length)
    const node = new AudioWorkletNode(this.context, PRACTICE_PROCESSOR, {
      numberOfInputs: 0,
      numberOfOutputs: 2,
      outputChannelCount: [channels, 1],
    })
    node.connect(this.musicGain, 0)
    node.connect(this.clickGain, 1)
    await new Promise<void>((resolve, reject) => {
      node.port.onmessage = (event: MessageEvent<PracticeReply>) => {
        if (event.data.type === 'ready') resolve()
        else if (event.data.type === 'error') reject(new Error(event.data.message))
      }
      node.port.postMessage({ type: 'init', module, channels } satisfies PracticeMessage)
      this.context.resume().catch(() => {}) // closed meanwhile
    })
    node.port.onmessage = (event: MessageEvent<PracticeReply>) => this.reported(event.data)
    node.onprocessorerror = () => this.failed('the audio engine crashed')
    this.node = node
    this.sendClick()
    return node
  }

  private send(message: PracticeMessage, transfer: Transferable[] = []) {
    this.node?.port.postMessage(message, transfer)
  }

  private reported(event: PracticeReply) {
    if (event.type === 'error') this.failed(event.message)
    else if (event.type === 'primed')
      // The longest step tells how close a start came to a dropout (NFR-5).
      console.info(`Playback primed: ${event.steps} steps, ${event.maxStepMs} ms`, event)
    else if (event.type === 'starved') console.warn('Playback: the time-stretcher fell behind')
    else if (event.type === 'run') {
      if (this.started && event.id >= this.since)
        this.runs = withRun(this.runs, event.timeline, event.at)
    } else if (event.type === 'ended') {
      if (!this.started || event.id < this.since) return
      this.stop()
      this.startPosition = 0
      this.onEnded?.()
    }
  }

  private failed(message: string) {
    if (!this.started) return
    this.stop()
    this.onFailed?.(message)
  }

  get duration() {
    return this.song.frames / this.song.sourceRate
  }

  get playing() {
    return this.started
  }

  /**
   * Current position in the song, seconds: what is coming out of the speakers now, so the
   * playhead lines up with what is heard. Until the music starts (the lead, a count-in, the
   * output latency) that is where it will start.
   */
  get position() {
    if (!this.started) return this.startPosition
    const rate = this.context.sampleRate
    const heard = heardTime(this.context) * rate
    const run = this.runs.findLast((timeline) => timeline.start <= heard)
    if (!run) return this.startPosition
    return Math.min(this.duration, Math.max(0, sourceAt(run, heard) / rate))
  }

  /** Whether the music that Play asked for is still ahead: the lead or the count-in. */
  private get waiting() {
    if (!this.fromPlay) return false
    const heard = heardTime(this.context) * this.context.sampleRate
    return !this.runs.some((timeline) => timeline.start <= heard)
  }

  /** How many clicks of the count-in have sounded; null without one, and once it is over. */
  get counted(): number | null {
    const { countIn } = this
    if (!this.started || !this.fromPlay || !countIn) return null
    const run = this.runs[0]
    if (!run) return 0
    const { sampleRate } = this.context
    // Before the music the count runs up to it; over a long intro it goes with the music.
    const { waiting } = this
    const at = waiting
      ? unrolledAt(run, heardTime(this.context) * sampleRate)
      : this.position * sampleRate
    const counted = countedAt(countIn, at)
    // Over, for good: a loop may go back before clicks that don't sound again.
    const last = countIn[this.lastCounted - 1] ?? -Infinity
    if (counted === null || at < last - sampleRate / 4) {
      this.countIn = null
      return null
    }
    this.lastCounted = Math.max(this.lastCounted, counted)
    return counted || waiting ? counted : null // the song's own beats until the count begins
  }

  setVolumes(musicDb: number, clickDb: number) {
    const now = this.context.currentTime
    this.musicGain.gain.setTargetAtTime(gain(musicDb), now, GLIDE_SEC / 3)
    this.clickGain.gain.setTargetAtTime(gain(clickDb), now, GLIDE_SEC / 3)
  }

  /** Changes the click, also while playing. */
  setClick(click: ClickSetup) {
    const before = this.click
    this.click = click
    this.sendClick(before)
  }

  private sendClick(before: ClickSetup | null = null) {
    const { click } = this
    if (!click) return
    const { sampleRate } = this.context
    if (click.events !== before?.events) {
      const clicks = packClicks(click.events, sampleRate)
      this.send({ type: 'clicks', clicks }, [clicks.frames.buffer, clicks.kinds.buffer])
    }
    if (click.sound !== before?.sound || click.levels !== before.levels)
      this.send({
        type: 'sound',
        samples: clickSamples(click.sound, sampleRate),
        levels: { ...click.levels },
      })
  }

  private get settings() {
    const { speed, loop } = this.practice
    return { speed, loop: loop && loopFrames(loop, this.context.sampleRate, this.song.frames) }
  }

  /**
   * Changes the speed or the loop; while playing without a gap, a moment later. False if the
   * music hasn't started: then only `play` can plan the count-in anew.
   */
  setPractice({ speed, loop }: Practice): boolean {
    const before = this.practice
    if (
      speed === before.speed &&
      loop?.start === before.loop?.start &&
      loop?.end === before.loop?.end
    )
      return true
    this.practice = { speed, loop }
    if (!this.started) return true
    if (this.waiting) return false
    this.send({ type: 'change', id: ++this.request, ...this.settings })
    return true
  }

  /** Starts where `plan` says for the current position, with its count-in. */
  async play(
    plan: (position: number) => StartPlan = (from) => ({ from, countIn: [], numbers: [] }),
  ) {
    this.stop()
    const { turn } = this
    const stale = () => turn !== this.turn || this.closed // stopped, or played again, meanwhile
    await this.context.resume()
    await this.setup
    if (stale()) return
    if (!this.loaded) {
      // The page's own copy stays for the export.
      const channels = this.song.playback.map((channel) => channel.slice())
      this.send(
        { type: 'song', channels },
        channels.map((channel) => channel.buffer),
      )
      this.loaded = true
    }
    const { from, countIn } = plan(this.startPosition) // a seek may have moved it while waiting
    const { sampleRate } = this.context
    this.runs = []
    this.startPosition = Math.max(0, from)
    this.started = true
    this.fromPlay = true
    this.since = ++this.request
    const clicks = countIn.length ? packClicks(countIn, sampleRate) : null
    this.countIn = clicks && clicks.frames.slice()
    this.lastCounted = 0
    this.send({
      type: 'play',
      id: this.request,
      from: Math.round(from * sampleRate),
      ...this.settings,
      ...(clicks && { countIn: clicks }),
    })
  }

  /** Moves the playhead; playing goes on from there, inside the loop if one is on. */
  seek(position: number) {
    const to = Math.min(this.duration, Math.max(0, position))
    this.startPosition = to
    if (!this.started) return
    const { sampleRate } = this.context
    const { loop, speed } = this.settings
    const from = startInLoop(Math.round(to * sampleRate), loop)
    this.startPosition = from / sampleRate
    this.runs = []
    this.fromPlay = false
    this.since = ++this.request
    this.send({ type: 'change', id: this.request, from, speed, loop })
  }

  stop() {
    this.turn++
    if (!this.started) return
    this.startPosition = this.position
    this.started = false
    this.runs = []
    this.send({ type: 'stop' })
  }

  /**
   * Stops and frees the worklet's copy of the song until the next play, so re-analysis (which
   * decodes again and loads an engine) stays within NFR-6 on long songs: 159 MB for 15 minutes of
   * stereo at 44.1 kHz.
   */
  releaseAudio() {
    this.stop()
    this.send({ type: 'unload' })
    this.loaded = false
  }

  async close() {
    this.stop()
    this.closed = true
    this.send({ type: 'unload' })
    await this.context.close()
  }
}
