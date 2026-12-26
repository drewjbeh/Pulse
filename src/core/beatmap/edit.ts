import { gridClicks } from '../click/events'
import { nearestBeat } from '../waveform/view'
import {
  barBefore,
  countOn,
  countPickup,
  countRegular,
  nextDown,
  partStart,
  recount,
  recountAll,
  regularFrom,
  sectionAt,
} from './bars'
import type { Beat, BeatMap, Meter, Section, TempoMode } from './types'

export { sectionAt }

/**
 * Editing commands (SPEC FR-E3–E6): pure functions from a BeatMap to a new one, so undo is a
 * stack of snapshots (`history.ts`) and every command can be unit-tested.
 *
 * The tracked `beats` are what Follow mode plays and what numbers the bars; `sections` carry the
 * meters and Fixed mode's grids. After a change to beats or meters, bar positions are counted
 * again: from each affected section's first downbeat (`renumberBars`), or from one beat 1 to the
 * next where bars may be uneven (`bars.ts`).
 */

/** A time range, seconds, both ends included. */
export type Range = readonly [number, number]

const inRange = (t: number, range?: Range) =>
  !range || (t >= range[0] - 1e-9 && t <= range[1] + 1e-9)

function sectionEnd(map: BeatMap, index: number): number {
  return map.sections[index + 1]?.start ?? Infinity
}

export interface RenumberOptions {
  /** Only these sections (default: all). */
  sections?: readonly number[]
  /**
   * Keep bar positions before this time and count on from there (an added or deleted beat);
   * without it, each section counts from its first downbeat.
   */
  from?: number
  /** Every beat 1 there is stays one, and the count starts again at it. */
  restart?: boolean
}

/**
 * Bar positions from the sections' meters: within each section, counted from its first downbeat
 * (or its first beat, if it has none); null in beats-only sections.
 */
export function renumberBars(map: BeatMap, options: RenumberOptions = {}): BeatMap {
  const beats: Beat[] = map.beats.map((beat) => ({ ...beat }))
  map.sections.forEach((section, index) => {
    if (options.sections && !options.sections.includes(index)) return
    const from = section.start
    const to = sectionEnd(map, index)
    const members = beats.flatMap((beat, i) =>
      beat.t >= from - 1e-9 && beat.t < to - 1e-9 ? [i] : [],
    )
    if (!members.length) return
    const meter = section.meter?.num ?? null
    if (meter === null) {
      for (const i of members) beats[i]!.barPos = null
      return
    }
    const resume =
      options.from === undefined
        ? -1
        : members.findIndex((i) => beats[i]!.t >= options.from! - 1e-9)
    const before = resume > 0 ? beats[members[resume - 1]!]!.barPos : null
    if (before !== null && before >= 1 && before <= meter) {
      members.slice(resume).forEach((i, k) => {
        beats[i]!.barPos = ((before - 1 + k + 1) % meter) + 1
      })
      return
    }
    const anchorAt = members.findIndex((i) => beats[i]!.barPos === 1)
    let anchor = anchorAt === -1 ? 0 : anchorAt
    members.forEach((i, k) => {
      if (options.restart && k > anchor && beats[i]!.barPos === 1) anchor = k
      beats[i]!.barPos = ((((k - anchor) % meter) + meter) % meter) + 1
    })
  })
  return { ...map, beats }
}

/** Where a section's music starts: its Fixed grid point nearest its first tracked beat. */
function gridStart(map: BeatMap, index: number): number {
  const section = map.sections[index]!
  const end = sectionEnd(map, index)
  const first = map.beats.find((beat) => beat.t >= section.start - 1e-9 && beat.t < end)?.t
  const at = first ?? section.start
  if (!section.bpm || section.offset === undefined) return at
  const period = 60 / section.bpm
  return section.offset + Math.round((at - section.offset) / period) * period
}

/**
 * Changes how the beats are counted (FR-E8): `count` numbers the beats that click. In Follow mode
 * these are the tracked beats. In Fixed mode they are the grid's, also where no beat was tracked,
 * and each tracked beat takes over the number of its click. `clickOf` finds a tracked beat's click.
 */
