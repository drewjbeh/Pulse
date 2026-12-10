/**
 * Pulse's own reader for uncompressed audio (SPEC FR-I2, D9): WAV (RIFF, RF64, BW64; PCM,
 * IEEE float and WAVE_FORMAT_EXTENSIBLE) and AIFF / AIFF-C (big- and little-endian integers,
 * 32- and 64-bit floats). Chrome and the Android WebView can't decode AIFF at all (S4), and
 * reading PCM ourselves streams it into the analysis and playback copies without a decoder.
 *
 * Headers are read through `read(from, to)` so metadata chunks before the audio (bext, JUNK,
 * iXML, cover art) are skipped without loading them.
 */

export type ReadBytes = (from: number, to: number) => Promise<Uint8Array>

export interface PcmFormat {
  container: 'WAV' | 'AIFF' | 'AIFF-C'
  sampleRate: number
  channels: number
  /** Bytes per sample as stored (1, 2, 3, 4 or 8). */
  bytesPerSample: number
  float: boolean
  littleEndian: boolean
  /** WAV 8-bit samples are unsigned (offset 128); every other format is signed. */
  unsigned8: boolean
  /** G.711 companded 8-bit samples (telephone-style µ-law or A-law); null for linear PCM. */
  law: 'ulaw' | 'alaw' | null
  /** Byte offset and length of the sample data, and the frames it holds. */
  dataOffset: number
  dataBytes: number
  frames: number
}

export class PcmFormatError extends Error {
  override name = 'PcmFormatError'
}

const fourcc = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4))

/** IEEE 754 80-bit extended (AIFF sample rates). */
export function readExtended(bytes: Uint8Array, at: number): number {
  const sign = bytes[at]! & 0x80 ? -1 : 1
  const exponent = ((bytes[at]! & 0x7f) << 8) | bytes[at + 1]!
  let mantissa = 0
  for (let i = 0; i < 8; i++) mantissa = mantissa * 256 + bytes[at + 2 + i]!
  if (exponent === 0 && mantissa === 0) return 0
  return sign * mantissa * 2 ** (exponent - 16383 - 63)
}

/** Detects WAV/AIFF from the first 12 bytes; null for anything else. */
export function pcmContainer(head: Uint8Array): 'wav' | 'aiff' | null {
  if (head.length < 12) return null
  const id = fourcc(head, 0)
  const type = fourcc(head, 8)
  if ((id === 'RIFF' || id === 'RF64' || id === 'BW64') && type === 'WAVE') return 'wav'
  if (id === 'FORM' && (type === 'AIFF' || type === 'AIFC')) return 'aiff'
  return null
}

function finish(
  base: Omit<PcmFormat, 'dataBytes' | 'frames'> & { declaredBytes: number },
  fileSize: number,
): PcmFormat {
  const { declaredBytes, ...format } = base
  const { channels, bytesPerSample, sampleRate } = format
  if (!(channels >= 1 && channels <= 32)) throw new PcmFormatError(`${channels} channels`)
  if (![1, 2, 3, 4, 8].includes(bytesPerSample))
    throw new PcmFormatError(`${bytesPerSample * 8}-bit samples`)
  if (format.float && bytesPerSample !== 4 && bytesPerSample !== 8)
    throw new PcmFormatError(`${bytesPerSample * 8}-bit float samples`)
  if (!(sampleRate >= 1000 && sampleRate <= 768_000 && Number.isInteger(sampleRate)))
    throw new PcmFormatError(`a sample rate of ${sampleRate} Hz`)
  // A size of 0 or 0xFFFFFFFF (streamed recordings), or one past the end: use what is there.
  const available = Math.max(0, fileSize - format.dataOffset)
  const dataBytes =
    declaredBytes > 0 && declaredBytes < 0xffffffff ? Math.min(declaredBytes, available) : available
  const blockAlign = channels * bytesPerSample
  return { ...format, dataBytes, frames: Math.floor(dataBytes / blockAlign) }
}

