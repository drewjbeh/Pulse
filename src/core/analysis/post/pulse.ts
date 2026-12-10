import type { PulseAlternative } from '../../beatmap/types'

/**
 * Pulse-level consistency (SPEC FR-A9). Beat trackers jump between metrical levels within a
 * song: a half-time breakdown counted at half speed, blast beats at double speed, a dotted feel
 * at 3/2. This finds runs of beats whose interval sits at such a ratio to the song's dominant
 * interval and re-expresses them at the dominant level. Beats are interpolated between, or
 * dropped from, tracked beats that land on the dominant grid; nothing is invented from nothing.
 *
 * The same pass repairs single tracking slips: a missed beat is a run of one ×2 interval (filled
 * at the midpoint), a spurious beat a run of two ×½ intervals (dropped). Runs long enough to be
 * a musical choice are kept as alternatives the user can restore for that range (FR-E3).
 */

/** Interval ratios to the dominant level that count as another pulse level. */
const LEVELS = [2, 0.5, 1.5, 2 / 3] as const
/** How far (as a ratio) an interval may be from a level and still count as on it. */
const TOLERANCE = 1.1
/** A beat is on the dominant grid if it lies within this share of an interval of a grid point. */
const ON_GRID = 0.25
/** Runs covering at least this many dominant beats are kept as alternatives (about a bar). */
const ALTERNATIVE_MIN_BEATS = 4

/** A range the tracker counted at another pulse level (see BeatMap.alternatives). */
export type PulseRun = PulseAlternative

export interface PulseResult {
  beats: number[]
  /** The dominant beat interval, seconds. */
  interval: number
  /** Runs re-expressed at the dominant level that are long enough to be offered back. */
  alternatives: PulseRun[]
}

const near = (ratio: number, level: number) =>
  ratio < level * TOLERANCE && ratio > level / TOLERANCE

/** The interval that covers the most time, within ±6%, refined to the median of its members. */
export function dominantInterval(intervals: readonly number[]): number {
  const sorted = [...intervals].filter((i) => i > 0).sort((a, b) => a - b)
  if (sorted.length === 0) return 0
  // Sliding window over the sorted intervals: the window [i, j) holds those within ±6% of sorted[i]·1.06.
  let best = 0
  let bestFrom = 0
  let bestTo = 0
  let sum = 0
  let j = 0
  for (let i = 0; i < sorted.length; i++) {
    const limit = sorted[i]! * 1.06 * 1.06
    while (j < sorted.length && sorted[j]! <= limit) sum += sorted[j++]!
    if (sum > best) {
      best = sum
      bestFrom = i
      bestTo = j
    }
    sum -= sorted[i]!
  }
  const members = sorted.slice(bestFrom, bestTo)
  return members[Math.floor(members.length / 2)]!
}

/** Splits the span from `from` to `to` into `count` equal intervals (both ends excluded). */
function fill(out: number[], from: number, to: number, count: number) {
  for (let k = 1; k < count; k++) out.push(from + ((to - from) * k) / count)
}

export function normalizePulse(beats: readonly number[]): PulseResult {
  if (beats.length < 4) return { beats: [...beats], interval: 0, alternatives: [] }
  const intervals = beats.slice(1).map((t, i) => t - beats[i]!)
  const d = dominantInterval(intervals)
  const level = intervals.map((interval) => LEVELS.find((l) => near(interval / d, l)) ?? 1)

  const out: number[] = [beats[0]!]
  const alternatives: PulseRun[] = []
  let i = 0
  while (i < intervals.length) {
    if (level[i] === 1) {
      out.push(beats[i + 1]!)
      i++
      continue
    }
    // A run of intervals at the same other level: beats[i] … beats[end].
    const factor = level[i]!
    let end = i
    while (end < intervals.length && level[end] === factor) end++
    // Re-grid between anchors: tracked beats a whole number of dominant intervals apart.
    let anchor = beats[i]!
    for (let j = i + 1; j <= end; j++) {
      const steps = (beats[j]! - anchor) / d
      const whole = Math.round(steps)
      if (j === end || (whole >= 1 && Math.abs(steps - whole) <= ON_GRID)) {
        fill(out, anchor, beats[j]!, Math.max(1, whole))
        out.push(beats[j]!)
        anchor = beats[j]!
      }
    }
    const tracked = beats.slice(i, end + 1)
    if ((tracked.at(-1)! - tracked[0]!) / d >= ALTERNATIVE_MIN_BEATS)
      alternatives.push({ start: tracked[0]!, end: tracked.at(-1)!, factor, tracked })
    i = end
  }
  return { beats: out, interval: d, alternatives }
}
