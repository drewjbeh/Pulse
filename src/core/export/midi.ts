import { median } from '../audio/alignment'
import type { ClickSound, Meter } from '../beatmap/types'
import type { ClickEvent } from '../click/events'
import type { ClickLevels } from '../click/render'
import type { ExportBeat } from './plan'

/**
 * The click as a Standard MIDI File, type 1 (SPEC FR-X3): a tempo map that puts every beat on a
 * beat of the DAW's grid and every downbeat on a bar line, and the click on GM channel 10. Laid
 * next to the audio export at 0:00, both line up.
 */

/** Ticks per quarter note. */
export const PPQ = 480
/** The tempo map may stray this far from the beats before it is corrected: keeps a fixed grid at one tempo. */
const TOLERANCE_US = 250
const NOTE_TICKS = 30
/** GM percussion: hi/low wood block, claves, side stick, cowbell. */
const NOTES: Record<ClickSound, { accent: number; normal: number }> = {
  woodblock: { accent: 76, normal: 77 },
  beep: { accent: 75, normal: 75 },
  sidestick: { accent: 37, normal: 37 },
  cowbell: { accent: 56, normal: 56 },
}

export interface MidiInput {
  title: string
  /** The count-in and the beats, output seconds, in order. */
  beats: readonly ExportBeat[]
  /** Where a loop starts over: its bars end there exactly. */
  closing: ExportBeat | null
  clicks: readonly ClickEvent[]
  durationSec: number
  sound: ClickSound
  levels: ClickLevels
}

/** A point both timelines share. */
interface Anchor {
  tick: number
  t: number
}

interface Grid {
  anchors: Anchor[]
  signatures: { tick: number; num: number; den: number }[]
  /** After the last anchor, seconds per tick. */
  secPerTick: number
}

const beatTicks = (meter: Meter | null) => (PPQ * 4) / (meter?.den ?? 4)

/** The usual time between beats around interval `i`, without that interval itself. */
function usualInterval(intervals: readonly number[], i: number): number {
  const near = intervals.slice(Math.max(0, i - 4), i + 5)
  if (near.length > 1) near.splice(Math.min(i, 4), 1)
  return median(near)
}

/**
 * The beats and the closing one. Two sections' grids can put a beat almost twice: the one that
 * starts a bar stays, and always the closing one, where the loop ends.
 */
function withoutDoubles(played: readonly ExportBeat[], closing: ExportBeat | null): ExportBeat[] {
  const beats = closing ? [...played, closing] : played
  const usual = median(beats.slice(1).map((beat, i) => beat.t - beats[i]!.t))
  const out: ExportBeat[] = []
  for (const beat of beats) {
    const previous = out.at(-1)
    if (!previous || beat.t - previous.t > 0.25 * usual) out.push(beat)
    else if (beat.barPos === 1 || beat === closing) out[out.length - 1] = beat
  }
  return out
}

/** How many beats of the grid lie between two played ones: more than 1 over a break. */
function beatsBetween(a: ExportBeat, b: ExportBeat, usual: number): number {
  const ratio = (b.t - a.t) / usual
  if (ratio < 1.5) return 1
  const num = a.meter?.num
  if (num && a.barPos !== null && b.barPos !== null) {
    // The number that keeps the bars counting on, if the tempo stays plausible.
    const first = (((b.barPos - a.barPos) % num) + num) % num || num
    const count = first + num * Math.max(0, Math.round((ratio - first) / num))
    if (Math.abs(count - ratio) <= Math.max(0.5, ratio / 4)) return count
  }
  return Math.round(ratio)
}

/** The time signatures, one for each change. */
class Signatures {
  readonly list: Grid['signatures'] = []

  add(tick: number, num: number, den: number) {
    const last = this.list.at(-1)
    if (last?.num !== num || last.den !== den) this.list.push({ tick, num, den })
  }

  /** One bar of any length: in the meter's beats, or in shorter ones where it isn't whole. */
  bar(tick: number, ticks: number, { den }: Meter) {
    const unit = [den, 8, 64, 128].find((unit) => ticks % ((PPQ * 4) / unit) === 0)
    if (ticks && unit) this.add(tick, (ticks * unit) / (PPQ * 4), unit)
  }
}

/**
 * The ticks before the first beat, which is `beats` beats into the export: whole beats at about
 * the song's tempo, so that the first downbeat (`pickup` beats later) starts a bar if that fits.
 * Less than a beat is filled to a sixteenth of one. Null for a moment too short even for that.
 */
