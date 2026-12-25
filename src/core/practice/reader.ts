import type { LoopFrames } from './timeline'

/** Length of the crossfades that hide a jump: at the loop's seam, and between two runs. */
export const FADE_SEC = 0.004

/**
 * Reads the 16-bit song as floats, block by block, jumping back at the loop's end. The last few
 * milliseconds of the loop fade into what comes before its start, so the seam has no step.
 */
export class SongReader {
  private position = 0
  private loop: LoopFrames | null = null
  private fade = 0
  private readonly channels: readonly Int16Array[]
  private readonly rate: number

  constructor(channels: readonly Int16Array[], rate: number) {
    this.channels = channels
    this.rate = rate
  }

  start(from: number, loop: LoopFrames | null) {
    this.position = Math.round(from)
    this.loop = loop
    // Not more than half of a very short loop.
    this.fade = loop ? Math.min(Math.round(FADE_SEC * this.rate), (loop.end - loop.start) >> 1) : 0
    if (loop && this.position >= loop.end) this.position = loop.start
  }

  /** Fills `count` frames of each channel from `offset`; silence outside the song. */
  read(into: readonly Float32Array[], offset: number, count: number) {
    const { loop } = this
    for (let done = 0; done < count;) {
      const left = count - done
      const block = loop ? Math.min(left, loop.end - this.position) : left
      this.channels.forEach((channel, c) => this.copy(channel, into[c]!, offset + done, block))
      this.position += block
      done += block
      if (loop && this.position >= loop.end) this.position = loop.start
    }
  }

  private copy(song: Int16Array, out: Float32Array, at: number, count: number) {
    const { position, loop, fade } = this
    // Silence before the song too: a count-in can lead into a beat nudged to before 0.
    const first = Math.min(count, Math.max(0, -position))
    const last = Math.max(first, Math.min(count, song.length - position))
    out.fill(0, at, at + first)
    for (let i = first; i < last; i++) out[at + i] = song[position + i]! / 32767
    out.fill(0, at + last, at + count)
    if (!loop || position + count <= loop.end - fade) return
    for (let i = Math.max(0, loop.end - fade - position); i < count; i++) {
      const before = loop.end - (position + i) // frames to the seam: fade … 1
      const incoming = (song[loop.start - before] ?? 0) / 32767
      out[at + i]! += (1 - before / (fade + 1)) * (incoming - out[at + i]!)
    }
  }
}
