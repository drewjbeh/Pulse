import { refinePeak } from '../beatthis/frames'
import type { Activation } from '../engine'

/**
 * Re-tracking on the beat model's frame activations (Beat This!). The model's own peak picking
 * follows every peak above p = 0.5, so where it is unsure it clicks twice or three times within a
 * beat and its downbeats come and go (the user's *Nomad* intro and *Laid to Rest*, M3).
 *
 * 1. **Drums:** an onset envelope of the snare/guitar band and the cymbal band at the model's
 *    frame rate, which the engine computes from its spectrogram (`Activation.drums`).
 * 2. **Pulse level:** the model's own, or with a tap-tempo hint ×2/3 or ×3/2 of it where that
 *    comes nearer (FR-A6). Triplet feel can make the model count quarter-note triplets (*Laid to
 *    Rest*: 209 BPM for 140). Choosing the level from the drums was tried and rejected: no accent
 *    measure told triplet feel from straight eighths reliably (on GTZAN and Ballroom the
 *    strictest rule fixed one song and broke two), so without a hint the level stays the model's.
 * 3. **Tracking:** dynamic programming (Ellis 2007) over the model's activation plus the drums,
 *    one beat per local period, so a tempo jump costs more than a missing peak, and at another
 *    level the drums place the beat on the right triplet eighth. The local period comes from the
 *    model's steady stretches, held across the erratic ones.
 */

/** Snare body, guitars and toms; cymbals and hi-hat (an engine's spectrogram may stop lower). */
export const DRUM_BANDS: readonly (readonly [number, number])[] = [
  [200, 3000],
  [6000, 16000],
]
/** Each band is scaled to its 90th percentile over this many seconds around it… */
const NORM_SPAN_SEC = 6
const NORM_SHARE = 0.9
/** …and capped here, so one crash doesn't dominate. */
const NORM_CAP = 1.5

/**
 * The drum envelope from per-band onset strengths at `fps` (the spectral flux of DRUM_BANDS):
 * each scaled to its local 90th percentile (capped), then averaged.
 */
export function combineBands(bands: readonly Float32Array[], fps: number): Float32Array {
  const frames = bands[0]?.length ?? 0
  const out = new Float32Array(frames)
  for (const band of bands) {
    const scaled = scaleLocally(band, fps)
    for (let f = 0; f < frames; f++) out[f]! += scaled[f]! / bands.length
  }
  return out
}

/** Divides each second by the 90th percentile of the 6 s around it, capped at 1.5. */
function scaleLocally(values: Float32Array, fps: number): Float32Array {
  const out = new Float32Array(values.length)
  const block = Math.max(1, Math.round(fps))
  const half = Math.round((NORM_SPAN_SEC * fps) / 2)
  for (let start = 0; start < values.length; start += block) {
    const around = values
      .slice(Math.max(0, start - half), Math.min(values.length, start + half))
      .sort()
    const level = (around[Math.floor(NORM_SHARE * (around.length - 1))] ?? 0) + 1e-6
    for (let f = start; f < Math.min(values.length, start + block); f++)
      out[f] = Math.min(NORM_CAP, values[f]! / level)
  }
  return out
}

/** Steady stretches: the intervals around a beat (±4) vary less than this (as in grid.ts). */
const STABLE_WINDOW = 4
const STABLE_MAX_VARIATION = 0.15
/** The local period is the median interval over this many steady beats. */
const PERIOD_SPAN = 8
/**
 * A steady run further than this from the song's period (log ratio, ±20%) counts only if it is at
 * least MIN_TEMPO_RUN intervals long: a tempo of its own, not a few beats at another level.
 */
const MAX_TEMPO_DEVIATION = Math.log(1.2)
const MIN_TEMPO_RUN = 12

const median = (values: readonly number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[sorted.length >> 1] ?? NaN
}

/**
 * The local beat period (seconds) at any time: the median interval over the steady stretches
 * nearby, interpolated across erratic ones and held before the first and after the last. Null
 * with fewer than two beats.
 */
export function localPeriod(beats: readonly number[]): ((t: number) => number) | null {
  if (beats.length < 2) return null
  const intervals = beats.slice(1).map((t, i) => t - beats[i]!)
  const steady = intervals.map((_, i) => {
    const near = intervals.slice(Math.max(0, i - STABLE_WINDOW), i + STABLE_WINDOW + 1)
    const mean = near.reduce((a, b) => a + b, 0) / near.length
    const sd = Math.sqrt(near.reduce((sum, x) => sum + (x - mean) ** 2, 0) / near.length)
    return near.length >= 2 && sd / mean < STABLE_MAX_VARIATION
  })
  // A short steady run far from the song's period is the model holding another level for a few
  // beats (4 triplet eighths in *Nomad*'s hi-hat intro, 4/3 of the beat), not a tempo change: it
  // would set the period of everything up to the next steady run.
  const songPeriod = median(intervals.filter((_, i) => steady[i]))
  const kept = steady.slice()
  for (let i = 0; i < steady.length;) {
    if (!steady[i]) {
      i++
      continue
    }
    let end = i
    while (steady[end + 1]) end++
    const run = intervals.slice(i, end + 1)
    const deviation = Math.abs(Math.log(median(run) / songPeriod))
    if (deviation > MAX_TEMPO_DEVIATION && run.length < MIN_TEMPO_RUN) kept.fill(false, i, end + 1)
    i = end + 1
  }
  let points = intervals.flatMap((interval, i) =>
    kept[i] ? [{ t: (beats[i]! + beats[i + 1]!) / 2, interval }] : [],
  )
  // No steady stretch at all: the median of everything.
  if (points.length === 0)
    points = [
      { t: beats[0]!, interval: [...intervals].sort((a, b) => a - b)[intervals.length >> 1]! },
    ]
  const medians = points.map((_, k) => {
    const near = points
      .slice(Math.max(0, k - PERIOD_SPAN / 2), k + PERIOD_SPAN / 2 + 1)
      .map((p) => p.interval)
      .sort((a, b) => a - b)
    return near[near.length >> 1]!
  })
  return (t) => {
    if (t <= points[0]!.t) return medians[0]!
    const last = points.length - 1
    if (t >= points[last]!.t) return medians[last]!
    let lo = 0
    let hi = last
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (points[mid]!.t <= t) lo = mid
      else hi = mid
    }
    const share = (t - points[lo]!.t) / (points[hi]!.t - points[lo]!.t)
    return medians[lo]! + share * (medians[hi]! - medians[lo]!)
  }
}

