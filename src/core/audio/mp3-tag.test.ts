import { describe, expect, it } from 'vitest'
import { createMp3Encoder } from 'wasm-media-encoders'
import {
  addGaplessTag,
  crc16,
  id3v2Bytes,
  parseFrameHeader,
  readGaplessTag,
  scanFrames,
  webkitShiftTail,
} from './mp3-tag'

/** Layer III frame header bytes (no CRC). `version`: 3 = MPEG-1, 2 = MPEG-2. */
function header(options: {
  version?: 3 | 2
  bitrateIndex: number
  rateIndex?: number
  padding?: boolean
  mono?: boolean
}): number[] {
  const { version = 3, bitrateIndex, rateIndex = 0, padding = false, mono = false } = options
  return [
    0xff,
    0xe0 | (version << 3) | (1 << 1) | 1,
    (bitrateIndex << 4) | (rateIndex << 2) | (padding ? 2 : 0),
    mono ? 0xc0 : 0x00,
  ]
}

/** A stream of frames whose payload is a distinct byte per frame, so slices can be checked. */
function stream(frames: { head: number[]; bytes: number }[]): Uint8Array {
  const out = new Uint8Array(frames.reduce((sum, frame) => sum + frame.bytes, 0))
  let at = 0
  frames.forEach((frame, i) => {
    out.set(frame.head, at)
    out.fill((i % 250) + 1, at + 4, at + frame.bytes)
    at += frame.bytes
  })
  return out
}

/** CBR 320 kbps at 44.1 kHz: 1044 bytes a frame, 1045 with padding. */
function cbr320(count: number, mono = false): Uint8Array {
  return stream(
    Array.from({ length: count }, (_, i) => ({
      head: header({ bitrateIndex: 14, padding: i % 2 === 1, mono }),
      bytes: i % 2 === 1 ? 1045 : 1044,
    })),
  )
}

describe('parseFrameHeader', () => {
  it('reads MPEG-1 and MPEG-2 Layer III headers', () => {
    const mpeg1 = parseFrameHeader(Uint8Array.from(header({ bitrateIndex: 14, padding: true })), 0)
    expect(mpeg1).toEqual({
      version: 1,
      bitrateKbps: 320,
      sampleRate: 44_100,
      padding: true,
      mono: false,
      samplesPerFrame: 1152,
      frameBytes: 1045,
    })
    // MPEG-2, 64 kbps (index 8), 24 kHz (index 1), mono: 72000 × 64 / 24000 = 192 bytes.
    const mpeg2 = parseFrameHeader(
      Uint8Array.from(header({ version: 2, bitrateIndex: 8, rateIndex: 1, mono: true })),
      0,
    )
    expect(mpeg2).toMatchObject({
      version: 2,
      bitrateKbps: 64,
      sampleRate: 24_000,
      mono: true,
      samplesPerFrame: 576,
      frameBytes: 192,
    })
  })

  it('rejects free-format, bad bitrates, reserved rates and other layers', () => {
    const parse = (bytes: number[]) => parseFrameHeader(Uint8Array.from(bytes), 0)
    expect(parse(header({ bitrateIndex: 0 }))).toBeNull()
    expect(parse(header({ bitrateIndex: 15 }))).toBeNull()
    expect(parse(header({ bitrateIndex: 9, rateIndex: 3 }))).toBeNull()
    expect(parse([0xff, 0xfd, 0x90, 0x00])).toBeNull() // Layer II
    expect(parse([0xff, 0xeb, 0x90, 0x00])).toBeNull() // reserved version
    expect(parse([0xfe, 0xfb, 0x90, 0x00])).toBeNull()
    expect(parseFrameHeader(Uint8Array.from(header({ bitrateIndex: 9 })), 1)).toBeNull()
  })
})

describe('scanFrames', () => {
  it('skips an ID3v2 tag and stops at the first byte that is not a frame', () => {
    const id3 = [0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 1, 0] // 128-byte body (syncsafe 0x00000100 → 128)
    const audio = cbr320(3)
    const bytes = new Uint8Array(10 + 128 + audio.length + 5)
    bytes.set(id3)
    bytes.set(audio, 138)
    bytes.set([0x54, 0x41, 0x47, 0, 0], 138 + audio.length) // trailing junk
    expect(id3v2Bytes(bytes)).toBe(138)
    expect(scanFrames(bytes).map((frame) => frame.offset)).toEqual([138, 1182, 2227])
  })

  it('counts the ID3v2 footer', () => {
    const bytes = Uint8Array.from([0x49, 0x44, 0x33, 4, 0, 0x10, 0, 0, 0, 5])
    expect(id3v2Bytes(bytes)).toBe(25)
  })

  it('drops a frame cut short at the end', () => {
    expect(scanFrames(cbr320(3).subarray(0, 3000))).toHaveLength(2)
  })
})