function onClicks(
  map: BeatMap,
  count: (beats: Beat[], clickOf: (index: number) => number) => void,
): BeatMap {
  const grid = map.mode === 'fixed' ? gridClicks(map) : []
  if (!grid.length) {
    const beats = map.beats.slice()
    count(beats, (index) => index)
    return { ...map, beats }
  }
  const clicks: Beat[] = grid.map(({ t, barPos }) => ({ t, barPos }))
  count(clicks, (index) => grid.findIndex(({ tracked }) => tracked === index))
  const beats = map.beats.slice()
  const heard = new Set<number>()
  grid.forEach(({ tracked }, i) => {
    if (tracked < 0) return
    heard.add(tracked)
    const { barPos } = clicks[i]!
    if (beats[tracked]!.barPos !== barPos) beats[tracked] = { ...beats[tracked]!, barPos }
  })
  // A second beat at the same click isn't heard now, but in Follow mode: never as another beat 1.
  const times = grid.map(({ t }) => t)
  map.beats.forEach((beat, i) => {
    const click = heard.has(i) ? -1 : nearestBeat(times, beat.t, Infinity)
    if (click < 0 || grid[click]!.barPos === clicks[click]!.barPos) return
    const { barPos } = clicks[click]!
    beats[i] = { ...beat, barPos: barPos === 1 ? 2 : barPos }
  })
  return { ...map, beats }
}

/**
 * A beat 1 set or removed by hand is the user's word (`barEdited`) only as long as no other
 * command makes it something else. `said` is the beat the user speaks of now.
 */
function keepWords(before: BeatMap, after: BeatMap, said?: number): BeatMap {
  const was = new Map(before.beats.map((beat) => [beat.t, beat.barPos]))
  const beats = after.beats.map((beat) => {
    if (!beat.barEdited || beat.t === said) return beat
    const same = beat.barPos !== null && (was.get(beat.t) === 1) === (beat.barPos === 1)
    return same ? beat : withWord(beat, false)
  })
  return { ...after, beats }
}

function withWord(beat: Beat, byHand: boolean): Beat {
  if (byHand) return { ...beat, userEdited: true, barEdited: true }
  const plain = { ...beat }
  delete plain.barEdited
  return plain
}

/** When beat 1s move by `delta` beats from beat `first` on, what the user said moves along. */
function moveWords(before: BeatMap, after: BeatMap, delta: 1 | -1, has: (i: number) => boolean) {
  const beats = after.beats.map((beat, i) => {
    const from = has(i - delta) ? before.beats[i - delta] : undefined
    // One outside only changes if a beat 1 came to it.
    const changed = has(i) || (from && before.beats[i]!.barPos !== beat.barPos)
    return changed ? withWord(beat, from?.barEdited ?? false) : beat
  })
  return { ...after, beats }
}

/** Splits the section containing `t` there (no-op at an existing start). Returns the new map. */
export function splitSection(map: BeatMap, t: number): BeatMap {
  const index = sectionAt(map, t)
  const section = map.sections[index]!
  if (Math.abs(section.start - t) < 1e-6 || t <= 0) return map
  const added: Section = { ...section, start: t }
  return {
    ...map,
    sections: [...map.sections.slice(0, index + 1), added, ...map.sections.slice(index + 1)],
  }
}

/** Indices of the sections that lie within `range` after splitting at its ends. */
function sectionsIn(map: BeatMap, range?: Range): number[] {
  if (!range) return map.sections.map((_, i) => i)
  return map.sections.flatMap((section, i) =>
    section.start >= range[0] - 1e-9 && sectionEnd(map, i) <= range[1] + 1e-6 ? [i] : [],
  )
}

/** Splits the sections at a range's ends so the range is whole sections. */
function isolate(map: BeatMap, range?: Range): BeatMap {
  if (!range) return map
  return splitSection(splitSection(map, range[0]), range[1])
}

/**
 * What a range command acts on: the map with the range's ends split into section starts, those
 * sections, and whether a time falls inside.
 */
interface Scope {
  map: BeatMap
  sections: number[]
  has: (t: number) => boolean
}

function rangeScope(map: BeatMap, range?: Range): Scope {
  const split = isolate(map, range)
  return { map: split, sections: sectionsIn(split, range), has: (t) => inRange(t, range) }
}

function sectionScope(map: BeatMap, index: number): Scope {
  const from = map.sections[index]!.start
  const to = sectionEnd(map, index)
  return { map, sections: [index], has: (t) => t >= from - 1e-9 && t < to - 1e-9 }
}

/**
 * ×2 or ×½ (FR-E3), for the whole song or a range. Beats: ×2 adds the midpoint between each
 * pair in the range, and every beat 1 stays one; ×½ keeps every other beat, counting from the
 * range's first downbeat so that regular bars stay where they were. Fixed grids in the range
 * double or halve their tempo.
 */