async function parseWav(read: ReadBytes, fileSize: number): Promise<PcmFormat> {
  const head = await read(0, 12)
  let ds64DataBytes: number | null = null
  let fmt: Uint8Array | null = null
  let at = 12
  while (at + 8 <= fileSize) {
    const header = await read(at, at + 8)
    const view = new DataView(header.buffer, header.byteOffset, header.byteLength)
    const id = fourcc(header, 0)
    const size = view.getUint32(4, true)
    const body = at + 8
    if (id === 'ds64') {
      const ds64 = await read(body, body + 28)
      const v = new DataView(ds64.buffer, ds64.byteOffset, ds64.byteLength)
      ds64DataBytes = Number(v.getBigUint64(8, true))
    } else if (id === 'fmt ') {
      fmt = await read(body, body + Math.min(size, 40))
    } else if (id === 'data') {
      if (!fmt) throw new PcmFormatError('audio data before its format chunk')
      const f = new DataView(fmt.buffer, fmt.byteOffset, fmt.byteLength)
      let tag = f.getUint16(0, true)
      const channels = f.getUint16(2, true)
      const sampleRate = f.getUint32(4, true)
      const blockAlign = f.getUint16(12, true)
      const bits = f.getUint16(14, true)
      if (tag === 0xfffe && fmt.length >= 26) tag = f.getUint16(24, true) // the sub-format GUID
      const law = tag === 7 ? 'ulaw' : tag === 6 ? 'alaw' : null
      if (tag !== 1 && tag !== 3 && !law) {
        const names: Record<number, string> = {
          2: 'ADPCM',
          6: 'A-law',
          7: 'µ-law',
          0x11: 'IMA ADPCM',
          0x55: 'MP3',
        }
        throw new PcmFormatError(`${names[tag] ?? `format 0x${tag.toString(16)}`} encoding`)
      }
      const bytesPerSample = channels > 0 ? blockAlign / channels : Math.ceil(bits / 8)
      return finish(
        {
          container: 'WAV',
          sampleRate,
          channels,
          bytesPerSample,
          float: tag === 3,
          law,
          littleEndian: true,
          unsigned8: bytesPerSample === 1 && !law,
          dataOffset: body,
          declaredBytes: fourcc(head, 0) === 'RIFF' ? size : (ds64DataBytes ?? size),
        },
        fileSize,
      )
    }
    at = body + size + (size & 1) // chunks are padded to an even length
  }
  throw new PcmFormatError(fmt ? 'no audio data chunk' : 'no format chunk')
}

const AIFC_TYPES: Record<
  string,
  { float: boolean; littleEndian: boolean; bytes?: number; law?: 'ulaw' | 'alaw' }
> = {
  ulaw: { float: false, littleEndian: false, bytes: 1, law: 'ulaw' },
  ULAW: { float: false, littleEndian: false, bytes: 1, law: 'ulaw' },
  alaw: { float: false, littleEndian: false, bytes: 1, law: 'alaw' },
  ALAW: { float: false, littleEndian: false, bytes: 1, law: 'alaw' },
  NONE: { float: false, littleEndian: false },
  twos: { float: false, littleEndian: false },
  sowt: { float: false, littleEndian: true },
  in24: { float: false, littleEndian: false, bytes: 3 },
  in32: { float: false, littleEndian: false, bytes: 4 },
  fl32: { float: true, littleEndian: false, bytes: 4 },
  FL32: { float: true, littleEndian: false, bytes: 4 },
  fl64: { float: true, littleEndian: false, bytes: 8 },
  FL64: { float: true, littleEndian: false, bytes: 8 },
}

