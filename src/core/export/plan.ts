import type { BeatMap, ExportSettings, Meter } from '../beatmap/types'
import type { ClickEvent, PlayedBeat } from '../click/events'
import { CLICK_KINDS, clicksBetween, countInBetween, packClicks } from '../practice/clicks'
import { clickKind, countInBeats, loopFrames, meterAt, type LoopRegion } from '../practice/loop'
import type { Timeline } from '../practice/timeline'
import { barNumbers } from '../waveform/view'

/**
 * What an export holds (SPEC FR-X4, FR-X5): the whole song or the loop, at 100% or the practice
 * speed, with or without a count-in. Placed with the same code as practice playback, so a file
 * sounds like what was played, and the audio and the data files of one export agree.
 */

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)

/** The export settings without the volumes, which playback shares. */
export type ExportOptions = Omit<ExportSettings, 'musicGainDb' | 'clickGainDb'>

export const EXPORT_DEFAULTS: ExportOptions = {
  mode: 'mix',
  splitClickSide: 'L',
  format: 'wav16',
  mp3Kbps: 320,
  range: 'full',
  applySpeed: null,
  sampleRate: 'source',
  countInBars: 0,
}

/** A beat in the export's own time. */
export interface ExportBeat extends PlayedBeat {
  meter: Meter | null
  /** As in the ruler: from 1, a pickup is bar 0; null without bars. Also null in the count-in. */
  bar: number | null
}

export interface ExportPlan {
  /** The song's frame `from` sounds at output frame `start`; frames at the song's rate. */
  timeline: Timeline
  /** Length of the export in frames at the song's rate. */
  frames: number
  rate: number
  /** Output seconds, in order; the count-in included. */
  clicks: ClickEvent[]
  countIn: ExportBeat[]
  beats: ExportBeat[]
  /** The beat that would follow a loop, at the export's very end: the grid ends on it. */
  closing: ExportBeat | null
  /** Output frames before the export begins, rendered and then cut off (`forRepeat`). */
  preroll: number
}

export interface PlanInput {
  map: BeatMap
  /** The song's beats and clicks as played (click/events.ts). */
  played: readonly PlayedBeat[]
  clicks: readonly ClickEvent[]
  accentDownbeat: boolean
  rate: number
  songFrames: number
  /** Snapped; null for the whole song. */
  loop: LoopRegion | null
  speed: number
  countInBars: ExportSettings['countInBars']
}

export function planExport(input: PlanInput): ExportPlan {
  const { map, played, rate, songFrames, speed, countInBars, accentDownbeat } = input
  const loop = input.loop && loopFrames(input.loop, rate, songFrames)
  const region = loop && input.loop
  const position = region?.start ?? 0
  const { from: begin, beats: counted } = countInBeats(
    position,
    { countInBars },
    region,
    map,
    played,
  )
  // The whole song starts at 0, not at a first bar a moment later; earlier if the bar was nudged
  // to before 0 and is counted in.
  const from = loop ? loop.start : Math.round(Math.min(0, begin) * rate)
  const packed = packClicks(
    counted.map((beat) => ({ t: beat.t, kind: clickKind(beat, accentDownbeat) })),
    rate,
  )
  // A count-in that doesn't fit over the intro starts the file.
  const countStart = packed.frames[0] ?? from
  const start = Math.max(0, -Math.floor((countStart - from) / speed + 1e-6))
  const end = loop ? loop.end : songFrames
  const timeline: Timeline = { start, from, speed, loop }
  const frames = start + Math.round((end - from) / speed)

  const clicks: ClickEvent[] = []
  const emit = (frame: number, kind: number) =>
    clicks.push({ t: frame / rate, kind: CLICK_KINDS[kind]! })
  countInBetween(timeline, packed, 0, frames, emit)
  // One pass of the loop: rounded up, the file can reach a fraction of a frame into the next.
  const inside = input.clicks.filter((click) => Math.round(click.t * rate) < end)
  clicksBetween({ ...timeline, loop: null }, packClicks(inside, rate), 0, frames, emit)
  clicks.sort((a, b) => a.t - b.t)

  const heardAt = (t: number) => (start + (t * rate - from) / speed) / rate
  const numbers = barNumbers(played)
  const countMeter = played.find((beat) => beat.t >= begin - 1e-6) ?? played.at(-1)
  const beats = played.flatMap((beat, i): ExportBeat[] => {
    // By whole frames, like the clicks: exactly the beats whose click is in the export.
    const frame = Math.round(beat.t * rate)
    if (frame < from || frame >= end) return []
    const bar = beat.barPos === null ? null : numbers[i]!
    return [{ ...beat, t: Math.max(0, heardAt(beat.t)), meter: meterAt(map, beat), bar }]
  })
  const after = played.find((beat) => Math.round(beat.t * rate) >= end)
  const last = beats.at(-1)
  // After the song's last bar there is no beat, but the next bar would start there.
  const following =
    after && Math.round(after.t * rate) === end
      ? { barPos: after.barPos, meter: meterAt(map, after) }
      : last && { barPos: last.barPos && 1, meter: last.meter }
  return {
    timeline,
    frames,
    rate,
    clicks,
    countIn: counted.map((beat) => ({
      ...beat,
      t: Math.max(0, heardAt(beat.t)),
      meter: countMeter ? meterAt(map, countMeter) : null,
      bar: null,
    })),
    beats,
    closing: loop && following ? { ...following, t: frames / rate, bar: null } : null,
    preroll: 0,
  }
}

