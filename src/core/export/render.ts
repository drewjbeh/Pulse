import { LISTENING, StreamResampler } from '../audio/resample'
import type { ExportSettings } from '../beatmap/types'
import { renderClicks, type ClickLevels } from '../click/render'
import type { ClickSamples } from '../click/sounds'
import { SongReader } from '../practice/reader'
import type { Stretcher } from '../practice/stretcher'
import { Limiter, type Stereo } from './limiter'
import type { ExportPlan } from './plan'
import { prime, read } from './segments'

/**
 * Export rendering (SPEC FR-X1, FR-X6, §6.5), chunk by chunk and without an OfflineAudioContext:
 * the music (stretched by the same Rubber Band as in playback) and the clicks are mixed at the
 * song's rate, converted to the export's rate, then limited.
 * - click: the click on both sides;
 * - mix: music plus click;
 * - split: the click on one side, the music (mixed to mono) on the other.
 */

export interface MixOptions {
  mode: ExportSettings['mode']
  /** Split mode: the side that gets the click. */
  splitClickSide: 'L' | 'R'
  musicGainDb: number
  clickGainDb: number
  levels: ClickLevels
  /** Click sounds at the song's rate. */
  samples: ClickSamples
}

export const CHUNK_SECONDS = 10
/** The clicks fade out over the export's last few milliseconds: one may still be ringing. */
const FADE_SEC = 0.004
/** A loop that repeats fades into what leads to its start. */
const SEAM_SEC = 0.01
const gain = (db: number) => 10 ** (db / 20)

/** The stretched music, in order; how it gets stretched is up to the caller (`segments.ts`). */
export type StretchedMusic = AsyncIterable<readonly Float32Array[]>

/** Writes `count` frames of the export's music from frame `at` on, silence during the count-in. */
type ReadMusic = (into: Float32Array[], at: number, count: number) => Promise<void>

/** Stretches the music in one run, `CHUNK_SECONDS` at a time. */
export async function* stretchInOne(
  { timeline, rate, frames }: ExportPlan,
  song: readonly Int16Array[],
  stretcher: Stretcher,
): AsyncGenerator<Float32Array[]> {
  const { start, from, speed, loop } = timeline
  const reader = new SongReader(song, rate)
  reader.start(from, loop)
  const feed = (into: Float32Array[], count: number) => reader.read(into, 0, count)
  stretcher.reset(speed)
  prime(stretcher, feed)
  for (let left = frames - start; left > 0;) {
    const count = Math.min(left, CHUNK_SECONDS * rate)
    const out = song.map(() => new Float32Array(count))
    read(stretcher, out, 0, count, feed)
    yield out
    left -= count
  }
}

function musicSource(
  { timeline, rate }: ExportPlan,
  song: readonly Int16Array[],
  stretched: StretchedMusic | null,
): ReadMusic {
  const { start, from, loop, speed } = timeline
  if (speed === 1) {
    const reader = new SongReader(song, rate)
    // With the loop on, its end fades into what comes before its start: the file loops seamlessly.
    reader.start(from, loop)
    return async (into, at, count) => {
      const offset = Math.min(count, Math.max(0, start - at))
      reader.read(into, offset, count - offset)
    }
  }
  if (!stretched) throw new Error('no time-stretcher for this speed')
  const blocks = stretched[Symbol.asyncIterator]()
  let block: readonly Float32Array[] = []
  let used = 0
  return async (into, at, count) => {
    for (let done = Math.min(count, Math.max(0, start - at)); done < count;) {
      if (!block.length || used === block[0]!.length) {
        const { value, done: over } = await blocks.next()
        if (over) throw new Error('the stretched music is too short')
        block = value
        used = 0
      }
      const size = Math.min(count - done, block[0]!.length - used)
      block.forEach((channel, c) => into[c]!.set(channel.subarray(used, used + size), done))
      used += size
      done += size
    }
  }
}