describe('crc16', () => {
  it('is CRC-16/ARC', () => {
    expect(crc16(new TextEncoder().encode('123456789'))).toBe(0xbb3d)
    expect(crc16(new Uint8Array())).toBe(0)
  })
})

describe('addGaplessTag', () => {
  it('writes an Info tag in a CBR frame of the same format, before the untouched audio', () => {
    const audio = cbr320(40)
    const tagged = addGaplessTag(audio, { sourceSamples: 40 * 1152 - 576 - 1000 })
    expect(tagged.length).toBe(1044 + audio.length)
    expect(tagged.subarray(1044)).toEqual(audio)
    expect(parseFrameHeader(tagged, 0)).toMatchObject({ bitrateKbps: 320, padding: false })
    expect(readGaplessTag(tagged)).toEqual({
      kind: 'Info',
      frames: 40,
      delay: 576,
      padding: 1000,
      encoder: 'LAME3.100',
      crcValid: true,
    })
    const view = new DataView(tagged.buffer)
    const at = 4 + 32
    expect(view.getUint32(at + 12)).toBe(tagged.length) // bytes
    // Seek table: file positions of the frames at 0% and 50%, after the tag frame.
    expect(tagged[at + 16]).toBe(Math.floor((256 * 1044) / tagged.length))
    expect(tagged[at + 16 + 50]).toBe(Math.floor((256 * (1044 + 20 * 1044.5)) / tagged.length))
    const lame = at + 120
    expect(tagged[lame + 9]).toBe(1) // CBR
    expect(tagged[lame + 20]).toBe(255) // the byte saturates: 320 kbps reads as 255+
    expect(view.getUint32(lame + 28)).toBe(tagged.length)
    expect(view.getUint16(lame + 32)).toBe(crc16(audio))
  })

  it('places the tag after mono side information', () => {
    const tagged = addGaplessTag(cbr320(10, true), { sourceSamples: 10_000 })
    expect(String.fromCharCode(...tagged.subarray(21, 25))).toBe('Info')
    expect(readGaplessTag(tagged)).toMatchObject({ frames: 10, padding: 10 * 1152 - 576 - 10_000 })
  })

  it('writes Xing in the smallest frame that holds it when the bitrate varies', () => {
    const audio = stream(
      [9, 14, 10, 14].map((bitrateIndex) => ({
        head: header({ bitrateIndex }),
        bytes: Math.floor(
          (144_000 * [128, 320, 160, 320][[9, 14, 10, 14].indexOf(bitrateIndex)]!) / 44_100,
        ),
      })),
    )
    const tagged = addGaplessTag(audio, { sourceSamples: 3000 })
    // 4 + 32 + 156 = 192 bytes needed: 64 kbps gives 208.
    expect(parseFrameHeader(tagged, 0)).toMatchObject({ bitrateKbps: 64, frameBytes: 208 })
    expect(readGaplessTag(tagged)).toMatchObject({ kind: 'Xing', frames: 4, crcValid: true })
    expect(tagged[4 + 32 + 120 + 9]).toBe(4) // VBR method
  })

  it('handles MPEG-2 (576-sample frames, 17-byte stereo side information)', () => {
    // MPEG-2, 160 kbps (index 14), 24 kHz: 72000 × 160 / 24000 = 480 bytes.
    const audio = stream(
      Array.from({ length: 6 }, () => ({
        head: header({ version: 2, bitrateIndex: 14, rateIndex: 1 }),
        bytes: 480,
      })),
    )
    const tagged = addGaplessTag(audio, { sourceSamples: 2000 })
    expect(String.fromCharCode(...tagged.subarray(21, 25))).toBe('Info')
    expect(readGaplessTag(tagged)).toMatchObject({
      frames: 6,
      delay: 576,
      padding: 6 * 576 - 576 - 2000,
    })
  })

  it('places the tag after MPEG-2 mono side information (9 bytes)', () => {
    // MPEG-2, 64 kbps (index 8), 24 kHz, mono: 192 bytes, room for 4 + 9 + 156.
    const audio = stream(
      Array.from({ length: 4 }, () => ({
        head: header({ version: 2, bitrateIndex: 8, rateIndex: 1, mono: true }),
        bytes: 192,
      })),
    )
    const tagged = addGaplessTag(audio, { sourceSamples: 1000 })
    expect(String.fromCharCode(...tagged.subarray(13, 17))).toBe('Info')
    expect(readGaplessTag(tagged)).toMatchObject({ frames: 4, padding: 4 * 576 - 576 - 1000 })
  })

  it('replaces a tag already there instead of counting it as audio', () => {
    const audio = cbr320(12)
    const once = addGaplessTag(audio, { sourceSamples: 12_000, encoder: 'Lavf' })
    const twice = addGaplessTag(once, { sourceSamples: 11_000 })
    expect(twice.length).toBe(once.length)
    expect(twice.subarray(1044)).toEqual(audio)
    expect(readGaplessTag(twice)).toMatchObject({ frames: 12, padding: 12 * 1152 - 576 - 11_000 })
  })

  it('covers the bytes it is told to with the tag CRC', () => {
    const tagged = addGaplessTag(cbr320(5, true), { sourceSamples: 5000, crcLength: 190 })
    const crcAt = 4 + 17 + 120 + 34 // inside the 190 bytes: computed with the field still zero
    const zeroed = tagged.slice(0, 190)
    zeroed.fill(0, crcAt, crcAt + 2)
    expect(new DataView(tagged.buffer).getUint16(crcAt)).toBe(crc16(zeroed))
    expect(readGaplessTag(tagged)?.crcValid).toBe(false) // LAME's own CRC covers 175 bytes in mono
  })

  it('pads and cuts the encoder string to nine characters', () => {
    expect(
      readGaplessTag(addGaplessTag(cbr320(3), { sourceSamples: 1, encoder: 'Lavc' }))?.encoder,
    ).toBe('Lavc     ')
  })

  it('rejects padding outside 0–4095 and a stream without frames', () => {
    expect(() => addGaplessTag(cbr320(3), { sourceSamples: 3 * 1152 })).toThrow(/padding/)
    expect(() => addGaplessTag(cbr320(5), { sourceSamples: 1 })).toThrow(/padding/)
    expect(() => addGaplessTag(new Uint8Array(100), { sourceSamples: 1 })).toThrow(/no MP3 frames/)
  })

  it('records the padding LAME actually wrote', async () => {
    const encoder = await createMp3Encoder()
    encoder.configure({ channels: 2, sampleRate: 44_100, bitrate: 320 })
    const samples = 44_100
    const pcm = [new Float32Array(samples), new Float32Array(samples)]
    const raw = new Uint8Array([...encoder.encode(pcm), ...encoder.finalize()])
    const frames = scanFrames(raw).length
    expect(frames).toBe(Math.ceil((samples + 576 + 529) / 1152))
    const tag = readGaplessTag(addGaplessTag(raw, { sourceSamples: samples }))
    expect(tag).toMatchObject({ frames, delay: 576, padding: frames * 1152 - 576 - samples })
  })
})

