import { median } from '../audio/alignment'
import { sectionAt } from '../beatmap/edit'
import type { BeatMap, Meter, PracticeSettings } from '../beatmap/types'
import type { ClickEvent, PlayedBeat } from '../click/events'
import { beatsInBar, countInNumbers } from './now'
import type { LoopFrames } from './timeline'

/**
 * Loops and count-ins on the song's bars (SPEC FR-P1, FR-P3); on its beats where a section has no
 * bars (FR-A7). Times are seconds as played, the user's nudge included.
 */

export interface LoopRegion {
  start: number
  end: number
}

/** The meter where this beat is played; null without bars. */
export function meterAt(map: BeatMap, beat: PlayedBeat): Meter | null {
  if (beat.barPos === null) return null
  // Sections are in tracked time, without the nudge; a grid beat may round to just before one.
  return map.sections[sectionAt(map, beat.t - map.offsetMs / 1000 + 1e-3)]?.meter ?? null
}

/** A bar that doesn't have the meter's number of beats (FR-E8). */
export interface UnevenBar {
  /** Its beat 1 among the played beats. */
  index: number
  beats: number
}

/** The uneven bars, but not a pickup or the end of a part, which may be cut short. */
export function unevenBars(map: BeatMap, played: readonly PlayedBeat[]): UnevenBar[] {
  const out: UnevenBar[] = []
  let start = -1
  played.forEach(({ barPos }, i) => {
    if (barPos === null) start = -1
    if (barPos !== 1) return
    if (start >= 0 && i - start !== beatsPerBar(map, played[start]!))
      out.push({ index: start, beats: i - start })
    start = i
  })
  return out
}

/** Beats per bar where this beat is played; null without bars. */
const beatsPerBar = (map: BeatMap, beat: PlayedBeat) => meterAt(map, beat)?.num ?? null

/** Where a loop can start or end: downbeats, every beat without bars, and the last bar's end. */
export function loopPoints(
  map: BeatMap,
  played: readonly PlayedBeat[],
  duration: number,
): number[] {
  const points = played.filter(startsBar).map((beat) => beat.t)
  const last = played.at(-1)
  const previous = played.at(-2)
  if (last && previous) {
    const end = last.t + (last.t - previous.t)
    // Only a whole bar: with 3 of 4 beats left, looping would skip one.
    const whole = last.barPos === beatsPerBar(map, last)
    if (whole && end <= duration) points.push(end)
  }
  return points
}

/** A downbeat, or any beat where there are no bars. */
const startsBar = (beat: PlayedBeat) => beat.barPos === null || beat.barPos === 1

const nearest = (points: readonly number[], t: number) => {
  let best = 0
  points.forEach((point, i) => {
    if (Math.abs(point - t) < Math.abs(points[best]! - t)) best = i
  })
  return best
}

/**
 * The loop played for a region the user chose: its ends moved to the nearest loop points, one bar
 * (or beat) at least. The region itself is kept, so that after an edit of the beats the loop
 * snaps to them anew. Null if the song has no bar to loop.
 */
export function snapLoop(points: readonly number[], region: LoopRegion): LoopRegion | null {
  if (points.length < 2) return null
  let first = nearest(points, region.start)
  let last = nearest(points, region.end)
  if (first === last) {
    // Less than a bar: the one that holds more of it.
    const inside = (i: number) =>
      Math.max(0, Math.min(region.end, points[i + 1]!) - Math.max(region.start, points[i]!))
    if (first === points.length - 1 || (first > 0 && inside(first - 1) > inside(first))) first--
    else last++
  }
  return { start: points[first]!, end: points[last]! }
}

/** The loop to begin with when none was chosen: 4 bars (or beats) from the one at `t` on. */
export function loopFrom(points: readonly number[], t: number): LoopRegion | null {
  if (points.length < 2) return null
  const first = Math.min(pointBefore(points, t), points.length - 2)
  return { start: points[first]!, end: points[Math.min(first + 4, points.length - 1)]! }
}

/** Tapping a little early still means this bar. */
const EARLY_SEC = 0.1

/** Index of the last loop point at or before `t`, or the first one. */
function pointBefore(points: readonly number[], t: number): number {
  return Math.max(
    0,
    points.findLastIndex((point) => point <= t + EARLY_SEC),
  )
}

