import { describe, expect, it } from 'vitest'
import type { ClickEvent } from '../click/events'
import { parsePcm, pcmToPlanes } from '../decode/pcm'
import { exportScale, renderMix, renderWav, type ExportSong, type MixOptions } from './mix'
import { encodePcm, wavHeader } from './wav'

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

const rate = 8000
const song = (left: number[], right?: number[]): ExportSong => ({
  rate,
  playback: right ? [Int16Array.from(left), Int16Array.from(right)] : [Int16Array.from(left)],
})
const click: ClickEvent[] = [{ t: 1 / rate, kind: 'beat' }]
const options = (overrides: Partial<MixOptions> = {}): MixOptions => ({
  mode: 'mix',
  splitClickSide: 'L',
  musicGainDb: 0,
  clickGainDb: 0,
  levels: { downbeat: 0, beat: 0, subdivision: 0 },
  samples: { accent: Float32Array.of(0.5), normal: Float32Array.of(0.5) },
  events: click,
  ...overrides,
})

const render = (s: ExportSong, o: MixOptions) => {
  const [[l, r]] = [...renderMix(s, o)] as [[Float32Array, Float32Array]]
  return [Array.from(l), Array.from(r)].map((side) => side.map((v) => Math.round(v * 1000) / 1000))
}

describe('renderMix', () => {
  const music = song([16384, 16384, 0], [-16384, 0, 0])

  it('mixes, plays the click alone, or splits it to one side', () => {
    expect(render(music, options())).toEqual([
      [0.5, 1, 0],
      [-0.5, 0.5, 0],
    ])
    expect(render(music, options({ mode: 'click' }))).toEqual([
      [0, 0.5, 0],
      [0, 0.5, 0],
    ])
    expect(render(music, options({ mode: 'split', splitClickSide: 'R' }))).toEqual([
      [0, 0.25, 0],
      [0, 0.5, 0],
    ])
  })

  it('plays mono music on both sides', () => {
    expect(render(song([16384, 0]), options({ events: [] }))).toEqual([
      [0.5, 0],
      [0.5, 0],
    ])
  })
})

describe('exportScale and renderWav', () => {
  it('scales a loud mix to −0.2 dBFS and leaves a quiet one alone', () => {
    const loud = song([32767, 32767, 0], [32767, 0, 0])
    expect(exportScale(loud, options())).toBeCloseTo(0.98 / 1.5, 3)
    expect(exportScale(song([1000]), options({ events: [] }))).toBe(1)
  })

  it('writes a WAV that Pulse reads back, never clipping', async () => {
    const frames = 3 * rate + 17
    const left = Array.from({ length: frames }, (_, i) => Math.round(30_000 * Math.sin(i / 7)))
    const wav = renderWav(song(left, left), options({ events: [{ t: 1, kind: 'beat' }] }), 24)
    const format = await parsePcm(async (from, to) => wav.slice(from, to), wav.length)
    expect(format).toMatchObject({
      container: 'WAV',
      channels: 2,
      sampleRate: rate,
      bytesPerSample: 3,
      frames,
    })
    const [l] = pcmToPlanes(wav.subarray(format.dataOffset), format)
    expect(Math.max(...l!.map(Math.abs))).toBeLessThanOrEqual(0.98 + 1e-6)
  })
})
