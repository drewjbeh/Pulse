import { PowerSpectrum } from '../../audio/fft'

/**
 * Downbeats and meter (SPEC FR-A3, §6.4): Essentia tracks beats but not bars, so Pulse scores
 * each (meter, phase) hypothesis on features measured at the beats:
 * - **low band** (kick and bass, 43–172 Hz) at the beat. Down-weighted when it barely changes
 *   from beat to beat (four-on-the-floor or double bass), where it can't mark the bar;
 * - **snare backbeat**: a rise of mid-band (1.5–5 kHz) energy at the beat, expected on the
 *   beats between downbeats (2 and 4 in 4/4);
 * - **onset strength**: the overall rise in energy at the beat;
 * - **chroma change**: how much the harmony after the beat differs from before it.
 *
 * Meters 3 and 4 are compared. 2/4 reads as 4/4: in a duple meter beats 1 and 3 differ only by
 * bar-level cues (harmony, a stronger kick on 1), which is what the 4/4 phase decides. The
 * meter confidence is how clearly the best meter beats the other (FR-A3, FR-A7); the phase
 * confidence how clearly its downbeat beats the other phases of that meter (FR-C5). Dense mixes
 * often show a clear 4/4 with beat 1 and beat 3 hard to tell apart.
 */

export interface BeatFeatures {
  low: Float64Array
  snare: Float64Array
  onset: Float64Array
  chromaChange: Float64Array
  /** Spread of the low band across beats (natural-log units, 10th to 90th percentile). */
  lowSpread: number
}

const SMALL = 512 // 11.6 ms at 44.1 kHz
const LARGE = 4096 // 93 ms: 10.8 Hz bins for chroma
const EPSILON = 1e-10

function bandRange(size: number, rate: number, lowHz: number, highHz: number): [number, number] {
  const bin = rate / size
  return [Math.max(1, Math.round(lowHz / bin)), Math.min(size / 2, Math.round(highHz / bin))]
}

function sum(power: Float64Array, [from, to]: [number, number]) {
  let total = 0
  for (let k = from; k <= to; k++) total += power[k]!
  return total
}

/** Mean positive change of log power between two spectra over a band. */
/**
 * Mean rise of log power from `before` to `after` over a band. Bins are floored 40 dB below the
 * louder frame's loudest bin: below that, leakage and noise would make random "onsets".
 */
function flux(after: Float64Array, before: Float64Array, [from, to]: [number, number]) {
  let peak = 0
  for (let k = 0; k < after.length; k++) peak = Math.max(peak, after[k]!, before[k]!)
  const floor = peak * 1e-4 + EPSILON
  let total = 0
  for (let k = from; k <= to; k++)
    total += Math.max(0, Math.log(after[k]! + floor) - Math.log(before[k]! + floor))
  return total / (to - from + 1)
}

function chroma(power: Float64Array, size: number, rate: number): Float64Array {
  const out = new Float64Array(12)
  const [from, to] = bandRange(size, rate, 80, 2000)
  for (let k = from; k <= to; k++) {
    const pitch = Math.round(12 * Math.log2((k * rate) / size / 440)) // semitones from A4
    out[((pitch % 12) + 12) % 12]! += Math.sqrt(power[k]!)
  }
  return out
}

function cosineDistance(a: Float64Array, b: Float64Array) {
  let ab = 0
  let aa = 0
  let bb = 0
  for (let i = 0; i < a.length; i++) {
    ab += a[i]! * b[i]!
    aa += a[i]! * a[i]!
    bb += b[i]! * b[i]!
  }
  return aa > 0 && bb > 0 ? 1 - ab / Math.sqrt(aa * bb) : 0
}

const percentile = (values: Float64Array, share: number) => {
  const sorted = Float64Array.from(values).sort()
  return sorted.length ? sorted[Math.floor(share * (sorted.length - 1))]! : 0
}

