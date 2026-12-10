/// <reference lib="webworker" />
import { Mp3Encoder } from '@breezystack/lamejs'
import { registerMp3Encoder } from '@mediabunny/mp3-encoder'
import { AudioSample, AudioSampleSource, BufferTarget, Mp3OutputFormat, Output } from 'mediabunny'
import { createMp3Encoder } from 'wasm-media-encoders'
import { markerChirp, markerLayout } from '../../core/audio/marker'
import type { EncodeFailure, EncodeRequest, EncodeResult, Mp3Engine } from './protocol'

/**
 * MP3 encoders for spike S5, run off the main thread as an export would be. The source is
 * synthesized in chunks so long encodes need no whole-song buffer: markers (see `markerLayout`)
 * over low-level noise, so the encoder works as hard as on real music.
 */

const CHUNK = 1152 * 32

/** Deterministic noise, so every engine encodes the same input. */
function noiseSource(seed: number) {
  let state = seed >>> 0 || 1
  return () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) / 0x80000000 - 1
  }
}

/** Yields the source as planar chunks of at most CHUNK samples. */
function* synthesize(request: EncodeRequest): Generator<Float32Array[]> {
  const { channels, sampleRate, durationSec, content, tailSamples = 0 } = request
  const length = Math.round(durationSec * sampleRate)
  const total = length + tailSamples
  const chirp = markerChirp(sampleRate)
  const markers = markerLayout(durationSec).map((marker) => ({
    ...marker,
    start: Math.round(marker.timeSec * sampleRate),
  }))
  // Uniform noise of amplitude a has RMS a/√3: −30 dBFS RMS.
  const amplitude = content === 'noise' ? 0.0316 * Math.sqrt(3) : 0
  const noise = Array.from({ length: channels }, (_, c) => noiseSource(0x9e3779b9 + c))
  for (let offset = 0; offset < total; offset += CHUNK) {
    const size = Math.min(CHUNK, total - offset)
    const planes = Array.from({ length: channels }, (_, c) => {
      const plane = new Float32Array(size)
      const next = noise[c]!
      const audible = Math.max(0, Math.min(size, length - offset))
      for (let i = 0; i < audible; i++) plane[i] = amplitude * next()
      return plane
    })
    for (const marker of markers) {
      const from = Math.max(marker.start, offset)
      const to = Math.min(marker.start + chirp.length, offset + size)
      if (from >= to) continue
      planes.forEach((plane, c) => {
        const carries =
          channels === 1 || marker.channel === 'both' || (marker.channel === 'left') === (c === 0)
        if (!carries) return
        for (let i = from; i < to; i++) plane[i - offset]! += chirp[i - marker.start]!
      })
    }
    yield planes
  }
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

function toInt16(plane: Float32Array): Int16Array {
  const out = new Int16Array(plane.length)
  for (let i = 0; i < plane.length; i++) {
    const s = Math.max(-1, Math.min(1, plane[i]!))
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff
  }
  return out
}

interface Run {
  bytes: Uint8Array
  sourceSamples: number
  encodeMs: number
}

async function runWme(request: EncodeRequest): Promise<Run> {
  const encoder = await createMp3Encoder()
  const { channels, sampleRate } = request
  encoder.configure(
    request.vbrQuality !== undefined
      ? { channels, sampleRate, vbrQuality: request.vbrQuality }
      : { channels, sampleRate, bitrate: (request.bitrate ?? 320) as 320 },
  )
  const parts: Uint8Array[] = []
  let encodeMs = 0
  let sourceSamples = 0
  for (const planes of synthesize(request)) {
    const started = performance.now()
    parts.push(encoder.encode(planes).slice()) // the encoder reuses its output buffer
    encodeMs += performance.now() - started
    sourceSamples += planes[0]!.length
  }
  const started = performance.now()
  parts.push(encoder.finalize().slice())
  encodeMs += performance.now() - started
  return { bytes: concat(parts), sourceSamples, encodeMs }
}

async function runLamejs(request: EncodeRequest): Promise<Run> {
  if (request.vbrQuality !== undefined) throw new Error('lamejs encodes CBR only')
  const encoder = new Mp3Encoder(request.channels, request.sampleRate, request.bitrate ?? 320)
  const parts: Uint8Array[] = []
  let encodeMs = 0
  let sourceSamples = 0
  for (const planes of synthesize(request)) {
    const pcm = planes.map(toInt16)
    const started = performance.now()
    parts.push(encoder.encodeBuffer(pcm[0]!, pcm[1]).slice())
    encodeMs += performance.now() - started
    sourceSamples += planes[0]!.length
  }
  const started = performance.now()
  parts.push(encoder.flush().slice())
  encodeMs += performance.now() - started
  return { bytes: concat(parts), sourceSamples, encodeMs }
}

let mediabunnyReady = false

async function runMediabunny(request: EncodeRequest): Promise<Run> {
  if (request.vbrQuality !== undefined) throw new Error('the Mediabunny MP3 encoder is CBR only')
  if (!mediabunnyReady) {
    registerMp3Encoder()
    mediabunnyReady = true
  }
  const target = new BufferTarget()
  const output = new Output({ format: new Mp3OutputFormat(), target })
  const source = new AudioSampleSource({ codec: 'mp3', bitrate: (request.bitrate ?? 320) * 1000 })
  output.addAudioTrack(source)
  const started = performance.now()
  await output.start()
  let sourceSamples = 0
  for (const planes of synthesize(request)) {
    const size = planes[0]!.length
    const data = new Float32Array(size * planes.length)
    planes.forEach((plane, c) => data.set(plane, c * size))
    const sample = new AudioSample({
      data,
      format: 'f32-planar',
      numberOfChannels: request.channels,
      sampleRate: request.sampleRate,
      timestamp: sourceSamples / request.sampleRate,
    })
    await source.add(sample)
    sample.close()
    sourceSamples += size
  }
  source.close()
  await output.finalize()
  const buffer = target.buffer
  if (!buffer) throw new Error('Mediabunny produced no output')
  // Encoding runs in Mediabunny's own worker, overlapped with synthesis: only the total is known.
  return { bytes: new Uint8Array(buffer), sourceSamples, encodeMs: performance.now() - started }
}

const ENGINES: Record<Mp3Engine, (request: EncodeRequest) => Promise<Run>> = {
  wme: runWme,
  lamejs: runLamejs,
  mediabunny: runMediabunny,
}

const scope = self as unknown as DedicatedWorkerGlobalScope

scope.onmessage = async (event: MessageEvent<EncodeRequest>) => {
  const request = event.data
  const started = performance.now()
  try {
    const run = await ENGINES[request.engine](request)
    const bytes =
      run.bytes.byteOffset === 0 && run.bytes.byteLength === run.bytes.buffer.byteLength
        ? (run.bytes.buffer as ArrayBuffer)
        : (run.bytes.slice().buffer as ArrayBuffer)
    const result: EncodeResult = {
      id: request.id,
      ok: true,
      bytes,
      sourceSamples: run.sourceSamples,
      encodeMs: Math.round(run.encodeMs),
      totalMs: Math.round(performance.now() - started),
    }
    scope.postMessage(result, [bytes])
  } catch (error) {
    const failure: EncodeFailure = {
      id: request.id,
      ok: false,
      error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    }
    scope.postMessage(failure)
  }
}
