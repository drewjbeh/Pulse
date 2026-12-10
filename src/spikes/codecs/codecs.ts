import { findLag } from '../../core/audio/correlate'
import { markerChirp, type Marker } from '../../core/audio/marker'
import { streamDecode } from '../../app/decode-client'
import { importAudio } from '../../app/import'
import type { DecodedSong } from '../../core/decode/sink'
import { isNativeApp } from '../../platform/runtime'

/**
 * Codec matrix for spike S4: which files `decodeAudioData` decodes on this platform, how long they
 * come out, and where their content lands in time. Driven by Playwright on desktop and over the
 * DevTools protocol on the Pixel (`window.__pulseCodecs`); the page also probes a picked file.
 */

/** The analysis decode runs at this rate (src/app/decode.ts). */
const ANALYSIS_RATE = 44_100
/** Markers are searched this far either side of where they should be. */
const MARKER_SEARCH_SEC = 0.15
/** Song excerpts are searched this far either side of the ffmpeg reference. */
const SONG_SEARCH_SEC = 0.1

const round = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits

export interface DecodeError {
  name: string
  message: string
}

function describeError(error: unknown): DecodeError {
  if (error instanceof Error) return { name: error.name, message: error.message }
  return { name: typeof error, message: String(error) }
}

/** decodeAudioData via both its callback and its promise: WebKit long rejected with null. */
function decode(context: BaseAudioContext, data: ArrayBuffer): Promise<AudioBuffer> {
  return new Promise((resolve, reject) => {
    const pending = context.decodeAudioData(data, resolve, (error) =>
      reject(error ?? new Error('decodeAudioData failed without an error object')),
    )
    // The error callback has already rejected; this only silences the duplicate.
    pending?.catch(() => undefined)
  })
}

export interface ElementMetadata {
  /** What an <audio> element reports before decoding: a cheap length check (FR-I3). */
  durationSec: number | null
  ms: number
  error?: string
}

function elementMetadata(blob: Blob, timeoutMs = 8000): Promise<ElementMetadata> {
  const started = performance.now()
  const url = URL.createObjectURL(blob)
  const audio = new Audio()
  audio.preload = 'metadata'
  return new Promise<ElementMetadata>((resolve) => {
    const done = (result: Omit<ElementMetadata, 'ms'>) => {
      clearTimeout(timer)
      audio.removeAttribute('src')
      audio.load()
      URL.revokeObjectURL(url)
      resolve({ ...result, ms: round(performance.now() - started, 0) })
    }
    const timer = setTimeout(() => done({ durationSec: null, error: 'timeout' }), timeoutMs)
    audio.addEventListener('loadedmetadata', () =>
      done({ durationSec: Number.isFinite(audio.duration) ? round(audio.duration, 4) : null }),
    )
    audio.addEventListener('error', () =>
      done({
        durationSec: null,
        error: `${audio.error?.code ?? '?'}: ${audio.error?.message ?? 'media error'}`,
      }),
    )
    audio.src = url
  })
}

export interface MarkerReading {
  timeSec: number
  channel: Marker['channel']
  /**
   * Per decoded channel: offset from the expected time, how well the chirp's shape matched there,
   * and the level there (dBFS RMS), which tells a real chirp from a residue of the other channel.
   */
  channels: { offsetMs: number | null; correlation: number; levelDb: number | null }[]
}

export interface ProbeOptions {
  markers?: Marker[]
  contextRate?: number
  element?: boolean
}

export interface ProbeResult {
  source: string
  /** Where it failed: reading the file, or decoding it; null if decoded. */
  failedAt: 'read' | 'decode' | null
  bytes: number
  fetchMs: number
  element: ElementMetadata | null
  decoded: boolean
  error: DecodeError | null
  decodeMs: number
  contextRate: number
  length: number
  durationSec: number
  channels: number
  peaks: number[]
  markers: MarkerReading[]
}

async function bytesOf(source: string | Blob): Promise<{ blob: Blob; fetchMs: number }> {
  const started = performance.now()
  if (typeof source !== 'string') return { blob: source, fetchMs: 0 }
  const response = await fetch(source)
  if (!response.ok) throw new Error(`${source}: HTTP ${response.status}`)
  const blob = await response.blob()
  return { blob, fetchMs: round(performance.now() - started, 0) }
}

