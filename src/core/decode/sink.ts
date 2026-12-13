import { ANALYSIS_SAMPLE_RATE } from '../analysis/engine'
import { resampledLength, StreamResampler } from '../audio/resample'

/**
 * Where a streaming decode writes its output (SPEC §6.3, D9). Decoded chunks arrive with the
 * position of their first frame; the sink trims the encoder's priming (frames before 0) and
 * padding (frames from `endFrame` on), then builds the two copies Pulse keeps:
 * - the **analysis copy**: mono, 44.1 kHz, 32-bit float (what Essentia needs);
 * - the **playback copy**: one or two channels at the source rate, 16-bit, so a 15-minute song
 *   takes 159 MB (stereo, 44.1 kHz) instead of 318 MB as floats.
 * The float stereo song never exists: each chunk is converted and dropped.
 */

export interface SinkOptions {
  sourceRate: number
  /** Channels of the decoded audio. Playback keeps the first two; analysis mixes all. */
  channels: number
  /** Frames expected (from the container); outputs are allocated once at this size. */
  expectedFrames?: number
  /** Frames from here on are padding and dropped. */
  endFrame?: number
  /** Build only the analysis copy (re-analysis: the song's playback copy already exists). */
  analysisOnly?: boolean
}

export interface DecodedSong {
  /** Mono at ANALYSIS_SAMPLE_RATE. */
  analysis: Float32Array
  /** One or two channels at `sourceRate`, full scale ±32767; empty with `analysisOnly`. */
  playback: Int16Array[]
  sourceRate: number
  sourceChannels: number
  /** Length of the playback copy, in frames at `sourceRate`. */
  frames: number
  /** Frames of silence filled in where the timestamps jumped ahead, and frames dropped where they went back. */
  gapFrames: number
  overlapFrames: number
}

/** Timestamps converted to frames may be off by one; smaller jumps than this count as contiguous. */
const JITTER_FRAMES = 1

function grow<T extends Float32Array | Int16Array>(array: T, needed: number): T {
  if (needed <= array.length) return array
  const bigger = new (array.constructor as new (length: number) => T)(
    Math.max(needed, Math.ceil(array.length * 1.25) + 4096),
  )
  bigger.set(array)
  return bigger
}

export class DecodeSink {
  private readonly resampler: StreamResampler | null
  private analysis: Float32Array
  private analysisLength = 0
  private playback: Int16Array[]
  /** Frames written so far (the next frame's position). */
  private written = 0
  private started = false
  private gapFrames = 0
  private overlapFrames = 0

  constructor(private readonly options: SinkOptions) {
    const { sourceRate, channels, expectedFrames = 0 } = options
    if (channels < 1) throw new Error('no channels')
    this.resampler =
      sourceRate === ANALYSIS_SAMPLE_RATE
        ? null
        : new StreamResampler(sourceRate, ANALYSIS_SAMPLE_RATE)
    this.analysis = new Float32Array(
      resampledLength(expectedFrames, sourceRate, ANALYSIS_SAMPLE_RATE),
    )
    this.playback = options.analysisOnly
      ? []
      : Array.from({ length: Math.min(2, channels) }, () => new Int16Array(expectedFrames))
  }

  /** Frames written so far. */
  get position(): number {
    return this.written
  }

  /** Writes a chunk whose first frame is at `startFrame` (may be negative: priming). */
  write(startFrame: number, planes: readonly Float32Array[]): void {
    const { channels, endFrame = Infinity } = this.options
    if (planes.length !== channels)
      throw new Error(`expected ${channels} channels, got ${planes.length}`)
    const length = planes[0]!.length
    let start = startFrame
    if (this.started && Math.abs(start - this.written) <= JITTER_FRAMES) start = this.written
    this.started = true

    // The timestamps jumped ahead: fill with silence up to the chunk (or the end).
    const gapEnd = Math.min(start, endFrame)
    if (gapEnd > this.written) {
      const gap = gapEnd - this.written
      this.gapFrames += gap
      this.append(
        Array.from({ length: channels }, () => new Float32Array(gap)),
        0,
        gap,
      )
    }
    // They went back: frames at 0 or later that were already written are dropped.
    if (start < this.written)
      this.overlapFrames += Math.max(
        0,
        Math.min(length, this.written - start) - Math.max(0, -start),
      )
    // Keep the chunk from the first unwritten frame (which skips priming) to the end frame.
    const from = Math.max(0, this.written - start)
    const to = Math.min(length, endFrame - start)
    if (from < to) this.append(planes, from, to)
  }

  private append(planes: readonly Float32Array[], from: number, to: number) {
    const count = to - from
    if (count <= 0) return
    const at = this.written
    // Playback copy: 16-bit, first two channels.
    if (this.playback.length && at + count > this.playback[0]!.length)
      this.playback = this.playback.map((channel) => grow(channel, at + count))
    this.playback.forEach((channel, c) => {
      const source = planes[c]!
      for (let i = 0; i < count; i++) {
        const s = source[from + i]!
        channel[at + i] = Math.round(Math.max(-1, Math.min(1, s)) * 32767)
      }
    })
    // Analysis copy: mono mix of every channel, then resampled.
    const mono = new Float32Array(count)
    const scale = 1 / planes.length
    for (const plane of planes) for (let i = 0; i < count; i++) mono[i]! += plane[from + i]! * scale
    this.pushAnalysis(this.resampler ? this.resampler.push(mono) : mono)
    this.written += count
  }

  private pushAnalysis(chunk: Float32Array) {
    this.analysis = grow(this.analysis, this.analysisLength + chunk.length)
    this.analysis.set(chunk, this.analysisLength)
    this.analysisLength += chunk.length
  }

  /** Ends the stream. The arrays may be views on longer buffers (allocated ahead). */
  finish(): DecodedSong {
    if (this.resampler) this.pushAnalysis(this.resampler.flush())
    return {
      analysis: this.analysis.subarray(0, this.analysisLength),
      playback: this.playback.map((channel) => channel.subarray(0, this.written)),
      sourceRate: this.options.sourceRate,
      sourceChannels: this.options.channels,
      frames: this.written,
      gapFrames: this.gapFrames,
      overlapFrames: this.overlapFrames,
    }
  }
}
