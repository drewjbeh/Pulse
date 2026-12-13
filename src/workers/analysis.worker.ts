import { ANALYSIS_SAMPLE_RATE, type BeatEngine } from '../core/analysis/engine'
import {
  EssentiaEngine,
  type EssentiaLike,
  type EssentiaMethod,
} from '../core/analysis/essentia-engine'
import { buildBeatMap } from '../core/analysis/post/build'
import { applyTempoHint, hintRange } from '../core/analysis/post/hint'
import { computePeaks } from '../core/waveform/peaks'
import { BEAT_THIS_ID, createBeatThis, webGpuAvailable } from './beatthis-runtime'
import type {
  AnalysisMethod,
  AnalysisRequest,
  AnalysisResponse,
  BeatThisOptions,
  EngineInfo,
} from './protocol'

/**
 * Analysis worker: runs the beat engine off the main thread, then Pulse's post-processing (pulse
 * level, downbeats and meter, tempo sections; core/analysis/post), which needs the same audio.
 *
 * Engine (SPEC §6.4, D5 after M2b): Beat This! `small0` on WebGPU where this worker has an
 * adapter; Essentia's degara otherwise (fast on one thread, but less accurate).
 *
 * Must stay a URL-loaded module worker (never `?worker&inline` or blob:): Essentia's embind glue
 * generates code with `new Function`, which the page CSP forbids in blob: workers. Its ES build
 * also compiles the ~2 MB WASM synchronously on import (168–187 ms on the Pixel 6 Pro).
 */
const scope = self as DedicatedWorkerGlobalScope

interface Runtime {
  engine: BeatEngine
  info(): EngineInfo
}

let runtime: Promise<Runtime> | undefined
let runtimeMethod: string | undefined

async function loadEssentia(method: EssentiaMethod): Promise<Runtime> {
  const start = performance.now()
  const [{ EssentiaWASM }, { default: Essentia }] = await Promise.all([
    import('essentia.js/dist/essentia-wasm.es.js'),
    import('essentia.js/dist/essentia.js-core.es.js'),
  ])
  const essentia: EssentiaLike = new Essentia(EssentiaWASM)
  const loadMs = performance.now() - start
  const engine = new EssentiaEngine(essentia, method)
  return {
    engine,
    info: () => ({
      engine: engine.id,
      essentiaVersion: essentia.version,
      loadMs,
      heapBytes: EssentiaWASM.HEAPU8.byteLength,
    }),
  }
}

async function loadBeatThis(options: BeatThisOptions | undefined): Promise<Runtime> {
  const start = performance.now()
  const engine = await createBeatThis(options)
  const loadMs = performance.now() - start
  return {
    engine,
    info: () => ({ engine: BEAT_THIS_ID, essentiaVersion: '', loadMs, heapBytes: 0 }),
  }
}

/** Loads the engine for `method` once per worker ('auto': Beat This! if WebGPU works). */
function load(method: AnalysisMethod, beatThis?: BeatThisOptions): Promise<Runtime> {
  const key = `${method} ${JSON.stringify(beatThis ?? {})}`
  if (runtime && key === runtimeMethod) return runtime
  runtimeMethod = key
  runtime = (async () => {
    if (method === 'multifeature' || method === 'degara') return loadEssentia(method)
    if (method === 'beatthis' || (await webGpuAvailable())) return loadBeatThis(beatThis)
    return loadEssentia('degara')
  })()
  return runtime
}

function reply(message: AnalysisResponse): void {
  scope.postMessage(message)
}

scope.onmessage = async (event: MessageEvent<AnalysisRequest>) => {
  const request = event.data
  try {
    const { engine, info } = await load(request.method ?? 'auto', request.beatThis)
    if (request.type === 'load') {
      reply({ type: 'loaded', id: request.id, info: info() })
      return
    }
    // Peaks first: they need only the audio, and the engine may reuse its buffer.
    const peaksStart = performance.now()
    const peaks = computePeaks(request.audio, ANALYSIS_SAMPLE_RATE)
    const peaksMs = performance.now() - peaksStart
    const start = performance.now()
    // A hint narrows the tempo range (Essentia follows it; Beat This! has no range).
    const range: { minBpm?: number; maxBpm?: number } = request.tempoHint
      ? hintRange(request.tempoHint)
      : {}
    const minBpm = request.minBpm ?? range.minBpm
    const maxBpm = request.maxBpm ?? range.maxBpm
    const raw = await engine.analyze(request.audio, {
      // Cancellation terminates this worker (the call blocks), so this signal never fires.
      signal: new AbortController().signal,
      ...(minBpm !== undefined && { minBpm }),
      ...(maxBpm !== undefined && { maxBpm }),
    })
    const analyzeMs = performance.now() - start
    const built = buildBeatMap(raw, request.audio, {
      engine: engine.id,
      sourceSampleRate: request.sourceSampleRate,
      durationSec: request.durationSec,
      tempoHint: request.tempoHint,
    })
    const timings = built.timings
    // Then the octave nearest the hint (and the doubling of a hint over 200 BPM): re-tracking
    // already chose the level (×1, ×2/3, ×3/2) by the hint where the engine allows it.
    const beatMap = request.tempoHint
      ? applyTempoHint(built.beatMap, request.tempoHint)
      : built.beatMap
    scope.postMessage(
      {
        type: 'result',
        id: request.id,
        engine: engine.id,
        raw,
        beatMap,
        analyzeMs,
        postMs: timings,
        peaks,
        peaksMs,
        info: info(),
      } satisfies AnalysisResponse,
      peaks.levels.map((level) => level.data.buffer),
    )
  } catch (error) {
    reply({
      type: 'error',
      id: request.id,
      message: error instanceof Error ? error.message : String(error),
    })
  }
}