/** Tempo factors a tap-tempo hint may move the model's level by: its own, ×2/3 and ×3/2. */
export const LEVEL_FACTORS = [1, 2 / 3, 3 / 2] as const
export type LevelFactor = (typeof LEVEL_FACTORS)[number]

export interface LevelChoice {
  /** Tempo factor applied to the model's level. */
  factor: LevelFactor
  /** From the tap-tempo hint (otherwise the model's level, factor 1). */
  fromHint: boolean
}

/**
 * The pulse level (step 2): with a tap-tempo hint, the factor whose tempo, moved by octaves,
 * comes nearest the hint (the octave itself is left to applyTempoHint); otherwise the model's.
 */
export function chooseLevel(beats: readonly number[], hintBpm?: number): LevelChoice {
  const period = localPeriod(beats)
  if (!period || !hintBpm || !(hintBpm > 0)) return { factor: 1, fromHint: false }
  const tempo = 60 / period(beats[beats.length >> 1]!)
  const distance = (factor: number) => {
    const octaves = Math.log2(hintBpm / (tempo * factor))
    return Math.abs(octaves - Math.round(octaves))
  }
  const factor = [...LEVEL_FACTORS].sort((x, y) => distance(x) - distance(y))[0]!
  return { factor, fromHint: true }
}

/** Drum envelope weight in the tracking observation (the activation is a probability, 0..1). */
const DRUM_WEIGHT = 1
/** Penalty per squared log-ratio of an interval to the local period (Ellis's "tightness"). */
export const TIGHTNESS = 100

/**
 * Dynamic-programming beat tracking (step 3): the frames maximizing the observation summed over
 * the beats minus TIGHTNESS × log²(interval / period) per interval. `period[i]` is the local period
 * in frames at frame i. Returns frame indices.
 */
export function trackFrames(
  obs: Float32Array,
  period: Float64Array,
  tightness = TIGHTNESS,
): number[] {
  const n = obs.length
  if (n === 0) return []
  const score = new Float64Array(n)
  const back = new Int32Array(n).fill(-1)
  for (let i = 0; i < n; i++) {
    const tau = period[i]!
    let best = -Infinity
    let from = -1
    for (let j = Math.max(0, Math.ceil(i - 2 * tau)); j <= Math.floor(i - tau / 2); j++) {
      const v = score[j]! - tightness * Math.log((i - j) / tau) ** 2
      if (v > best) {
        best = v
        from = j
      }
    }
    score[i] = obs[i]! + (from >= 0 && best > 0 ? best : 0)
    if (from >= 0 && best > 0) back[i] = from
  }
  // The path ends at the best-scoring frame within the last two periods.
  let end = n - 1
  for (let i = Math.max(0, Math.floor(n - 2 * period[n - 1]!)); i < n; i++)
    if (score[i]! > score[end]!) end = i
  const path: number[] = []
  for (let i = end; i >= 0; i = back[i]!) path.push(i)
  return path.reverse()
}

export interface RetrackResult {
  beats: number[]
  level: LevelChoice
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x))

/**
 * Steps 2–3: `beats` are the model's beats after pulse-level consistency (normalizePulse), which
 * give the local period. Beats more than half a period before the model's first beat or after
 * its last are dropped (no clicks over the silence).
 */
export function retrack(
  activation: Activation,
  beats: readonly number[],
  hintBpm?: number,
): RetrackResult | null {
  const period = localPeriod(beats)
  if (!period || beats.length < 4) return null
  const { fps } = activation
  const frames = activation.beat.length
  const env = activation.drums
  const level = chooseLevel(beats, hintBpm)
  const obs = new Float32Array(frames)
  const periods = new Float64Array(frames)
  for (let f = 0; f < frames; f++) {
    obs[f] = sigmoid(activation.beat[f]!) + DRUM_WEIGHT * env[f]!
    periods[f] = (period(f / fps) * fps) / level.factor
  }
  const first = beats[0]! - period(beats[0]!) / level.factor / 2
  const last = beats[beats.length - 1]! + period(beats[beats.length - 1]!) / level.factor / 2
  const logits = activation.beat
  const out = trackFrames(obs, periods)
    .map((f) => {
      // Sub-frame position from the model's peak, when the beat is on one.
      const isPeak =
        logits[f]! >= (logits[f - 1] ?? -Infinity) && logits[f]! >= (logits[f + 1] ?? -Infinity)
      return (isPeak ? refinePeak(logits, f) : f) / fps
    })
    .filter((t) => t >= first && t <= last)
  return { beats: out, level }
}
