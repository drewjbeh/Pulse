/**
 * Message types shared between the main thread and workers.
 * Types only and lib-neutral, so both tsconfig.app.json (DOM) and tsconfig.worker.json
 * (WebWorker) can import it.
 */
import type { RawBeats } from '../core/analysis/engine'
import type { EssentiaMethod } from '../core/analysis/essentia-engine'
import type { WasmFeatures } from '../core/wasm-features'

export interface WorkerDiagnostics {
  wasm: WasmFeatures
  crossOriginIsolated: boolean
  offscreenCanvas: boolean
  hardwareConcurrency: number
}

// ── Analysis worker ──────────────────────────────────────────────────────────────────────────

export interface LoadRequest {
  type: 'load'
  id: number
}

export interface AnalyzeRequest {
  type: 'analyze'
  id: number
  /** Mono, 44.1 kHz. Transferred, not copied: the sender loses access to the buffer. */
  audio: Float32Array
  method: EssentiaMethod
  minBpm?: number
  maxBpm?: number
}

export type AnalysisRequest = LoadRequest | AnalyzeRequest

export interface EngineInfo {
  essentiaVersion: string
  /** Time to load the Essentia module and compile its WASM, once per worker. */
  loadMs: number
  /** Current WASM heap size. WASM memory never shrinks, so this is also the peak. */
  heapBytes: number
}

export type AnalysisResponse =
  | { type: 'loaded'; id: number; info: EngineInfo }
  | {
      type: 'result'
      id: number
      engine: string
      raw: RawBeats
      analyzeMs: number
      info: EngineInfo
    }
  | { type: 'error'; id: number; message: string }
