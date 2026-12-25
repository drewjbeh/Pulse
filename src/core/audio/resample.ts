/**
 * Streaming sample-rate conversion for the analysis copy (SPEC §6.3, D9): a decoded song arrives
 * in chunks and must become mono 44.1 kHz without ever holding the whole song at the source rate.
 *
 * Polyphase windowed-sinc (Kaiser window), linear phase, with the filter centred on each output
 * sample's exact input position: output sample k is the input at time k · from / to, so the
 * conversion adds no delay and no drift (beat times must not move, S4). Quality is aimed at
 * analysis: flat to about 0.77 × the lower Nyquist frequency (17 kHz at 44.1 kHz), −3 dB near
 * 0.87 ×, and content that would alias attenuated by 70 dB or more.
 */

export interface ResampleQuality {
  /** Taps either side of the centre, at the input rate when upsampling. */
  halfTaps: number
  /** Middle of the filter's slope, as a share of the lower Nyquist frequency. */
  cutoff: number
}
const ANALYSIS: ResampleQuality = { halfTaps: 16, cutoff: 0.9 }
/** For listening: flat to about 0.89 × the lower Nyquist frequency (19.6 kHz at 44.1 kHz). */
export const LISTENING: ResampleQuality = { halfTaps: 48, cutoff: 0.947 }
const KAISER_BETA = 8
/** Above this many phases (odd rate pairs), coefficients are computed per output sample. */
const MAX_TABLE_PHASES = 2048

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b))

function besselI0(x: number): number {
  let sum = 1
  let term = 1
  for (let k = 1; k < 50; k++) {
    term *= (x / (2 * k)) ** 2
    sum += term
    if (term < 1e-12 * sum) break
  }
  return sum
}

/** Output length for `inputLength` samples: the rounded exact duration. */
export function resampledLength(inputLength: number, fromRate: number, toRate: number): number {
  return Math.round((inputLength * toRate) / fromRate)
}

export class StreamResampler {
  readonly up: number
  readonly down: number
  /** Taps either side of the centre, in input samples. */
  private readonly half: number
  private readonly cutoff: number
  private readonly table: Float32Array[] | null
  private readonly i0Beta = besselI0(KAISER_BETA)

  /**
   * Input still needed, starting at absolute input index `historyStart`. It begins with
   * `half - 1` zeros before the first sample, so the filter never reads outside it.
   */
  private history: Float32Array
  private historyStart: number
  private inputTotal = 0
  /** Next output index to produce. */
  private next = 0
  private finished = false

  constructor(
    readonly fromRate: number,
    readonly toRate: number,
    { halfTaps, cutoff }: ResampleQuality = ANALYSIS,
  ) {
    if (!(fromRate > 0 && toRate > 0) || !Number.isInteger(fromRate) || !Number.isInteger(toRate))
      throw new Error(`bad rates ${fromRate} → ${toRate}`)
    const g = gcd(fromRate, toRate)
    this.up = toRate / g
    this.down = fromRate / g
    // Lowpass at `cutoff` × the lower Nyquist, in cycles per input sample (× 2: relative to Nyquist).
    this.cutoff = cutoff * Math.min(1, this.up / this.down)
    this.half = Math.ceil(halfTaps / Math.min(1, this.up / this.down))
    this.table = this.up <= MAX_TABLE_PHASES ? this.buildTable() : null
    this.history = new Float32Array(this.half - 1)
    this.historyStart = -(this.half - 1)
  }

  /** Coefficients for an output at fractional input offset `frac` (0 ≤ frac < 1) past tap 0. */
  private taps(frac: number, out = new Float32Array(2 * this.half)): Float32Array {
    let sum = 0
    for (let j = 0; j < out.length; j++) {
      const t = j - (this.half - 1) - frac // distance from the output's position, in input samples
      const x = this.cutoff * t
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)
      const r = t / this.half
      const window =
        Math.abs(r) >= 1 ? 0 : besselI0(KAISER_BETA * Math.sqrt(1 - r * r)) / this.i0Beta
      out[j] = sinc * window
      sum += out[j]!
    }
    for (let j = 0; j < out.length; j++) out[j]! /= sum // unity gain at DC
    return out
  }

  private buildTable(): Float32Array[] {
    return Array.from({ length: this.up }, (_, phase) => this.taps(phase / this.up))
  }

  /** Total outputs once the input is complete. */
  get outputLength(): number {
    return resampledLength(this.inputTotal, this.fromRate, this.toRate)
  }

  /** Appends input and returns every output sample that is now fully determined. */
  push(input: Float32Array): Float32Array {
    if (this.finished) throw new Error('push after flush')
    this.append(input)
    this.inputTotal += input.length
    // Output k sits at input position k · down / up and needs inputs up to floor of that + half:
    // ready while k · down / up < inputTotal − half.
    const ready = Math.ceil(((this.inputTotal - this.half) * this.up) / this.down)
    return this.produce(Math.max(0, ready - this.next))
  }

  /** Ends the input (as zeros beyond it) and returns the remaining outputs. */
  flush(): Float32Array {
    this.finished = true
    this.append(new Float32Array(2 * this.half))
    return this.produce(Math.max(0, this.outputLength - this.next))
  }

  private append(input: Float32Array) {
    const merged = new Float32Array(this.history.length + input.length)
    merged.set(this.history)
    merged.set(input, this.history.length)
    this.history = merged
  }

  private produce(count: number): Float32Array {
    const { up, down, half, table } = this
    const taps = 2 * half
    const out = new Float32Array(count)
    const scratch = table ? null : new Float32Array(taps)
    const history = this.history
    const historyStart = this.historyStart
    // Position of the next output: base + phase / up, in input samples; stepped by down / up.
    let base = Math.floor((this.next * down) / up)
    let phase = (this.next * down) % up
    for (let i = 0; i < count; i++) {
      const coefficients = table ? table[phase]! : this.taps(phase / up, scratch!)
      const offset = base - (half - 1) - historyStart
      let acc = 0
      for (let j = 0; j < taps; j++) acc += coefficients[j]! * history[offset + j]!
      out[i] = acc
      phase += down
      const carry = (phase / up) | 0
      base += carry
      phase -= carry * up
    }
    this.next += count
    // Keep only what the next output still needs.
    const keepFrom = Math.floor((this.next * down) / up) - (half - 1)
    if (keepFrom > this.historyStart) {
      this.history = this.history.slice(keepFrom - this.historyStart)
      this.historyStart = keepFrom
    }
    return out
  }
}

/** Whole-buffer convenience wrapper (tests and short files). */
export function resample(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return input.slice()
  const resampler = new StreamResampler(fromRate, toRate)
  const head = resampler.push(input)
  const tail = resampler.flush()
  const out = new Float32Array(head.length + tail.length)
  out.set(head)
  out.set(tail, head.length)
  return out
}
