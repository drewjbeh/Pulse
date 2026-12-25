import type { PlayedBeat } from '../click/events'
import { lowerBound } from '../waveform/view'

/**
 * The beat that sounds at a time, for the beat lamps and the stage view: the last one at or
 * before `t`. −1 before the first beat, and in a break: once a beat is overdue by far, nothing
 * is lit. `times` are the beats' times.
 */
export function beatAt(times: readonly number[], t: number): number {
  // A playhead put on a beat may land a rounding error before it.
  const index = lowerBound(times, t + 1e-3) - 1
  if (index < 0) return -1
  // Around it, the longer of two middle ones: beats of two tempo sections can nearly coincide.
  const first = Math.max(1, index - 3)
  const gaps = times.slice(first, index + 5).map((time, i) => time - times[first + i - 1]!)
  if (!gaps.length) return index
  const usual = gaps.sort((a, b) => a - b)[gaps.length >> 1]!
  return t - times[index]! > 1.75 * usual ? -1 : index
}

/** How many beats the bar of beat `index` has: as counted, so also right for a longer bar. */
export function beatsInBar(played: readonly PlayedBeat[], index: number, usual: number): number {
  let last = index
  while ((played[last + 1]?.barPos ?? 0) > (played[last]?.barPos ?? Infinity)) last++
  return Math.max(usual, played[last]?.barPos ?? 0)
}

/** What to count for a count-in's beats: their places in the bar, or 1 to 4 without bars. */
export const countInNumbers = (beats: readonly PlayedBeat[]): number[] =>
  beats.map((beat, i) => beat.barPos ?? (i % 4) + 1)

/** How many of the count-in's clicks have sounded at `at`; null a beat after the last one. */
export function countedAt(clicks: ArrayLike<number>, at: number): number | null {
  const last = clicks.length - 1
  if (last < 0) return null
  const beat = last > 0 ? clicks[last]! - clicks[last - 1]! : Infinity
  return at >= clicks[last]! + beat - 1 ? null : lowerBound(clicks, at + 1)
}
