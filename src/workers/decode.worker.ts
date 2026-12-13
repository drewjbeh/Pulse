/// <reference lib="webworker" />
import { ALL_FORMATS, AudioSampleSink, BlobSource, Input } from 'mediabunny'
import { id3v2Bytes } from '../core/audio/mp3-tag'
import { iTunesGapless, mp3DecoderDelay, mp3Length, oggLength } from '../core/decode/gapless'
import { CALIBRATION_MP3_BASE64 } from '../core/decode/mp3-calibration'
import { parsePcm, PcmFormatError, pcmContainer, pcmToPlanes } from '../core/decode/pcm'
import { DecodeSink, type DecodedSong } from '../core/decode/sink'
import type { DecodeInfo, DecodeResponse, DecodeWorkerRequest, InspectInfo } from './protocol'

/**
 * The decode worker (SPEC §6.3, D9). One per import; it answers:
 * - `inspect`: format, codec, length and whether WebCodecs can decode it, before decoding
 *   (FR-I3's length limit and the choice of path, core/decode/route.ts);
 * - `decode` with path `pcm`: WAV and AIFF read by Pulse (core/decode/pcm.ts);
 * - `decode` with path `stream`: Mediabunny demuxes and WebCodecs `AudioDecoder` decodes.
 * Either way the audio goes chunk by chunk into a `DecodeSink`, which trims priming and padding
 * and keeps only the mono 44.1 kHz analysis copy and the 16-bit playback copy.
 */

const scope = self as unknown as DedicatedWorkerGlobalScope
const PROGRESS_EVERY_SEC = 5

function post(message: DecodeResponse, transfer: Transferable[] = []) {
  scope.postMessage(message, transfer)
}

const bytes = async (file: Blob, from: number, to: number) =>
  new Uint8Array(await file.slice(Math.max(0, from), Math.min(file.size, to)).arrayBuffer())

/** The `moov` atom of an MP4, found by walking the top-level atoms (it may be at either end). */
async function moovAtom(file: Blob): Promise<Uint8Array | null> {
  let at = 0
  while (at + 8 <= file.size) {
    const header = await bytes(file, at, at + 16)
    const view = new DataView(header.buffer)
    let size = view.getUint32(0)
    const type = String.fromCharCode(...header.subarray(4, 8))
    if (size === 1 && header.length >= 16) size = Number(view.getBigUint64(8))
    else if (size === 0) size = file.size - at
    if (size < 8) return null
    if (type === 'moov') return bytes(file, at, at + size)
    at += size
  }
  return null
}

/**
 * Gapless information from the container (see core/decode/gapless.ts), in frames at the
 * container's (track's) rate: the true length, and for iTunes files also the priming, which
 * replaces the edit list's (HE-AAC files count both in core-rate samples, half the output rate,
 * and Mediabunny's timestamps undercount the priming by half). Null fields: use what the decoder and timestamps give.
 */
async function containerGapless(
  file: Blob,
  container: string,
): Promise<{ length: number | null; priming: number | null }> {
  if (container === 'MP3') {
    const id3 = id3v2Bytes(await bytes(file, 0, 10))
    return { length: mp3Length(await bytes(file, 0, id3 + 8192)), priming: null }
  }
  if (container === 'MP4') {
    const moov = await moovAtom(file)
    const itunes = moov ? iTunesGapless(moov) : null
    return { length: itunes?.length ?? null, priming: itunes?.priming ?? null }
  }
  if (container === 'Ogg') {
    const head = await bytes(file, 0, 65_536)
    const tail = await bytes(file, file.size - 70_000, file.size)
    return { length: oggLength(head, tail), priming: null }
  }
  return { length: null, priming: null }
}

/** Mediabunny trims tagged MP3s assuming FFmpeg's decoder delay. */
const ASSUMED_MP3_DECODER_DELAY = 529
let mp3DelayPromise: Promise<number> | null = null

/** This platform's MP3 decoder delay, measured once by decoding the calibration file. */
function platformMp3Delay(): Promise<number> {
  mp3DelayPromise ??= (async () => {
    const mp3 = Uint8Array.from(atob(CALIBRATION_MP3_BASE64), (c) => c.charCodeAt(0))
    const input = new Input({ source: new BlobSource(new Blob([mp3])), formats: ALL_FORMATS })
    try {
      const track = await input.getPrimaryAudioTrack()
      if (!track) return ASSUMED_MP3_DECODER_DELAY
      const parts: Float32Array[] = []
      for await (const sample of new AudioSampleSink(track).samples()) {
        const plane = new Float32Array(sample.numberOfFrames)
        sample.copyTo(plane, { format: 'f32-planar', planeIndex: 0 })
        parts.push(plane)
        sample.close()
      }
      const decoded = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
      let at = 0
      for (const part of parts) {
        decoded.set(part, at)
        at += part.length
      }
      return mp3DecoderDelay(decoded) ?? ASSUMED_MP3_DECODER_DELAY
    } finally {
      input.dispose()
    }
  })()
  return mp3DelayPromise
}