/** Decodes one file as the app's analysis does, and reads its markers if it has any. */
export async function probe(
  source: string | Blob,
  { markers = [], contextRate = ANALYSIS_RATE, element = true }: ProbeOptions = {},
): Promise<ProbeResult> {
  let blob: Blob
  let fetchMs: number
  let data: ArrayBuffer
  try {
    ;({ blob, fetchMs } = await bytesOf(source))
    data = await blob.arrayBuffer()
  } catch (caught) {
    // Reading the file failed (e.g. WebKit can't read a 150 MB+ fetch response as a Blob).
    return {
      source: typeof source === 'string' ? source : 'file',
      failedAt: 'read',
      bytes: 0,
      fetchMs: 0,
      element: null,
      decoded: false,
      error: describeError(caught),
      decodeMs: 0,
      contextRate,
      length: 0,
      durationSec: 0,
      channels: 0,
      peaks: [],
      markers: [],
    }
  }
  const metadata = element ? await elementMetadata(blob) : null
  const context = new OfflineAudioContext(1, 1, contextRate)
  const started = performance.now()
  let buffer: AudioBuffer | null = null
  let error: DecodeError | null = null
  try {
    buffer = await decode(context, data)
  } catch (caught) {
    error = describeError(caught)
  }
  const decodeMs = round(performance.now() - started, 0)

  const result: ProbeResult = {
    source: typeof source === 'string' ? source : 'file',
    failedAt: buffer ? null : 'decode',
    bytes: blob.size,
    fetchMs,
    element: metadata,
    decoded: buffer !== null,
    error,
    decodeMs,
    contextRate,
    length: buffer?.length ?? 0,
    durationSec: round(buffer?.duration ?? 0, 5),
    channels: buffer?.numberOfChannels ?? 0,
    peaks: [],
    markers: [],
  }
  if (!buffer) return result

  const channelData = Array.from({ length: buffer.numberOfChannels }, (_, c) =>
    buffer.getChannelData(c),
  )
  result.peaks = channelData.map((data) => {
    let peak = 0
    for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]!))
    return round(peak, 3)
  })
  const chirp = markerChirp(contextRate)
  const search = Math.round(MARKER_SEARCH_SEC * contextRate)
  result.markers = markers.map((marker) => ({
    timeSec: marker.timeSec,
    channel: marker.channel,
    channels: channelData.map((data) => {
      const found = findLag(data, chirp, marker.timeSec * contextRate, search)
      return found
        ? {
            offsetMs: round((found.lag / contextRate) * 1000, 3),
            correlation: round(found.correlation, 3),
            levelDb: found.rms > 0 ? round(20 * Math.log10(found.rms), 1) : null,
          }
        : { offsetMs: null, correlation: 0, levelDb: null }
    }),
  }))
  return result
}

export interface SongReference {
  sampleRate: number
  excerptSamples: number
  excerptStarts: number[]
  trimmedLength: number
  untrimmedLength: number
  ffmpegTrimSamples: number
}

export interface SongResult {
  source: string
  bytes: number
  fetchMs: number
  element: ElementMetadata | null
  decoded: boolean
  error: DecodeError | null
  decodeMs: number
  length: number
  channels: number
  /** Decoded length minus ffmpeg's trimmed decode, in samples at 44.1 kHz. */
  lengthVsFfmpeg: number
  /**
   * Per excerpt: where the decode has it relative to ffmpeg's trimmed decode, ms (positive: later,
   * e.g. an encoder delay that was not trimmed), and how well it matched.
   */
  excerpts: { offsetMs: number | null; correlation: number }[]
}