/** A snapped loop in whole frames of the song; null if nothing of it is inside the song. */
export function loopFrames(loop: LoopRegion, rate: number, songFrames: number): LoopFrames | null {
  // A bar nudged to before 0 begins with silence: cut off, its downbeat would be missing.
  const start = Math.round(loop.start * rate)
  const end = Math.min(songFrames, Math.round(loop.end * rate))
  return end > start ? { start, end } : null
}

/** "4 bars", "1 beat": the length of a snapped loop. */
export function loopLength(played: readonly PlayedBeat[], loop: LoopRegion): string {
  const inside = played.filter((beat) => beat.t >= loop.start - 1e-6 && beat.t < loop.end - 1e-6)
  const bars = inside.filter((beat) => beat.barPos === 1).length
  const [count, unit] = bars ? [bars, 'bar'] : [inside.length, 'beat']
  return `${count} ${unit}${count === 1 ? '' : 's'}`
}

/** Where playback starts, and the clicks that lead into it. */
export interface StartPlan {
  from: number
  /** May start before `from`, and before 0. */
  countIn: ClickEvent[]
  /** What to count with each of these clicks. */
  numbers: number[]
}

/** The usual time between beats over `count` beats from this one on (or up to it, at the end). */
function beatPeriod(played: readonly PlayedBeat[], index: number, count: number): number {
  const until = Math.min(index + count, played.length - 1)
  const from = Math.min(index, until - 1)
  // The median: two tempo sections can place their grids' beats almost on top of each other.
  return median(played.slice(from + 1, until + 1).map((beat, i) => beat.t - played[from + i]!.t))
}

/** The kind of click a beat gets (FR-C5). */
export const clickKind = ({ barPos }: PlayedBeat, accentDownbeat: boolean) =>
  accentDownbeat && barPos === 1 ? 'downbeat' : 'beat'

/** `countInBeats` as clicks. */
export function startPlan(
  position: number,
  settings: Pick<PracticeSettings, 'countInBars'>,
  loop: LoopRegion | null,
  map: BeatMap,
  played: readonly PlayedBeat[],
  accentDownbeat: boolean,
): StartPlan {
  const { from, beats } = countInBeats(position, settings, loop, map, played)
  return {
    from,
    countIn: beats.map((beat) => ({ t: beat.t, kind: clickKind(beat, accentDownbeat) })),
    numbers: countInNumbers(beats),
  }
}

/**
 * The start for pressing Play at `position`. With a loop, a position outside it moves to its
 * start. With a count-in, playback starts on the bar at `position` (or the beat, without bars),
 * so the count leads into beat 1: `countInBars` bars in that bar's meter, or 4 beats each, at the
 * tempo that follows. Before the song's first beat, or in a break without beats, the count leads
 * into the next beat, over the music if that is further away; after the last one, into
 * `position` itself.
 */
export function countInBeats(
  position: number,
  { countInBars }: Pick<PracticeSettings, 'countInBars'>,
  loop: LoopRegion | null,
  map: BeatMap,
  played: readonly PlayedBeat[],
): { from: number; beats: PlayedBeat[] } {
  let from = loop && !(position >= loop.start && position < loop.end) ? loop.start : position
  if (!countInBars || played.length < 2) return { from, beats: [] }

  const barIndex = played.findLastIndex((beat) => startsBar(beat) && beat.t <= from + EARLY_SEC)
  const bar = played[barIndex]
  if (bar) {
    const beats = beatsPerBar(map, bar)
    const inBeats = beats ? beatsInBar(played, barIndex, beats) : 1
    const length = inBeats * beatPeriod(played, barIndex, beats ?? 4)
    const inBar = from <= bar.t + 1.5 * length // with some slack for an uneven one
    if (loop && (!inBar || bar.t >= loop.end - 1e-6)) from = loop.start
    else if (inBar) from = bar.t
  }
  const index = played.findIndex((beat) => beat.t >= from - 1e-6)
  const last = played.length - 1
  const target = index === -1 ? { t: from, barPos: played[last]!.barPos && 1 } : played[index]!
  const num = beatsPerBar(map, target)
  const count = countInBars * (num ?? 4)
  const period = beatPeriod(played, index === -1 ? last : index, num ?? 4)
  const beats = Array.from({ length: count }, (_, i): PlayedBeat => {
    const before = count - i
    const barPos = num && ((((target.barPos! - 1 - before) % num) + num) % num) + 1
    return { t: target.t - before * period, barPos }
  })
  return { from, beats }
}
