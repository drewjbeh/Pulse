/**
 * Fixed-grid fit and tempo sections (SPEC FR-A2), and the Fixed/Follow suggestion.
 *
 * Each beat gets a grid index (stepped by the local interval, so a gap still lands on the right
 * index). A section is a least-squares line through (index, time): its slope is the period, its
 * intercept the phase. Change points come from dynamic programming over the beats: the cost of a
 * segmentation is the squared residual of each section's line plus a penalty per section, scaled
 * to the tracker's own jitter, so a new section only pays off when the tempo really steps. Each
 * section lasts at least 8 bars, and neighbours closer than 3% in tempo are merged.
 */

export interface GridSection {
  /** First beat (index into the beats) and one past the last. */
  from: number
  to: number
  bpm: number
  /** Time of the section's first grid beat (its first beat, fitted), seconds. */
  offset: number
  /** Grid indices of the section's beats, relative to its first. */
  indices: number[]
}

/** FR-A2: sections last at least this many bars and differ by at least this much in tempo. */
export const MIN_SECTION_BARS = 8
export const MIN_TEMPO_STEP = 0.03
/** Penalty per extra section, in multiples of jitter² × ln(beats) (BIC-like). */
const SECTION_PENALTY = 6
/** The jitter estimate never goes below this (seconds), so a perfect grid isn't over-split. */
const MIN_JITTER = 0.002

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted.length ? sorted[Math.floor(sorted.length / 2)]! : 0
}

/** Grid index of each beat: steps of one, or more where the tracker skipped beats. */
export function gridIndices(beats: readonly number[]): number[] {
  const intervals = beats.slice(1).map((t, i) => t - beats[i]!)
  const indices = [0]
  for (let i = 0; i < intervals.length; i++) {
    const local = median(intervals.slice(Math.max(0, i - 8), i + 9))
    indices.push(indices[i]! + Math.max(1, Math.round(intervals[i]! / local)))
  }
  return indices
}

/** Tracker jitter (seconds): from second differences, robust to tempo changes and outliers. */
export function beatJitter(beats: readonly number[]): number {
  const second: number[] = []
  for (let i = 1; i + 1 < beats.length; i++)
    second.push(Math.abs(beats[i + 1]! - 2 * beats[i]! + beats[i - 1]!))
  // Second differences of white jitter σ have standard deviation σ√6; MAD → σ via 1.4826.
  return Math.max(MIN_JITTER, (1.4826 * median(second)) / Math.sqrt(6))
}

/** Least squares through (x, t) over [from, to), from prefix sums. */
class Fitter {
  private readonly sx: Float64Array
  private readonly st: Float64Array
  private readonly sxx: Float64Array
  private readonly sxt: Float64Array
  private readonly stt: Float64Array

  constructor(x: readonly number[], t: readonly number[]) {
    const n = x.length
    this.sx = new Float64Array(n + 1)
    this.st = new Float64Array(n + 1)
    this.sxx = new Float64Array(n + 1)
    this.sxt = new Float64Array(n + 1)
    this.stt = new Float64Array(n + 1)
    // Centre the sums for numerical stability (indices up to ~4000, times up to 900 s).
    const x0 = x[0] ?? 0
    const t0 = t[0] ?? 0
    for (let i = 0; i < n; i++) {
      const xi = x[i]! - x0
      const ti = t[i]! - t0
      this.sx[i + 1] = this.sx[i]! + xi
      this.st[i + 1] = this.st[i]! + ti
      this.sxx[i + 1] = this.sxx[i]! + xi * xi
      this.sxt[i + 1] = this.sxt[i]! + xi * ti
      this.stt[i + 1] = this.stt[i]! + ti * ti
    }
    this.x0 = x0
    this.t0 = t0
  }
  private readonly x0: number
  private readonly t0: number

  /** Slope, intercept (at x = 0, uncentred) and sum of squared residuals. */
  fit(from: number, to: number): { slope: number; intercept: number; sse: number } {
    const n = to - from
    const sx = this.sx[to]! - this.sx[from]!
    const st = this.st[to]! - this.st[from]!
    const sxx = this.sxx[to]! - this.sxx[from]!
    const sxt = this.sxt[to]! - this.sxt[from]!
    const stt = this.stt[to]! - this.stt[from]!
    const vx = sxx - (sx * sx) / n
    const slope = vx > 0 ? (sxt - (sx * st) / n) / vx : 0
    const meanX = sx / n
    const meanT = st / n
    const sse = Math.max(0, stt - (st * st) / n - slope * (sxt - (sx * st) / n))
    return { slope, intercept: meanT - slope * meanX + this.t0 - slope * this.x0, sse }
  }
}

function section(
  indices: readonly number[],
  fitter: Fitter,
  from: number,
  to: number,
): GridSection {
  const { slope, intercept } = fitter.fit(from, to)
  const first = indices[from]!
  return {
    from,
    to,
    bpm: 60 / slope,
    offset: intercept + slope * first,
    indices: indices.slice(from, to).map((k) => k - first),
  }
}

/**
 * Splits the beats into constant-tempo sections. `beatsPerBar` sets the minimum length (8 bars);
 * with beats only (null) a bar counts as 4 beats.
 */