/** Decodes a real song and lines it up against ffmpeg's reference decode. */
export async function compareSong(
  source: string | Blob,
  referenceUrl: string,
  reference: SongReference,
): Promise<SongResult> {
  const { blob, fetchMs } = await bytesOf(source)
  const metadata = await elementMetadata(blob)
  const excerpts = new Float32Array(await (await fetch(referenceUrl)).arrayBuffer())
  const data = await blob.arrayBuffer()
  const context = new OfflineAudioContext(1, 1, reference.sampleRate)
  const started = performance.now()
  let buffer: AudioBuffer | null = null
  let error: DecodeError | null = null
  try {
    buffer = await decode(context, data)
  } catch (caught) {
    error = describeError(caught)
  }
  const decodeMs = round(performance.now() - started, 0)
  const result: SongResult = {
    source: typeof source === 'string' ? source : 'file',
    bytes: blob.size,
    fetchMs,
    element: metadata,
    decoded: buffer !== null,
    error,
    decodeMs,
    length: buffer?.length ?? 0,
    channels: buffer?.numberOfChannels ?? 0,
    lengthVsFfmpeg: (buffer?.length ?? 0) - reference.trimmedLength,
    excerpts: [],
  }
  if (!buffer) return result

  // Mono mix (as ffmpeg's -ac 1) of each searched region only, not the whole song.
  const n = reference.excerptSamples
  const search = Math.round(SONG_SEARCH_SEC * reference.sampleRate)
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) =>
    buffer.getChannelData(c),
  )
  result.excerpts = reference.excerptStarts.map((start, index) => {
    const from = Math.max(0, start - search)
    const to = Math.min(buffer.length, start + n + search)
    const region = new Float32Array(Math.max(0, to - from))
    for (const channel of channels) {
      for (let i = 0; i < region.length; i++) region[i]! += channel[from + i]! / channels.length
    }
    const excerpt = excerpts.subarray(index * n, (index + 1) * n)
    const found = findLag(region, excerpt, start - from, search)
    return found
      ? {
          offsetMs: round((found.lag / reference.sampleRate) * 1000, 3),
          correlation: round(found.correlation, 4),
        }
      : { offsetMs: null, correlation: 0 }
  })
  return result
}

// ── Streaming decode (M1, D9) ────────────────────────────────────────────────────────────────

export interface StreamProbeResult {
  source: string
  bytes: number
  decoded: boolean
  error: string | null
  decodeMs: number
  sinkMs: number
  chunks: number
  container: string | null
  codec: string | null
  firstTimestampSec: number | null
  lengthFrom: string | null
  sourceRate: number
  sourceChannels: number
  /** Playback copy, at the source rate. */
  frames: number
  durationSec: number
  /** Analysis copy (mono 44.1 kHz). */
  analysisLength: number
  gapFrames: number
  overlapFrames: number
  /** Markers in each playback channel at the source rate (no resampling involved). */
  markers: MarkerReading[]
  /** Markers in the mono analysis copy at 44.1 kHz. */
  analysisMarkers: { timeSec: number; offsetMs: number | null; correlation: number }[]
}

/** Finds `chirp` near `expected` in a region read from `read(from, to)`, a signal of `length`. */
function lagIn(
  read: (from: number, to: number) => Float32Array,
  length: number,
  chirp: Float32Array,
  expected: number,
  search: number,
) {
  const from = Math.max(0, Math.floor(expected) - search)
  const to = Math.min(length, Math.ceil(expected) + chirp.length + search)
  if (to <= from) return null
  return findLag(read(from, to), chirp, expected - from, search)
}

/** Decodes as the streaming path does (decode worker) and reads its markers. */
export async function streamProbe(
  source: string | Blob,
  { markers = [] }: { markers?: Marker[] } = {},
): Promise<StreamProbeResult> {
  const result: StreamProbeResult = {
    source: typeof source === 'string' ? source : 'file',
    bytes: 0,
    decoded: false,
    error: null,
    decodeMs: 0,
    sinkMs: 0,
    chunks: 0,
    container: null,
    codec: null,
    firstTimestampSec: null,
    lengthFrom: null,
    sourceRate: 0,
    sourceChannels: 0,
    frames: 0,
    durationSec: 0,
    analysisLength: 0,
    gapFrames: 0,
    overlapFrames: 0,
    markers: [],
    analysisMarkers: [],
  }
  let blob: Blob
  try {
    blob = (await bytesOf(source)).blob
  } catch (caught) {
    result.error = `read: ${describeError(caught).message}`
    return result
  }
  result.bytes = blob.size
  const started = performance.now()
  let decoded
  try {
    decoded = await streamDecode(blob)
  } catch (caught) {
    result.decodeMs = round(performance.now() - started, 0)
    result.error = describeError(caught).message
    return result
  }
  const { song, info } = decoded
  Object.assign(result, {
    decoded: true,
    decodeMs: info.decodeMs,
    sinkMs: info.sinkMs,
    chunks: info.chunks,
    container: info.container,
    codec: info.codec,
    firstTimestampSec: info.firstTimestampSec,
    lengthFrom: info.lengthFrom,
    sourceRate: song.sourceRate,
    sourceChannels: song.sourceChannels,
    frames: song.frames,
    durationSec: round(song.frames / song.sourceRate, 5),
    analysisLength: song.analysis.length,
    gapFrames: song.gapFrames,
    overlapFrames: song.overlapFrames,
  })
  readSongMarkers(result, song, markers)
  return result
}

