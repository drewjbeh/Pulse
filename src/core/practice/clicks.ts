import type { ClickEvent, ClickKind } from '../click/events'
import { passAt, unrolledAt, type Timeline } from './timeline'

/**
 * The clicks of practice playback: placed on the music's timeline, never stretched (SPEC §6.5).
 */

/** Click events as typed arrays, cheap to hand to the audio thread. */
export interface PackedClicks {
  /** Source frames in ascending order. */
  frames: Float64Array<ArrayBuffer>
  /** Indices into `CLICK_KINDS`. */
  kinds: Uint8Array<ArrayBuffer>
}

export const CLICK_KINDS = ['downbeat', 'beat', 'subdivision'] as const satisfies ClickKind[]

export const NO_CLICKS: PackedClicks = { frames: new Float64Array(0), kinds: new Uint8Array(0) }

/** Rounds to whole source frames, as the loop's ends are: a click on the loop's start is in it. */
export function packClicks(events: readonly ClickEvent[], rate: number): PackedClicks {
  return {
    frames: Float64Array.from(events, (event) => Math.round(event.t * rate)),
    kinds: Uint8Array.from(events, (event) => CLICK_KINDS.indexOf(event.kind)),
  }
}

/** Index of the first frame ≥ `at`. */
function firstFrom(frames: Float64Array, at: number): number {
  let low = 0
  let high = frames.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (frames[mid]! < at) low = mid + 1
    else high = mid
  }
  return low
}

/** Absorbs rounding errors, so a click due exactly on a frame isn't placed on the one before. */
const EPSILON = 1e-6

/**
 * Calls `emit` for each click that starts in output frames [begin, end). Clicks before the
 * timeline's start position are left out. The frame is rounded down: when one timeline takes over
 * from another mid-song, every click then belongs to exactly one of them.
 */
export function clicksBetween(
  timeline: Timeline,
  clicks: PackedClicks,
  begin: number,
  end: number,
  emit: (frame: number, kind: number) => void,
): void {
  const { start, from, speed, loop } = timeline
  const { frames, kinds } = clicks
  const low = Math.max(from, unrolledAt(timeline, begin)) - EPSILON
  const high = unrolledAt(timeline, end)
  if (high <= from) return
  const length = loop ? loop.end - loop.start : 0
  const lastPass = loop ? passAt(loop, high) : 0
  for (let pass = loop ? passAt(loop, low) : 0; pass <= lastPass; pass++) {
    const shift = pass * length
    const first = pass === 0 ? low : Math.max(low - shift, loop!.start)
    for (let i = firstFrom(frames, first); i < frames.length; i++) {
      const at = frames[i]!
      if (at + shift >= high || (loop && at >= loop.end)) break
      const frame = start + Math.floor((at + shift - from) / speed + EPSILON)
      if (frame >= begin && frame < end) emit(frame, kinds[i]!)
    }
  }
}

/** The same for a count-in: its clicks may lie before the start position, and never repeat. */
export function countInBetween(
  timeline: Timeline,
  clicks: PackedClicks,
  begin: number,
  end: number,
  emit: (frame: number, kind: number) => void,
): void {
  clicks.frames.forEach((at, i) => {
    const frame = timeline.start + Math.floor((at - timeline.from) / timeline.speed + EPSILON)
    if (frame >= begin && frame < end) emit(frame, clicks.kinds[i]!)
  })
}