export function fitSections(
  beats: readonly number[],
  beatsPerBar: number | null = 4,
): GridSection[] {
  const n = beats.length
  if (n < 2) return []
  const indices = gridIndices(beats)
  const fitter = new Fitter(indices, beats)
  const minLength = MIN_SECTION_BARS * (beatsPerBar ?? 4)
  if (n < 2 * minLength) return [section(indices, fitter, 0, n)]

  const jitter = beatJitter(beats)
  const penalty = SECTION_PENALTY * jitter * jitter * Math.log(n)
  // cost[j]: best segmentation of beats [0, j); from[j]: where its last section starts.
  const cost = new Float64Array(n + 1).fill(Infinity)
  const start = new Int32Array(n + 1)
  cost[0] = 0
  for (let j = minLength; j <= n; j++) {
    for (let i = 0; i + minLength <= j; i++) {
      if (cost[i] === Infinity || (i > 0 && i < minLength)) continue
      const total = cost[i]! + fitter.fit(i, j).sse + penalty
      if (total < cost[j]!) {
        cost[j] = total
        start[j] = i
      }
    }
  }
  const bounds: number[] = [n]
  for (let j = n; j > 0; j = start[j]!) bounds.unshift(start[j]!)
  let sections = bounds.slice(1).map((to, k) => section(indices, fitter, bounds[k]!, to))

  // Merge neighbours that differ by less than 3% (FR-A2), closest pair first, refitting each time.
  for (;;) {
    let best = -1
    let bestStep = Infinity
    for (let k = 0; k + 1 < sections.length; k++) {
      const step = Math.abs(sections[k + 1]!.bpm / sections[k]!.bpm - 1)
      if (step < MIN_TEMPO_STEP && step < bestStep) {
        best = k
        bestStep = step
      }
    }
    if (best === -1) break
    const merged = section(indices, fitter, sections[best]!.from, sections[best + 1]!.to)
    sections = [...sections.slice(0, best), merged, ...sections.slice(best + 2)]
  }
  return sections
}

/** A beat is stable when the intervals around it vary less than this (coefficient of variation). */
export const STABLE_MAX_VARIATION = 0.15
const STABLE_WINDOW = 4

/**
 * Indices of the beats in steady stretches: the intervals within ±4 of the beat vary by less than
 * 15%. Intros before the drums, noise and fills give erratic beats (Beat This! on *Nomad*'s intro:
 * 0.1–0.3 s apart at 140 BPM); fitted as tempo sections they would split the grid into
 * nonsense tempos and push every song to Follow. The Fixed grid is fitted on these beats only,
 * and the first section extends back over an unstable intro (the user's *Laid to Rest* idea).
 */
export function stableBeats(beats: readonly number[]): number[] {
  const intervals = beats.slice(1).map((t, i) => t - beats[i]!)
  const out: number[] = []
  for (let i = 0; i < beats.length; i++) {
    const near = intervals.slice(
      Math.max(0, i - STABLE_WINDOW),
      Math.min(intervals.length, i + STABLE_WINDOW),
    )
    if (near.length < 2) continue
    const mean = near.reduce((a, b) => a + b, 0) / near.length
    const sd = Math.sqrt(near.reduce((sum, x) => sum + (x - mean) ** 2, 0) / near.length)
    if (sd / mean < STABLE_MAX_VARIATION) out.push(i)
  }
  return out
}

/** FR-A2 auto-suggest: the tempo over a bar-length window may vary this much (std, relative). */
export const FIXED_MAX_TEMPO_DEVIATION = 0.015
/**
 * …and the beats may stray from the fitted grid at most this much (95th percentile, of a beat).
 * 0.12 (about 50 ms at 140 BPM): Beat This! follows the actual hits more loosely than Essentia's
 * frame-quantized ticks (*Nomad*, a click-tight song: 0.079 against Essentia's 0.045), while
 * drifting songs measure 0.3 and more. Tuned further on the personal set (M3).
 */
export const FIXED_MAX_GRID_ERROR = 0.12
const WINDOW_BEATS = 4

export interface ModeSuggestion {
  mode: 'fixed' | 'follow'
  /** Standard deviation of the windowed tempo, relative to each section's tempo. */
  tempoDeviation: number
  /** 95th-percentile distance of a beat from its section's grid, in beats. */
  gridError: number
}

/**
 * Suggests Fixed when the tempo is steady within each section, Follow otherwise. The tempo is
 * read over 4-beat windows, so the tracker's beat-to-beat jitter doesn't count as rubato.
 */
export function suggestMode(
  beats: readonly number[],
  sections: readonly GridSection[],
): ModeSuggestion {
  const deviations: number[] = []
  const errors: number[] = []
  for (const s of sections) {
    const period = 60 / s.bpm
    for (let i = s.from; i < s.to; i++) {
      const k = i - s.from
      errors.push(Math.abs(beats[i]! - (s.offset + s.indices[k]! * period)) / period)
      const j = i + WINDOW_BEATS
      if (j < s.to) {
        const steps = s.indices[j - s.from]! - s.indices[k]!
        deviations.push((beats[j]! - beats[i]!) / (steps * period) - 1)
      }
    }
  }
  const mean = deviations.reduce((a, b) => a + b, 0) / Math.max(1, deviations.length)
  const tempoDeviation = Math.sqrt(
    deviations.reduce((sum, d) => sum + (d - mean) ** 2, 0) / Math.max(1, deviations.length),
  )
  const sorted = errors.sort((a, b) => a - b)
  const gridError = sorted.length ? sorted[Math.floor(0.95 * (sorted.length - 1))]! : 0
  const fixed = tempoDeviation <= FIXED_MAX_TEMPO_DEVIATION && gridError <= FIXED_MAX_GRID_ERROR
  return { mode: fixed ? 'fixed' : 'follow', tempoDeviation, gridError }
}