describe('readGaplessTag', () => {
  it('returns null without a tag or frames', () => {
    expect(readGaplessTag(cbr320(3))).toBeNull()
    expect(readGaplessTag(new Uint8Array(10))).toBeNull()
  })
})

describe('webkitShiftTail', () => {
  it('flags padding over a frame when the last frame starts a 2-second block', () => {
    // Blocks: ceil(2 s / 1152 samples) = 77 frames at 44.1 kHz, 84 at 48 kHz, 56 at 32 kHz.
    expect(webkitShiftTail({ frames: 155, padding: 1671 }, 44_100)).toBe(519)
    expect(webkitShiftTail({ frames: 155, padding: 1153 }, 44_100)).toBe(1)
    expect(webkitShiftTail({ frames: 169, padding: 1600 }, 48_000)).toBe(448)
    expect(webkitShiftTail({ frames: 113, padding: 1600 }, 32_000)).toBe(448)
  })

  it('leaves everything else alone', () => {
    expect(webkitShiftTail({ frames: 155, padding: 1152 }, 44_100)).toBe(0)
    expect(webkitShiftTail({ frames: 154, padding: 1671 }, 44_100)).toBe(0)
    expect(webkitShiftTail({ frames: 156, padding: 1671 }, 44_100)).toBe(0)
    expect(webkitShiftTail({ frames: 155, padding: 1671 }, 48_000)).toBe(0)
  })
})
