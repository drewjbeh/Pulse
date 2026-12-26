import type { Beat, BeatMap, Meter } from './types'

/**
 * Counting beats into bars where the bars may be uneven (SPEC FR-E8). A bar runs from one beat 1
 * to the next, however many beats that is; the meter only says how many are usual. So the beat 1s
 * are what an edit changes, and the numbers between them follow.
 *
 * The functions that number beats change the array they are given, never the beats in it.
 */

const EPS = 1e-9

type Sections = Pick<BeatMap, 'sections'>

/** Index of the section that `t` falls in (sections are sorted by start; the first starts at 0). */
export function sectionAt(map: Sections, t: number): number {
  let index = 0
  map.sections.forEach((section, i) => {
    if (section.start <= t + EPS) index = i
  })
  return index
}

/** The meter most beats are in; null if that is none. */
export function mainMeter(map: BeatMap): Meter | null {
  const counts = map.sections.map(() => 0)
  for (const beat of map.beats) counts[sectionAt(map, beat.t)]!++
  const same = (a: Meter | null, b: Meter | null) => a?.num === b?.num && a?.den === b?.den
  const total = (meter: Meter | null) =>
    counts.reduce((sum, n, i) => (same(map.sections[i]!.meter, meter) ? sum + n : sum), 0)
  let best = map.sections[0]?.meter ?? null
  for (const { meter } of map.sections) if (total(meter) > total(best)) best = meter
  return best
}

/** The beats per bar usual at a beat; 4 without bars. */
const usualAt = (map: Sections, t: number) => map.sections[sectionAt(map, t)]?.meter?.num ?? 4

/**
 * Counts on from the beat before `index` up to the next beat 1 (or a part without bars). `wrap`
 * starts a new bar after the usual number of beats; without it the bar gets as long as it is.
 */
export function countOn(map: Sections, beats: Beat[], index: number, wrap: boolean): void {
  for (let i = Math.max(1, index); i < beats.length; i++) {
    const [before, beat] = [beats[i - 1]!, beats[i]!]
    if (before.barPos === null || beat.barPos === null || beat.barPos === 1) return
    // The bar's own meter: after a stretch in 3, beat 4 is the next bar's first.
    const full = wrap && before.barPos >= usualAt(map, before.t)
    beats[i] = { ...beat, barPos: full ? 1 : before.barPos + 1 }
  }
}

/** Regular bars from the beat before `index` on, whatever was counted up to `end`. */
export function countRegular(map: Sections, beats: Beat[], index: number, end: number): void {
  for (let i = index; i < end; i++)
    if (beats[i]!.barPos !== null) beats[i] = { ...beats[i]!, barPos: 2 }
  countOn(map, beats, index, true)
}

/** Whether a bar begins before this beat: not in a pickup, nor right after a part without bars. */
export function barBefore(beats: readonly Beat[], index: number): boolean {
  for (let i = index - 1; i >= 0 && beats[i]!.barPos !== null; i--)
    if (beats[i]!.barPos === 1) return true
  return false
}

/** The first of the beats counted together with this one: no part without bars in between. */
export function partStart(beats: readonly Beat[], index: number): number {
  let first = index
  while (first > 0 && beats[first - 1]!.barPos !== null) first--
  return first
}

/** The next beat 1 at or after a beat, or where its part ends. */
export function nextDown(beats: readonly Beat[], index: number): number {
  let down = index
  while (down < beats.length && beats[down]!.barPos !== null && beats[down]!.barPos !== 1) down++
  return down
}

/**
 * Numbers the beats before a part's first beat 1, which is at `down`: as the last ones of a bar.
 * If they are a whole bar or more they count from 2 instead, as none of them is a beat 1.
 */
export function countPickup(map: Sections, beats: Beat[], down: number): void {
  const first = partStart(beats, down)
  for (let i = first; i < down; i++) {
    const beat = beats[i]!
    const num = usualAt(map, beat.t)
    beats[i] = { ...beat, barPos: down - first < num ? num - (down - i) + 1 : i - first + 2 }
  }
}

/** Numbers again from a beat that isn't a beat 1 up to the next one. */
export function recount(map: Sections, beats: Beat[], index: number): void {
  if (barBefore(beats, index)) countOn(map, beats, index, false)
  else countPickup(map, beats, nextDown(beats, index))
}

/** Numbers the beats from `from` on by the beat 1s among them. */
export function recountAll(map: Sections, beats: Beat[], from = 0): void {
  if (beats[from]?.barPos !== 1) recount(map, beats, from)
  for (let i = from; i < beats.length; i++) {
    if (beats[i]!.barPos !== 1) continue
    if (!barBefore(beats, i)) countPickup(map, beats, i)
    countOn(map, beats, i + 1, false)
  }
}

/**
 * Whether the bars from the one with beat `index` on all have the usual number of beats, up to
 * time `end`. The last one may be cut short.
 */
export function regularFrom(map: BeatMap, index: number, end: number): boolean {
  const { beats } = map
  let first = index
  while (first > 0 && beats[first]!.barPos !== 1 && beats[first - 1]!.barPos !== null) first--
  for (let i = first + 1; i < beats.length && beats[i]!.t < end - EPS; i++) {
    const [before, now] = [beats[i - 1]!.barPos, beats[i]!.barPos]
    if (before === null || now === null) return false
    if (now !== (before % usualAt(map, beats[i - 1]!.t)) + 1) return false
  }
  return true
}
