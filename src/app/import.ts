import { id3v2Bytes } from '../core/audio/mp3-tag'
import {
  chooseDecodePath,
  isTruncated,
  MAX_DURATION_SEC,
  type DecodePath,
} from '../core/decode/route'
import { DecodeSink, type DecodedSong } from '../core/decode/sink'
import { sniff, type Sniffed } from '../core/decode/sniff'
import { isWebKitEngine } from '../platform/runtime'
import { DecodeWorker, DecodeWorkerError } from './decode-client'

/**
 * Opening a song (SPEC FR-I1–I3, §6.3, D9): recognize the format from the first bytes, check
 * the length before decoding, decode by the path `chooseDecodePath` picks, and check the length
 * again afterwards. Every failure is an `ImportError` that names the format.
 */

export interface ImportedSong {
  song: DecodedSong
  /** "MP3", "M4A", "WAV", "Ogg Opus", … */
  format: string
  codec: string | null
  path: DecodePath
  durationSec: number
  decodeMs: number
}

export class ImportError extends Error {
  override name = 'ImportError'
  constructor(
    message: string,
    readonly format: string,
  ) {
    super(message)
  }
}

export interface ImportOptions {
  onProgress?: (decodedSec: number, durationSec: number | null) => void
  /** Overrides the engine check (tests). */
  webkit?: boolean
  /**
   * Decode in the worker even where `decodeAudioData` would be faster, so the decoder's working
   * memory goes away with the worker instead of staying in the page (memory work, M2b).
   */
  preferWorker?: boolean
  /** Only the analysis copy, for re-analysis: the playback copy comes back empty. */
  analysisOnly?: boolean
}

const minutes = (sec: number) =>
  `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`

async function sniffFile(file: Blob): Promise<Sniffed> {
  const head = new Uint8Array(await file.slice(0, 65_536).arrayBuffer())
  const id3 = id3v2Bytes(head)
  if (id3 + 4 > head.length && id3 < file.size) {
    const after = new Uint8Array(await file.slice(id3, id3 + 16).arrayBuffer())
    return sniff(head, after)
  }
  return sniff(head)
}

/** The message for a file whose structure Pulse or Mediabunny can't read. */
function unreadable(format: string, error: unknown): string {
  const detail = (error instanceof Error ? error.message : String(error)).replace(/\.+$/, '')
  if (error instanceof DecodeWorkerError && error.kind === 'format')
    return `This ${format} file uses ${detail}, which Pulse can't read.`
  if (/moov/i.test(detail))
    return `This ${format} file is incomplete (its index is missing): it was probably cut off while downloading or copying.`
  return `This ${format} file can't be read: it may be damaged (${detail}).`
}

/** What an <audio> element says the duration is (FR-I3, when the container didn't say). */
function elementDuration(file: Blob, timeoutMs = 8000): Promise<number | null> {
  const url = URL.createObjectURL(file)
  const audio = new Audio()
  audio.preload = 'metadata'
  return new Promise<number | null>((resolve) => {
    const done = (value: number | null) => {
      clearTimeout(timer)
      audio.removeAttribute('src')
      audio.load()
      URL.revokeObjectURL(url)
      resolve(value)
    }
    const timer = setTimeout(() => done(null), timeoutMs)
    audio.onloadedmetadata = () => done(Number.isFinite(audio.duration) ? audio.duration : null)
    audio.onerror = () => done(null)
    audio.src = url
  })
}

/** decodeAudioData via both its callback and its promise (WebKit long rejected with null). */
function decodeAudioData(context: BaseAudioContext, data: ArrayBuffer): Promise<AudioBuffer> {
  return new Promise((resolve, reject) => {
    const pending = context.decodeAudioData(data, resolve, (error) =>
      reject(error ?? new Error('decodeAudioData failed')),
    )
    pending?.catch(() => undefined)
  })
}

