/**
 * Where do the transients of a (time-stretched) signal land, relative to where the click will
 * play them? Used by spike S2 to check that stretched playback stays aligned with the click track
 * (FR-P2: the click plays beat t at t / speed).
 *
 * For each expected onset time, the detector looks within ±`searchSec` for the steepest rise of a
 * moving-average envelope. Its own bias is calibrated out beat by beat, by measuring the
 * unstretched source the same way (see `calibrated`).
 *
 * "Steepest" can be ambiguous: Rubber Band R2 sometimes splits a hit into two attacks of about
 * equal strength, ~40 ms apart, and the detector then reads whichever is steeper (2 beats of about
 * 5,000 in spike S2's renders, both at 180 BPM).
 *
 * The envelope window must span at least one period of the lowest fundamental (a kick sweeps down
 * to about 50 Hz, 20 ms; its early cycles are 7–10 ms). A shorter window follows the waveform's
 * half-cycles, so when a stretcher softens the first cycle, the steepest rise jumps to a later
 * half-cycle: on synthetic kicks a 2 ms window read Signalsmith's kicks 23–32 ms late where a
 * 10 ms window reads 4–8 ms (spike S2 review).
 */

export interface AlignmentResult {
  expected: number
  matched: number
  /** Signed offset per expected onset, ms (positive: the audio is late); null if unmatched. */
  beatOffsetsMs: (number | null)[]
  /** The matched offsets alone, in beat order. */
  offsetsMs: number[]
  medianMs: number
  p95AbsMs: number
  maxAbsMs: number
}

export interface AlignmentOptions {
  /**
   * Half-width of the search window around each expected onset. The detector's own bias is about
   * +10 ms, so the default of 60 ms reads calibrated offsets from about −70 to +50 ms. An onset
   * beyond that is unmatched, never clamped to the window's edge (see `REACH_SEC`).
   */
  searchSec?: number
  /** Envelope smoothing window. */
  smoothSec?: number
  /**
   * A window counts as matched if its steepest rise is at least this share of the median window's
   * steepest rise. The median, not the largest: one outlier (such as a stretcher's first onset
   * out of digital silence) would otherwise raise the bar for every other beat.
   */
  minRiseShare?: number
}

/**
 * Rises below this share of the largest one in the whole signal never count. With the median
 * reference alone, a render with no onset in any window would match its noise floor everywhere.
 */
const NOISE_SHARE = 0.01
/**
 * A beat is matched only if the steepest rise near its expected time, within this reach (and
 * never as far as 0.4 of the gap to a neighbouring beat), lies inside the search window. An onset
 * just beyond the window then can't be read as a clamped value from the window's edge, or as a
 * smaller rise inside it: a stretcher's pre-echo (Signalsmith's sits one block, ~120 ms, before
 * each hit) or a second attack. On spike S2's renders shifted by −100 to +80 ms, this left no
 * beat read more than 1 ms from its true offset; an edge test and a 50% dominance share left
 * hundreds.
 */
const REACH_SEC = 0.2

export function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return Number.NaN
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!
}

/** Rise of a causal moving-average envelope of |x| over `width` samples, per sample. */
function envelopeRise(samples: Float32Array, width: number): Float32Array {
  const envelope = new Float32Array(samples.length)
  let sum = 0
  for (let i = 0; i < samples.length; i++) {
    sum += Math.abs(samples[i]!)
    if (i >= width) sum -= Math.abs(samples[i - width]!)
    envelope[i] = sum / width
  }
  const rise = new Float32Array(samples.length)
  for (let i = width; i < samples.length; i++) rise[i] = envelope[i]! - envelope[i - width]!
  return rise
}

function summarize(beatOffsetsMs: (number | null)[]): Omit<AlignmentResult, 'expected'> {
  const offsetsMs = beatOffsetsMs.filter((offset): offset is number => offset !== null)
  const absolute = offsetsMs.map(Math.abs)
  return {
    matched: offsetsMs.length,
    beatOffsetsMs,
    offsetsMs,
    medianMs: median(offsetsMs),
    p95AbsMs: quantile(absolute, 0.95),
    maxAbsMs: absolute.length > 0 ? Math.max(...absolute) : Number.NaN,
  }
}

export function measureAlignment(
  samples: Float32Array,
  sampleRate: number,
  expectedSec: readonly number[],
  { searchSec = 0.06, smoothSec = 0.01, minRiseShare = 0.1 }: AlignmentOptions = {},
): AlignmentResult {
  const width = Math.max(1, Math.round(smoothSec * sampleRate))
  const rise = envelopeRise(samples, width)
  const search = Math.round(searchSec * sampleRate)
  const maxRise = (from: number, to: number) => {
    let max = 0
    for (let i = Math.max(width, from); i <= Math.min(rise.length - 1, to); i++) {
      if (rise[i]! > max) max = rise[i]!
    }
    return max
  }

  // Steepest rise near each beat first, then judge them all against the typical one.
  const peaks = expectedSec.map((time, index) => {
    const centre = Math.round(time * sampleRate)
    // A hit the signal cuts off within its window can't be measured like a whole one.
    if (centre + search + width > samples.length - 1) return null
    const gap = Math.min(
      index > 0 ? time - expectedSec[index - 1]! : Infinity,
      index < expectedSec.length - 1 ? expectedSec[index + 1]! - time : Infinity,
    )
    const reach = Math.max(search + width, Math.round(Math.min(REACH_SEC, 0.4 * gap) * sampleRate))
    const from = Math.max(width, centre - reach)
    const to = Math.min(rise.length - 1, centre + reach)
    if (from > to) return null
    let best = from
    for (let i = from; i <= to; i++) if (rise[i]! > rise[best]!) best = i
    return {
      offset: ((best - centre) / sampleRate) * 1000,
      rise: rise[best]!,
      valid: Math.abs(best - centre) <= search,
    }
  })
  const largest = maxRise(0, rise.length - 1)
  const typical = median(peaks.flatMap((peak) => (peak && peak.rise > 0 ? [peak.rise] : [])))
  const threshold = Math.max(minRiseShare * typical, NOISE_SHARE * largest)
  const beatOffsetsMs = peaks.map((peak) =>
    peak && peak.valid && largest > 0 && peak.rise >= threshold ? peak.offset : null,
  )
  return { expected: expectedSec.length, ...summarize(beatOffsetsMs) }
}

/**
 * Subtracts the detector's own bias, measured on the unstretched source with the same expected
 * onsets, beat by beat: what is left is the offset the stretcher adds. A beat the source
 * measurement missed falls back to the source's median bias.
 */
export function calibrated(result: AlignmentResult, source: AlignmentResult): AlignmentResult {
  const beatOffsetsMs = result.beatOffsetsMs.map((offset, i) =>
    offset === null ? null : offset - (source.beatOffsetsMs[i] ?? source.medianMs),
  )
  return { expected: result.expected, ...summarize(beatOffsetsMs) }
}
