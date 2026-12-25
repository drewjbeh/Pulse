import type { Beat, BeatMap, Meter, Section, TempoMode } from './types'

/**
 * Editing commands (SPEC FR-E3–E6): pure functions from a BeatMap to a new one, so undo is a
 * stack of snapshots (`history.ts`) and every command can be unit-tested.
 *
 * The tracked `beats` are what Follow mode plays and what numbers the bars; `sections` carry the
 * meters and Fixed mode's grids. After a change to beats or meters, bar positions are counted
 * again (`renumberBars`): from the edit on for an added or deleted beat, otherwise from each
 * affected section's first downbeat.
 */

/** A time range, seconds, both ends included. */
export type Range = readonly [number, number]

const inRange = (t: number, range?: Range) =>
  !range || (t >= range[0] - 1e-9 && t <= range[1] + 1e-9)

/** Index of the section that `t` falls in (sections are sorted by start; the first starts at 0). */
export function sectionAt(map: BeatMap, t: number): number {
  let index = 0
  map.sections.forEach((section, i) => {
    if (section.start <= t + 1e-9) index = i
  })
  return index
}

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
    const anchor = anchorAt === -1 ? 0 : anchorAt
    members.forEach((i, k) => {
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
 * pair in the range; ×½ keeps every other beat, counting from the range's first downbeat so the
 * bars stay where they were. Fixed grids in the range double or halve their tempo.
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

function scaleIn({ map: split, sections: scaled, has }: Scope, factor: 2 | 0.5): BeatMap {
  const beats = split.beats
  let next: Beat[]
  if (factor === 2) {
    next = []
    beats.forEach((beat, i) => {
      next.push(beat)
      const after = beats[i + 1]
      const mid = after && (beat.t + after.t) / 2
      if (mid !== undefined && has(beat.t) && has(mid)) next.push({ t: mid, barPos: null })
    })
  } else {
    const inside = beats.flatMap((beat, i) => (has(beat.t) ? [i] : []))
    const firstDown = inside.find((i) => beats[i]!.barPos === 1)
    const start = firstDown === undefined ? 0 : inside.indexOf(firstDown) % 2
    const drop = new Set(inside.filter((_, k) => (k - start) % 2 !== 0))
    next = beats.filter((_, i) => !drop.has(i))
  }
  const renumbered = renumberBars({ ...split, beats: next }, { sections: scaled })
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
  return { ...renumbered, sections }
}

/**
 * Moves the downbeat by ±1 beat (FR-E3) in the whole song or a range: every bar position in the
 * affected sections turns by one.
 */
export function shiftDownbeat(map: BeatMap, delta: 1 | -1, range?: Range): BeatMap {
  return shiftIn(rangeScope(map, range), delta)
}

/** Moves one section's downbeat by ±1 beat (FR-E5), e.g. after a break that drops a beat. */
export function shiftSectionDownbeat(map: BeatMap, index: number, delta: 1 | -1): BeatMap {
  return map.sections[index] ? shiftIn(sectionScope(map, index), delta) : map
}

function shiftIn({ map: split, sections: affected }: Scope, delta: 1 | -1): BeatMap {
  const beats = split.beats.map((beat) => {
    const index = sectionAt(split, beat.t)
    const meter = split.sections[index]?.meter?.num
    if (!affected.includes(index) || !meter || beat.barPos === null) return beat
    return { ...beat, barPos: ((((beat.barPos - 1 - delta) % meter) + meter) % meter) + 1 }
  })
  // Where the song's bars begin is the user's word now, no longer a guess (FR-C5).
  return { ...split, beats, ...(affected.includes(0) && { phaseConfidence: 1 }) }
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
  return renumberBars({ ...map, sections }, section === 'all' ? {} : { sections: [section] })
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

/** Adds a beat at `t` (FR-E4); none within 20 ms of an existing one. */
export function addBeat(map: BeatMap, t: number): BeatMap {
  if (map.beats.some((beat) => Math.abs(beat.t - t) < MIN_GAP_SEC) || t < 0) return map
  const beats = [...map.beats, { t, barPos: null, userEdited: true }].sort((a, b) => a.t - b.t)
  return renumberBars({ ...map, beats }, { sections: [sectionAt(map, t)], from: t })
}

export function deleteBeat(map: BeatMap, index: number): BeatMap {
  const beat = map.beats[index]
  if (!beat) return map
  return renumberBars(
    { ...map, beats: map.beats.filter((_, i) => i !== index) },
    { sections: [sectionAt(map, beat.t)], from: beat.t },
  )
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
  const kept = map.beats.filter((beat) => !inRange(beat.t, [alternative.start, alternative.end]))
  const restored = alternative.tracked.map((t) => ({ t, barPos: null }))
  const beats = [...kept, ...restored].sort((a, b) => a.t - b.t)
  const alternatives = map.alternatives!.filter((_, i) => i !== index)
  return renumberBars(
    { ...map, beats, alternatives },
    { sections: [sectionAt(map, alternative.start)], from: alternative.start },
  )
}

/**
 * Re-analysis that keeps the user's edits (FR-E6): the fresh analysis everywhere, except that
 * beats the user edited replace any fresh beat within half a beat of them. The user's nudge and
 * tempo mode stay as they were.
 */
export function mergeReanalysis(previous: BeatMap, analysed: BeatMap): BeatMap {
  const fresh = { ...analysed, offsetMs: previous.offsetMs, mode: previous.mode }
  const edited = previous.beats.filter((beat) => beat.userEdited)
  if (!edited.length) return fresh
  const period = fresh.globalBpm > 0 ? 60 / fresh.globalBpm : 0.5
  const kept = fresh.beats.filter(
    (beat) => !edited.some((e) => Math.abs(e.t - beat.t) < period / 2),
  )
  const beats = [...kept, ...edited].sort((a, b) => a.t - b.t)
  return renumberBars({ ...fresh, beats })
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
