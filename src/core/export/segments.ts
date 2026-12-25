import { SongReader } from '../practice/reader'
import type { Stretcher } from '../practice/stretcher'
import type { ExportPlan } from './plan'

/**
 * Stretching a song in several workers at once (SPEC FR-X5, NFR-4): one takes about 27 s for four
 * minutes at 50% on the Pixel. The song is cut into segments that are stretched apart and joined.
 *
 * The result is the same as from one run, to the bit. Rubber Band R2 works in hops, and starts
 * its phases anew at every attack in the music. A second stretcher that starts a whole number of
 * hop patterns into the song therefore agrees with the first one from the next attack on (within
 * 0.5 s on drums). So each segment starts a few seconds early, and at each seam both sides are
 * compared. Only where they differ, in a long passage without an attack, are they crossfaded.
 */

/**
 * Output frames per hop when slowing down, as Rubber Band chooses them (it doubles its windows
 * with the sample rate). The song's frames per hop are fewer, rounded down.
 */
const hopFrames = (rate: number) => 256 * 2 ** Math.ceil(Math.log2(rate / 48_000))
const SEGMENT_SEC = 20
const WARM_UP_SEC = 3
/** Rubber Band reads ahead by less than this. */
const AHEAD_SEC = 0.5
/** Rendered past a seam to compare the two sides, and crossfaded over if they differ. */
const OVERLAP = 1024

/** Speeds in 5% steps repeat their hop pattern after this many of the song's frames. */
function gridFrames(speed: number, rate: number): number {
  const steps = Math.round(speed * 20)
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)
  return Math.floor(hopFrames(rate) * speed + 1e-9) * (steps / gcd(steps, 20))
}

export interface StretchJob {
  /** The song from the warm-up on, floats; long enough for what is read. */
  input: Float32Array<ArrayBuffer>[]
  speed: number
  /** Output frames of the warm-up to drop, and to return after them. */
  skip: number
  frames: number
}

/** Stretches one segment. */
export function stretchSegment(
  stretcher: Stretcher,
  { input, speed, skip, frames }: StretchJob,
): Float32Array<ArrayBuffer>[] {
  let position = 0
  const feed = (into: Float32Array[], count: number) => {
    if (position + count > input[0]!.length) throw new Error('segment too short')
    input.forEach((channel, c) => into[c]!.set(channel.subarray(position, position + count)))
    position += count
  }
  stretcher.reset(speed)
  prime(stretcher, feed)
  const out = input.map(() => new Float32Array(frames))
  const dropped = input.map(() => new Float32Array(Math.min(skip, 1 << 16)))
  for (let left = skip; left > 0;) {
    const count = Math.min(left, 1 << 16)
    read(stretcher, dropped, 0, count, feed)
    left -= count
  }
  read(stretcher, out, 0, frames, feed)
  return out
}

type Feed = Parameters<Stretcher['primeStep']>[0]

export function prime(stretcher: Stretcher, feed: Feed) {
  for (let steps = 0; !stretcher.primed; steps++) {
    if (steps > 1024) throw new Error('Rubber Band produced no output')
    stretcher.primeStep(feed)
  }
}

export function read(
  stretcher: Stretcher,
  into: readonly Float32Array[],
  offset: number,
  count: number,
  feed: Feed,
) {
  if (!stretcher.read(into, offset, count, feed))
    throw new Error('Rubber Band produced too little output')
}

/** Stretches segments, up to `size` at once. */
export interface StretchPool {
  size: number
  stretch(job: StretchJob): Promise<Float32Array<ArrayBuffer>[]>
}

/** Where the segments start, in the song's frames from the plan's start; the last one is the end. */
function cuts({ timeline: { speed, start }, frames, rate }: ExportPlan): number[] {
  const grid = gridFrames(speed, rate)
  const length = Math.round((SEGMENT_SEC * rate) / grid) * grid
  const total = (frames - start) * speed
  const out = [0]
  // The last segment may be up to half as long again.
  for (let at = length; at < total - length / 2; at += length) out.push(at)
  return out
}

/** Whether stretching in segments is possible and worth it. */
export const canSegment = (plan: ExportPlan): boolean =>
  plan.timeline.speed < 1 && cuts(plan).length > 1

/**
 * The stretched music of the export in order, from the frame where it starts. `onSeam` is told
 * for each seam whether both sides agreed.
 */
export async function* stretchInSegments(
  plan: ExportPlan,
  song: readonly Int16Array[],
  pool: StretchPool,
  onSeam: (exact: boolean) => void = () => {},
): AsyncGenerator<Float32Array[]> {
  const { rate, timeline } = plan
  const { speed, from, loop, start } = timeline
  const grid = gridFrames(speed, rate)
  const warmUp = Math.ceil((WARM_UP_SEC * rate) / grid) * grid
  const starts = cuts(plan)
  /** Whole numbers, as every start is on the grid. */
  const output = (at: number) => Math.round(at / speed)
  const reader = new SongReader(song, rate)

  const job = (i: number): StretchJob => {
    const begin = starts[i]!
    const early = Math.max(0, begin - warmUp)
    const last = i === starts.length - 1
    const end = last ? plan.frames - start : output(starts[i + 1]!) + OVERLAP
    const skip = output(begin - early)
    const frames = end - output(begin)
    const length = Math.ceil((skip + frames) * speed + AHEAD_SEC * rate)
    const input = song.map(() => new Float32Array(length))
    const at = from + early
    // Past the loop's end, where the export of a repeating loop starts just before it.
    reader.start(
      loop && at >= loop.end ? loop.start + ((at - loop.end) % (loop.end - loop.start)) : at,
      loop,
    )
    reader.read(input, 0, length)
    return { input, speed, skip, frames }
  }

  const running: Promise<Float32Array<ArrayBuffer>[]>[] = []
  let next = 0
  /** What the segment before rendered past the seam. */
  let tail: Float32Array[] | null = null
  for (let i = 0; i < starts.length; i++) {
    // One more than fit at once, so no worker waits for the mix.
    while (next < starts.length && running.length <= pool.size) {
      const result = pool.stretch(job(next++))
      result.catch(() => {}) // it is awaited below, in its turn
      running.push(result)
    }
    const segment = await running.shift()!
    if (tail) onSeam(join(tail, segment))
    const keep = i === starts.length - 1 ? segment[0]!.length : segment[0]!.length - OVERLAP
    tail = segment.map((channel) => channel.subarray(keep))
    yield segment.map((channel) => channel.subarray(0, keep))
  }
}

/** True if both sides are the same; else fades `segment` in from `tail`. */
function join(tail: readonly Float32Array[], segment: readonly Float32Array[]): boolean {
  if (tail.every((channel, c) => channel.every((v, i) => v === segment[c]![i]))) return true
  tail.forEach((channel, c) => {
    const into = segment[c]!
    channel.forEach((v, i) => (into[i] = v + (into[i]! - v) * (i / channel.length)))
  })
  return false
}
