import { describe, expect, it } from 'vitest'
import { parsePcm, pcmToPlanes } from '../decode/pcm'
import { encodePcm, encodeWav, wavHeader } from './wav'

describe('wavHeader', () => {
  it('matches the canonical 44-byte header (golden)', () => {
    // 2 frames of 16-bit stereo at 44.1 kHz: 8 data bytes.
    // prettier-ignore
    const expected = [
      0x52, 0x49, 0x46, 0x46, 44, 0, 0, 0, 0x57, 0x41, 0x56, 0x45, // RIFF, 36 + 8, WAVE
      0x66, 0x6d, 0x74, 0x20, 16, 0, 0, 0, 1, 0, 2, 0, // fmt, 16, PCM, 2 channels
      0x44, 0xac, 0, 0, 0x10, 0xb1, 2, 0, 4, 0, 16, 0, // 44100, 176400 B/s, align 4, 16 bits
      0x64, 0x61, 0x74, 0x61, 8, 0, 0, 0, // data, 8 bytes
    ]
    expect(Array.from(wavHeader(2, 44_100, 2, 16))).toEqual(expected)
  })
})

describe('encodePcm', () => {
  it('rounds, clips and interleaves 16- and 24-bit samples', () => {
    const planes = [Float32Array.of(0.5, -1, 1.5), Float32Array.of(-0.25, 0, -2)]
    const s16 = new DataView(encodePcm(planes, 16).buffer)
    expect([0, 2, 4, 6, 8, 10].map((at) => s16.getInt16(at, true))).toEqual([
      16384, -8192, -32768, 0, 32767, -32768,
    ])
    const s24 = encodePcm([Float32Array.of(0.5, -1)], 24)
    expect(Array.from(s24)).toEqual([0x00, 0x00, 0x40, 0x00, 0x00, 0x80])
  })
})

describe('encodeWav', () => {
  it('writes chunks as one file that Pulse reads back', async () => {
    const left = Float32Array.from({ length: 1000 }, (_, i) => 0.9 * Math.sin(i / 7))
    const right = left.map((v) => -v / 2)
    async function* chunks() {
      yield [left.subarray(0, 300), right.subarray(0, 300)]
      yield [left.subarray(300), right.subarray(300)]
    }
    const pieces: Uint8Array[] = []
    for await (const piece of encodeWav(chunks(), 1000, 48_000, 24)) pieces.push(piece)
    const wav = Buffer.concat(pieces)
    const format = await parsePcm(async (from, to) => wav.subarray(from, to), wav.length)
    expect(format).toMatchObject({
      container: 'WAV',
      channels: 2,
      sampleRate: 48_000,
      bytesPerSample: 3,
      frames: 1000,
    })
    const [l, r] = pcmToPlanes(wav.subarray(format.dataOffset), format)
    expect(Math.max(...l!.map((v, i) => Math.abs(v - left[i]!)))).toBeLessThan(1e-6)
    expect(Math.max(...r!.map((v, i) => Math.abs(v - right[i]!)))).toBeLessThan(1e-6)
  })
})
