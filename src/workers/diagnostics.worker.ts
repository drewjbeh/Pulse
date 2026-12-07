import { detectWasmFeatures } from '../core/wasm-features'
import type { WorkerDiagnostics } from './protocol'

// Reports what the analysis/export workers will have available on this device.
const scope = self as DedicatedWorkerGlobalScope

scope.onmessage = () => {
  const report: WorkerDiagnostics = {
    wasm: detectWasmFeatures(),
    crossOriginIsolated: scope.crossOriginIsolated,
    offscreenCanvas: typeof OffscreenCanvas === 'function',
    hardwareConcurrency: scope.navigator.hardwareConcurrency,
  }
  scope.postMessage(report)
}