/** Measures the features at each beat of `audio` (mono, `rate` Hz). */
export function beatFeatures(
  audio: Float32Array,
  rate: number,
  beats: readonly number[],
): BeatFeatures {
  const small = new PowerSpectrum(SMALL * 2) // 1024: 43 Hz bins
  const large = new PowerSpectrum(LARGE)
  const lowBand = bandRange(small.size, rate, 43, 172)
  const midBand = bandRange(small.size, rate, 1500, 5000)
  const allBand = bandRange(small.size, rate, 43, 16_000)
  const n = beats.length
  const features: BeatFeatures = {
    low: new Float64Array(n),
    snare: new Float64Array(n),
    onset: new Float64Array(n),
    chromaChange: new Float64Array(n),
    lowSpread: 0,
  }
  const at = new Float64Array(small.size / 2 + 1)
  const before = new Float64Array(small.size / 2 + 1)
  const chromas: Float64Array[] = []
  for (let i = 0; i < n; i++) {
    const sample = Math.round(beats[i]! * rate)
    small.compute(audio, sample - SMALL / 2, at) // centred just after the onset
    const beforeStart = sample - SMALL / 2 - small.size // the frame before it
    small.compute(audio, beforeStart, before)
    // Floored 30 dB below the frame's total, so near-silent low bands don't vary at random.
    features.low[i] = Math.log(sum(at, lowBand) + 1e-3 * sum(at, allBand) + EPSILON)
    // Before the audio starts that frame is zeros, which would make any onset look huge: missing.
    features.snare[i] = beforeStart < 0 ? NaN : flux(at, before, midBand)
    features.onset[i] = beforeStart < 0 ? NaN : flux(at, before, allBand)
    // Harmony of the span after the beat, from a frame in its middle.
    const next = beats[i + 1] ?? beats[i]! + (beats[i]! - (beats[i - 1] ?? beats[i]! - 0.5))
    const middle = Math.round(((beats[i]! + next) / 2) * rate)
    chromas.push(chroma(large.compute(audio, middle - LARGE / 2), LARGE, rate))
  }
  for (let i = 1; i < n; i++)
    features.chromaChange[i] = cosineDistance(chromas[i - 1]!, chromas[i]!)
  features.lowSpread = percentile(features.low, 0.9) - percentile(features.low, 0.1)
  return features
}

export interface MeterCandidate {
  /** 3 or 4 from Pulse's heuristic; an engine's own downbeats may give other bar lengths. */
  beatsPerBar: number
  /** Index of the first downbeat among the beats, 0 … beatsPerBar − 1. */
  phase: number
  score: number
}

export interface MeterResult extends MeterCandidate {
  /** 0–1: how clearly the best meter (3 or 4 beats a bar) beats the other one (FR-A3, FR-A7). */
  meterConfidence: number
  /**
   * 0–1: how clearly the downbeat is on this beat and not another of the same meter, usually two
   * beats away in 4/4 (beat 1 against beat 3). Decides the accent's default (FR-C5).
   */
  phaseConfidence: number
  candidates: MeterCandidate[]
}

export const FEATURE_WEIGHTS = { low: 1, snare: 1, onset: 0.5, chroma: 0.5 }
/** The low band counts fully from this spread (natural log, about 9 dB) and not at all at 0. */
const LOW_SPREAD_FULL = 2
/**
 * The other features count fully from these spreads across beats (10th to 90th percentile) and
 * proportionally less below: a feature that barely changes from beat to beat (a steady tone, a
 * track without harmony changes) carries no information, and scaling it up would turn numerical
 * noise into a confident meter.
 */
const FLUX_SPREAD_FULL = 0.3 // mean log-power rise
const CHROMA_SPREAD_FULL = 0.05 // cosine distance

const spread = (values: Float64Array) => {
  const present = values.filter((v) => !Number.isNaN(v))
  return percentile(present, 0.9) - percentile(present, 0.1)
}
const presence = (values: Float64Array, full: number) => Math.min(1, spread(values) / full)
/** Score gap (in z-units) at which the confidence reaches 1 − 1/e. */
const CONFIDENCE_SCALE = 0.5

