import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { InferenceSession } from 'onnxruntime-web'
import {
  BeatThisEngine,
  beatsFromLogits,
  drumsFromMel,
} from '../../src/core/analysis/beatthis/engine'
import { logMelSpectrogram, MEL_BANDS, MEL_RATE } from '../../src/core/analysis/beatthis/melspec'
import { ANALYSIS_SAMPLE_RATE } from '../../src/core/analysis/engine'
import { resample } from '../../src/core/audio/resample'
import type { BeatEngine, RawBeats } from '../../src/core/analysis/engine'
import { buildBeatMap } from '../../src/core/analysis/post/build'
import {
  EssentiaEngine,
  type EssentiaLike,
  type EssentiaMethod,
} from '../../src/core/analysis/essentia-engine'
import { playedBeats } from '../../src/core/click/events'
import { parsePcm, pcmToPlanes } from '../../src/core/decode/pcm'
import { DecodeSink } from '../../src/core/decode/sink'

/**
 * One benchmark track through the app's own pipeline (SPEC §9.2): Pulse's WAV reader and
 * DecodeSink (the same mono 44.1 kHz analysis copy, resampled the same way), Essentia, then
 * Pulse's post-processing. Node only (the bench runner's worker threads).
 */

interface EssentiaUmd {
  EssentiaWASM: { HEAPU8: Uint8Array }
  Essentia: new (wasm: unknown) => EssentiaLike
}
const require = createRequire(import.meta.url)
const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
let essentia: EssentiaLike | null = null
let wasm: EssentiaUmd['EssentiaWASM'] | null = null
let session: InferenceSession | null = null

/** Essentia's methods, or Beat This! with a checkpoint exported by bench/beatthis/export.py. */
export type BenchMethod = EssentiaMethod | `beatthis-${string}`

export interface TrackJob {
  id: string
  dataset: string
  genre: string
  audio: string
  method: BenchMethod
  /** Pulse's re-tracking on the model's activations (default on; off for a baseline). */
  retrack?: boolean
}

/** Beat This! through onnxruntime-web (WASM, one thread per bench worker), as in the app. */
async function beatThis(method: string): Promise<BeatEngine> {
  const ort = await import('onnxruntime-web')
  if (!session) {
    ort.env.wasm.numThreads = 1
    const model = join(root, 'bench/beatthis/models', `${method.replace(/^beatthis-/, '')}.onnx`)
    session = await ort.InferenceSession.create(new Uint8Array(readFileSync(model)))
  }
  const active = session
  return new BeatThisEngine(method, async (spect, frames) => {
    const out = await active.run({
      spect: new ort.Tensor('float32', spect, [1, frames, MEL_BANDS]),
    })
    return { beat: out.beat!.data as Float32Array, downbeat: out.downbeat!.data as Float32Array }
  })
}

export interface TrackResult {
  id: string
  dataset: string
  genre: string
  durationSec: number
  sourceRate: number
  decodeMs: number
  analyzeMs: number
  postMs: { pulseMs: number; meterMs: number; gridMs: number }
  heapMB: number
  raw: { bpm: number; confidence: number | null; beats: number[] }
  /** Re-tracking's pulse level (a tempo factor of the model's). */
  level: number | null
  map: {
    globalBpm: number
    bpmCandidates: number[]
    beatsPerBar: number | null
    meterConfidence: number
    phaseConfidence: number
    suggestedMode: string
    sections: number
    /** Follow mode: the normalized tracked beats. Fixed mode: the section grids. */
    follow: number[]
    fixed: number[]
    downbeats: number[]
  }
}

const round = (values: number[]) => values.map((t) => Math.round(t * 1e5) / 1e5)

