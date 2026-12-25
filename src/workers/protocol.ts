/**
 * Message types shared between the main thread and workers.
 * Types only and lib-neutral, so both tsconfig.app.json (DOM) and tsconfig.worker.json
 * (WebWorker) can import it.
 */
import type { RawBeats } from '../core/analysis/engine'
import type { BeatMap, ClickSound, ExportSettings } from '../core/beatmap/types'
import type { ExportPlan } from '../core/export/plan'
import type { MixOptions } from '../core/export/render'
import type { EssentiaMethod } from '../core/analysis/essentia-engine'
import type { DecodedSong } from '../core/decode/sink'
import type { WasmFeatures } from '../core/wasm-features'
import type { Peaks } from '../core/waveform/peaks'

export interface WorkerDiagnostics {
  wasm: WasmFeatures
  crossOriginIsolated: boolean
  offscreenCanvas: boolean
  hardwareConcurrency: number
}

// ── Analysis worker ──────────────────────────────────────────────────────────────────────────

/**
 * The beat engine (SPEC §6.4, D5): 'auto' is Beat This! where the worker has WebGPU, else
 * Essentia's degara; the others force one (bench page, tests).
 */
export type AnalysisMethod = 'auto' | 'beatthis' | EssentiaMethod

/** Beat This! runtime knobs (bench and memory work; the app uses the defaults). */
export interface BeatThisOptions {
  /** ONNX Runtime's WebGPU storage-buffer cache ('bucket' by default). */
  storageBufferCacheMode?: 'disabled' | 'lazyRelease' | 'simple' | 'bucket'
  /** Spectrogram frames per model call (1500 = 30 s, as trained). */
  chunkFrames?: number
}

export interface LoadRequest {
  type: 'load'
  id: number
  method?: AnalysisMethod
  beatThis?: BeatThisOptions
}

export interface AnalyzeRequest {
  type: 'analyze'
  id: number
  /** Mono, 44.1 kHz. Transferred, not copied: the sender loses access to the buffer. */
  audio: Float32Array
  method: AnalysisMethod
  beatThis?: BeatThisOptions
  minBpm?: number
  maxBpm?: number
  /** Tap-tempo hint for re-analysis, BPM (FR-A6; core/analysis/post/hint.ts). */
  tempoHint?: number
  /** The song's own rate and length, recorded in the BeatMap. */
  sourceSampleRate: number
  durationSec: number
}

export type AnalysisRequest = LoadRequest | AnalyzeRequest

export interface EngineInfo {
  /** The engine that will analyze (or did): 'beatthis-small0', 'essentia-degara', … */
  engine: string
  /** Essentia's version; empty for Beat This!. */
  essentiaVersion: string
  /** Time to load the engine (module, WASM and model), once per worker. */
  loadMs: number
  /** Essentia's WASM heap (it never shrinks, so also the peak); 0 for Beat This!. */
  heapBytes: number
}

export type AnalysisResponse =
  | { type: 'loaded'; id: number; info: EngineInfo }
  | {
      type: 'result'
      id: number
      engine: string
      raw: RawBeats
      /** Raw beats after Pulse's post-processing (pulse level, meter, sections, mode). */
      beatMap: BeatMap
      analyzeMs: number
      /** Post-processing time per stage. */
      postMs: { pulseMs: number; meterMs: number; gridMs: number }
      /** Waveform peaks of the analysis copy (FR-E1), and the time they took. */
      peaks: Peaks
      peaksMs: number
      info: EngineInfo
    }
  | { type: 'error'; id: number; message: string }

// ── Decode worker (streaming decode, SPEC §6.3 / D9) ───────────────────────────────────────────

export interface InspectRequest {
  type: 'inspect'
  id: number
  file: Blob
}

export interface DecodeRequest {
  type: 'decode'
  id: number
  file: Blob
  /** 'pcm': Pulse's WAV/AIFF reader; 'stream': Mediabunny + WebCodecs (core/decode/route.ts). */
  path: 'pcm' | 'stream'
  /** Only the analysis copy (re-analysis). */
  analysisOnly?: boolean
}

export type DecodeWorkerRequest = InspectRequest | DecodeRequest

/** What the worker learns about a file before decoding (FR-I3's length check, D9's routing). */
export interface InspectInfo {
  /** Container as Mediabunny or Pulse's PCM reader names it; null if neither recognizes it. */
  container: string | null
  /** Mediabunny's codec name ('mp3', 'aac', 'opus', …), 'pcm' for WAV/AIFF, null if unknown. */
  codec: string | null
  durationSec: number | null
  sampleRate: number | null
  channels: number | null
  /** Whether this platform's WebCodecs decodes the track (always false for WAV/AIFF). */
  canStream: boolean
  /** Apple Lossless in an MP4/M4A (only Safari decodes it). */
  alac: boolean
}

export interface DecodeInfo {
  /** Container format and codec as Mediabunny names them, e.g. "MP3" / "mp3". */
  container: string
  codec: string
  /** The track's first packet timestamp (negative for priming), and its duration, in seconds. */
  firstTimestampSec: number
  durationSec: number
  /** Whether the end was cut where the container's gapless information says, or at the decoded end. */
  lengthFrom: 'container' | 'decoder'
  /** Time from the request to the finished copies, and how many decoded chunks it took. */
  decodeMs: number
  /** Of that, time spent converting, mixing and resampling the decoded chunks (the sink). */
  sinkMs: number
  chunks: number
}

export type DecodeResponse =
  | { type: 'inspected'; id: number; info: InspectInfo }
  | { type: 'progress'; id: number; decodedSec: number; durationSec: number }
  | {
      type: 'decoded'
      id: number
      song: DecodedSong
      info: DecodeInfo
    }
  | {
      type: 'error'
      id: number
      message: string
      /** 'format': the file uses something Pulse can't read (named in `message`). */
      kind: 'format' | 'decode'
    }

// ── Export worker (SPEC §6.5, FR-X1–X2) ──────────────────────────────────────────────────────

/** One request per worker; ending the worker cancels it. */
export interface ExportRequest {
  plan: ExportPlan
  /** The song's playback copy (copied in: the page keeps its own); empty for the click alone. */
  playback: Int16Array[]
  sound: ClickSound
  mix: Omit<MixOptions, 'samples'>
  format: 'wav16' | 'wav24' | 'mp3'
  mp3Kbps: ExportSettings['mp3Kbps']
  /** The file's sample rate. */
  rate: number
}

export type ExportResponse =
  | { type: 'progress'; done: number }
  | {
      type: 'exported'
      file: Blob
      renderMs: number
      /** Between segments stretched apart, and those crossfaded because the sides differed. */
      seams: { count: number; faded: number }
    }
  | { type: 'error'; message: string }

/** audio-store.worker.ts: one request per worker. */
export interface StoreAudioRequest {
  folder: string
  name: string
  file: Blob
}

export type StoreAudioResponse = { ok: true } | { ok: false; full: boolean; message: string }
