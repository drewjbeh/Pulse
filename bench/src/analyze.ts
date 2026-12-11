import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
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
let essentia: EssentiaLike | null = null
let wasm: EssentiaUmd['EssentiaWASM'] | null = null

export interface TrackJob {
  id: string
  dataset: string
  genre: string
  audio: string
  method: EssentiaMethod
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

export async function analyzeTrack(job: TrackJob): Promise<TrackResult> {
  if (!essentia) {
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
  const engine = new EssentiaEngine(essentia, job.method)
  const raw = await engine.analyze(song.analysis, { signal: new AbortController().signal })
  const analyzeMs = performance.now() - started
  const { beatMap, timings } = buildBeatMap(raw, song.analysis, {
    engine: engine.id,
    sourceSampleRate: song.sourceRate,
    durationSec,
  })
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