/** The mix at the song's rate, not limited yet. `song`: one or two channels, full scale ±32767. */
export async function* renderMix(
  plan: ExportPlan,
  song: readonly Int16Array[],
  options: MixOptions,
  stretched: StretchedMusic | null = null,
): AsyncGenerator<Stereo> {
  const { rate, frames, clicks } = plan
  const { mode, splitClickSide } = options
  const readMusic = mode === 'click' ? null : musicSource(plan, song, stretched)
  const musicGain = gain(options.musicGainDb)
  const clickGain = gain(options.clickGainDb)
  // A loop that repeats has the clicks go on over its end.
  const fade = plan.preroll ? 0 : Math.round(FADE_SEC * rate)
  const chunk = CHUNK_SECONDS * rate
  for (let at = 0; at < frames; at += chunk) {
    const count = Math.min(chunk, frames - at)
    const click = new Float32Array(count)
    renderClicks(click, at, rate, clicks, options.samples, options.levels)
    for (let i = 0; i < count; i++) click[i]! *= clickGain * Math.min(1, (frames - at - i) / fade)
    if (!readMusic) {
      yield [click, click]
      continue
    }
    const music = song.map(() => new Float32Array(count))
    await readMusic(music, at, count)
    const left = music[0]!
    const right = music[1] ?? left
    if (mode === 'split') {
      for (let i = 0; i < count; i++) left[i] = ((left[i]! + right[i]!) / 2) * musicGain
      yield splitClickSide === 'L' ? [click, left] : [left, click]
      continue
    }
    for (const side of music)
      for (let i = 0; i < count; i++) side[i] = side[i]! * musicGain + click[i]!
    yield [left, right]
  }
}

/** Converts to the export's rate, both sides at once if they are the same. */
export async function* resampled(
  chunks: AsyncIterable<Stereo>,
  from: number,
  to: number,
): AsyncGenerator<Stereo> {
  if (from === to) return yield* chunks
  const left = new StreamResampler(from, to, LISTENING)
  let right: StreamResampler | null = null
  for await (const [l, r] of chunks) {
    // `renderMix` yields one array for both sides either always or never.
    if (l !== r) right ??= new StreamResampler(from, to, LISTENING)
    const out = left.push(l)
    yield [out, right ? right.push(r) : out]
  }
  const rest = left.flush()
  yield [rest, right ? right.flush() : rest]
}

/** Keeps every sample at or below −1 dBFS. In a split export the click doesn't duck the music. */
export async function* limited(
  chunks: AsyncIterable<Stereo>,
  rate: number,
  mode: ExportSettings['mode'],
): AsyncGenerator<Stereo> {
  const sides = mode === 'split' ? [new Limiter(rate, 1), new Limiter(rate, 1)] : null
  const both = new Limiter(rate, 2)
  const pair = (
    step: (limiter: Limiter, planes: Float32Array[]) => Float32Array[],
    planes: Stereo,
  ) =>
    (sides
      ? sides.map((limiter, side) => step(limiter, [planes[side]!])[0]!)
      : step(both, [...planes])) as [Float32Array, Float32Array]
  const none = new Float32Array(0)
  for await (const planes of chunks) yield pair((limiter, input) => limiter.push(input), planes)
  yield pair((limiter) => limiter.flush(), [none, none])
}

/**
 * Cuts off the first `preroll` frames and fades the end into the last of them, which lead into
 * what comes next: the sound's new start (`forRepeat`).
 */
export async function* seamless(
  chunks: AsyncIterable<Stereo>,
  preroll: number,
  rate: number,
): AsyncGenerator<Stereo> {
  const fade = Math.min(preroll, Math.round(SEAM_SEC * rate))
  const join = (a: Stereo, b: Stereo) =>
    [0, 1].map((side) => {
      const both = new Float32Array(a[side]!.length + b[side]!.length)
      both.set(a[side]!)
      both.set(b[side]!, a[side]!.length)
      return both
    }) as [Float32Array, Float32Array]
  const cut = ([left, right]: Stereo, from: number, to?: number): Stereo => [
    left.slice(from, to),
    right.slice(from, to),
  ]
  let held: Stereo = [new Float32Array(0), new Float32Array(0)]
  let lead: Stereo | null = null
  for await (const chunk of chunks) {
    held = join(held, chunk)
    if (!lead) {
      if (held[0].length < preroll) continue
      lead = cut(held, preroll - fade, preroll)
      held = cut(held, preroll)
    }
    // The last `fade` frames aren't known to be the last yet.
    const ready = held[0].length - fade
    if (ready <= 0) continue
    yield cut(held, 0, ready)
    held = cut(held, ready)
  }
  const [end, start] = [held, lead!]
  end.forEach((channel, side) =>
    channel.forEach((v, i) => {
      const share = (i + 1) / (channel.length + 1)
      channel[i] = v + (start[side]![i]! - v) * share
    }),
  )
  yield end
}

/** The whole chain: what goes to the encoder. `stretched` is made from the same plan. */
export function renderExport(
  plan: ExportPlan,
  song: readonly Int16Array[],
  options: MixOptions,
  rate: number,
  stretched: StretchedMusic | null = null,
): AsyncGenerator<Stereo> {
  const mixed = renderMix(plan, song, options, stretched)
  const sound = limited(resampled(mixed, plan.rate, rate), rate, options.mode)
  if (!plan.preroll) return sound
  return seamless(sound, Math.round((plan.preroll * rate) / plan.rate), rate)
}
