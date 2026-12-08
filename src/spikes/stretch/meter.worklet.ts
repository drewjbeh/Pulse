import { METER_MESSAGE, STALL_PROCESSOR, type MeterSnapshot, type StallOptions } from './protocol'

/**
 * Times every `process()` call of processors registered after this module loads, whatever their
 * source: Signalsmith's processor is third-party code, so instead of editing it, this wraps
 * `registerProcessor` (a writable global) and subclasses each processor class it receives.
 * Load it with `audioWorklet.addModule()` before the engine modules.
 *
 * Snapshots go out on the processor's own port as `['pulse-meter', snapshot]`, about once per
 * second of audio. Signalsmith's main-thread code ignores message ids it doesn't know.
 *
 * Also registers `pulse-stall` (unmetered), a positive control for the live dropout measures.
 */

const HISTOGRAM_BUCKETS = 21
const QUANTUM_FRAMES = 128
/** Quanta between snapshots; renders that should be fully counted end on a multiple of this. */
const REPORT_EVERY = Math.max(1, Math.round(sampleRate / QUANTUM_FRAMES))
const BUDGET_MS = (QUANTUM_FRAMES / sampleRate) * 1000
// A Date.now() reading is floor(end) - floor(start), so a call that took d ms reads floor(d) or
// floor(d) + 1: a reading r only says that d lies in (r - 1, r + 1).
/** Readings that are over budget whatever the true duration (4 ms at 44.1 and 48 kHz). */
const CERTAINLY_OVER_MS = Math.ceil(BUDGET_MS) + 1
/** Readings that could be either side of the budget (2 and 3 ms at 44.1 and 48 kHz). */
const AMBIGUOUS_FROM_MS = Math.floor(BUDGET_MS)

type ProcessFn = AudioWorkletProcessorImpl['process']

const originalRegister = registerProcessor

function register(name: string, processorCtor: AudioWorkletProcessorConstructor): void {
  const Base = processorCtor as unknown as new (options?: unknown) => AudioWorkletProcessorImpl

  class Metered extends Base {
    readonly #stats: MeterSnapshot = {
      processor: name,
      sampleRate,
      budgetMs: BUDGET_MS,
      quanta: 0,
      busyMs: 0,
      maxMs: 0,
      overBudget: 0,
      ambiguous: 0,
      histogram: new Array<number>(HISTOGRAM_BUCKETS).fill(0),
    }

    override process(...args: Parameters<ProcessFn>): boolean {
      const start = Date.now()
      const keepAlive = super.process(...args)
      const ms = Date.now() - start

      const stats = this.#stats
      stats.quanta++
      stats.busyMs += ms
      if (ms > stats.maxMs) stats.maxMs = ms
      if (ms >= CERTAINLY_OVER_MS) stats.overBudget++
      else if (ms >= AMBIGUOUS_FROM_MS) stats.ambiguous++
      stats.histogram[Math.min(ms, HISTOGRAM_BUCKETS - 1)]!++
      if (stats.quanta % REPORT_EVERY === 0) {
        this.port.postMessage([METER_MESSAGE, { ...stats, histogram: [...stats.histogram] }])
      }
      return keepAlive
    }
  }

  originalRegister(name, Metered as unknown as AudioWorkletProcessorConstructor)
}

/**
 * Busy-waits `stallMs` once every `everySec` of audio, to check that a dropout measure actually
 * responds to dropouts before a zero from it is trusted. Outputs silence.
 */
class StallProcessor extends AudioWorkletProcessor {
  readonly #stallMs: number
  readonly #everyFrames: number
  #nextFrame: number

  constructor(options?: { processorOptions?: StallOptions }) {
    super()
    const { stallMs = 0, everySec = 1 } = options?.processorOptions ?? {}
    this.#stallMs = stallMs
    this.#everyFrames = Math.max(QUANTUM_FRAMES, Math.round(everySec * sampleRate))
    this.#nextFrame = currentFrame + this.#everyFrames
  }

  process(): boolean {
    if (this.#stallMs > 0 && currentFrame >= this.#nextFrame) {
      this.#nextFrame += this.#everyFrames
      const until = Date.now() + this.#stallMs
      while (Date.now() < until) continue
    }
    return true
  }
}

originalRegister(STALL_PROCESSOR, StallProcessor)
;(globalThis as { registerProcessor: typeof registerProcessor }).registerProcessor = register
