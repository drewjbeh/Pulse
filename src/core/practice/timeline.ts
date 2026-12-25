/**
 * When each part of the song sounds in practice playback (SPEC §6.5): one run from a start
 * position at a constant speed, optionally looping. The worklet places the music and the clicks
 * by it and the page moves the playhead by it, so they can't disagree.
 *
 * Music position `from` sounds at output frame `start`. Counting on from there, `unrolled`
 * positions run past the loop's end instead of jumping back: `from + (frame - start) · speed`.
 */

export interface LoopFrames {
  /** Source frames, integers; the loop plays [start, end). */
  start: number
  end: number
}

export interface Timeline {
  /** Output frame at which `from` sounds, an integer. */
  start: number
  /** Source frame, below the loop's end; a fraction when it carries on from another run. */
  from: number
  speed: number
  loop: LoopFrames | null
}

export const unrolledAt = ({ start, from, speed }: Timeline, frame: number) =>
  from + (frame - start) * speed

/** How often the loop has jumped back before this unrolled position. */
export const passAt = (loop: LoopFrames, unrolled: number) =>
  unrolled < loop.end ? 0 : Math.floor((unrolled - loop.end) / (loop.end - loop.start)) + 1

/** The source frame sounding at an output frame; `from` before the start. */
export function sourceAt(timeline: Timeline, frame: number): number {
  const unrolled = Math.max(timeline.from, unrolledAt(timeline, frame))
  const { loop } = timeline
  return loop ? unrolled - passAt(loop, unrolled) * (loop.end - loop.start) : unrolled
}

/**
 * The runs the page knows of, with a new one the engine planned at frame `at`: those that had not
 * begun by then are replaced by it and never sound. Several can lie between what is planned and
 * what is heard; a few are enough to look back to.
 */
export const withRun = (runs: readonly Timeline[], run: Timeline, at: number): Timeline[] => [
  ...runs.filter((other) => other.start < at).slice(-7),
  run,
]

/** Where a run may start: with a loop, a position outside it moves to the loop's start. */
export const startInLoop = (from: number, loop: LoopFrames | null) =>
  loop && !(from >= loop.start && from < loop.end) ? loop.start : from