/** Long enough for the limiter, the longest click and Rubber Band to be under way. */
const PREROLL_SEC = 0.3

/**
 * The plan for a file of `fileRate` that repeats without a seam: a loop without a count-in is
 * rendered from a moment before its end, as if it had been playing already. That moment is cut
 * off in the end, and the file's end fades into it (render.ts), so it leads into the file's start.
 */
export function forRepeat(plan: ExportPlan, fileRate: number): ExportPlan {
  const { timeline, rate, frames, clicks } = plan
  const { loop, speed } = timeline
  if (!loop || plan.countIn.length) return plan
  // A whole number of frames in the song, at its speed, and at the file's rate.
  const steps = Math.round(speed * 20)
  const bySpeed = 20 / gcd(steps, 20)
  const byRate = rate / gcd(rate, fileRate)
  const both = (bySpeed * byRate) / gcd(bySpeed, byRate)
  const unit = both < PREROLL_SEC * rate ? both : bySpeed // an odd rate: up to half a frame off
  const longest = Math.min(PREROLL_SEC * rate, (loop.end - loop.start) / speed)
  const preroll = Math.floor(longest / unit) * unit
  if (!preroll) return plan
  const length = frames / rate
  const shift = preroll / rate
  return {
    ...plan,
    timeline: { ...timeline, from: loop.end - Math.round((preroll * steps) / 20) },
    frames: preroll + frames,
    clicks: [
      // One that began earlier may still ring.
      ...clicks.map((click) => ({ ...click, t: click.t - length + shift })),
      ...clicks.map((click) => ({ ...click, t: click.t + shift })),
    ],
    preroll,
  }
}

const MP3_RATES = [32_000, 44_100, 48_000]

/** The export's sample rate. MP3 has only three: the nearest relative of the song's is used. */
export function exportRate(
  { sampleRate, format }: Pick<ExportSettings, 'sampleRate' | 'format'>,
  songRate: number,
): number {
  if (sampleRate !== 'source') return sampleRate
  if (format !== 'mp3' || MP3_RATES.includes(songRate)) return songRate
  return songRate % 11_025 === 0 ? 44_100 : 48_000
}

/** The size of the file in bytes, near enough to show before it is made. */
export function exportBytes(
  { format, mp3Kbps }: Pick<ExportSettings, 'format' | 'mp3Kbps'>,
  seconds: number,
  fileRate: number,
): number | null {
  if (format === 'mp3') return (seconds * mp3Kbps * 1000) / 8
  if (format === 'wav16' || format === 'wav24')
    return 44 + Math.round(seconds * fileRate) * 2 * (format === 'wav16' ? 2 : 3)
  return null
}

/** Whether the export is slowed down (or sped up) like the practice. */
export const exportSpeed = (applySpeed: ExportSettings['applySpeed'], speed: number) =>
  (applySpeed ?? speed < 1) ? speed : 1
