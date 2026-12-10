/**
 * MP3 frame parsing and the gapless "Info"/"Xing" + LAME tag (spike S5).
 *
 * LAME delays its output by 576 samples and pads the end to a whole frame. Decoders can only
 * remove both if the file starts with a LAME tag that records them. Without it, Chromium and
 * ffmpeg put the audio 25 ms late (576 + 529 decoder samples at 44.1 kHz) and 49 ms too long,
 * which would shift a click-only export against the song. The LAME builds Pulse can use in the
 * browser (wasm-media-encoders, lamejs) write raw frames only, so Pulse adds the tag itself.
 *
 * Layout of the tag frame: a Layer III frame header, empty side info, then "Info" (CBR) or
 * "Xing" (VBR), flags, frame count, byte count, a 100-entry seek table, a quality value, and the
 * 36-byte LAME extension (encoder string, delay and padding, music length and CRCs).
 */

export interface FrameHeader {
  version: 1 | 2 | 2.5
  bitrateKbps: number
  sampleRate: number
  padding: boolean
  mono: boolean
  samplesPerFrame: 1152 | 576
  frameBytes: number
}

const BITRATES = {
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
} as const
const SAMPLE_RATES = {
  1: [44100, 48000, 32000],
  2: [22050, 24000, 16000],
  2.5: [11025, 12000, 8000],
} as const
const VERSIONS = { 3: 1, 2: 2, 0: 2.5 } as const

function sideInfoBytes(header: FrameHeader): number {
  if (header.version === 1) return header.mono ? 17 : 32
  return header.mono ? 9 : 17
}

function frameBytes(version: 1 | 2 | 2.5, kbps: number, sampleRate: number, padding: boolean) {
  const factor = version === 1 ? 144_000 : 72_000
  return Math.floor((factor * kbps) / sampleRate) + (padding ? 1 : 0)
}

/** Parses a Layer III frame header at `offset`; null if there is none. */
export function parseFrameHeader(bytes: Uint8Array, offset: number): FrameHeader | null {
  if (offset + 4 > bytes.length) return null
  const b1 = bytes[offset + 1]!
  const b2 = bytes[offset + 2]!
  const b3 = bytes[offset + 3]!
  if (bytes[offset] !== 0xff || (b1 & 0xe0) !== 0xe0) return null
  const versionBits = (b1 >> 3) & 3
  if (versionBits === 1 || ((b1 >> 1) & 3) !== 1) return null // reserved version, or not Layer III
  const version = VERSIONS[versionBits as 0 | 2 | 3]
  const bitrateIndex = b2 >> 4
  const rateIndex = (b2 >> 2) & 3
  if (bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null
  const bitrateKbps = BITRATES[version === 1 ? 1 : 2][bitrateIndex]!
  const sampleRate = SAMPLE_RATES[version][rateIndex]!
  const padding = ((b2 >> 1) & 1) === 1
  return {
    version,
    bitrateKbps,
    sampleRate,
    padding,
    mono: b3 >> 6 === 3,
    samplesPerFrame: version === 1 ? 1152 : 576,
    frameBytes: frameBytes(version, bitrateKbps, sampleRate, padding),
  }
}

/** Size of a leading ID3v2 tag (0 if none). */
export function id3v2Bytes(bytes: Uint8Array): number {
  if (bytes.length < 10 || bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return 0
  const size = (bytes[6]! << 21) | (bytes[7]! << 14) | (bytes[8]! << 7) | bytes[9]!
  return 10 + size + ((bytes[5]! & 0x10) !== 0 ? 10 : 0)
}

export interface Mp3Frame {
  offset: number
  header: FrameHeader
}

/** The consecutive Layer III frames after any ID3v2 tag, up to the first byte that isn't one. */
export function scanFrames(bytes: Uint8Array): Mp3Frame[] {
  const frames: Mp3Frame[] = []
  let offset = id3v2Bytes(bytes)
  for (;;) {
    const header = parseFrameHeader(bytes, offset)
    if (!header || offset + header.frameBytes > bytes.length) break
    frames.push({ offset, header })
    offset += header.frameBytes
  }
  return frames
}

export interface GaplessTag {
  kind: 'Info' | 'Xing'
  /** Audio frames after the tag frame. */
  frames: number
  /** Encoder delay and end padding, in samples (decoders add their own 529 to the delay). */
  delay: number
  padding: number
  encoder: string
  /** Whether the tag's CRC matches the bytes before it (as LAME computes it). */
  crcValid: boolean
}

const textAt = (bytes: Uint8Array, at: number, length: number) =>
  String.fromCharCode(...bytes.subarray(at, at + length))

const CRC_TABLE = Uint16Array.from({ length: 256 }, (_, byte) => {
  let crc = byte
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1
  return crc
})

/** CRC-16/ARC (polynomial 0x8005 reflected, initial 0), as the LAME tag uses. */
export function crc16(bytes: Uint8Array, crc = 0): number {
  for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]!) & 0xff]!
  return crc
}

/** Reads the gapless tag in the first frame, if there is one. */
export function readGaplessTag(bytes: Uint8Array): GaplessTag | null {
  const first = scanFrames(bytes)[0]
  if (!first) return null
  const at = first.offset + 4 + sideInfoBytes(first.header)
  const kind = textAt(bytes, at, 4)
  if (kind !== 'Info' && kind !== 'Xing') return null
  const view = new DataView(bytes.buffer, bytes.byteOffset)
  const flags = view.getUint32(at + 4)
  let cursor = at + 8
  const frames = flags & 1 ? view.getUint32(cursor) : 0
  cursor += (flags & 1 ? 4 : 0) + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0)
  const lame = cursor
  if (lame + 36 > first.offset + first.header.frameBytes) return null
  const d = bytes.subarray(lame + 21, lame + 24)
  const stored = view.getUint16(lame + 34)
  return {
    kind,
    frames,
    delay: (d[0]! << 4) | (d[1]! >> 4),
    padding: ((d[1]! & 0x0f) << 8) | d[2]!,
    encoder: textAt(bytes, lame, 9),
    crcValid: crc16(bytes.subarray(first.offset, lame + 34)) === stored,
  }
}