/**
 * Robust standard scores: median 0, scaled by the 10th–90th percentile spread (2.56 σ for normal
 * data). Not the MAD, which collapses on features with a few repeated levels (a kick on some
 * beats, none on others). Missing values score 0.
 */
function zScores(raw: Float64Array): Float64Array {
  const present = raw.filter((v) => !Number.isNaN(v))
  const median = percentile(present, 0.5)
  const scale = (percentile(present, 0.9) - percentile(present, 0.1)) / 2.56 || 1e-9
  return raw.map((v) => (Number.isNaN(v) ? 0 : Math.max(-6, Math.min(6, (v - median) / scale))))
}

/** Mean without the top and bottom 10%, so a single odd beat (a fill, a crash) can't swing it. */
function trimmedMean(list: number[]) {
  list.sort((a, b) => a - b)
  const cut = Math.floor(list.length * 0.1)
  const kept = list.slice(cut, list.length - cut)
  return kept.reduce((sum, v) => sum + v, 0) / kept.length
}

/** Trimmed mean of `values` where `select(position)` holds, minus that where it doesn't. */
function contrast(
  values: Float64Array,
  positions: Int32Array,
  select: (position: number) => boolean,
) {
  const inside: number[] = []
  const outside: number[] = []
  for (let i = 0; i < values.length; i++)
    (select(positions[i]!) ? inside : outside).push(values[i]!)
  return inside.length && outside.length ? trimmedMean(inside) - trimmedMean(outside) : 0
}

export function detectMeter(features: BeatFeatures, weights = FEATURE_WEIGHTS): MeterResult {
  const n = features.low.length
  const low = zScores(features.low)
  const snare = zScores(features.snare)
  const onset = zScores(features.onset)
  const chromaChange = zScores(features.chromaChange)
  const lowWeight = weights.low * Math.min(1, features.lowSpread / LOW_SPREAD_FULL)
  const snareWeight = weights.snare * presence(features.snare, FLUX_SPREAD_FULL)
  const onsetWeight = weights.onset * presence(features.onset, FLUX_SPREAD_FULL)
  const chromaWeight = weights.chroma * presence(features.chromaChange, CHROMA_SPREAD_FULL)
  const candidates: MeterCandidate[] = []
  for (const beatsPerBar of [4, 3] as const) {
    for (let phase = 0; phase < beatsPerBar; phase++) {
      const positions = Int32Array.from(
        { length: n },
        (_, i) => (((i - phase) % beatsPerBar) + beatsPerBar) % beatsPerBar,
      )
      const downbeat = (p: number) => p === 0
      // The snare's beats: 2 and 4 in 4/4; in 3/4 the beats after the downbeat.
      const backbeat = beatsPerBar === 4 ? (p: number) => p % 2 === 1 : (p: number) => p !== 0
      const snareContrast =
        contrast(snare, positions, backbeat) -
        (beatsPerBar === 4 ? contrast(snare, positions, (p) => p % 2 === 0 && p !== 0) : 0)
      const score =
        lowWeight * contrast(low, positions, downbeat) +
        snareWeight * snareContrast +
        onsetWeight * contrast(onset, positions, downbeat) +
        chromaWeight * contrast(chromaChange, positions, downbeat)
      candidates.push({ beatsPerBar, phase, score })
    }
  }
  candidates.sort((a, b) => b.score - a.score)
  const best = candidates[0]!
  const clarity = (gap: number) => (n < 8 ? 0 : 1 - Math.exp(-Math.max(0, gap) / CONFIDENCE_SCALE))
  const otherMeter = candidates.find((c) => c.beatsPerBar !== best.beatsPerBar)!
  const otherPhase = candidates.find((c) => c.beatsPerBar === best.beatsPerBar && c !== best)!
  return {
    ...best,
    meterConfidence: clarity(best.score - otherMeter.score),
    phaseConfidence: clarity(best.score - otherPhase.score),
    candidates,
  }
}
