import { sectionAt } from '../beatmap/bars'
import type { BeatMap, TempoMode } from '../beatmap/types'
import { nearestBeat } from '../waveform/view'

/**
 * What the click plays (SPEC FR-A2, FR-C3, FR-C5): the beats of the chosen tempo mode, then the
 * click events with accents and subdivisions.
 */

export interface PlayedBeat {
  /** Seconds in the source audio. */
  t: number
  /** 1 = downbeat; null with beats only. */
  barPos: number | null
}

/**
 * The beats the click follows. Follow mode: the tracked beats. Fixed mode: each section's
 * constant grid (`offset + k · 60/bpm`), from its start to the next section's, kept within the
 * tracked beats (no click over a silent intro or after the end). Bar positions come from the
 * nearest tracked beat, and run on through gaps. The user's nudge (`offsetMs`, FR-E3) moves all
 * of them.
 */
export function playedBeats(map: BeatMap, mode: TempoMode = map.mode): PlayedBeat[] {
  const shift = map.offsetMs / 1000
  const beats = gridBeats(map, mode)
  return shift ? beats.map((beat) => ({ ...beat, t: beat.t + shift })) : beats
}

function gridBeats(map: BeatMap, mode: TempoMode): PlayedBeat[] {
  if (mode === 'follow' || map.sections.length === 0 || map.beats.length === 0)
    return map.beats.map(({ t, barPos }) => ({ t, barPos }))
  return gridClicks(map).map(({ t, barPos }) => ({ t, barPos }))
}

export interface GridClick extends PlayedBeat {
  /** The tracked beat it has its place in the bar from; −1 if it clicks where none was tracked. */
  tracked: number
}

/** Fixed mode's clicks, without the user's nudge. */
export function gridClicks(map: BeatMap): GridClick[] {
  const tracked = map.beats
  if (!tracked.length) return []
  const out: (GridClick & { beatsPerBar: number | null })[] = []
  const first = tracked[0]!.t
  const last = tracked.at(-1)!.t
  let nearest = 0
  map.sections.forEach((section, index) => {
    if (!(section.bpm && section.bpm > 0) || section.offset === undefined) return
    const period = 60 / section.bpm
    const from = Math.max(section.start, first - period / 2)
    const to = Math.min(map.sections[index + 1]?.start ?? Infinity, last + period / 2)
    const beatsPerBar = section.meter?.num ?? null
    // A click at the very start of a section is that one's only, whatever the rounding.
    for (let k = Math.ceil((from - 1e-9 - section.offset) / period); ; k++) {
      const t = section.offset + k * period
      if (t >= to - 1e-9) break
      while (
        nearest + 1 < tracked.length &&
        Math.abs(tracked[nearest + 1]!.t - t) <= Math.abs(tracked[nearest]!.t - t)
      )
        nearest++
      const near = tracked[nearest]!
      const found = Math.abs(near.t - t) < period / 2
      out.push({
        t,
        barPos: found && beatsPerBar !== null ? near.barPos : null,
        tracked: found ? nearest : -1,
        beatsPerBar,
      })
    }
  })
  // Where no beat was tracked: back from the next one to its beat 1, else on from the last one. A
  // full bar right before a beat 1 gets longer: a bar of one beat is not what's there.
  for (let i = out.length - 2; i >= 0; i--) {
    const next = out[i + 1]!.barPos
    const click = out[i]!
    if (click.beatsPerBar !== null && click.barPos === null && next !== null && next > 1)
      click.barPos = next - 1
  }
  return out.map(({ t, barPos, tracked, beatsPerBar }, i) => {
    if (beatsPerBar !== null && barPos === null) {
      const before = i > 0 ? out[i - 1]!.barPos : null
      const longer = before !== null && before >= beatsPerBar && out[i + 1]?.barPos === 1
      barPos = longer ? before + 1 : before === null ? 1 : (before % beatsPerBar) + 1
      out[i]!.barPos = barPos
    }
    return { t, barPos, tracked }
  })
}

/**
 * The tracked beat that a played beat, at `t`, has its place in the bar from: itself in Follow
 * mode, the nearest one in Fixed mode. −1 if the grid clicks there without one.
 */
export function trackedBeat(map: BeatMap, t: number): number {
  const at = t - map.offsetMs / 1000
  const bpm = map.mode === 'fixed' ? map.sections[sectionAt(map, at)]?.bpm : undefined
  const times = map.beats.map((beat) => beat.t)
  return nearestBeat(times, at, bpm ? 30 / bpm : 1e-3)
}

export type ClickKind = 'downbeat' | 'beat' | 'subdivision'

export interface ClickEvent {
  t: number
  kind: ClickKind
}

export interface ClickEventOptions {
  /** Clicks per beat: 1 (none), 2 (8ths), 3 (triplets), 4 (16ths). */
  subdivision: 1 | 2 | 3 | 4
  /** FR-C5: beat 1 of each bar uses the accent; off, every beat is a plain beat. */
  accentDownbeat: boolean
}

/** Click events in time order, subdivisions spaced evenly between neighbouring beats (FR-C3). */
export function clickEvents(
  beats: readonly PlayedBeat[],
  options: ClickEventOptions,
): ClickEvent[] {
  const events: ClickEvent[] = []
  beats.forEach((beat, i) => {
    events.push({
      t: beat.t,
      kind: options.accentDownbeat && beat.barPos === 1 ? 'downbeat' : 'beat',
    })
    if (options.subdivision === 1) return
    // After the last beat, keep the previous spacing.
    const next = beats[i + 1]?.t ?? (i > 0 ? beat.t + (beat.t - beats[i - 1]!.t) : null)
    if (next === null) return
    for (let j = 1; j < options.subdivision; j++)
      events.push({ t: beat.t + ((next - beat.t) * j) / options.subdivision, kind: 'subdivision' })
  })
  return events
}
