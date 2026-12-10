import { EssentiaEngine, type EssentiaLike } from '../core/analysis/essentia-engine'
import { buildBeatMap } from '../core/analysis/post/build'
import type { AnalysisRequest, AnalysisResponse, EngineInfo } from './protocol'

/**
 * Analysis worker: runs Essentia off the main thread, then Pulse's post-processing (pulse level,
 * downbeats and meter, tempo sections; core/analysis/post), which needs the same audio.
 *
 * Must stay a URL-loaded module worker (never `?worker&inline` or blob:): Essentia's embind glue
 * generates code with `new Function`, which the page CSP forbids in blob: workers (SPEC §6.4).
 * Its ES build also compiles the ~2 MB WASM synchronously on import (load and compile take
 * 168–187 ms on the Pixel 6 Pro), which would freeze the UI on the main thread.
 */
const scope = self as DedicatedWorkerGlobalScope

interface EssentiaRuntime {
  essentia: EssentiaLike
  info(): EngineInfo
}

let runtime: Promise<EssentiaRuntime> | undefined

/** Loads Essentia once per worker; the timing covers module evaluation and WASM compilation. */
function loadEssentia(): Promise<EssentiaRuntime> {
  runtime ??= (async () => {
    const start = performance.now()
    const [{ EssentiaWASM }, { default: Essentia }] = await Promise.all([
      import('essentia.js/dist/essentia-wasm.es.js'),
      import('essentia.js/dist/essentia.js-core.es.js'),
    ])
    const essentia = new Essentia(EssentiaWASM)
    const loadMs = performance.now() - start
    return {
      essentia,
      info: () => ({
        essentiaVersion: essentia.version,
        loadMs,
        heapBytes: EssentiaWASM.HEAPU8.byteLength,
      }),
    }
  })()
  return runtime
}

function reply(message: AnalysisResponse): void {
  scope.postMessage(message)
}

scope.onmessage = async (event: MessageEvent<AnalysisRequest>) => {
  const request = event.data
  try {
    const { essentia, info } = await loadEssentia()
    if (request.type === 'load') {
      reply({ type: 'loaded', id: request.id, info: info() })
      return
    }
    const engine = new EssentiaEngine(essentia, request.method)
    const start = performance.now()
    const raw = await engine.analyze(request.audio, {
      // Cancellation terminates this worker (the call blocks), so this signal never fires.
      signal: new AbortController().signal,
      ...(request.minBpm !== undefined && { minBpm: request.minBpm }),
      ...(request.maxBpm !== undefined && { maxBpm: request.maxBpm }),
    })
    const analyzeMs = performance.now() - start
    const { beatMap, timings } = buildBeatMap(raw, request.audio, {
      engine: engine.id,
      sourceSampleRate: request.sourceSampleRate,
      durationSec: request.durationSec,
    })
    reply({
      type: 'result',
      id: request.id,
      engine: engine.id,
      raw,
      beatMap,
      analyzeMs,
      postMs: timings,
      info: info(),
    })
  } catch (error) {
    reply({
      type: 'error',
      id: request.id,
      message: error instanceof Error ? error.message : String(error),
    })
  }
}