export function scaleTempo(map: BeatMap, factor: 2 | 0.5, range?: Range): BeatMap {
  const scaled = scaleIn(rangeScope(map, range), factor)
  return range ? scaled : { ...scaled, globalBpm: map.globalBpm * factor }
}

/** ×2 or ×½ of one section (FR-E5), as `scaleTempo` does for a range. */
export function scaleSectionTempo(map: BeatMap, index: number, factor: 2 | 0.5): BeatMap {
  if (!map.sections[index]) return map
  const scaled = scaleIn(sectionScope(map, index), factor)
  return map.sections.length === 1 ? { ...scaled, globalBpm: map.globalBpm * factor } : scaled
}

/** The beats with the midpoint between each pair in the range. */
function withMidpoints({ map, has }: Scope): Beat[] {
  return map.beats.flatMap((beat, i) => {
    const after = map.beats[i + 1]
    const mid = after && (beat.t + after.t) / 2
    if (mid === undefined || !has(beat.t) || !has(mid)) return [beat]
    return [beat, { t: mid, barPos: map.sections[sectionAt(map, mid)]?.meter ? 2 : null }]
  })
}

/**
 * ×2 or ×½ of Fixed grids: which beats go and how they are numbered follows the grid's clicks, as
 * some may have no tracked beat.
 */
function scaleGrids(scope: Scope, factor: 2 | 0.5): BeatMap {
  const { map, sections: scaled } = scope
  const grid = gridClicks(map)
  const inScope = (t: number) => scaled.includes(sectionAt(map, t))
  /** The click in each section that ×½ keeps, with every other one from there. */
  const anchors = new Map<number, number>()
  grid.forEach(({ t, barPos }, i) => {
    const section = sectionAt(map, t)
    const anchor = anchors.get(section)
    if (anchor === undefined || (barPos === 1 && grid[anchor]!.barPos !== 1))
      anchors.set(section, i)
  })
  let beats: Beat[]
  if (factor === 2) beats = withMidpoints(scope)
  else {
    const drop = new Set(map.beats.flatMap(({ t }, i) => (inScope(t) ? [i] : [])))
    grid.forEach(({ t, tracked }, i) => {
      const kept = !inScope(t) || (i - anchors.get(sectionAt(map, t))!) % 2 === 0
      if (kept) drop.delete(tracked)
      else drop.add(tracked)
    })
    beats = map.beats.filter((_, i) => !drop.has(i))
  }
  const sections = map.sections.map((section, i) => {
    if (!scaled.includes(i)) return section
    if (factor === 2) return { ...section, bpm: section.bpm! * 2 }
    return {
      ...section,
      bpm: section.bpm! / 2,
      offset: grid[anchors.get(i) ?? -1]?.t ?? section.offset!,
    }
  })
  const next = { ...map, sections, beats }
  // Where a bar begins: ×2 keeps every beat 1, ×½ counts anew from each section's first.
  const starts =
    factor === 2
      ? grid.filter(({ barPos }) => barPos === 1)
      : [...anchors.values()].sort((a, b) => a - b).map((i) => grid[i]!)
  const times = starts.map(({ t }) => t)
  const numbered = onClicks(next, (clicks) => {
    clicks.forEach((click, i) => {
      if (!inScope(click.t)) return
      clicks[i] = { ...click, barPos: nearestBeat(times, click.t, 1e-3) < 0 ? 2 : 1 }
    })
    const counted = renumberBars({ ...next, beats: clicks }, { sections: scaled, restart: true })
    clicks.splice(0, clicks.length, ...counted.beats)
  })
  return keepWords(map, numbered)
}