function leadTicks(beats: number, unit: number, pickup: number, num: number | null) {
  if (beats < 0.75) {
    const ticks = Math.round(beats * 16) * (unit / 16)
    return ticks || null
  }
  const count = Math.max(1, Math.round(beats))
  if (num && Number.isInteger(pickup)) {
    const fitting = Math.max(1, Math.round((beats + pickup) / num)) * num - pickup
    if (fitting >= 1 && Math.abs(fitting - beats) <= 0.15 * beats) return fitting * unit
  }
  return count * unit
}

/** Lays the beats on ticks and finds the bars. */
function layGrid(played: readonly ExportBeat[], closing: ExportBeat | null): Grid {
  const beats = withoutDoubles(played, closing)
  const first = beats[0]
  if (!played.length || !first)
    return { anchors: [{ tick: 0, t: 0 }], signatures: [], secPerTick: 0.5 / PPQ }
  const last = beats.length - (closing ? 2 : 1)
  const intervals = beats.slice(1).map((beat, i) => beat.t - beats[i]!.t)

  // Ticks from the first beat on.
  let tick = 0
  const steps = beats.map((beat, i) => {
    const before = beats[i - 1]
    return before ? beatsBetween(before, beat, usualInterval(intervals, i - 1)) : 0
  })
  const ticks = beats.map((_, i) => (tick += steps[i]! * beatTicks(beats[i - 1]?.meter ?? null)))

  const downbeats = beats.flatMap((beat, i) => (beat.barPos === 1 && beat.meter ? [i] : []))
  const opening = downbeats.length ? beats[downbeats[0]!]!.meter! : null
  const pickup = opening ? ticks[downbeats[0]!]! : 0
  const unit = beatTicks(first.meter)
  const usual = intervals.length ? usualInterval(intervals, -1) : 0.5
  const lead = leadTicks(first.t / usual, unit, pickup / unit, opening?.num ?? null)
  const anchors: Anchor[] = beats.map((beat, i) => ({
    tick: (lead ?? 0) + ticks[i]!,
    t: beat.t,
  }))
  if (lead) anchors.unshift({ tick: 0, t: 0 })
  // The grid starts with the export, and only the first note a few ticks later.
  else anchors[0] = { tick: 0, t: 0 }

  const signatures = new Signatures()
  if (opening) {
    // Up to the first downbeat: what is less than a beat, a short bar, then whole ones.
    const start = (lead ?? 0) + pickup
    const partial = (lead ?? 0) % unit
    const whole = opening.num * beatTicks(opening)
    const short = (start - partial) % whole
    signatures.bar(0, partial, opening)
    signatures.bar(partial, short, opening)
    if (start - partial >= whole) signatures.add(partial + short, opening.num, opening.den)
  }
  downbeats.forEach((index, i) => {
    if (index > last) return // the closing one: nothing follows
    const meter = beats[index]!.meter!
    const at = (lead ?? 0) + ticks[index]!
    const next = downbeats[i + 1]
    if (next === undefined) return signatures.add(at, meter.num, meter.den)
    const length = ticks[next]! - ticks[index]!
    const whole = meter.num * beatTicks(meter)
    // A longer bar that is counted through (1 2 3 4 in a song in 3) is one bar; otherwise whole
    // bars, then a shorter one for what is left.
    const counted =
      steps.slice(index + 1, next + 1).every((step) => step === 1) &&
      beats.slice(index, next).every((beat, n) => beat.barPos === n + 1)
    if (counted) return signatures.bar(at, length, meter)
    if (length >= whole) signatures.add(at, meter.num, meter.den)
    signatures.bar(at + length - (length % whole), length % whole, meter)
  })

  const [before, end] = [anchors.at(-2), anchors.at(-1)!]
  const secPerTick = before ? (end.t - before.t) / (end.tick - before.tick) : usual / unit
  return { anchors, signatures: signatures.list, secPerTick }
}

/**
 * Tempo changes in µs per quarter note, as few as keep the ticks within `TOLERANCE_US` of the
 * anchors' times: each tempo is one that serves the longest run of anchors from there on.
 */
