import type { BeatMap, TempoMode } from '../beatmap/types'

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
  const tracked = map.beats
  if (mode === 'follow' || map.sections.length === 0 || tracked.length === 0)
    return tracked.map(({ t, barPos }) => ({ t, barPos }))
  const out: PlayedBeat[] = []
  const first = tracked[0]!.t
  const last = tracked.at(-1)!.t
  let nearest = 0
  map.sections.forEach((section, index) => {
    if (!(section.bpm && section.bpm > 0) || section.offset === undefined) return
    const period = 60 / section.bpm
    const from = Math.max(section.start, first - period / 2)
    const to = Math.min(map.sections[index + 1]?.start ?? Infinity, last + period / 2)
    const beatsPerBar = section.meter?.num ?? null
    for (let k = Math.ceil((from - section.offset) / period - 1e-9); ; k++) {
      const t = section.offset + k * period
      if (t >= to) break
      while (
        nearest + 1 < tracked.length &&
        Math.abs(tracked[nearest + 1]!.t - t) <= Math.abs(tracked[nearest]!.t - t)
      )
        nearest++
      let barPos: number | null = null
      if (beatsPerBar !== null) {
        const near = tracked[nearest]!
        const previous = out.at(-1)?.barPos
        barPos =
          Math.abs(near.t - t) < period / 2 && near.barPos !== null
            ? near.barPos
            : previous
              ? (previous % beatsPerBar) + 1
              : 1
      }
      out.push({ t, barPos })
    }
  })
  return out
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