function scaleIn(scope: Scope, factor: 2 | 0.5): BeatMap {
  const { map: split, sections: scaled, has } = scope
  const grids = scaled.every((i) => {
    const { bpm, offset } = split.sections[i]!
    return bpm !== undefined && bpm > 0 && offset !== undefined
  })
  if (split.mode === 'fixed' && grids && split.beats.length) return scaleGrids(scope, factor)
  const beats = split.beats
  let next: Beat[]
  if (factor === 2) next = withMidpoints(scope)
  else {
    const inside = beats.flatMap((beat, i) => (has(beat.t) ? [i] : []))
    const firstDown = inside.find((i) => beats[i]!.barPos === 1)
    const start = firstDown === undefined ? 0 : inside.indexOf(firstDown) % 2
    const drop = new Set(inside.filter((_, k) => (k - start) % 2 !== 0))
    next = beats.filter((_, i) => !drop.has(i))
  }
  const renumbered = renumberBars(
    { ...split, beats: next },
    { sections: scaled, restart: factor === 2 },
  )
  const sections = split.sections.map((section, i) => {
    if (!scaled.includes(i) || !section.bpm || section.offset === undefined) return section
    if (factor === 2) return { ...section, bpm: section.bpm * 2 }
    // ×½ keeps every other grid point: the ones on the section's first downbeat.
    const period = 60 / section.bpm
    const down = renumbered.beats.find(
      (beat) =>
        beat.barPos === 1 && beat.t >= section.start - 1e-9 && beat.t < sectionEnd(split, i),
    )
    const offset = down
      ? section.offset + Math.round((down.t - section.offset) / period) * period
      : section.offset
    return { ...section, bpm: section.bpm / 2, offset }
  })
  return keepWords(split, { ...renumbered, sections })
}

/**
 * Moves the downbeat by ±1 beat (FR-E3) in the whole song or a range: every beat 1 moves to its
 * neighbour, so uneven bars keep their lengths. At the ends the bars go on as usual.
 */
export function shiftDownbeat(map: BeatMap, delta: 1 | -1, range?: Range): BeatMap {
  return shiftIn(rangeScope(map, range), delta)
}

/** Moves one section's downbeat by ±1 beat (FR-E5), e.g. after a break that drops a beat. */
export function shiftSectionDownbeat(map: BeatMap, index: number, delta: 1 | -1): BeatMap {
  return map.sections[index] ? shiftIn(sectionScope(map, index), delta) : map
}

function shiftIn({ map: split, sections: affected }: Scope, delta: 1 | -1): BeatMap {
  /** The usual beats per bar, where the beat is one to shift. */
  const numOf = (beat: Beat | undefined) => {
    if (!beat || beat.barPos === null) return null
    const index = sectionAt(split, beat.t)
    return affected.includes(index) ? (split.sections[index]?.meter?.num ?? null) : null
  }
  const shifted = onClicks(split, (beats) => {
    const old = beats.slice()
    old.forEach((beat, i) => {
      const num = numOf(beat)
      if (num === null) return
      const from = old[i - delta]
      const turned = beat.barPos! - delta
      const barPos =
        numOf(from) !== null ? from!.barPos : turned === 0 ? num : turned === num + 1 ? 1 : turned
      beats[i] = { ...beat, barPos }
    })
  })
  const moved = moveWords(split, shifted, delta, (i) => numOf(split.beats[i]) !== null)
  // Where the song's bars begin is the user's word now, no longer a guess (FR-C5).
  return { ...moved, ...(affected.includes(0) && { phaseConfidence: 1 }) }
}

/** Fails, for the user to read, where beats aren't counted in bars. */
function needBars(beat: Beat): void {
  if (beat.barPos === null) throw new Error('There are no bars here yet: choose a meter first.')
}

/** Bars decided from the beat at `index` on: if none begins before it, bar 1 is no guess now. */
const decided = (map: BeatMap, index: number): BeatMap =>
  barBefore(map.beats, index) ? map : { ...map, phaseConfidence: 1 }

/**
 * Makes a beat beat 1, or no longer (FR-E8). Only the bars it ends and begins change: the beats
 * after it count on up to the next beat 1, which stays where it is.
 */
export function toggleDownbeat(map: BeatMap, index: number): BeatMap {
  const beat = map.beats[index]
  if (!beat) return map
  needBars(beat)
  const next = onClicks(map, (beats, clickOf) => {
    const i = clickOf(index)
    if (i < 0) return
    const set = beats[i]!.barPos !== 1
    beats[i] = { ...beats[i]!, barPos: set ? 1 : 2 } // if 2, it is counted below
    if (!set) return recount(map, beats, i)
    countPickupBefore(map, beats, i)
    countOn(map, beats, i + 1, false)
  })
  next.beats[index] = withWord(next.beats[index]!, true)
  return decided(keepWords(map, next, beat.t), index)
}

/**
 * Regular bars from a beat on (FR-E8): it becomes beat 1, and bars of `meter` follow whatever was
 * counted before, up to `until` or else the end of its section. A meter other than the section's
 * makes this stretch a section of its own. After it, the next beat 1 stays where it is.
 */
