/**
 * Power spectra for the downbeat features (SPEC §6.4): an iterative radix-2 FFT with
 * precomputed twiddles and a Hann window, one instance per frame size.
 */
export class PowerSpectrum {
  readonly size: number
  private readonly cos: Float64Array
  private readonly sin: Float64Array
  private readonly window: Float64Array
  private readonly re: Float64Array
  private readonly im: Float64Array
  private readonly bitReversed: Uint32Array

  constructor(size: number) {
    if (size < 2 || (size & (size - 1)) !== 0)
      throw new RangeError(`size ${size} is not a power of two`)
    this.size = size
    this.cos = new Float64Array(size / 2)
    this.sin = new Float64Array(size / 2)
    for (let k = 0; k < size / 2; k++) {
      this.cos[k] = Math.cos((2 * Math.PI * k) / size)
      this.sin[k] = -Math.sin((2 * Math.PI * k) / size)
    }
    this.window = Float64Array.from(
      { length: size },
      (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size),
    )
    this.re = new Float64Array(size)
    this.im = new Float64Array(size)
    const bits = Math.log2(size)
    this.bitReversed = Uint32Array.from({ length: size }, (_, i) => {
      let r = 0
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b)
      return r
    })
  }

  /**
   * Power (|X|²) of bins 0 … size/2 of the windowed frame starting at `start` in `signal`
   * (zeros outside it), written to `out`.
   */
  compute(
    signal: Float32Array,
    start: number,
    out = new Float64Array(this.size / 2 + 1),
  ): Float64Array {
    const { size, re, im, window, bitReversed } = this
    for (let i = 0; i < size; i++) {
      const at = start + i
      re[bitReversed[i]!] = at >= 0 && at < signal.length ? signal[at]! * window[i]! : 0
      im[i] = 0
    }
    for (let half = 1, step = size / 2; half < size; half *= 2, step /= 2) {
      for (let block = 0; block < size; block += 2 * half) {
        for (let k = 0; k < half; k++) {
          const wr = this.cos[k * step]!
          const wi = this.sin[k * step]!
          const a = block + k
          const b = a + half
          const tr = re[b]! * wr - im[b]! * wi
          const ti = re[b]! * wi + im[b]! * wr
          re[b] = re[a]! - tr
          im[b] = im[a]! - ti
          re[a] = re[a]! + tr
          im[a] = im[a]! + ti
        }
      }
    }
    for (let k = 0; k <= size / 2; k++) out[k] = re[k]! * re[k]! + im[k]! * im[k]!
    return out
  }
}