async function decodeStream(id: number, file: Blob, analysisOnly = false) {
  const started = performance.now()
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  try {
    const track = await input.getPrimaryAudioTrack()
    if (!track) throw new Error('no audio track')
    const codec = (await track.getCodec()) ?? 'unknown'
    if (!(await track.canDecode())) throw new Error(`this platform can't decode ${codec}`)
    const container = (await input.getFormat()).name
    const firstTimestampSec = await track.getFirstTimestamp()
    const durationSec = await track.computeDuration()
    const codecString = (await track.getCodecParameterString()) ?? ''
    const gapless = await containerGapless(file, container)

    let sink: DecodeSink | null = null
    let sinkChannels = 0
    let rate = 0
    /** Added to each sample's timestamp-derived position (iTunes priming instead of the edit list's). */
    let shift = 0
    // A tagged MP3 is trimmed by Mediabunny for a 529-sample decoder delay; correct for this one's.
    const mp3Correction =
      container === 'MP3' && gapless.length !== null
        ? ASSUMED_MP3_DECODER_DELAY - (await platformMp3Delay())
        : 0
    let chunks = 0
    let sinkMs = 0
    let nextProgress = PROGRESS_EVERY_SEC
    for await (const sample of new AudioSampleSink(track).samples()) {
      try {
        // The decoder's output decides rate and channels: HE-AAC decodes at twice the
        // container's rate, and parametric stereo turns mono into stereo.
        if (!sink) {
          rate = sample.sampleRate
          sinkChannels = sample.numberOfChannels
          // HE-AAC (SBR) decodes at twice the AAC core rate, and iTunSMPB counts core samples. Its
          // object type often says plain AAC (implicit SBR), so compare with the decoded length.
          const ratio = gapless.length ? (durationSec * rate) / gapless.length : 1
          const scale = container === 'MP4' && ratio > 1.8 && ratio < 2.2 ? 2 : 1
          if (gapless.priming !== null)
            shift = -Math.round(gapless.priming * scale) - Math.round(firstTimestampSec * rate)
          const frames =
            gapless.length !== null
              ? Math.round(gapless.length * scale)
              : Math.round(durationSec * rate)
          sink = new DecodeSink({
            sourceRate: rate,
            channels: sinkChannels,
            expectedFrames: frames,
            endFrame: frames,
            analysisOnly,
          })
        }
        const decoded = Array.from({ length: sample.numberOfChannels }, (_, planeIndex) => {
          const plane = new Float32Array(sample.numberOfFrames)
          sample.copyTo(plane, { format: 'f32-planar', planeIndex })
          return plane
        })
        // A decoder may change its channel count mid-stream (HE-AAC v2 parametric stereo): keep
        // the first chunk's layout, repeating the last channel or dropping extra ones.
        const planes = Array.from(
          { length: sinkChannels },
          (_, c) => decoded[Math.min(c, decoded.length - 1)]!,
        )
        const writeStarted = performance.now()
        sink.write(Math.round(sample.timestamp * rate) + shift + mp3Correction, planes)
        sinkMs += performance.now() - writeStarted
        chunks++
      } finally {
        sample.close()
      }
      const decodedSec = sink.position / rate
      if (decodedSec >= nextProgress) {
        post({ type: 'progress', id, decodedSec, durationSec })
        nextProgress += PROGRESS_EVERY_SEC
      }
    }
    if (!sink) throw new Error('the track decoded to nothing')
    postDecoded(id, sink.finish(), {
      container,
      codec: codecString || codec,
      firstTimestampSec,
      durationSec,
      lengthFrom: gapless.length === null ? 'decoder' : 'container',
      decodeMs: Math.round(performance.now() - started),
      sinkMs: Math.round(sinkMs),
      chunks,
    })
  } finally {
    input.dispose()
  }
}

const readFrom = (file: Blob) => (from: number, to: number) => bytes(file, from, to)