export function startBars(map: BeatMap, index: number, meter: Meter, until?: number): BeatMap {
  const beat = map.beats[index]
  if (!beat) return map
  const end =
    until !== undefined && until > beat.t ? until + 1e-6 : sectionEnd(map, sectionAt(map, beat.t))
  let after = index + 1
  while (after < map.beats.length && map.beats[after]!.t < end - 1e-9) after++
  // A pickup belongs to the bars it leads into.
  const start = partStart(map.beats, index)
  const pickup = !barBefore(map.beats, index) && index - start < meter.num
  const from = pickup ? start : index

  // Sections begin a little before their first beat (and click), so that it stays in its own
  // when it is moved by a hair.
  const grid = map.mode === 'fixed' ? gridClicks(map) : []
  const lead = (i: number) => {
    const t = Math.min(map.beats[i]!.t, grid.find(({ tracked }) => tracked === i)?.t ?? Infinity)
    return t - Math.max(0, Math.min(0.05, (t - (map.beats[i - 1]?.t ?? 0)) / 4))
  }
  const same = (section: Section) =>
    section.meter?.num === meter.num && section.meter.den === meter.den
  const sectionOf = (in_: BeatMap, i: number) => sectionAt(in_, map.beats[i]!.t)
  let next = map
  if (!map.sections.slice(sectionOf(map, from), sectionOf(map, after - 1) + 1).every(same)) {
    const begins = (i: number) => i === 0 || sectionOf(map, i - 1) !== sectionOf(map, i)
    if (after < map.beats.length && !begins(after)) next = splitSection(next, lead(after))
    if (!begins(from)) next = splitSection(next, lead(from))
    const [first, last] = [sectionOf(next, from), sectionOf(next, after - 1)]
    const sections = next.sections.map((section, i) =>
      i >= first && i <= last ? { ...section, meter } : section,
    )
    next = { ...next, sections }
  }

  const counted = onClicks(next, (beats, clickOf) => {
    const i = clickOf(index)
    if (i < 0) return
    const stop = after < map.beats.length ? clickOf(after) : beats.length
    beats[i] = { ...beats[i]!, barPos: 1 }
    // Also what had no bars until now.
    const rest = stop < 0 ? beats.findIndex(({ t }) => t >= map.beats[after]!.t) : stop
    for (let k = i + 1; k < rest; k++) beats[k] = { ...beats[k]!, barPos: 2 }
    countOn(next, beats, i + 1, true)
    countPickupBefore(next, beats, i)
  })
  if (counted.beats[index]!.barPos !== 1) return map // no click there
  counted.beats[index] = withWord(counted.beats[index]!, true)
  return decided(keepWords(map, counted, beat.t), index)
}

/**
 * Moves every beat 1 from a beat on by ±1 beat (FR-E8), e.g. after a bar with a beat too many:
 * the bar before gets longer or shorter, and the ones after it keep their lengths.
 */
export function shiftBarsFrom(map: BeatMap, index: number, delta: 1 | -1): BeatMap {
  const beat = map.beats[index]
  if (!beat) return map
  needBars(beat)
  const shifted = onClicks(map, (beats, clickOf) => {
    const at = clickOf(index)
    if (at < 0) return
    const last = beats.length - 1
    const downs = beats.flatMap(({ barPos }, i) => (i >= at && barPos === 1 ? [i] : []))
    // The next bar would have begun right after the last beat.
    if (delta === -1 && beats[last]!.barPos === map.sections.at(-1)?.meter?.num)
      downs.push(last + 1)
    const number = (i: number, barPos: number) => {
      if (beats[i] && beats[i].barPos !== null) beats[i] = { ...beats[i], barPos }
    }
    for (const i of downs) number(i, 2)
    for (const i of downs) number(i + delta, 1)
    recountAll(map, beats, Math.max(0, at - 1))
  })
  return decided(
    moveWords(map, shifted, delta, (i) => i >= index),
    index,
  )
}

/** Sets the meter (null: beats only, FR-A7) of one section or all (FR-E3, FR-E5). */
export function setMeter(
  map: BeatMap,
  meter: Meter | null,
  section: number | 'all' = 'all',
): BeatMap {
  const sections = map.sections.map((s, i) =>
    section === 'all' || i === section ? { ...s, meter } : s,
  )
  const options = section === 'all' ? {} : { sections: [section] }
  const next = onClicks({ ...map, sections }, (beats) => {
    const counted = renumberBars({ ...map, sections, beats }, options)
    beats.splice(0, beats.length, ...counted.beats)
  })
  return keepWords(map, next)
}

