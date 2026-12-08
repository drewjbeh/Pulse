/**
 * Where does a reference excerpt line up best with a signal? Used to measure decoder and encoder
 * offsets: marker chirps in codec fixtures, and real songs against a reference decode (spike S4),
 * and encoded exports decoded back (spike S5).
 */

export interface LagResult {
  /** Best start of the reference in the signal, in samples (fractional). */
  start: number
  /** `start - expectedStart`, in samples: positive means the signal is late. */
  lag: number
  /**
   * Normalized cross-correlation at the best lag, −1 to 1. Negative: the signal is inverted. The
   * best lag is the one with the largest magnitude.
   */
  correlation: number
  /**
   * RMS of the signal under the reference at the best whole-sample start. The correlation ignores
   * level, so a residue 100 dB down can match as well as the real thing: compare levels too.
   */
  rms: number
}

/**
 * Searches start positions `expectedStart ± maxLag` (whole samples, the reference must fit inside
 * the signal) and refines the best one to a fraction of a sample by fitting a parabola through
 * it and its neighbours. Returns null if no start position fits, or the signal is silent there.
 */
export function findLag(
  signal: Float32Array,
  reference: Float32Array,
  expectedStart: number,
  maxLag: number,
): LagResult | null {
  const n = reference.length
  const centre = Math.round(expectedStart)
  const first = Math.max(0, centre - maxLag)
  const last = Math.min(signal.length - n, centre + maxLag)
  if (n === 0 || first > last) return null

  let referenceEnergy = 0
  for (let i = 0; i < n; i++) referenceEnergy += reference[i]! * reference[i]!
  if (referenceEnergy === 0) return null

  // Energy of the signal under the reference at each start, from a running sum.
  let windowEnergy = 0
  for (let i = first; i < first + n; i++) windowEnergy += signal[i]! * signal[i]!

  const scores = new Float64Array(last - first + 1)
  for (let start = first; start <= last; start++) {
    if (start > first) {
      const out = signal[start - 1]!
      const add = signal[start + n - 1]!
      windowEnergy += add * add - out * out
    }
    let dot = 0
    for (let i = 0; i < n; i++) dot += signal[start + i]! * reference[i]!
    const norm = Math.sqrt(referenceEnergy * Math.max(windowEnergy, 0))
    scores[start - first] = norm > 0 ? dot / norm : 0
  }

  let best = 0
  for (let i = 1; i < scores.length; i++) {
    if (Math.abs(scores[i]!) > Math.abs(scores[best]!)) best = i
  }
  if (scores[best] === 0) return null

  // Parabolic refinement on the magnitude, where both neighbours exist.
  let fraction = 0
  if (best > 0 && best < scores.length - 1) {
    const sign = Math.sign(scores[best]!)
    const left = sign * scores[best - 1]!
    const mid = sign * scores[best]!
    const right = sign * scores[best + 1]!
    const curvature = left - 2 * mid + right
    if (curvature < 0) fraction = (0.5 * (left - right)) / curvature
  }
  const start = first + best + fraction
  let energy = 0
  for (let i = first + best; i < first + best + n; i++) energy += signal[i]! * signal[i]!
  return {
    start,
    lag: start - expectedStart,
    correlation: scores[best]!,
    rms: Math.sqrt(energy / n),
  }
}