/** Decodes and analyzes one WAV as the app does; `analyzeTrack` keeps the numbers to score. */
export async function analyzeAudio(
  job: Pick<TrackJob, 'id' | 'dataset' | 'audio' | 'method' | 'retrack'>,
) {
  if (!essentia && !job.method.startsWith('beatthis-')) {
    const umd = require('essentia.js') as EssentiaUmd
    wasm = umd.EssentiaWASM
    essentia = new umd.Essentia(umd.EssentiaWASM)
  }
  let started = performance.now()
  const bytes = new Uint8Array(readFileSync(job.audio))
  const format = await parsePcm(async (from, to) => bytes.subarray(from, to), bytes.length)
  const planes = pcmToPlanes(
    bytes.subarray(format.dataOffset, format.dataOffset + format.dataBytes),
    format,
  )
  const sink = new DecodeSink({
    sourceRate: format.sampleRate,
    channels: format.channels,
    expectedFrames: format.frames,
    endFrame: format.frames,
  })
  sink.write(0, planes)
  const song = sink.finish()
  const decodeMs = performance.now() - started
  const durationSec = song.frames / song.sourceRate

  started = performance.now()
  const essentiaMethod = job.method === 'multifeature' || job.method === 'degara'
  const engine: BeatEngine = essentiaMethod
    ? new EssentiaEngine(essentia!, job.method as EssentiaMethod)
    : await beatThis(job.method)
  // Beat This!'s logits are cached per track (bench/results/cache), so post-processing changes
  // re-run without the model.
  const cache = join(root, 'bench/results/cache', job.method, job.dataset, `${job.id}.f32`)
  let raw: RawBeats
  if (job.method.startsWith('beatthis-') && existsSync(cache)) {
    const values = new Float32Array(new Uint8Array(readFileSync(cache)).buffer)
    const frames = values.length / 2
    const spect = logMelSpectrogram(resample(song.analysis, ANALYSIS_SAMPLE_RATE, MEL_RATE))
    raw = beatsFromLogits(
      { beat: values.slice(0, frames), downbeat: values.slice(frames) },
      drumsFromMel(spect),
    )
  } else {
    raw = await engine.analyze(song.analysis, { signal: new AbortController().signal })
    if (raw.activation) {
      mkdirSync(dirname(cache), { recursive: true })
      const { beat, downbeat } = raw.activation
      const values = new Float32Array(beat.length * 2)
      values.set(beat)
      values.set(downbeat, beat.length)
      writeFileSync(cache, new Uint8Array(values.buffer))
    }
  }
  const analyzeMs = performance.now() - started
  const { beatMap, timings, level } = buildBeatMap(raw, song.analysis, {
    engine: engine.id,
    sourceSampleRate: song.sourceRate,
    durationSec,
    retrack: job.retrack,
  })
  return { song, durationSec, decodeMs, analyzeMs, raw, beatMap, timings, level }
}

export async function analyzeTrack(job: TrackJob): Promise<TrackResult> {
  const { song, durationSec, decodeMs, analyzeMs, raw, beatMap, timings, level } =
    await analyzeAudio(job)
  const follow = playedBeats(beatMap, 'follow')
  return {
    id: job.id,
    dataset: job.dataset,
    genre: job.genre,
    durationSec,
    sourceRate: song.sourceRate,
    decodeMs: Math.round(decodeMs),
    analyzeMs: Math.round(analyzeMs),
    postMs: {
      pulseMs: Math.round(timings.pulseMs),
      meterMs: Math.round(timings.meterMs),
      gridMs: Math.round(timings.gridMs),
    },
    heapMB: Math.round((wasm?.HEAPU8.byteLength ?? 0) / 1e6),
    raw: { bpm: raw.bpm, confidence: raw.confidence, beats: round(raw.beats) },
    level: level?.factor ?? null,
    map: {
      globalBpm: beatMap.globalBpm,
      bpmCandidates: beatMap.bpmCandidates.map((c) => Math.round(c.bpm * 100) / 100),
      beatsPerBar: beatMap.sections[0]?.meter?.num ?? null,
      meterConfidence: Math.round(beatMap.meterConfidence * 1000) / 1000,
      phaseConfidence: Math.round(beatMap.phaseConfidence * 1000) / 1000,
      suggestedMode: beatMap.suggestedMode,
      sections: beatMap.sections.length,
      follow: round(follow.map((b) => b.t)),
      fixed: round(playedBeats(beatMap, 'fixed').map((b) => b.t)),
      downbeats: round(follow.filter((b) => b.barPos === 1).map((b) => b.t)),
    },
  }
}