export const MIN_BPM = 20
export const MAX_BPM = 400

/**
 * Sets the tempo of one section or all (FR-E3, FR-E5). Each grid keeps its first beat and
 * spreads from there; a tempo is a Fixed-mode setting, so the mode switches to Fixed.
 */
export function setBpm(map: BeatMap, bpm: number, section: number | 'all' = 'all'): BeatMap {
  if (!(bpm >= MIN_BPM && bpm <= MAX_BPM)) throw new RangeError(`tempo ${bpm} is out of range`)
  const sections = map.sections.map((s, i) =>
    section === 'all' || i === section ? { ...s, bpm, offset: gridStart(map, i) } : s,
  )
  const globalBpm = section === 'all' ? bpm : map.globalBpm
  return { ...map, sections, mode: 'fixed', globalBpm }
}

/** Nudges everything by `ms` (FR-E3: ±1 ms steps). */
export function nudge(map: BeatMap, ms: number): BeatMap {
  return { ...map, offsetMs: Math.round((map.offsetMs + ms) * 10) / 10 }
}

export function setMode(map: BeatMap, mode: TempoMode): BeatMap {
  return { ...map, mode }
}

/** Beats closer than this to a neighbour are not allowed (a drag can't cross another beat). */
const MIN_GAP_SEC = 0.02

/** Drags beat `index` to `t` (FR-E4), within its neighbours. */
export function moveBeat(map: BeatMap, index: number, t: number): BeatMap {
  const beat = map.beats[index]
  if (!beat) return map
  const low = (map.beats[index - 1]?.t ?? -Infinity) + MIN_GAP_SEC
  const high = (map.beats[index + 1]?.t ?? Infinity) - MIN_GAP_SEC
  const beats = map.beats.slice()
  beats[index] = { ...beat, t: Math.max(0, Math.min(high, Math.max(low, t))), userEdited: true }
  return { ...map, beats }
}

/*
 * After a beat was added or deleted, regular bars move along and stay regular. Where they weren't
 * regular, the beat 1s were placed one by one, by the analysis or the user: the later ones stay
 * where they are, and only the bar with the edit gets longer or shorter. Earlier bars never change.
 */

/** Where the bars move along to: the end of the section at `t` if all from this beat's on are regular. */
function movingUpTo(map: BeatMap, index: number, t: number): number | null {
  const end = sectionEnd(map, sectionAt(map, t))
  return regularFrom(map, index, end) ? end : null
}

/** Numbers from a beat on after an edit: regular bars up to time `end`, or only its bar (null). */
function countAfter(map: BeatMap, beats: Beat[], index: number, end: number | null): void {
  if (index >= beats.length || beats[index]!.barPos === null) return
  if (end === null || !barBefore(beats, index)) {
    if (beats[index]!.barPos !== 1) recount(map, beats, index)
    return
  }
  let stop = index
  while (stop < beats.length && beats[stop]!.t < end - 1e-9) stop++
  countRegular(map, beats, index, stop)
}

/** Adds a beat at `t` (FR-E4); none within 20 ms of an existing one. */
export function addBeat(map: BeatMap, t: number): BeatMap {
  if (map.beats.some((beat) => Math.abs(beat.t - t) < MIN_GAP_SEC) || t < 0) return map
  const at = map.beats.filter((beat) => beat.t < t).length
  const barPos = map.sections[sectionAt(map, t)]?.meter ? 2 : null // counted below
  const beats: Beat[] = map.beats.toSpliced(at, 0, { t, barPos, userEdited: true })
  countAfter(map, beats, at, movingUpTo(map, Math.max(0, at - 1), t))
  return keepWords(map, { ...map, beats })
}

export function deleteBeat(map: BeatMap, index: number): BeatMap {
  const beat = map.beats[index]
  if (!beat) return map
  const beats = map.beats.toSpliced(index, 1)
  const end = movingUpTo(map, index, beat.t)
  const next = beats[index]
  // Without its beat 1, a bar begins a beat later. Before the song's first bar there is only a
  // pickup, and the bars after it stay.
  if (beat.barPos === 1 && next && next.barPos !== null && barBefore(beats, index)) {
    const moved = { ...next, barPos: 1 }
    const said = beat.barEdited && next.barPos !== 1
    beats[index] = said ? withWord(moved, true) : moved
    if (next.barPos !== 1) countAfter(map, beats, index + 1, end)
    return keepWords(map, { ...map, beats }, said ? next.t : undefined)
  }
  countAfter(map, beats, index, end)
  return keepWords(map, { ...map, beats })
}

