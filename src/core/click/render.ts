import type { ClickEvent } from './events'
import type { ClickSamples } from './sounds'

/**
 * Sample-accurate click rendering (SPEC FR-C4, §6.5): each click's sample is mixed in starting at
 * the frame nearest its time, in any window of frames, so long renders go chunk by chunk.
 */

export interface ClickLevels {
  /** dB, as ClickSettings.levels. */
  downbeat: number
  beat: number
  subdivision: number
}

const gain = (db: number) => 10 ** (db / 20)

/** The frame a click at `t` seconds starts on. */
export const clickFrame = (t: number, rate: number) => Math.round(t * rate)

/** Index of the first event whose sound could still reach `frame` (events sorted by time). */
function firstReaching(
  events: readonly ClickEvent[],
  frame: number,
  rate: number,
  longest: number,
) {
  let lo = 0
  let hi = events.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (clickFrame(events[mid]!.t, rate) + longest <= frame) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * Adds the clicks sounding in frames [start, start + out.length) to `out`. Event times are in the
 * output's timeline (for practice speed, scale them by 1/speed first, FR-X5).
 */
export function renderClicks(
  out: Float32Array,
  start: number,
  rate: number,
  events: readonly ClickEvent[],
  samples: ClickSamples,
  levels: ClickLevels,
): void {
  const longest = Math.max(samples.accent.length, samples.normal.length)
  const end = start + out.length
  const gains = {
    downbeat: gain(levels.downbeat),
    beat: gain(levels.beat),
    subdivision: gain(levels.subdivision),
  }
  for (let i = firstReaching(events, start, rate, longest); i < events.length; i++) {
    const event = events[i]!
    const at = clickFrame(event.t, rate)
    if (at >= end) break
    const sound = event.kind === 'downbeat' ? samples.accent : samples.normal
    const level = gains[event.kind]
    const from = Math.max(at, start)
    const to = Math.min(at + sound.length, end)
    for (let f = from; f < to; f++) out[f - start]! += level * sound[f - at]!
  }
}