async function parseAiff(read: ReadBytes, fileSize: number): Promise<PcmFormat> {
  const head = await read(0, 12)
  const aifc = fourcc(head, 8) === 'AIFC'
  let comm:
    | (Omit<PcmFormat, 'dataOffset' | 'dataBytes' | 'frames' | 'container'> & { frames: number })
    | null = null
  let at = 12
  while (at + 8 <= fileSize) {
    const header = await read(at, at + 8)
    const id = fourcc(header, 0)
    const size = new DataView(header.buffer, header.byteOffset).getUint32(4, false)
    const body = at + 8
    if (id === 'COMM') {
      const c = await read(body, body + Math.min(size, 26))
      const v = new DataView(c.buffer, c.byteOffset, c.byteLength)
      const channels = v.getUint16(0, false)
      const frames = v.getUint32(2, false)
      const bits = v.getUint16(6, false)
      const sampleRate = Math.round(readExtended(c, 8))
      const compression = aifc && c.length >= 22 ? fourcc(c, 18) : 'NONE'
      const type = AIFC_TYPES[compression]
      if (!type) throw new PcmFormatError(`AIFF-C compression '${compression.trim()}'`)
      comm = {
        sampleRate,
        channels,
        bytesPerSample: type.bytes ?? Math.ceil(bits / 8),
        float: type.float,
        law: type.law ?? null,
        littleEndian: type.littleEndian,
        unsigned8: false,
        frames,
      }
    } else if (id === 'SSND') {
      if (!comm) throw new PcmFormatError('audio data before its COMM chunk')
      const s = await read(body, body + 8)
      const offset = new DataView(s.buffer, s.byteOffset).getUint32(0, false)
      const { frames, ...rest } = comm
      const dataOffset = body + 8 + offset
      const declared = Math.min(size - 8 - offset, frames * rest.channels * rest.bytesPerSample)
      return finish(
        {
          container: aifc ? 'AIFF-C' : 'AIFF',
          ...rest,
          dataOffset,
          declaredBytes: Math.max(1, declared),
        },
        fileSize,
      )
    }
    at = body + size + (size & 1)
  }
  throw new PcmFormatError(comm ? 'no SSND (sound data) chunk' : 'no COMM chunk')
}

/** Parses a WAV or AIFF header; throws `PcmFormatError` for what Pulse can't read. */
export async function parsePcm(read: ReadBytes, fileSize: number): Promise<PcmFormat> {
  const kind = pcmContainer(await read(0, 12))
  if (kind === 'wav') return parseWav(read, fileSize)
  if (kind === 'aiff') return parseAiff(read, fileSize)
  throw new PcmFormatError('not a WAV or AIFF file')
}

/** G.711 µ-law byte to a 16-bit sample. */
export function ulaw(byte: number): number {
  const u = ~byte & 0xff
  const magnitude = ((((u & 0x0f) << 3) + 0x84) << ((u >> 4) & 7)) - 0x84
  return u & 0x80 && magnitude !== 0 ? -magnitude : magnitude
}

/** G.711 A-law byte to a 16-bit sample. */
export function alaw(byte: number): number {
  const a = byte ^ 0x55
  const exponent = (a >> 4) & 7
  const mantissa = a & 0x0f
  const magnitude =
    exponent === 0 ? (mantissa << 4) + 8 : ((mantissa << 4) + 0x108) << (exponent - 1)
  return a & 0x80 ? magnitude : -magnitude
}

/**
 * Converts whole frames of sample data to one Float32Array per channel, full scale ±1
 * (integers divided by 2^(bits − 1), as the platform decoders do).
 */
export function pcmToPlanes(bytes: Uint8Array, format: PcmFormat): Float32Array[] {
  const { channels, bytesPerSample: size, float, littleEndian: le, unsigned8, law } = format
  const frames = Math.floor(bytes.length / (channels * size))
  const planes = Array.from({ length: channels }, () => new Float32Array(frames))
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let i = 0, at = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++, at += size) {
      let value: number
      if (law) value = (law === 'ulaw' ? ulaw(bytes[at]!) : alaw(bytes[at]!)) / 0x8000
      else if (float) value = size === 4 ? view.getFloat32(at, le) : view.getFloat64(at, le)
      else if (size === 2) value = view.getInt16(at, le) / 0x8000
      else if (size === 3) {
        const b0 = bytes[at]!
        const b1 = bytes[at + 1]!
        const b2 = bytes[at + 2]!
        const raw = le ? b0 | (b1 << 8) | (b2 << 16) : (b0 << 16) | (b1 << 8) | b2
        value = ((raw << 8) >> 8) / 0x800000 // sign-extend 24 bits
      } else if (size === 4) value = view.getInt32(at, le) / 0x80000000
      else value = unsigned8 ? (bytes[at]! - 128) / 128 : ((bytes[at]! << 24) >> 24) / 128
      planes[c]![i] = value
    }
  }
  return planes
}
