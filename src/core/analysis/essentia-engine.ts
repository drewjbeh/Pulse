import type { BpmCandidate } from '../beatmap/types'
import type { AnalyzeOptions, BeatEngine, RawBeats } from './engine'

/**
 * Beat engine backed by Essentia.js `RhythmExtractor2013` (SPEC §6.4).
 *
 * The Essentia instance is injected: the analysis worker passes the browser ES build, tests and
 * the M2 benchmark pass the Node UMD build. Both run the same WASM, so results match.
 */

/** The embind std::vector<float> handle. Must be `delete()`d, or WASM memory leaks. */
export interface EssentiaVector {
  size(): number
  get(index: number): number
  delete(): void
}

export interface RhythmExtractorResult {
  bpm: number
  ticks: EssentiaVector
  confidence: number
  estimates: EssentiaVector
  bpmIntervals: EssentiaVector
}

/** The part of the essentia.js `Essentia` class this engine uses. */
export interface EssentiaLike {
  version: string
  arrayToVector(input: Float32Array): EssentiaVector
  RhythmExtractor2013(
    signal: EssentiaVector,
    maxTempo: number,
    method: string,
    minTempo: number,
  ): RhythmExtractorResult
}

export type EssentiaMethod = 'multifeature' | 'degara'

/**
 * Parameter ranges RhythmExtractor2013 accepts, measured with essentia.js 0.1.3. Out-of-range
 * values, NaN, and ranges narrower than `minSpan` throw a raw C++ exception and leak WASM memory,
 * so `clampTempoRange` fixes them before the call.
 */
export const ESSENTIA_TEMPO_LIMITS = {
  minTempo: { min: 40, max: 180 },
  maxTempo: { min: 60, max: 250 },
  /** maxTempo − minTempo must be at least this. */
  minSpan: 20,
} as const

/**
 * Pulse's default search range. The ceiling stays at Essentia's own default of 208: spike S1
 * found that raising it to 250 does not let the tracker follow a pulse above ~200 BPM. Fast songs
 * come back at half tempo either way (from ~165 BPM with this range) and are doubled by Pulse
 * (SPEC FR-A8). M2 compares 208 and 250 on real music.
 */
export const DEFAULT_MIN_BPM = ESSENTIA_TEMPO_LIMITS.minTempo.min
export const DEFAULT_MAX_BPM = 208

/** BeatTrackerMultiFeature reports confidence on a 0 – 5.32 scale. */
const MULTIFEATURE_MAX_CONFIDENCE = 5.32

/** Peak level below which input counts as silence (−80 dBFS); Essentia is then not called. */
const SILENCE_PEAK = 1e-4
/**
 * How far outside the requested range a result may fall before it counts as no tempo. Essentia
 * returns ~738 BPM on silence, and when a hint range excludes every tempo it can track.
 */
const RANGE_TOLERANCE = 0.05

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/**
 * Turns any requested range into one RhythmExtractor2013 accepts: non-finite bounds fall back to
 * the defaults, reversed bounds are swapped, ranges narrower than `minSpan` are widened around
 * their centre, and both ends are clamped to Essentia's limits.
 */
export function clampTempoRange(
  minBpm: number,
  maxBpm: number,
): { minTempo: number; maxTempo: number } {
  const { minTempo: minLimits, maxTempo: maxLimits, minSpan } = ESSENTIA_TEMPO_LIMITS
  let low = Number.isFinite(minBpm) ? minBpm : DEFAULT_MIN_BPM
  let high = Number.isFinite(maxBpm) ? maxBpm : DEFAULT_MAX_BPM
  if (high < low) [low, high] = [high, low]
  if (high - low < minSpan) {
    const centre = (low + high) / 2
    low = centre - minSpan / 2
    high = centre + minSpan / 2
  }
  const minTempo = Math.round(clamp(low, minLimits.min, minLimits.max))
  // minTempo ≤ 180, so minTempo + minSpan ≤ 200 always fits under maxTempo's limit of 250.
  const maxTempo = Math.round(
    clamp(Math.max(high, minTempo + minSpan), maxLimits.min, maxLimits.max),
  )
  return { minTempo, maxTempo }
}

