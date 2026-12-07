/**
 * Message types shared between the main thread and workers.
 * Types only and lib-neutral, so both tsconfig.app.json (DOM) and tsconfig.worker.json
 * (WebWorker) can import it.
 */
import type { WasmFeatures } from '../core/wasm-features'

export interface WorkerDiagnostics {
  wasm: WasmFeatures
  crossOriginIsolated: boolean
  offscreenCanvas: boolean
  hardwareConcurrency: number
}
