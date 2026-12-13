/**
 * Waveform peaks (SPEC FR-E1): min and max per bin at several zoom levels, from the mono
 * analysis copy. Levels are 4× apart, so drawing never reads more than a few bins per pixel.
 * Values are 8-bit, scaled so the song's loudest sample is ±127: a 15-minute song is about
 * 0.8 MB at all levels.
 */

export interface PeakLevel {
  /** Source samples per bin. */
  samplesPerBin: number
  /** min, max, min, max, … (−127..127). */
  data: Int8Array
}

export interface Peaks {
  /** Sample rate of the samples the bins count. */
  sampleRate: number
  /** Finest level first. */
  levels: PeakLevel[]
}

export const BASE_SAMPLES_PER_BIN = 128
const LEVEL_FACTOR = 4
/** Coarser levels stop once a level has fewer bins than this. */
const MIN_BINS = 2048

export function computePeaks(samples: Float32Array, sampleRate: number): Peaks {
  let loudest = 0
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i]!)
    if (v > loudest) loudest = v
  }
  const scale = loudest > 0 ? 127 / loudest : 0
  const bins = Math.ceil(samples.length / BASE_SAMPLES_PER_BIN)
  const base = new Int8Array(bins * 2)
  for (let b = 0; b < bins; b++) {
    let min = Infinity
    let max = -Infinity
    const end = Math.min(samples.length, (b + 1) * BASE_SAMPLES_PER_BIN)
    for (let i = b * BASE_SAMPLES_PER_BIN; i < end; i++) {
      const v = samples[i]!
      if (v < min) min = v
      if (v > max) max = v
    }
    base[2 * b] = Math.round(min * scale)
    base[2 * b + 1] = Math.round(max * scale)
  }
  const levels: PeakLevel[] = [{ samplesPerBin: BASE_SAMPLES_PER_BIN, data: base }]
  for (;;) {
    const finer = levels.at(-1)!
    const finerBins = finer.data.length / 2
    if (finerBins < MIN_BINS * LEVEL_FACTOR) break
    const count = Math.ceil(finerBins / LEVEL_FACTOR)
    const data = new Int8Array(count * 2)
    for (let b = 0; b < count; b++) {
      let min = 127
      let max = -127
      const end = Math.min(finerBins, (b + 1) * LEVEL_FACTOR)
      for (let j = b * LEVEL_FACTOR; j < end; j++) {
        min = Math.min(min, finer.data[2 * j]!)
        max = Math.max(max, finer.data[2 * j + 1]!)
      }
      data[2 * b] = min
      data[2 * b + 1] = max
    }
    levels.push({ samplesPerBin: finer.samplesPerBin * LEVEL_FACTOR, data })
  }
  return { sampleRate, levels }
}

/**
 * Min and max (−1..1) of each pixel column from `start` seconds, `secPerPx` wide, read from the
 * coarsest level that still has at least one bin per pixel.
 */
export function peakColumns(
  peaks: Peaks,
  start: number,
  secPerPx: number,
  columns: number,
): Float32Array {
  const samplesPerPx = secPerPx * peaks.sampleRate
  let level = peaks.levels[0]!
  for (const candidate of peaks.levels)
    if (candidate.samplesPerBin <= samplesPerPx) level = candidate
  const bins = level.data.length / 2
  const out = new Float32Array(columns * 2)
  for (let x = 0; x < columns; x++) {
    const from = Math.floor(((start + x * secPerPx) * peaks.sampleRate) / level.samplesPerBin)
    const to = Math.max(
      from + 1,
      Math.floor(((start + (x + 1) * secPerPx) * peaks.sampleRate) / level.samplesPerBin),
    )
    let min = 0
    let max = 0
    for (let b = Math.max(0, from); b < Math.min(bins, to); b++) {
      min = Math.min(min, level.data[2 * b]!)
      max = Math.max(max, level.data[2 * b + 1]!)
    }
    out[2 * x] = min / 127
    out[2 * x + 1] = max / 127
  }
  return out
}
