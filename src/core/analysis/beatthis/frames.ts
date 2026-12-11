/**
 * Beat This! inference around the model (M2b), ported from `beat_this.inference` and
 * `beat_this.model.postprocessor` ("minimal"): split the spectrogram into 1500-frame chunks that
 * overlap by 6 frames (the model isn't trained on its edges), stitch the frame logits back with
 * earlier chunks winning, then pick peaks.
 */

export const CHUNK_FRAMES = 1500
export const BORDER_FRAMES = 6

export interface FrameLogits {
  beat: Float32Array
  downbeat: Float32Array
}

/** Runs the model on one chunk: `spect` is frames × 128, row-major. */
export type ChunkRunner = (spect: Float32Array, frames: number) => Promise<FrameLogits>

/** Chunk starts as `split_piece` makes them (avoid_short_end). */
export function chunkStarts(
  frames: number,
  chunk = CHUNK_FRAMES,
  border = BORDER_FRAMES,
): number[] {
  const starts: number[] = []
  for (let s = -border; s < frames - border; s += chunk - 2 * border) starts.push(s)
  if (frames > chunk - 2 * border) starts[starts.length - 1] = frames - (chunk - border)
  return starts
}

/** Frame logits for the whole spectrogram (`bands` values per frame). */
export async function predictFrames(
  spect: Float32Array,
  bands: number,
  run: ChunkRunner,
  chunk = CHUNK_FRAMES,
  border = BORDER_FRAMES,
): Promise<FrameLogits> {
  const frames = spect.length / bands
  const beat = new Float32Array(frames).fill(-1000)
  const downbeat = new Float32Array(frames).fill(-1000)
  const starts = chunkStarts(frames, chunk, border)
  const done = new Uint8Array(frames) // keep_first: a frame already set by an earlier chunk stays
  for (const start of starts) {
    const left = Math.max(0, -start)
    const end = Math.min(start + chunk, frames)
    const right = Math.max(0, Math.min(border, start + chunk - frames))
    const length = left + (end - Math.max(start, 0)) + right
    const input = new Float32Array(length * bands) // zeros pad both ends
    input.set(spect.subarray(Math.max(start, 0) * bands, end * bands), left * bands)
    const out = await run(input, length)
    // Drop the borders and place the rest at [start + border, start + chunk − border).
    for (let i = border; i < length - border; i++) {
      const f = start + i
      if (f < 0 || f >= frames || done[f]) continue
      beat[f] = out.beat[i]!
      downbeat[f] = out.downbeat[i]!
      done[f] = 1
    }
  }
  return { beat, downbeat }
}

/**
 * Frames that are the maximum within ±3 frames (±60 ms at 50 fps) and above logit 0 (p > 0.5),
 * with runs of adjacent peaks merged to their running mean (`deduplicate_peaks`, width 1).
 */
export function pickPeaks(logits: Float32Array): number[] {
  const n = logits.length
  const peaks: number[] = []
  for (let i = 0; i < n; i++) {
    const v = logits[i]!
    if (!(v > 0)) continue
    let max = -Infinity
    for (let j = Math.max(0, i - 3); j <= Math.min(n - 1, i + 3); j++)
      max = Math.max(max, logits[j]!)
    if (v === max) peaks.push(i)
  }
  const out: number[] = []
  let mean = 0
  let count = 0
  for (const p of peaks) {
    if (count && p - mean <= 1) {
      count++
      mean += (p - mean) / count
    } else {
      if (count) out.push(mean)
      mean = p
      count = 1
    }
  }
  if (count) out.push(mean)
  return out
}

/**
 * Refines a peak at frame `f` to sub-frame precision: the vertex of the parabola through the
 * logits at f − 1, f, f + 1. Peaks are picked on a 20 ms frame grid; without this the click would
 * sit up to 10 ms off the beat (NFR-5 allows 5) and the tempo would wobble in 20 ms steps.
 * Merged peaks (non-integer positions) are kept as they are.
 */
export function refinePeak(logits: Float32Array, f: number): number {
  if (!Number.isInteger(f) || f <= 0 || f >= logits.length - 1) return f
  const [a, b, c] = [logits[f - 1]!, logits[f]!, logits[f + 1]!]
  const curvature = a - 2 * b + c
  if (!(curvature < 0)) return f
  return f + Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / curvature))
}

/**
 * Beats and downbeats in seconds, refined to sub-frame precision; each downbeat moves to its
 * nearest beat (duplicates dropped).
 */
export function framesToBeats(
  logits: FrameLogits,
  fps: number,
): { beats: number[]; downbeats: number[] } {
  const beats = pickPeaks(logits.beat).map((f) => refinePeak(logits.beat, f) / fps)
  const snapped = pickPeaks(logits.downbeat).map((f) => {
    const t = f / fps
    if (!beats.length) return t
    return beats.reduce((best, b) => (Math.abs(b - t) < Math.abs(best - t) ? b : best))
  })
  return { beats, downbeats: [...new Set(snapped)].sort((a, b) => a - b) }
}
