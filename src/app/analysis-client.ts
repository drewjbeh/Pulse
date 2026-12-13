import { ANALYSIS_SAMPLE_RATE, type RawBeats } from '../core/analysis/engine'
import type { BeatMap } from '../core/beatmap/types'
import type { Peaks } from '../core/waveform/peaks'
import type {
  AnalysisMethod,
  AnalysisRequest,
  BeatThisOptions,
  AnalysisResponse,
  AnalyzeRequest,
  EngineInfo,
} from '../workers/protocol'

export interface AnalysisResult {
  engine: string
  raw: RawBeats
  beatMap: BeatMap
  analyzeMs: number
  postMs: { pulseMs: number; meterMs: number; gridMs: number }
  peaks: Peaks
  peaksMs: number
  info: EngineInfo
}

export interface AnalyzeOptions {
  /** Default 'auto': Beat This! with WebGPU, else Essentia degara (SPEC §6.4, D5). */
  method?: AnalysisMethod
  beatThis?: BeatThisOptions
  minBpm?: number
  maxBpm?: number
  /** Tap-tempo hint, BPM (FR-A6). */
  tempoHint?: number
  /** Recorded in the BeatMap; default 44.1 kHz and the analysis copy's length. */
  sourceSampleRate?: number
  durationSec?: number
}

type Pending = { resolve: (response: AnalysisResponse) => void; reject: (error: Error) => void }

/**
 * Main-thread handle to the analysis worker. Analysis is one blocking call inside the worker, so
 * `cancel()` terminates the worker and the next request starts a fresh one (SPEC §6.4).
 */
export class AnalysisClient {
  private worker: Worker | undefined
  private nextId = 1
  private readonly pending = new Map<number, Pending>()

  private ensureWorker(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(new URL('../workers/analysis.worker.ts', import.meta.url), {
      type: 'module',
      name: 'pulse-analysis',
    })
    worker.onmessage = (event: MessageEvent<AnalysisResponse>) => {
      const waiter = this.pending.get(event.data.id)
      this.pending.delete(event.data.id)
      waiter?.resolve(event.data)
    }
    worker.onerror = (event) => {
      // An error queued by a worker that was already replaced must not fail the new one's requests.
      if (this.worker !== worker) return
      this.failAll(new Error(event.message || 'Analysis worker crashed'))
      this.terminate()
    }
    this.worker = worker
    return worker
  }

  private send(request: AnalysisRequest, transfer: Transferable[] = []): Promise<AnalysisResponse> {
    const worker = this.ensureWorker()
    return new Promise((resolve, reject) => {
      // Post first: the reply can only arrive in a later task, and a DataCloneError (e.g. an
      // already-transferred buffer) then leaves nothing behind in `pending`.
      worker.postMessage(request, transfer)
      this.pending.set(request.id, { resolve, reject })
    })
  }

  private failAll(error: Error): void {
    for (const waiter of this.pending.values()) waiter.reject(error)
    this.pending.clear()
  }

  private terminate(): void {
    this.worker?.terminate()
    this.worker = undefined
  }

  /** Loads Essentia ahead of the first analysis (e.g. while the user picks a file). */
  async load(method: AnalysisMethod = 'auto', beatThis?: BeatThisOptions): Promise<EngineInfo> {
    const response = await this.send({
      type: 'load',
      id: this.nextId++,
      method,
      ...(beatThis && { beatThis }),
    })
    if (response.type === 'error') throw new Error(response.message)
    if (response.type !== 'loaded') throw new Error(`Unexpected response: ${response.type}`)
    return response.info
  }

  /**
   * Analyzes mono 44.1 kHz audio. The buffer is transferred to the worker: `audio` is unusable
   * afterwards (pass a copy to keep it).
   */
  async analyze(audio: Float32Array, options: AnalyzeOptions = {}): Promise<AnalysisResult> {
    const request: AnalyzeRequest = {
      type: 'analyze',
      id: this.nextId++,
      audio,
      method: options.method ?? 'auto',
      ...(options.beatThis && { beatThis: options.beatThis }),
      sourceSampleRate: options.sourceSampleRate ?? ANALYSIS_SAMPLE_RATE,
      durationSec: options.durationSec ?? audio.length / ANALYSIS_SAMPLE_RATE,
      ...(options.minBpm !== undefined && { minBpm: options.minBpm }),
      ...(options.maxBpm !== undefined && { maxBpm: options.maxBpm }),
      ...(options.tempoHint !== undefined && { tempoHint: options.tempoHint }),
    }
    const response = await this.send(request, [audio.buffer])
    if (response.type === 'error') throw new Error(response.message)
    if (response.type !== 'result') throw new Error(`Unexpected response: ${response.type}`)
    return {
      engine: response.engine,
      raw: response.raw,
      beatMap: response.beatMap,
      analyzeMs: response.analyzeMs,
      postMs: response.postMs,
      peaks: response.peaks,
      peaksMs: response.peaksMs,
      info: response.info,
    }
  }

  /** Stops any running analysis. Pending promises reject with an AbortError. */
  cancel(): void {
    this.terminate()
    this.failAll(new DOMException('Analysis cancelled', 'AbortError'))
  }

  dispose(): void {
    this.cancel()
  }
}
