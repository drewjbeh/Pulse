import { AnalysisClient } from '../app/analysis-client'
import type { AnalysisMethod, BeatThisOptions } from '../workers/protocol'
import { decodeForAnalysis } from '../app/decode'
import type { EssentiaMethod } from '../core/analysis/essentia-engine'
import { beatFMeasure, medianTempo, tempoAccuracy } from '../core/analysis/evaluate'
import { renderDrumTrack } from '../core/audio/synth'
import { importAudio } from '../app/import'
import { isNativeApp } from '../platform/runtime'

/**
 * Benchmark runs for spike S1 and the M2 speed/memory gate (IMPLEMENTATION_PLAN §M2).
 * Each run uses a fresh worker, so `loadMs` and the WASM heap peak belong to that run alone.
 */

export interface BenchRun {
  label: string
  source: 'synthetic' | 'file'
  method: EssentiaMethod
  engine: string
  durationSec: number
  bpm: number
  confidence: number | null
  beatCount: number
  /**
   * Synthetic runs only: scored against the known beat grid. `referenceBpm` is the grid's median
   * tempo, which differs from the requested BPM when the track drifts.
   */
  referenceBpm?: number
  acc1?: boolean
  acc2?: boolean
  beatF?: number
  /** Time to produce the analysis input (synthesis or decode + resample). */
  prepareMs: number
  loadMs: number
  analyzeMs: number
  /** Seconds of audio analyzed per second of compute. */
  realtimeFactor: number
  /** Decimal MB (10⁶ bytes). */
  wasmHeapMB: number
  essentiaVersion: string
}

export interface SyntheticRunOptions {
  durationSec: number
  bpm?: number
  method?: EssentiaMethod
  driftPercent?: number
}