/** Moves the finished copies to the main thread. */
function postDecoded(id: number, song: DecodedSong, info: DecodeInfo) {
  const transfer = [song.analysis.buffer, ...song.playback.map((channel) => channel.buffer)]
  post({ type: 'decoded', id, song, info }, transfer as Transferable[])
}

async function inspect(file: Blob): Promise<InspectInfo> {
  if (pcmContainer(await bytes(file, 0, 12))) {
    const format = await parsePcm(readFrom(file), file.size)
    return {
      container: format.container,
      codec: 'pcm',
      durationSec: format.frames / format.sampleRate,
      sampleRate: format.sampleRate,
      channels: format.channels,
      canStream: false,
      alac: false,
    }
  }
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  try {
    const container = (await input.getFormat()).name
    const track = await input.getPrimaryAudioTrack()
    if (!track)
      return {
        container,
        codec: null,
        durationSec: null,
        sampleRate: null,
        channels: null,
        canStream: false,
        alac: false,
      }
    const codec = await track.getCodec()
    // Mediabunny doesn't know ALAC: look for its sample entry in the MP4's moov.
    const moov = container === 'MP4' && !codec ? await moovAtom(file) : null
    const alac = moov !== null && new TextDecoder('latin1').decode(moov).includes('alac')
    const sampleRate = await track.getSampleRate()
    // An MP3's tag records its full length; Mediabunny counts the frames that are there, which
    // would hide a file cut short (FR-I3's check after decoding).
    const tagged =
      container === 'MP3'
        ? mp3Length(await bytes(file, 0, id3v2Bytes(await bytes(file, 0, 10)) + 8192))
        : null
    return {
      container,
      codec,
      durationSec: tagged !== null ? tagged / sampleRate : await track.computeDuration(),
      sampleRate,
      channels: await track.getNumberOfChannels(),
      canStream: codec !== null && (await track.canDecode()),
      alac,
    }
  } catch (error) {
    // Not a container Mediabunny reads (CAF, damaged files): let decodeAudioData try.
    if (error instanceof Error && /unsupported or unrecognizable/i.test(error.message))
      return {
        container: null,
        codec: null,
        durationSec: null,
        sampleRate: null,
        channels: null,
        canStream: false,
        alac: false,
      }
    throw error
  } finally {
    input.dispose()
  }
}

/** About 1 MB of sample data per chunk. */
const PCM_CHUNK_FRAMES = 65_536

async function decodePcm(id: number, file: Blob, analysisOnly = false) {
  const started = performance.now()
  const format = await parsePcm(readFrom(file), file.size)
  const sink = new DecodeSink({
    sourceRate: format.sampleRate,
    channels: format.channels,
    expectedFrames: format.frames,
    endFrame: format.frames,
    analysisOnly,
  })
  const blockAlign = format.channels * format.bytesPerSample
  const durationSec = format.frames / format.sampleRate
  let sinkMs = 0
  let chunks = 0
  let nextProgress = PROGRESS_EVERY_SEC
  for (let frame = 0; frame < format.frames; frame += PCM_CHUNK_FRAMES) {
    const count = Math.min(PCM_CHUNK_FRAMES, format.frames - frame)
    const from = format.dataOffset + frame * blockAlign
    const data = await bytes(file, from, from + count * blockAlign)
    const writeStarted = performance.now()
    sink.write(frame, pcmToPlanes(data, format))
    sinkMs += performance.now() - writeStarted
    chunks++
    if ((frame + count) / format.sampleRate >= nextProgress) {
      post({ type: 'progress', id, decodedSec: (frame + count) / format.sampleRate, durationSec })
      nextProgress += PROGRESS_EVERY_SEC
    }
  }
  postDecoded(id, sink.finish(), {
    container: format.container,
    codec: 'pcm',
    firstTimestampSec: 0,
    durationSec,
    lengthFrom: 'container',
    decodeMs: Math.round(performance.now() - started),
    sinkMs: Math.round(sinkMs),
    chunks,
  })
}

async function handle(request: DecodeWorkerRequest) {
  if (request.type === 'inspect')
    post({ type: 'inspected', id: request.id, info: await inspect(request.file) })
  else if (request.path === 'pcm') await decodePcm(request.id, request.file, request.analysisOnly)
  else await decodeStream(request.id, request.file, request.analysisOnly)
}

scope.onmessage = (event: MessageEvent<DecodeWorkerRequest>) => {
  handle(event.data).catch((error: unknown) =>
    post({
      type: 'error',
      id: event.data.id,
      message: error instanceof Error ? error.message : String(error),
      kind: error instanceof PcmFormatError ? 'format' : 'decode',
    }),
  )
}