/** The result when there is no tempo to report: silent input or a degenerate Essentia result. */
function noTempo(): RawBeats {
  return { beats: [], bpm: 0, bpmCandidates: [], confidence: 0 }
}

function peakLevel(samples: Float32Array): number {
  let peak = 0
  for (let i = 0; i < samples.length; i++) {
    const level = Math.abs(samples[i]!)
    if (level > peak) peak = level
  }
  return peak
}

function toArray(vector: EssentiaVector): number[] {
  const length = vector.size()
  const out = new Array<number>(length)
  for (let i = 0; i < length; i++) out[i] = vector.get(i)
  return out
}

const CANDIDATE_TOLERANCE = 0.02

/**
 * First-pass tempo candidates from Essentia's per-segment estimates: each candidate is scored by
 * the share of estimates within 2% of it, and candidates within 2% of a better one are merged
 * into it. The global bpm comes first among equal scores. M1 post-processing adds the
 * ×½ / ×2 / ×⅔ / ×3⁄2 alternatives.
 */
export function candidatesFromEstimates(bpm: number, estimates: readonly number[]): BpmCandidate[] {
  const values = estimates.length > 0 ? estimates : [bpm]
  const near = (a: number, b: number) => Math.abs(a - b) <= b * CANDIDATE_TOLERANCE
  const primary = Math.round(bpm * 10) / 10
  const scored = [primary, ...values.map((v) => Math.round(v * 10) / 10)].map((candidate) => ({
    bpm: candidate,
    score: values.filter((v) => near(v, candidate)).length / values.length,
  }))
  // Stable sort keeps the primary (index 0) ahead of equally scored estimates.
  scored.sort((a, b) => b.score - a.score)

  const kept: BpmCandidate[] = []
  for (const candidate of scored) {
    if (!kept.some((k) => near(candidate.bpm, k.bpm))) kept.push(candidate)
    if (kept.length === 5) break
  }
  return kept
}

function describeError(error: unknown): Error {
  if (error instanceof Error) return error
  // embind surfaces C++ exceptions as a numeric pointer.
  if (typeof error === 'number') return new Error(`Essentia threw a native exception (${error})`)
  return new Error(String(error))
}

export class EssentiaEngine implements BeatEngine {
  readonly id: string

  constructor(
    private readonly essentia: EssentiaLike,
    private readonly method: EssentiaMethod = 'multifeature',
  ) {
    this.id = `essentia-${method}`
  }

  async analyze(mono44k: Float32Array, options: AnalyzeOptions): Promise<RawBeats> {
    options.signal.throwIfAborted()
    if (mono44k.length === 0) throw new RangeError('Cannot analyze empty audio')
    if (peakLevel(mono44k) < SILENCE_PEAK) return noTempo()

    const { minTempo, maxTempo } = clampTempoRange(
      options.minBpm ?? DEFAULT_MIN_BPM,
      options.maxBpm ?? DEFAULT_MAX_BPM,
    )

    const signal = this.essentia.arrayToVector(mono44k)
    let result: RhythmExtractorResult | undefined
    try {
      // One blocking call: cancellation mid-analysis works by terminating the worker (SPEC §6.4).
      result = this.essentia.RhythmExtractor2013(signal, maxTempo, this.method, minTempo)
      const inRange =
        result.bpm >= minTempo * (1 - RANGE_TOLERANCE) &&
        result.bpm <= maxTempo * (1 + RANGE_TOLERANCE)
      if (!inRange) return noTempo() // also catches 0 and NaN
      const estimates = toArray(result.estimates)
      return {
        beats: toArray(result.ticks),
        bpm: result.bpm,
        bpmCandidates: candidatesFromEstimates(result.bpm, estimates),
        confidence:
          this.method === 'degara'
            ? null // degara always reports 0: no confidence estimate
            : clamp(result.confidence / MULTIFEATURE_MAX_CONFIDENCE, 0, 1),
      }
    } catch (error) {
      throw describeError(error)
    } finally {
      signal.delete()
      result?.ticks.delete()
      result?.estimates.delete()
      result?.bpmIntervals.delete()
    }
  }
}
