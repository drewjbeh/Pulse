import { markerLayout } from '../../core/audio/marker'
import {
  addGaplessTag,
  readGaplessTag,
  scanFrames,
  webkitShiftTail,
  type GaplessTag,
} from '../../core/audio/mp3-tag'
import { probe } from '../codecs/codecs'
import type { EncodeFailure, EncodeRequest, EncodeResult } from './protocol'

/**
 * Spike S5: which MP3 encoder an export can use. Encodes synthetic marker tracks in a worker
 * with each engine, adds or fixes the gapless tag, and decodes the result back as the app would
 * (spike S4's `probe`) to measure offset and length. Driven by Playwright and over the DevTools
 * protocol on the Pixel (`window.__pulseMp3`).
 */

let worker: Worker | null = null
let nextId = 1
const pending = new Map<number, (reply: EncodeResult | EncodeFailure) => void>()

function encoderWorker(): Worker {
  if (worker) return worker
  worker = new Worker(new URL('./mp3.worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (event: MessageEvent<EncodeResult | EncodeFailure>) => {
    pending.get(event.data.id)?.(event.data)
    pending.delete(event.data.id)
  }
  worker.onerror = (event) => {
    for (const resolve of pending.values()) resolve({ id: 0, ok: false, error: event.message })
    pending.clear()
    worker?.terminate()
    worker = null
  }
  return worker
}

export type EncodeOptions = Omit<EncodeRequest, 'id'>

export interface Encoded {
  bytes: Uint8Array
  sourceSamples: number
  encodeMs: number
  totalMs: number
}

/** Encodes in the worker; rejects with the engine's error. */
export function encode(options: EncodeOptions): Promise<Encoded> {
  const id = nextId++
  return new Promise((resolve, reject) => {
    pending.set(id, (reply) => {
      if (!reply.ok) reject(new Error(reply.error))
      else
        resolve({
          bytes: new Uint8Array(reply.bytes),
          sourceSamples: reply.sourceSamples,
          encodeMs: reply.encodeMs,
          totalMs: reply.totalMs,
        })
    })
    encoderWorker().postMessage({ ...options, id } satisfies EncodeRequest)
  })
}

export interface Variant {
  name: string
  bytes: number
  frames: number
  tag: GaplessTag | null
  decoded: boolean
  error: string | null
  decodeMs: number
  /** Decoded length minus the source's, ms (tail silence included in the source). */
  lengthErrorMs: number | null
  /** Each marker's offset on its first carrying channel, ms. */
  offsetsMs: (number | null)[]
}

export interface RoundTrip {
  options: EncodeOptions
  encodeMs: number
  totalMs: number
  /** Audio seconds per wall-clock second, from start to finished bytes. */
  realtime: number
  variants: Variant[]
}

/**
 * The variants of one encode: 'raw' as the engine wrote it; 'tagged' with Pulse's gapless tag
 * (replacing the engine's own, if it wrote one); and, when WebKit would shift 'tagged', 'safe':
 * encoded again with the silent tail from `webkitShiftTail`, then tagged.
 */
async function variantsOf(
  options: EncodeOptions,
  encoded: Encoded,
): Promise<{ name: string; bytes: Uint8Array; sourceSamples: number }[]> {
  const { sourceSamples } = encoded
  const tagged = addGaplessTag(encoded.bytes, { sourceSamples })
  const variants = [
    { name: 'raw', bytes: encoded.bytes, sourceSamples },
    { name: 'tagged', bytes: tagged, sourceSamples },
  ]
  const tail = webkitShiftTail(readGaplessTag(tagged)!, options.sampleRate)
  if (tail > 0) {
    const tailSamples = (options.tailSamples ?? 0) + tail
    const again = await encode({ ...options, tailSamples })
    const bytes = addGaplessTag(again.bytes, { sourceSamples: again.sourceSamples })
    variants.push({ name: 'safe', bytes, sourceSamples: again.sourceSamples })
  }
  return variants
}

/** Encodes, then decodes each variant and reads its markers. */
export async function roundTrip(options: EncodeOptions): Promise<RoundTrip> {
  const encoded = await encode(options)
  const markers = markerLayout(options.durationSec)
  const variants: Variant[] = []
  for (const { name, bytes, sourceSamples } of await variantsOf(options, encoded)) {
    const sourceSec = sourceSamples / options.sampleRate
    const result = await probe(new Blob([bytes as BlobPart], { type: 'audio/mpeg' }), {
      markers,
      element: false,
    })
    variants.push({
      name,
      bytes: bytes.length,
      frames: scanFrames(bytes).length,
      tag: readGaplessTag(bytes),
      decoded: result.decoded,
      error: result.error ? `${result.error.name}: ${result.error.message}` : null,
      decodeMs: result.decodeMs,
      lengthErrorMs: result.decoded
        ? Math.round((result.durationSec - sourceSec) * 1e5) / 100
        : null,
      offsetsMs: result.markers.map((reading) => {
        const carrier = reading.channel === 'right' && reading.channels.length > 1 ? 1 : 0
        return reading.channels[carrier]?.offsetMs ?? null
      }),
    })
  }
  return {
    options,
    encodeMs: encoded.encodeMs,
    totalMs: encoded.totalMs,
    realtime:
      Math.round((encoded.sourceSamples / options.sampleRate / (encoded.totalMs / 1000)) * 10) / 10,
    variants,
  }
}

/** Speed only: encodes and reports timing and size, without decoding. */
export async function speed(options: EncodeOptions) {
  const encoded = await encode(options)
  const sourceSec = encoded.sourceSamples / options.sampleRate
  return {
    options,
    bytes: encoded.bytes.length,
    encodeMs: encoded.encodeMs,
    totalMs: encoded.totalMs,
    realtime: Math.round((sourceSec / (encoded.totalMs / 1000)) * 10) / 10,
  }
}

export const mp3Api = { encode, roundTrip, speed }

declare global {
  interface Window {
    __pulseMp3?: typeof mp3Api
  }
}