/** Decimal megabytes (10⁶ bytes), the unit of NFR-6's 600 MB budget. */
const toMB = (bytes: number) => Math.round((bytes / 1e6) * 10) / 10
const round = (value: number, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits

async function analyzeFresh(audio: Float32Array, method: EssentiaMethod) {
  const client = new AnalysisClient()
  try {
    const loaded = await client.load()
    const result = await client.analyze(audio, { method })
    return { ...result, loadMs: loaded.loadMs }
  } finally {
    client.dispose()
  }
}

export async function runSynthetic(options: SyntheticRunOptions): Promise<BenchRun> {
  const { durationSec, bpm = 120, method = 'multifeature', driftPercent = 0 } = options
  const start = performance.now()
  const track = renderDrumTrack({ bpm, durationSec, driftPercent })
  const prepareMs = performance.now() - start

  const result = await analyzeFresh(track.samples, method)
  // With drift the tempo ramps, so score against the grid's median tempo, not the start tempo.
  const referenceBpm = round(medianTempo(track.beats), 2)
  const tempo = tempoAccuracy(result.raw.bpm, referenceBpm)
  const drift = driftPercent ? ` ${driftPercent > 0 ? '+' : ''}${driftPercent}% drift` : ''
  return {
    label: `synthetic ${bpm} BPM${drift}`,
    source: 'synthetic',
    method,
    engine: result.engine,
    durationSec,
    bpm: round(result.raw.bpm, 2),
    confidence: result.raw.confidence === null ? null : round(result.raw.confidence, 3),
    beatCount: result.raw.beats.length,
    referenceBpm,
    acc1: tempo.acc1,
    acc2: tempo.acc2,
    beatF: round(beatFMeasure(result.raw.beats, track.beats).fMeasure, 3),
    prepareMs: Math.round(prepareMs),
    loadMs: Math.round(result.loadMs),
    analyzeMs: Math.round(result.analyzeMs),
    realtimeFactor: round(durationSec / (result.analyzeMs / 1000)),
    wasmHeapMB: toMB(result.info.heapBytes),
    essentiaVersion: result.info.essentiaVersion,
  }
}

export async function runFile(
  file: File,
  method: EssentiaMethod = 'multifeature',
): Promise<BenchRun> {
  const start = performance.now()
  const decoded = await decodeForAnalysis(file)
  const prepareMs = performance.now() - start

  const result = await analyzeFresh(decoded.mono, method)
  return {
    label: file.name,
    source: 'file',
    method,
    engine: result.engine,
    durationSec: round(decoded.durationSec),
    bpm: round(result.raw.bpm, 2),
    confidence: result.raw.confidence === null ? null : round(result.raw.confidence, 3),
    beatCount: result.raw.beats.length,
    prepareMs: Math.round(prepareMs),
    loadMs: Math.round(result.loadMs),
    analyzeMs: Math.round(result.analyzeMs),
    realtimeFactor: round(decoded.durationSec / (result.analyzeMs / 1000)),
    wasmHeapMB: toMB(result.info.heapBytes),
    essentiaVersion: result.info.essentiaVersion,
  }
}

export function environment() {
  return {
    runtime: isNativeApp() ? 'android-app' : 'browser',
    userAgent: navigator.userAgent,
    cpuThreads: navigator.hardwareConcurrency,
  }
}

export interface SongRunOptions {
  /** The engine ('auto': Beat This! with WebGPU, else Essentia degara). */
  method?: AnalysisMethod
  /** Load the engine after decoding instead of alongside it, so each phase's memory stands alone. */
  sequential?: boolean
  beatThis?: BeatThisOptions
  /** Decode in the worker (stream) instead of decodeAudioData. */
  preferWorker?: boolean
  /** Start loading the engine this long before opening the song (the app's warm-up, M2b). */
  warmFirstMs?: number
}

/**
 * A song from a URL the way the app opens it (M2b end-to-end check): `importAudio`, with the
 * engine loading in parallel as in App.svelte (or after, `sequential`), then analysis. `marks`
 * are wall-clock times (Date.now) for lining up memory samples taken on the same device.
 */
export async function runSong(
  url: string,
  {
    method = 'auto',
    sequential = false,
    beatThis,
    preferWorker = false,
    warmFirstMs = 0,
  }: SongRunOptions = {},
) {
  const client = new AnalysisClient()
  let loading = sequential ? null : client.load(method, beatThis)
  if (warmFirstMs > 0) await new Promise((resolve) => setTimeout(resolve, warmFirstMs))
  // From here: the user has picked the song.
  const marks: Record<string, number> = { start: Date.now() }
  const started = performance.now()
  try {
    const blob = await (await fetch(url)).blob()
    const imported = await importAudio(blob, { preferWorker })
    marks.decoded = Date.now()
    const decodedAt = performance.now()
    loading ??= client.load(method, beatThis)
    const info = await loading
    marks.loaded = Date.now()
    const loadedAt = performance.now()
    const result = await client.analyze(imported.song.analysis, {
      method,
      ...(beatThis && { beatThis }),
      sourceSampleRate: imported.song.sourceRate,
      durationSec: imported.durationSec,
    })
    marks.analyzed = Date.now()
    const map = result.beatMap
    return {
      url,
      engine: result.engine,
      durationSec: round(imported.durationSec),
      decodeMs: Math.round(decodedAt - started),
      waitForEngineMs: Math.round(loadedAt - decodedAt),
      engineLoadMs: Math.round(info.loadMs),
      analyzeMs: Math.round(result.analyzeMs),
      postMs: Math.round(Object.values(result.postMs).reduce((a, b) => a + b, 0)),
      totalMs: Math.round(performance.now() - started),
      bpm: map.globalBpm,
      meter: map.sections[0]?.meter?.num ?? null,
      beats: map.beats.length,
      suggestedMode: map.suggestedMode,
      marks,
    }
  } finally {
    client.dispose()
  }
}

/** Automation hook: Playwright and the DevTools protocol (Pixel) call these. */
export const benchApi = { runSynthetic, runSong, environment }

declare global {
  interface Window {
    __pulseBench?: typeof benchApi
  }
}