function tempoMap({ anchors, secPerTick }: Grid): { tick: number; tempo: number }[] {
  const end = anchors.at(-1)!
  const points =
    anchors.length > 1 ? anchors : [end, { tick: end.tick + PPQ, t: end.t + PPQ * secPerTick }]
  const out: { tick: number; tempo: number }[] = []
  let clock = points[0]!.t * 1e6 // µs at the current anchor, as a player counts them
  for (let i = 0; i < points.length - 1;) {
    const { tick } = points[i]!
    let [low, high, reached] = [1, 0xffffff, i]
    let tempo = 0
    for (let j = i + 1; j < points.length; j++) {
      const quarters = (points[j]!.tick - tick) / PPQ
      const needed = points[j]!.t * 1e6 - clock
      low = Math.max(low, Math.ceil((needed - TOLERANCE_US) / quarters))
      high = Math.min(high, Math.floor((needed + TOLERANCE_US) / quarters))
      if (low > high) {
        // A single very long step leaves no whole number that is near enough.
        if (!tempo) [tempo, reached] = [Math.round(needed / quarters), j]
        break
      }
      const best = Math.round(needed / quarters)
      ;[tempo, reached] = [Math.min(high, Math.max(low, best)), j]
    }
    tempo = Math.min(0xffffff, Math.max(1, tempo))
    if (out.at(-1)?.tempo !== tempo) out.push({ tick, tempo })
    clock += (tempo * (points[reached]!.tick - tick)) / PPQ
    i = reached
  }
  return out
}

/** The tick at a time: straight lines between the anchors. */
function tickAt({ anchors, secPerTick }: Grid, t: number): number {
  let i = anchors.findLastIndex((anchor) => anchor.t <= t + 1e-9)
  if (i < 0) i = 0
  const from = anchors[i]!
  const to = anchors[i + 1]
  const scale = to ? (to.tick - from.tick) / (to.t - from.t) : 1 / secPerTick
  return Math.max(0, Math.round(from.tick + (t - from.t) * scale))
}

interface MidiEvent {
  tick: number
  /** At the same tick, lower first. */
  order: number
  bytes: number[]
}

function variableLength(value: number): number[] {
  const out = [value & 0x7f]
  for (let rest = value >>> 7; rest > 0; rest >>>= 7) out.unshift((rest & 0x7f) | 0x80)
  return out
}

const text = (type: number, value: string): number[] => {
  const bytes = [...new TextEncoder().encode(value)]
  return [0xff, type, ...variableLength(bytes.length), ...bytes]
}

function track(events: MidiEvent[], endTick: number): number[] {
  const sorted = events.toSorted((a, b) => a.tick - b.tick || a.order - b.order)
  const body: number[] = []
  let at = 0
  for (const { tick, bytes } of sorted) {
    body.push(...variableLength(tick - at), ...bytes)
    at = tick
  }
  body.push(...variableLength(Math.max(0, endTick - at)), 0xff, 0x2f, 0)
  return [...'MTrk'].map((c) => c.charCodeAt(0)).concat(uint(body.length, 4), body)
}

const uint = (value: number, bytes: number): number[] =>
  Array.from({ length: bytes }, (_, i) => (value >>> (8 * (bytes - 1 - i))) & 0xff)

/** GM synths play velocity v at 40 · log10(v / 127) dB. */
const velocity = (db: number) =>
  Math.min(127, Math.max(1, Math.round(127 * 10 ** (Math.min(0, db) / 40))))

export function encodeMidi(input: MidiInput): Uint8Array<ArrayBuffer> {
  const { title, beats, closing, clicks, durationSec, sound, levels } = input
  const grid = layGrid(beats, closing)
  const endTick = tickAt(grid, durationSec)
  const conductor: MidiEvent[] = [
    { tick: 0, order: 0, bytes: text(0x03, title) },
    ...grid.signatures.map(({ tick, num, den }) => ({
      tick,
      order: 1,
      // The last two: MIDI clocks per metronome click, 32nd notes per quarter.
      bytes: [0xff, 0x58, 4, num, Math.log2(den), Math.max(1, 96 / den), 8],
    })),
    ...tempoMap(grid).map(({ tick, tempo }) => ({
      tick,
      order: 2,
      bytes: [0xff, 0x51, 3, ...uint(tempo, 3)],
    })),
  ]
  const notes = clicks.flatMap(({ t, kind }): MidiEvent[] => {
    const tick = tickAt(grid, t)
    const note = NOTES[sound][kind === 'downbeat' ? 'accent' : 'normal']
    return [
      { tick, order: 2, bytes: [0x99, note, velocity(levels[kind])] },
      { tick: tick + NOTE_TICKS, order: 1, bytes: [0x89, note, 0] },
    ]
  })
  const lastNote = notes.reduce((last, { tick }) => Math.max(last, tick), 0)
  return Uint8Array.from([
    ...[...'MThd'].map((c) => c.charCodeAt(0)),
    ...uint(6, 4),
    ...uint(1, 2),
    ...uint(2, 2),
    ...uint(PPQ, 2),
    ...track(conductor, endTick),
    ...track(
      [{ tick: 0, order: 0, bytes: text(0x03, 'Click') }, ...notes],
      Math.max(endTick, lastNote),
    ),
  ])
}