/** Reads the markers in a decoded song's playback copy (per channel) and analysis copy. */
function readSongMarkers(
  result: Pick<StreamProbeResult, 'markers' | 'analysisMarkers'>,
  song: DecodedSong,
  markers: Marker[],
) {
  const rate = song.sourceRate
  const chirp = markerChirp(rate)
  const search = Math.round(MARKER_SEARCH_SEC * rate)
  result.markers = markers.map((marker) => ({
    timeSec: marker.timeSec,
    channel: marker.channel,
    channels: song.playback.map((channel) => {
      const read = (from: number, to: number) =>
        Float32Array.from(channel.subarray(from, to), (s) => s / 32767)
      const found = lagIn(read, channel.length, chirp, marker.timeSec * rate, search)
      return found
        ? {
            offsetMs: round((found.lag / rate) * 1000, 3),
            correlation: round(found.correlation, 3),
            levelDb: found.rms > 0 ? round(20 * Math.log10(found.rms), 1) : null,
          }
        : { offsetMs: null, correlation: 0, levelDb: null }
    }),
  }))
  const analysisChirp = markerChirp(ANALYSIS_RATE)
  const analysisSearch = Math.round(MARKER_SEARCH_SEC * ANALYSIS_RATE)
  result.analysisMarkers = markers.map((marker) => {
    const found = lagIn(
      (from, to) => song.analysis.subarray(from, to),
      song.analysis.length,
      analysisChirp,
      marker.timeSec * ANALYSIS_RATE,
      analysisSearch,
    )
    return {
      timeSec: marker.timeSec,
      offsetMs: found ? round((found.lag / ANALYSIS_RATE) * 1000, 3) : null,
      correlation: found ? round(found.correlation, 3) : 0,
    }
  })
}

export interface ImportProbeResult extends StreamProbeResult {
  /** The path importAudio chose (core/decode/route.ts) and the format it named. */
  path: string | null
  format: string | null
}

/** Opens a file as the app does (`importAudio`: sniff, inspect, route, decode, check). */
export async function importProbe(
  source: string | Blob,
  { markers = [] }: { markers?: Marker[] } = {},
): Promise<ImportProbeResult> {
  const result: ImportProbeResult = {
    source: typeof source === 'string' ? source : 'file',
    bytes: 0,
    decoded: false,
    error: null,
    decodeMs: 0,
    sinkMs: 0,
    chunks: 0,
    container: null,
    codec: null,
    firstTimestampSec: null,
    lengthFrom: null,
    sourceRate: 0,
    sourceChannels: 0,
    frames: 0,
    durationSec: 0,
    analysisLength: 0,
    gapFrames: 0,
    overlapFrames: 0,
    markers: [],
    analysisMarkers: [],
    path: null,
    format: null,
  }
  let blob: Blob
  try {
    blob = (await bytesOf(source)).blob
  } catch (caught) {
    result.error = `read: ${describeError(caught).message}`
    return result
  }
  result.bytes = blob.size
  try {
    const imported = await importAudio(blob)
    const { song } = imported
    Object.assign(result, {
      decoded: true,
      decodeMs: imported.decodeMs,
      codec: imported.codec,
      path: imported.path,
      format: imported.format,
      sourceRate: song.sourceRate,
      sourceChannels: song.sourceChannels,
      frames: song.frames,
      durationSec: round(imported.durationSec, 5),
      analysisLength: song.analysis.length,
      gapFrames: song.gapFrames,
      overlapFrames: song.overlapFrames,
    })
    readSongMarkers(result, song, markers)
  } catch (caught) {
    result.error = describeError(caught).message
    result.format = (caught as { format?: string }).format ?? null
  }
  return result
}

export interface StreamSongResult {
  source: string
  decoded: boolean
  error: string | null
  decodeMs: number
  codec: string | null
  /** Analysis copy length minus ffmpeg's trimmed decode, in samples at 44.1 kHz. */
  lengthVsFfmpeg: number
  excerpts: { offsetMs: number | null; correlation: number }[]
}

