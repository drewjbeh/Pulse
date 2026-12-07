/**
 * Quick accuracy metrics for the benchmark page and unit tests, following mir_eval's conventions
 * (SPEC §9.1). The M2 benchmark scores with mir_eval itself; this is for fast in-app feedback.
 */

export interface BeatScore {
  fMeasure: number
  precision: number
  recall: number
}

/**
 * Beat F-measure with a ±70 ms window. Like mir_eval, beats in the first 5 s are ignored, and
 * each reference beat can be matched by at most one estimated beat.
 */
export function beatFMeasure(
  estimated: readonly number[],
  reference: readonly number[],
  { toleranceSec = 0.07, skipFirstSec = 5 } = {},
): BeatScore {
  const est = estimated.filter((t) => t >= skipFirstSec)
  const ref = reference.filter((t) => t >= skipFirstSec)
  if (est.length === 0 || ref.length === 0) return { fMeasure: 0, precision: 0, recall: 0 }

  // Both lists are sorted, so a two-pointer sweep gives a one-to-one matching.
  let matches = 0
  let i = 0
  let j = 0
  while (i < est.length && j < ref.length) {
    const difference = est[i]! - ref[j]!
    if (Math.abs(difference) <= toleranceSec) {
      matches++
      i++
      j++
    } else if (difference < 0) {
      i++
    } else {
      j++
    }
  }
  const precision = matches / est.length
  const recall = matches / ref.length
  const fMeasure = matches === 0 ? 0 : (2 * precision * recall) / (precision + recall)
  return { fMeasure, precision, recall }
}

/** Tempo of a beat list from its median inter-beat interval: the reference for drifting tracks. */
export function medianTempo(beats: readonly number[]): number {
  const intervals = beats
    .slice(1)
    .map((t, i) => t - beats[i]!)
    .sort((a, b) => a - b)
  if (intervals.length === 0) return 0
  const mid = Math.floor(intervals.length / 2)
  const median =
    intervals.length % 2 === 1 ? intervals[mid]! : (intervals[mid - 1]! + intervals[mid]!) / 2
  return 60 / median
}

export interface TempoScore {
  /** Within 4% of the reference. */
  acc1: boolean
  /** Within 4% of the reference or of ×2, ×½, ×3, ×⅓ of it (octave errors allowed). */
  acc2: boolean
}

export function tempoAccuracy(
  estimatedBpm: number,
  referenceBpm: number,
  tolerance = 0.04,
): TempoScore {
  const within = (factor: number) =>
    Math.abs(estimatedBpm - referenceBpm * factor) <= tolerance * referenceBpm * factor
  return { acc1: within(1), acc2: [1, 2, 0.5, 3, 1 / 3].some(within) }
}
