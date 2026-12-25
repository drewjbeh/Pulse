import type { ClickSound } from '../core/beatmap/types'
import type { ClickEvent } from '../core/click/events'
import type { ClickLevels } from '../core/click/render'
import { clickSamples } from '../core/click/sounds'
import type { DecodedSong } from '../core/decode/sink'
import { heardTime } from './clock'

/**
 * Playback v0 (plan M1): the music as one AudioBufferSourceNode and the click as short buffers
 * started on the audio clock (`start(when)`, sample-accurate, FR-C4) a second ahead. 100% speed
 * only; M4 replaces this with the worklet that stretches the music and synthesizes the click.
 */

const LOOKAHEAD_SEC = 1
const TICK_MS = 100
const gain = (db: number) => 10 ** (db / 20)

export interface ClickSetup {
  events: readonly ClickEvent[]
  sound: ClickSound
  levels: ClickLevels
}

export class Player {
  private readonly context: AudioContext
  /** Built from the 16-bit copy on first play; dropped by `releaseAudio`. */
  private music: AudioBuffer | null = null
  private readonly song: DecodedSong
  private readonly musicGain: GainNode
  private readonly clickGain: GainNode
  private click: {
    events: readonly ClickEvent[]
    accent: AudioBuffer
    normal: AudioBuffer
    levels: ClickLevels
  } | null = null
  private source: AudioBufferSourceNode | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private clickSources = new Set<AudioBufferSourceNode>()
  /** Audio-clock time at which source position 0 plays, and the next event to schedule. */
  private origin = 0
  private nextEvent = 0
  private startedAt = 0
  private startPosition = 0
  /** Counts plays and stops, so a play that waited for the context can tell it is out of date. */
  private turn = 0
  onEnded: (() => void) | null = null

  constructor(song: DecodedSong) {
    this.song = song
    this.context = new AudioContext({ latencyHint: 'playback', sampleRate: song.sourceRate })
    this.musicGain = this.context.createGain()
    this.clickGain = this.context.createGain()
    this.musicGain.connect(this.context.destination)
    this.clickGain.connect(this.context.destination)
  }

  get duration() {
    return this.song.frames / this.song.sourceRate
  }

  /**
   * The float buffer v0 plays, from the Int16 playback copy (M4 keeps 16-bit in the worklet). It
   * is twice the size of the 16-bit copy: 318 MB for 15 minutes of stereo at 44.1 kHz.
   */
  private musicBuffer(): AudioBuffer {
    if (this.music) return this.music
    const { playback, frames, sourceRate } = this.song
    const music = this.context.createBuffer(Math.max(1, playback.length), frames, sourceRate)
    playback.forEach((channel, c) => {
      const data = music.getChannelData(c)
      for (let i = 0; i < channel.length; i++) data[i] = channel[i]! / 32767
    })
    this.music = music
    return music
  }

  /**
   * Stops and drops the float buffer until the next play, so re-analysis (which decodes again and
   * loads an engine) stays within NFR-6 on long songs: 1 394 MB in the renderer with it kept for
   * a 15-minute song on the Pixel, against a 1.2 GB budget.
   */
  releaseAudio() {
    this.stop()
    this.music = null
  }

  get playing() {
    return this.source !== null
  }

  /**
   * Current position in the song, seconds: what is coming out of the speakers now, so the
   * playhead lines up with what is heard. Before the start lead has passed (and the output
   * latency with it) the song is still at its start position.
   */
  get position() {
    if (!this.playing) return this.startPosition
    const elapsed = Math.max(0, heardTime(this.context) - this.startedAt)
    return Math.min(this.duration, this.startPosition + elapsed)
  }

  setVolumes(musicDb: number, clickDb: number) {
    this.musicGain.gain.value = gain(musicDb)
    this.clickGain.gain.value = gain(clickDb)
  }

  /** Changes the click; while playing, from the next unscheduled event on. */
  setClick({ events, sound, levels }: ClickSetup) {
    const samples = clickSamples(sound, this.context.sampleRate)
    const buffer = (data: Float32Array) => {
      const b = this.context.createBuffer(1, data.length, this.context.sampleRate)
      b.copyToChannel(data as Float32Array<ArrayBuffer>, 0)
      return b
    }
    this.click = { events, accent: buffer(samples.accent), normal: buffer(samples.normal), levels }
    if (this.playing) {
      for (const node of this.clickSources) node.stop()
      this.clickSources.clear()
      this.nextEvent = this.firstEventAfter(this.position)
      this.schedule()
    }
  }

  private firstEventAfter(position: number) {
    const events = this.click?.events ?? []
    let i = 0
    while (i < events.length && events[i]!.t < position) i++
    return i
  }

  private schedule() {
    if (!this.click) return
    const { events, accent, normal, levels } = this.click
    const until = this.context.currentTime + LOOKAHEAD_SEC
    while (this.nextEvent < events.length) {
      const event = events[this.nextEvent]!
      const when = this.origin + event.t
      if (when > until) break
      this.nextEvent++
      if (when < this.context.currentTime) continue
      const node = this.context.createBufferSource()
      node.buffer = event.kind === 'downbeat' ? accent : normal
      const level = this.context.createGain()
      level.gain.value = gain(levels[event.kind])
      node.connect(level).connect(this.clickGain)
      node.onended = () => this.clickSources.delete(node)
      this.clickSources.add(node)
      node.start(when)
    }
  }

  async play(position?: number) {
    this.stop()
    if (position !== undefined) this.startPosition = position
    const { turn } = this
    await this.context.resume()
    if (turn !== this.turn) return // stopped, or played again, meanwhile
    const from = this.startPosition // a seek may have moved it while waiting
    // A short lead so the first clicks can be scheduled before they are due.
    const at = this.context.currentTime + 0.1
    this.origin = at - from
    this.startedAt = at
    const source = this.context.createBufferSource()
    source.buffer = this.musicBuffer()
    source.connect(this.musicGain)
    source.onended = () => {
      if (this.source !== source) return
      this.stop()
      this.startPosition = 0
      this.onEnded?.()
    }
    source.start(at, from)
    this.source = source
    this.nextEvent = this.firstEventAfter(from)
    this.schedule()
    this.timer = setInterval(() => this.schedule(), TICK_MS)
  }

  /** Moves the playhead; playing goes on from there. */
  async seek(position: number) {
    const to = Math.min(this.duration, Math.max(0, position))
    if (this.playing) await this.play(to)
    else this.startPosition = to
  }

  stop() {
    this.turn++
    if (this.source) {
      this.startPosition = this.position
      const source = this.source
      this.source = null
      source.stop()
    }
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    for (const node of this.clickSources) node.stop()
    this.clickSources.clear()
  }

  async close() {
    this.stop()
    await this.context.close()
  }
}
