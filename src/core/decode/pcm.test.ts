import { describe, expect, it } from 'vitest'
import {
  alaw,
  parsePcm,
  pcmContainer,
  pcmToPlanes,
  readExtended,
  ulaw,
  type ReadBytes,
} from './pcm'

const text = (s: string) => Array.from(s, (c) => c.charCodeAt(0))
const u16le = (n: number) => [n & 0xff, (n >> 8) & 0xff]
const u32le = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff]
const u16be = (n: number) => [(n >> 8) & 0xff, n & 0xff]
const u32be = (n: number) => [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]

/** 80-bit extended encoding of a positive integer rate. */
function extended(value: number): number[] {
  const exponent = Math.floor(Math.log2(value))
  const mantissa = BigInt(value) << BigInt(63 - exponent)
  const bytes = [((exponent + 16383) >> 8) & 0x7f, (exponent + 16383) & 0xff]
  for (let i = 7; i >= 0; i--) bytes.push(Number((mantissa >> BigInt(i * 8)) & 0xffn))
  return bytes
}

function chunk(id: string, body: number[], le = true): number[] {
  const size = le ? u32le(body.length) : u32be(body.length)
  return [...text(id), ...size, ...body, ...(body.length & 1 ? [0] : [])]
}

function wav(options: {
  tag?: number
  channels?: number
  rate?: number
  bits?: number
  data: number[]
  before?: number[]
  extensible?: number
  dataSize?: number
}): Uint8Array {
  const { tag = 1, channels = 2, rate = 44_100, bits = 16, data, before = [] } = options
  const align = (channels * bits) / 8
  let fmt = [...u16le(options.extensible ? 0xfffe : tag), ...u16le(channels), ...u32le(rate)]
  fmt.push(...u32le(rate * align), ...u16le(align), ...u16le(bits))
  if (options.extensible)
    fmt = [
      ...fmt,
      ...u16le(22),
      ...u16le(bits),
      ...u32le(3),
      ...u16le(options.extensible),
      ...new Array(14).fill(0),
    ]
  const dataChunk = [...text('data'), ...u32le(options.dataSize ?? data.length), ...data]
  const body = [...text('WAVE'), ...chunk('fmt ', fmt), ...before, ...dataChunk]
  return Uint8Array.from([...text('RIFF'), ...u32le(body.length), ...body])
}

function aiff(options: {
  compression?: string
  channels?: number
  rate?: number
  bits?: number
  frames: number
  data: number[]
}): Uint8Array {
  const { compression, channels = 2, rate = 44_100, bits = 16, frames, data } = options
  const comm = [...u16be(channels), ...u32be(frames), ...u16be(bits), ...extended(rate)]
  if (compression) comm.push(...text(compression), 0)
  const ssnd = [...u32be(0), ...u32be(0), ...data]
  const body = [
    ...text(compression ? 'AIFC' : 'AIFF'),
    ...chunk('COMM', comm, false),
    ...chunk('SSND', ssnd, false),
  ]
  return Uint8Array.from([...text('FORM'), ...u32be(body.length), ...body])
}

const reader =
  (bytes: Uint8Array): ReadBytes =>
  async (from, to) =>
    bytes.slice(from, to)
const parse = (bytes: Uint8Array) => parsePcm(reader(bytes), bytes.length)
const planes = async (bytes: Uint8Array) => {
  const format = await parse(bytes)
  return pcmToPlanes(
    bytes.subarray(format.dataOffset, format.dataOffset + format.dataBytes),
    format,
  )
}

describe('G.711', () => {
  it('matches the standard tables', () => {
    expect([0xff, 0x7f, 0x00, 0x80, 0xef].map(ulaw)).toEqual([0, 0, -32124, 32124, 132])
    expect([0xd5, 0x55, 0x2a, 0xaa].map(alaw)).toEqual([8, -8, -32256, 32256])
  })
})

describe('readExtended', () => {
  it.each([8000, 22_050, 44_100, 48_000, 96_000, 192_000])('reads %i Hz', (rate) => {
    expect(readExtended(Uint8Array.from(extended(rate)), 0)).toBe(rate)
  })
})

describe('pcmContainer', () => {
  it('knows WAV, RF64 and AIFF', () => {
    expect(pcmContainer(wav({ data: [] }))).toBe('wav')
    expect(pcmContainer(Uint8Array.from([...text('RF64'), 0, 0, 0, 0, ...text('WAVE')]))).toBe(
      'wav',
    )
    expect(pcmContainer(aiff({ frames: 0, data: [] }))).toBe('aiff')
    expect(pcmContainer(Uint8Array.from(text('OggS........')))).toBeNull()
  })
})