/**
 * Re-fits the beats in a range as an even grid (FR-E4): the same number of beats, on the
 * least-squares line through them, flagged as edited.
 */
export function refitRange(map: BeatMap, range: Range): BeatMap {
  const inside = map.beats.flatMap((beat, i) => (inRange(beat.t, range) ? [i] : []))
  if (inside.length < 3) return map
  const n = inside.length
  const times = inside.map((i) => map.beats[i]!.t)
  const meanK = (n - 1) / 2
  const meanT = times.reduce((a, b) => a + b, 0) / n
  let sxy = 0
  let sxx = 0
  times.forEach((t, k) => {
    sxy += (k - meanK) * (t - meanT)
    sxx += (k - meanK) ** 2
  })
  const slope = sxy / sxx
  const beats = map.beats.slice()
  inside.forEach((i, k) => {
    beats[i] = { ...beats[i]!, t: meanT + slope * (k - meanK), userEdited: true }
  })
  return { ...map, beats }
}

/**
 * Restores one FR-A9 alternative (a range Pulse re-expressed at the dominant pulse level): the
 * beats as tracked come back for that range, and the alternative is used up.
 */
export function applyAlternative(map: BeatMap, index: number): BeatMap {
  const alternative = map.alternatives?.[index]
  if (!alternative) return map
  const { start, end } = alternative
  const first = map.beats.findIndex((beat) => beat.t >= start - 1e-9)
  const replaced = map.beats.filter((beat) => inRange(beat.t, [start, end]))
  const barPos = map.sections[sectionAt(map, start)]?.meter ? 2 : null // counted below
  const beats: Beat[] = map.beats.filter((beat) => !inRange(beat.t, [start, end]))
  const at = beats.filter((beat) => beat.t < start).length
  const restored = alternative.tracked.map((t) => ({ t, barPos }))
  beats.splice(at, 0, ...restored)
  const alternatives = map.alternatives!.filter((_, i) => i !== index)
  if (barPos !== null && restored.length) {
    const upTo = first < 0 ? null : movingUpTo(map, first, start)
    const counted = (i: number) => {
      if (upTo === null) return countOn(map, beats, i, true)
      const stop = beats.findIndex((beat) => beat.t >= upTo - 1e-9)
      countRegular(map, beats, i, stop < 0 ? beats.length : stop)
    }
    const down = nextDown(beats, at)
    if (replaced[0]?.barPos === 1 || (!barBefore(beats, at) && beats[down]?.barPos !== 1)) {
      // A bar that began here still does.
      beats[at] = { ...beats[at]!, barPos: 1 }
      countPickupBefore(map, beats, at)
      counted(at + 1)
    } else if (barBefore(beats, at)) counted(at)
    else {
      // Before the first bar: back from its beat 1.
      const num = map.sections[sectionAt(map, start)]!.meter!.num
      for (let i = down - 1; i >= partStart(beats, at); i--)
        beats[i] = { ...beats[i]!, barPos: num - ((down - 1 - i) % num) }
    }
  }
  return keepWords(map, { ...map, beats, alternatives })
}

/** Numbers what comes before a part's first beat 1, if this is it. */
function countPickupBefore(map: BeatMap, beats: Beat[], index: number): void {
  if (!barBefore(beats, index)) countPickup(map, beats, index)
}

/**
 * Re-analysis that keeps the user's edits (FR-E6): the fresh analysis everywhere, except that
 * beats the user edited replace any fresh beat within half a beat of them. A beat 1 the user set
 * or removed stays so; a beat that was only moved or added begins a bar if the one it replaces
 * did, and regular bars move along with one that was added, as they did when the user added it.
 * The user's nudge and tempo mode stay as they were.
 */