export interface GaplessOptions {
  /** Samples per channel of the audio that was encoded. */
  sourceSamples: number
  /** The encoder's delay; 576 for LAME 3.99/3.100. */
  encoderDelay?: number
  /** Nine characters; decoders such as Firefox's only read tags from "LAME" or "Lavc". */
  encoder?: string
  /**
   * Bytes the tag CRC covers. Default: every byte before the CRC field, as LAME computes it.
   * ffmpeg always covers the frame's first 190 bytes, which differs in mono (spike S5 tests both).
   */
  crcLength?: number
}

/**
 * Returns the MP3 with a gapless tag frame in front of its audio frames. A tag frame already at
 * the start is replaced; ID3v2 tags and anything after the last frame are dropped.
 */
export function addGaplessTag(mp3: Uint8Array, options: GaplessOptions): Uint8Array {
  const { sourceSamples, encoderDelay = 576, encoder = 'LAME3.100', crcLength } = options
  let frames = scanFrames(mp3)
  if (frames.length > 0 && readGaplessTag(mp3)) frames = frames.slice(1)
  const first = frames[0]
  if (!first) throw new Error('no MP3 frames found')
  const audio = mp3.subarray(first.offset, frames.at(-1)!.offset + frames.at(-1)!.header.frameBytes)
  const cbr = frames.every((frame) => frame.header.bitrateKbps === first.header.bitrateKbps)

  // The tag frame copies the first frame's format. CBR keeps its bitrate (players expect it);
  // VBR takes the smallest bitrate whose frame holds the tag.
  const header = first.header
  const tagEnd = 4 + sideInfoBytes(header) + 120 + 36
  const table = BITRATES[header.version === 1 ? 1 : 2]
  let bitrateIndex = table.indexOf(header.bitrateKbps as never)
  if (!cbr) {
    bitrateIndex = table.findIndex(
      (kbps, i) => i > 0 && frameBytes(header.version, kbps, header.sampleRate, false) >= tagEnd,
    )
  }
  const tagBytes = frameBytes(header.version, table[bitrateIndex]!, header.sampleRate, false)
  if (tagBytes < tagEnd) throw new Error('frame too small for the gapless tag')

  const out = new Uint8Array(tagBytes + audio.length)
  out.set(audio, tagBytes)
  const view = new DataView(out.buffer)
  const source = mp3.subarray(first.offset, first.offset + 4)
  out[0] = 0xff
  out[1] = source[1]! | 0x01 // no frame CRC
  out[2] = (bitrateIndex << 4) | (source[2]! & 0x0c) // same sample rate, no padding
  out[3] = source[3]!

  const at = 4 + sideInfoBytes(header)
  out.set(
    [...(cbr ? 'Info' : 'Xing')].map((c) => c.charCodeAt(0)),
    at,
  )
  view.setUint32(at + 4, 0x0f) // frames, bytes, seek table, quality
  view.setUint32(at + 8, frames.length)
  view.setUint32(at + 12, out.length)
  // Seek table: where each percent of the frames starts, as a share of the file (0–255).
  for (let i = 0; i < 100; i++) {
    const frame = frames[Math.min(frames.length - 1, Math.floor((i / 100) * frames.length))]!
    const position = tagBytes + frame.offset - first.offset
    out[at + 16 + i] = Math.min(255, Math.floor((256 * position) / out.length))
  }
  view.setUint32(at + 116, 0) // quality: unknown

  const lame = at + 120
  out.set(
    [...encoder.padEnd(9).slice(0, 9)].map((c) => c.charCodeAt(0)),
    lame,
  )
  out[lame + 9] = cbr ? 1 : 4 // tag revision 0; method CBR or VBR
  out[lame + 20] = Math.min(255, header.bitrateKbps)
  const total = frames.length * header.samplesPerFrame
  const padding = total - encoderDelay - sourceSamples
  if (encoderDelay > 0xfff || padding < 0 || padding > 0xfff) {
    throw new Error(`delay ${encoderDelay} or padding ${padding} out of range`)
  }
  out[lame + 21] = encoderDelay >> 4
  out[lame + 22] = ((encoderDelay & 0x0f) << 4) | (padding >> 8)
  out[lame + 23] = padding & 0xff
  view.setUint32(lame + 28, out.length) // music length: tag frame and audio
  view.setUint16(lame + 32, crc16(audio))
  const covered = crcLength ?? lame + 34
  view.setUint16(lame + 34, crc16(out.subarray(0, covered)))
  return out
}

/**
 * WebKit's `decodeAudioData` decodes MP3 in blocks of ceil(2 s / frame) frames and puts the whole
 * file one frame early (26 ms at 44.1 kHz) when the tag's padding is more than a frame and the
 * last frame starts a block of its own (spike S5; about 1 export in 160, at any length). Returns
 * the silent samples to append before encoding again, which brings the padding to one frame;
 * 0 when the file is safe. MPEG-1 rates (32–48 kHz) only: the case was not tested below them.
 */
export function webkitShiftTail(
  tag: Pick<GaplessTag, 'frames' | 'padding'>,
  sampleRate: number,
  samplesPerFrame = 1152,
): number {
  if (tag.padding <= samplesPerFrame) return 0
  const block = Math.ceil((2 * sampleRate) / samplesPerFrame)
  return tag.frames % block === 1 ? tag.padding - samplesPerFrame : 0
}
