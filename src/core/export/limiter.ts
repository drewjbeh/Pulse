/** A stereo block; both sides may be the same array. */
export type Stereo = readonly [Float32Array, Float32Array]

/**
 * −1 dBFS. The rest is room for what lies between the samples and for MP3, whose decoded peaks
 * come out a little higher than what was encoded.
 */
export const CEILING = 10 ** (-1 / 20)
/** How far ahead the limiter looks, and how long it takes to turn down. */
const LOOKAHEAD_SEC = 0.005
/** Time constant of turning up again. */
const RELEASE_SEC = 0.05

/**
 * Peak limiter (SPEC FR-X6): turns the sound down just before a peak over the ceiling and up again
 * after it. Nothing comes out above the ceiling, samples that need no limiting come out unchanged,
 * and the sound isn't delayed: the first sample out is the first one in.
 *
 * The gain is the lowest needed within the look-ahead, let up slowly, then averaged over the same
 * window; an average of gains that are each low enough for a peak is low enough for it too.
 */
export class Limiter {
  private readonly window: number
  private readonly release: number
  /** The look-ahead's gains below 1, rising (the lowest first), by input index: a ring. */
  private readonly minGain: Float64Array
  private readonly minIndex: Float64Array
  private minHead = 0
  private minCount = 0
  /** The last `window` gains and their sum; `reduced`: how many of them are below 1. */
  private readonly held: Float64Array
  private sum: number
  private reduced = 0
  private last = 1
  /** Input samples so far. */
  private index = 0
  /** Input whose gain isn't known yet, at most `window − 1` samples per channel. */
  private pending: Float32Array[]

  constructor(rate: number, channels: number) {
    this.window = Math.max(1, Math.round(LOOKAHEAD_SEC * rate))
    this.release = 1 - Math.exp(-1 / (RELEASE_SEC * rate))
    this.minGain = new Float64Array(this.window + 1)
    this.minIndex = new Float64Array(this.window + 1)
    this.held = new Float64Array(this.window).fill(1)
    this.sum = this.window
    this.pending = Array.from({ length: channels }, () => new Float32Array(0))
  }

  /** The samples still held back, once the input is complete. */
  flush(): Float32Array[] {
    return this.push(this.pending.map(() => new Float32Array(this.window - 1)))
  }

  /** Takes in a block; returns every sample whose gain is now known. */
  push(input: readonly Float32Array[]): Float32Array[] {
    const { window } = this
    const joined = this.pending.map((held, c) => {
      const both = new Float32Array(held.length + input[c]!.length)
      both.set(held)
      both.set(input[c]!, held.length)
      return both
    })
    const held = this.pending[0]!.length
    const count = input[0]!.length
    const ready = Math.max(0, held + count - (window - 1))
    const out = joined.map((channel) => channel.slice(0, ready))
    // The gain for output sample k is known after input sample k + window − 1.
    let at = ready - count
    for (let i = 0; i < count; i++, at++) {
      const gain = this.step(input, i)
      if (at >= 0 && gain !== 1) for (const channel of out) channel[at]! *= gain
    }
    this.pending = joined.map((channel) => channel.slice(ready))
    return out
  }

  /** The gain for the sample `window − 1` before this one. */
  private step(input: readonly Float32Array[], i: number): number {
    const { window, minGain, minIndex, held } = this
    const size = window + 1
    let peak = 0
    for (let c = 0; c < input.length; c++) peak = Math.max(peak, Math.abs(input[c]![i]!))

    if (this.minCount && minIndex[this.minHead]! <= this.index - window) {
      this.minHead = (this.minHead + 1) % size
      this.minCount--
    }
    if (peak > CEILING) {
      const needed = CEILING / peak
      while (this.minCount && minGain[(this.minHead + this.minCount - 1) % size]! >= needed)
        this.minCount--
      const tail = (this.minHead + this.minCount++) % size
      minGain[tail] = needed
      minIndex[tail] = this.index
    }

    let gain = this.last + (1 - this.last) * this.release
    if (gain > 1 - 1e-5) gain = 1
    if (this.minCount) gain = Math.min(gain, minGain[this.minHead]!)
    this.last = gain

    const slot = this.index++ % window
    const before = held[slot]!
    held[slot] = gain
    if (before < 1) this.reduced--
    if (gain < 1) this.reduced++
    this.sum += gain - before
    // Exact again whenever nothing is turned down, so rounding errors can't add up.
    if (this.reduced === 0) this.sum = window
    return this.reduced === 0 ? 1 : this.sum / window
  }
}