describe('WAV', () => {
  it('reads 16-bit stereo, skipping metadata chunks of odd length', async () => {
    const data = [...u16le(0x8000), ...u16le(0x7fff), ...u16le(0x4000), ...u16le(0)]
    const bytes = wav({ data, before: chunk('bext', [1, 2, 3]) })
    const format = await parse(bytes)
    expect(format).toMatchObject({
      container: 'WAV',
      channels: 2,
      sampleRate: 44_100,
      bytesPerSample: 2,
      frames: 2,
    })
    const [left, right] = await planes(bytes)
    expect(Array.from(left!)).toEqual([-1, 0.5])
    expect(right![0]).toBeCloseTo(32767 / 32768, 10)
  })

  it('reads 24-bit, 32-bit and unsigned 8-bit integers', async () => {
    const s24 = [0x00, 0x00, 0x80, 0xff, 0xff, 0x7f] // −1, then just under +1
    expect(Array.from((await planes(wav({ channels: 1, bits: 24, data: s24 })))[0]!)).toEqual([
      -1,
      0x7fffff / 0x800000,
    ])
    const s32 = u32le(0xc0000000) // −0.5
    expect(Array.from((await planes(wav({ channels: 1, bits: 32, data: s32 })))[0]!)).toEqual([
      -0.5,
    ])
    expect(
      Array.from((await planes(wav({ channels: 1, bits: 8, data: [0, 128, 192] })))[0]!),
    ).toEqual([-1, 0, 0.5])
  })

  it('reads float and WAVE_FORMAT_EXTENSIBLE', async () => {
    const f32 = Array.from(new Uint8Array(Float32Array.of(0.25, -0.75).buffer))
    expect(
      Array.from((await planes(wav({ tag: 3, channels: 1, bits: 32, data: f32 })))[0]!),
    ).toEqual([0.25, -0.75])
    const ext = await planes(wav({ extensible: 3, channels: 1, bits: 32, data: f32 }))
    expect(ext[0]![1]).toBe(-0.75)
    const f64 = Array.from(new Uint8Array(Float64Array.of(0.125).buffer))
    expect(
      Array.from((await planes(wav({ tag: 3, channels: 1, bits: 64, data: f64 })))[0]!),
    ).toEqual([0.125])
  })

  it('takes the data to the end of the file when the size is unknown or too big', async () => {
    const data = new Array(40).fill(0)
    expect((await parse(wav({ data, dataSize: 0xffffffff }))).frames).toBe(10)
    expect((await parse(wav({ data, dataSize: 1_000_000 }))).frames).toBe(10)
  })

  it('reads G.711 µ-law and A-law', async () => {
    const mu = await planes(wav({ tag: 7, channels: 1, bits: 8, data: [0xff, 0x00, 0x80] }))
    expect(Array.from(mu[0]!).map((v) => Math.round(v * 32768))).toEqual([0, -32124, 32124])
    const a = await planes(wav({ tag: 6, channels: 1, bits: 8, data: [0xd5, 0x55, 0xaa] }))
    expect(Array.from(a[0]!).map((v) => Math.round(v * 32768))).toEqual([8, -8, 32256])
  })

  it('names encodings it cannot read', async () => {
    await expect(parse(wav({ tag: 2, bits: 4, data: [] }))).rejects.toThrow(/ADPCM/)
    await expect(parse(wav({ tag: 0x55, data: [] }))).rejects.toThrow(/MP3/)
    const noFmt = Uint8Array.from([
      ...text('RIFF'),
      ...u32le(16),
      ...text('WAVE'),
      ...text('data'),
      ...u32le(0),
    ])
    await expect(parse(noFmt)).rejects.toThrow(/before its format/)
  })
})

describe('AIFF', () => {
  it('reads big-endian AIFF', async () => {
    const data = [...u16be(0x8000), ...u16be(0x4000)]
    const bytes = aiff({ channels: 1, rate: 48_000, frames: 2, data })
    expect(await parse(bytes)).toMatchObject({
      container: 'AIFF',
      sampleRate: 48_000,
      frames: 2,
      littleEndian: false,
    })
    expect(Array.from((await planes(bytes))[0]!)).toEqual([-1, 0.5])
  })

  it('reads AIFF-C sowt (little-endian) and fl32', async () => {
    const sowt = aiff({ compression: 'sowt', channels: 1, frames: 1, data: u16le(0x4000) })
    expect(Array.from((await planes(sowt))[0]!)).toEqual([0.5])
    const fl32 = Array.from(new Uint8Array(new DataView(new ArrayBuffer(4)).buffer))
    const view = new DataView(new ArrayBuffer(4))
    view.setFloat32(0, -0.25, false)
    fl32.splice(0, 4, ...new Uint8Array(view.buffer))
    const bytes = aiff({ compression: 'fl32', channels: 1, bits: 32, frames: 1, data: fl32 })
    expect(await parse(bytes)).toMatchObject({ container: 'AIFF-C', float: true })
    expect(Array.from((await planes(bytes))[0]!)).toEqual([-0.25])
  })

  it('uses the frame count from COMM and names unknown compression', async () => {
    const bytes = aiff({ channels: 1, frames: 1, data: [...u16be(1), ...u16be(2), ...u16be(3)] })
    expect((await parse(bytes)).frames).toBe(1)
    await expect(parse(aiff({ compression: 'ima4', frames: 0, data: [] }))).rejects.toThrow(/ima4/)
    const mu = aiff({ compression: 'ulaw', channels: 1, bits: 16, frames: 2, data: [0xff, 0x00] })
    expect(await parse(mu)).toMatchObject({ law: 'ulaw', bytesPerSample: 1 })
    expect(Array.from((await planes(mu))[0]!).map((v) => Math.round(v * 32768))).toEqual([
      0, -32124,
    ])
  })
})