/** Streams a real song and lines its analysis copy up against ffmpeg's reference decode. */
export async function compareSongStream(
  source: string | Blob,
  referenceUrl: string,
  reference: SongReference,
): Promise<StreamSongResult> {
  const { blob } = await bytesOf(source)
  const excerpts = new Float32Array(await (await fetch(referenceUrl)).arrayBuffer())
  const result: StreamSongResult = {
    source: typeof source === 'string' ? source : 'file',
    decoded: false,
    error: null,
    decodeMs: 0,
    codec: null,
    lengthVsFfmpeg: 0,
    excerpts: [],
  }
  let decoded
  try {
    decoded = await streamDecode(blob)
  } catch (caught) {
    result.error = describeError(caught).message
    return result
  }
  const { song, info } = decoded
  Object.assign(result, {
    decoded: true,
    decodeMs: info.decodeMs,
    codec: info.codec,
    lengthVsFfmpeg: song.analysis.length - reference.trimmedLength,
  })
  const n = reference.excerptSamples
  const search = Math.round(SONG_SEARCH_SEC * reference.sampleRate)
  result.excerpts = reference.excerptStarts.map((start, index) => {
    const excerpt = excerpts.subarray(index * n, (index + 1) * n)
    const found = lagIn(
      (from, to) => song.analysis.subarray(from, to),
      song.analysis.length,
      excerpt,
      start,
      search,
    )
    return found
      ? {
          offsetMs: round((found.lag / reference.sampleRate) * 1000, 3),
          correlation: round(found.correlation, 4),
        }
      : { offsetMs: null, correlation: 0 }
  })
  return result
}

/** WebCodecs codec strings, to see whether an AudioDecoder (with our own demuxer) could fill a gap. */
const WEBCODECS = {
  mp3: 'mp3',
  'aac-lc': 'mp4a.40.2',
  'he-aac': 'mp4a.40.5',
  opus: 'opus',
  vorbis: 'vorbis',
  flac: 'flac',
  alac: 'alac',
  'pcm-s16': 'pcm-s16',
  'pcm-s24': 'pcm-s24',
  'pcm-f32': 'pcm-f32',
} as const

const MIME_TYPES = [
  'audio/wav',
  'audio/x-wav',
  'audio/aiff',
  'audio/x-aiff',
  'audio/mpeg',
  'audio/mp4; codecs="mp4a.40.2"',
  'audio/mp4; codecs="alac"',
  'audio/aac',
  'audio/ogg; codecs="vorbis"',
  'audio/ogg; codecs="opus"',
  'audio/webm; codecs="opus"',
  'audio/flac',
]

export interface CodecEnvironment {
  userAgent: string
  native: boolean
  audioContextRate: number | null
  hardwareConcurrency: number
  deviceMemoryGB: number | null
  /** AudioDecoder.isConfigSupported per codec; null without WebCodecs. */
  webCodecs: Record<string, boolean | string> | null
  canPlayType: Record<string, string>
}

export async function environment(): Promise<CodecEnvironment> {
  let audioContextRate: number | null = null
  try {
    const context = new AudioContext()
    audioContextRate = context.sampleRate
    await context.close()
  } catch {
    // No AudioContext here (left null).
  }
  let webCodecs: CodecEnvironment['webCodecs'] = null
  if ('AudioDecoder' in globalThis) {
    webCodecs = {}
    for (const [name, codec] of Object.entries(WEBCODECS)) {
      try {
        const support = await AudioDecoder.isConfigSupported({
          codec,
          sampleRate: 44_100,
          numberOfChannels: 2,
        })
        webCodecs[name] = support.supported ?? false
      } catch (error) {
        webCodecs[name] = describeError(error).name
      }
    }
  }
  const audio = new Audio()
  return {
    userAgent: navigator.userAgent,
    native: isNativeApp(),
    audioContextRate,
    hardwareConcurrency: navigator.hardwareConcurrency,
    deviceMemoryGB: (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? null,
    webCodecs,
    canPlayType: Object.fromEntries(MIME_TYPES.map((type) => [type, audio.canPlayType(type)])),
  }
}

export const codecsApi = {
  environment,
  probe,
  compareSong,
  streamProbe,
  compareSongStream,
  importProbe,
}

declare global {
  interface Window {
    __pulseCodecs?: typeof codecsApi
  }
}
