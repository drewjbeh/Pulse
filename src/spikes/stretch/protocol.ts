/**
 * Messages between the S2 spike page and its AudioWorklets. Types only and lib-neutral, so the
 * app (DOM) and worklet (AudioWorkletGlobalScope) tsconfigs can both import it.
 */

/** Sent by the meter wrapper as `['pulse-meter', MeterSnapshot]` on the processor's port. */
export const METER_MESSAGE = 'pulse-meter'

/** Registered by meter.worklet.ts: a processor that stalls the audio thread on purpose. */
export const STALL_PROCESSOR = 'pulse-stall'
export interface StallOptions {
  stallMs?: number
  everySec?: number
}

/**
 * Processing time of `process()` calls (render quanta) inside the worklet, cumulative since the
 * processor started. AudioWorkletGlobalScope has no `performance.now()`, so times come from
 * `Date.now()` (1 ms steps): a call that took d ms reads floor(d) or floor(d) + 1. A single
 * reading is coarse, but the mean over many quanta is unbiased.
 */
export interface MeterSnapshot {
  processor: string
  sampleRate: number
  /** Duration of one render quantum (128 frames), ms: the hard per-call budget. */
  budgetMs: number
  quanta: number
  busyMs: number
  maxMs: number
  /** Calls certainly over budget: read at ceil(budgetMs) + 1 ms or more (4 ms at 48 kHz). */
  overBudget: number
  /** Calls read within 1 ms of the budget (2–3 ms at 48 kHz): could be either side of it. */
  ambiguous: number
  /** Counts of calls measured at 0, 1, … 19 ms; the last bucket is ≥ 20 ms. */
  histogram: number[]
}

export type RubberBandEngine = 'faster' | 'finer'

/** Messages to the Rubber Band processor. */
export type RubberBandRequest =
  | { type: 'init'; module: WebAssembly.Module; engine: RubberBandEngine }
  /** Song channels at the context's sample rate. Transferred. */
  | { type: 'load'; channels: Float32Array[] }
  | {
      type: 'play'
      /** Context time at which output starts. */
      at: number
      /** Source position, seconds. */
      inputSec: number
      speed: number
      loop?: { startSec: number; endSec: number }
    }
  | { type: 'stop' }

/** Rubber Band's priming for one start, as measured on the audio thread. */
export interface PrimingStats {
  /** Paced steps (the pad, then one feed each). */
  steps: number
  /** Audio-thread time over all steps, ms. */
  workMs: number
  /** The longest single step, ms. Pacing can't help a step longer than the device's headroom. */
  maxStepMs: number
}

export type RubberBandReply =
  | { type: 'ready'; startPad: number; startDelay: number }
  | { type: 'loaded'; durationSec: number }
  | { type: 'playing' }
  /**
   * Priming (start pad in, start delay out) is done: `workMs` of audio-thread time over `steps`
   * paced steps, the longest taking `maxStepMs` (Date.now() resolution: 1 ms). `late`: it was
   * not finished by the start time, and the rest ran in one quantum.
   */
  | ({ type: 'primed'; late: boolean } & PrimingStats)
  /** Rubber Band could not fill a render quantum in time; should never happen. */
  | { type: 'starved'; count: number }
  | { type: 'error'; message: string }
