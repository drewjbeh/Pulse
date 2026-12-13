import type { BpmCandidate } from '../beatmap/types'

/**
 * A beat-tracking backend (docs/SPEC.md §6.4). v1 ships Essentia.js; an ONNX model can be added
 * as another implementation if the benchmark gate (§9.2) requires it.
 */
export interface BeatEngine {
  /** e.g. "essentia-multifeature", "essentia-degara", "onnx-beatthis". */
  readonly id: string
  analyze(mono44k: Float32Array, options: AnalyzeOptions): Promise<RawBeats>
}

export interface AnalyzeOptions {
  /** Narrowed by the tap-tempo hint (FR-A6). */
  minBpm?: number
  maxBpm?: number
  signal: AbortSignal
}

/**
 * Engine output before Pulse post-processing (tempo candidates, downbeats, grid fit).
 * When the engine finds no tempo (silent input, input too short to track, or a result outside the
 * requested range, as with a hint that excludes every tempo it can track), `beats` and
 * `bpmCandidates` are empty, `bpm` is 0 and `confidence` is 0.
 */
export interface RawBeats {
  /** Beat times, seconds. */
  beats: number[]
  bpm: number
  bpmCandidates: BpmCandidate[]
  /**
   * Normalized 0..1, or `null` when the engine has no meaningful confidence (e.g. Essentia's
   * degara method). Pulse then derives one from beat-interval regularity (SPEC §6.4).
   */
  confidence: number | null
  /** Only if the engine provides them; otherwise Pulse's downbeat heuristic runs. */
  downbeats?: number[]
  /** Frame activations, if the engine has them (Beat This!): Pulse re-tracks on them. */
  activation?: Activation
}

/** A beat model's activations, one value per frame. */
export interface Activation {
  fps: number
  /** Logits (Beat This!'s output): p = sigmoid(logit). */
  beat: Float32Array
  downbeat: Float32Array
  /** The drum onset envelope at `fps` (post/retrack.ts), from the engine's spectrogram. */
  drums: Float32Array
}

/** Essentia's RhythmExtractor2013 only accepts 44.1 kHz input. */
export const ANALYSIS_SAMPLE_RATE = 44_100