export function mergeReanalysis(previous: BeatMap, analysed: BeatMap): BeatMap {
  const fresh = { ...analysed, offsetMs: previous.offsetMs, mode: previous.mode }
  const edited = previous.beats
    .filter((beat) => beat.userEdited)
    .map((beat) => (beat.barPos === null ? withWord(beat, false) : beat)) // there were no bars
  if (!edited.length) return fresh
  const period = fresh.globalBpm > 0 ? 60 / fresh.globalBpm : 0.5
  const downs = new Set<Beat>() // the edited beats that begin a bar
  const added = new Set(edited) // those that replace none
  for (const beat of edited) if (beat.barEdited && beat.barPos === 1) downs.add(beat)
  const kept = fresh.beats.filter((beat) => {
    const distance = (e: Beat) => Math.abs(e.t - beat.t)
    const near = edited.reduce((a, b) => (distance(b) < distance(a) ? b : a))
    if (distance(near) >= period / 2) return true
    added.delete(near)
    if (beat.barPos === 1 && !near.barEdited) downs.add(near)
    return false
  })
  const placed = edited.map((beat) => {
    const bars = fresh.sections[sectionAt(fresh, beat.t)]?.meter
    return bars
      ? { ...beat, barPos: downs.has(beat) ? 1 : 2 }
      : { ...withWord(beat, false), barPos: null }
  })
  const beats: Beat[] = [...kept, ...placed].sort((a, b) => a.t - b.t)
  recountAll(fresh, beats)
  for (const beat of added) if (!beat.barEdited) moveAlong(previous, fresh, beats, beat.t)
  return { ...fresh, beats }
}

/**
 * Regular bars of the analysis move along with a beat added at `t`, to the end of the section. A
 * beat 1 the user set or removed on the way stays so. If the bars were counted anew from there
 * on, by `previous`, they no longer moved along.
 */
function moveAlong(previous: BeatMap, fresh: BeatMap, beats: Beat[], t: number): void {
  const at = beats.findIndex((beat) => beat.t === t)
  const before = fresh.beats.filter((beat) => beat.t < t).length - 1
  const end = movingUpTo(fresh, Math.max(0, before), t)
  if (end === null || beats[at]!.barPos === null || !barBefore(beats, at)) return
  const usual = fresh.sections[sectionAt(fresh, t)]!.meter!.num
  let count = beats[at - 1]!.barPos!
  if (count > usual) return // the user made this bar longer
  const times = beats.map((beat) => beat.t)
  for (let i = at; i < beats.length && times[i]! < end - 1e-9; i++) {
    count = (count % usual) + 1
    if (!beats[i]!.barEdited) {
      beats[i] = { ...beats[i]!, barPos: count }
      continue
    }
    const down = previous.beats.find((beat) => beat.t > times[i]! + 1e-9 && beat.barPos === 1)
    if (down && (count - 1 + nearestBeat(times, down.t, Infinity) - i) % usual !== 0) break
  }
  recountAll(fresh, beats, at)
}

/**
 * Picks a tempo chip (FR-E3): ×2 and ×½ of the current tempo re-count the beats too
 * (`scaleTempo`). Any other tempo (×2/3, ×3/2) is re-tracked at that level by `retrack` where the
 * analysis allows it (Beat This!, core/analysis/post/hint.ts `retrackAtTempo`); otherwise it sets
 * the Fixed grid (`setBpm`).
 */
export function applyTempo(
  map: BeatMap,
  bpm: number,
  retrack?: (map: BeatMap, bpm: number) => BeatMap | null,
): BeatMap {
  const ratio = bpm / map.globalBpm
  if (Math.abs(ratio - 2) < 0.04) return { ...scaleTempo(map, 2), globalBpm: bpm }
  if (Math.abs(ratio - 0.5) < 0.01) return { ...scaleTempo(map, 0.5), globalBpm: bpm }
  return retrack?.(map, bpm) ?? setBpm(map, bpm)
}

/** Taps older than this start a new count. */
export const TAP_RESET_SEC = 2

/**
 * Tap tempo (FR-E3): the median interval of the latest run of taps (times in seconds, oldest
 * first), or null before the third tap.
 */
export function tapBpm(taps: readonly number[]): number | null {
  let start = taps.length - 1
  while (start > 0 && taps[start]! - taps[start - 1]! < TAP_RESET_SEC) start--
  const run = taps.slice(Math.max(start, taps.length - 9))
  if (run.length < 3) return null
  const gaps = run
    .slice(1)
    .map((t, i) => t - run[i]!)
    .sort((a, b) => a - b)
  const mid = gaps.length >> 1
  const gap = gaps.length % 2 ? gaps[mid]! : (gaps[mid - 1]! + gaps[mid]!) / 2
  const bpm = 60 / gap
  return bpm >= MIN_BPM && bpm <= MAX_BPM ? Math.round(bpm * 10) / 10 : null
}