/** The native path: `decodeAudioData` at the source rate, then into the same copies. */
async function decodeNative(
  file: Blob,
  sampleRate: number | null,
  analysisOnly = false,
): Promise<DecodedSong> {
  // Decoding at the source rate leaves resampling to the sink, as on the other paths.
  const rate = sampleRate && sampleRate >= 8000 && sampleRate <= 192_000 ? sampleRate : 44_100
  const buffer = await decodeAudioData(
    new OfflineAudioContext(1, 1, rate),
    await file.arrayBuffer(),
  )
  const sink = new DecodeSink({
    sourceRate: buffer.sampleRate,
    channels: buffer.numberOfChannels,
    expectedFrames: buffer.length,
    analysisOnly,
  })
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) =>
    buffer.getChannelData(c),
  )
  const CHUNK = 65_536
  for (let at = 0; at < buffer.length; at += CHUNK) {
    sink.write(
      at,
      channels.map((data) => data.subarray(at, Math.min(at + CHUNK, buffer.length))),
    )
  }
  return sink.finish()
}

export async function importAudio(file: Blob, options: ImportOptions = {}): Promise<ImportedSong> {
  const started = performance.now()
  const sniffed = await sniffFile(file)
  const label = sniffed.label
  if (sniffed.kind === 'not-audio')
    throw new ImportError(
      `This is ${label}, not an audio recording. Pulse needs a song file.`,
      label,
    )
  if (sniffed.kind === 'unknown')
    throw new ImportError(
      `Pulse can't open this: it is ${label}. Supported: WAV, AIFF, MP3, M4A/AAC, FLAC, Ogg Vorbis, Opus.`,
      label,
    )

  const worker = new DecodeWorker()
  try {
    let info
    try {
      info = await worker.inspect(file)
    } catch (error) {
      throw new ImportError(unreadable(label, error), label)
    }
    const format = info.alac ? 'Apple Lossless (ALAC)' : label
    // FR-I3: the length before decoding, from the container or else an <audio> element.
    const expectedSec = info.durationSec ?? (await elementDuration(file))
    if (expectedSec !== null && expectedSec > MAX_DURATION_SEC)
      throw new ImportError(
        `This song is ${minutes(expectedSec)} long; Pulse takes songs up to 15 minutes.`,
        format,
      )

    const chosen = chooseDecodePath({
      kind: sniffed.kind,
      codec: info.codec,
      durationSec: expectedSec,
      canStream: info.canStream,
      webkit: options.webkit ?? isWebKitEngine(),
    })
    const path = options.preferWorker && chosen === 'native' && info.canStream ? 'stream' : chosen
    let song: DecodedSong
    try {
      if (path === 'native') song = await decodeNative(file, info.sampleRate, options.analysisOnly)
      else song = (await worker.decode(file, path, options.onProgress, options.analysisOnly)).song
    } catch (error) {
      if (error instanceof DecodeWorkerError && error.kind === 'format')
        throw new ImportError(unreadable(format, error), format)
      if (info.alac)
        throw new ImportError(
          'Apple Lossless (ALAC) only decodes in Safari. Convert the file to FLAC, WAV or AAC.',
          format,
        )
      const detail = error instanceof Error && error.message ? ` (${error.message})` : ''
      throw new ImportError(
        `This ${format} file couldn't be decoded: it may be damaged, or use an encoding this device can't play${detail}.`,
        format,
      )
    }

    const durationSec = song.frames / song.sourceRate
    if (durationSec > MAX_DURATION_SEC)
      throw new ImportError(
        `This song is ${minutes(durationSec)} long; Pulse takes songs up to 15 minutes.`,
        format,
      )
    if (song.frames === 0) throw new ImportError(`This ${format} file holds no audio.`, format)
    if (isTruncated(durationSec, expectedSec))
      throw new ImportError(
        `This ${format} file seems damaged: only ${minutes(durationSec)} of ${minutes(expectedSec!)} could be decoded.`,
        format,
      )
    return {
      song,
      format,
      codec: info.codec,
      path,
      durationSec,
      decodeMs: Math.round(performance.now() - started),
    }
  } finally {
    worker.terminate()
  }
}
