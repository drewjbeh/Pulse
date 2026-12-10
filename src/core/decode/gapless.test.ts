import { describe, expect, it } from 'vitest'
import { markerChirp } from '../audio/marker'
import { addGaplessTag } from '../audio/mp3-tag'
import { iTunesGapless, mp3DecoderDelay, mp3Length, oggLength } from './gapless'
import { CALIBRATION_CHIRP_AT, CALIBRATION_ENCODER_DELAY } from './mp3-calibration'

/** CBR 128 kbps, 44.1 kHz stereo frames with empty payloads. */
function mp3Frames(count: number): Uint8Array {
  const out = new Uint8Array(count * 417)
  for (let i = 0; i < count; i++) out.set([0xff, 0xfb, 0x90, 0x00], i * 417)
  return out
}

const text = (s: string) => Array.from(s, (c) => c.charCodeAt(0))

/** A `----` iTunes atom holding iTunSMPB with the given hex fields. */
function iTunesAtom(value: string): Uint8Array {
  const mean = [0, 0, 0, 28, ...text('mean'), 0, 0, 0, 0, ...text('com.apple.iTunes')]
  const name = [0, 0, 0, 20, ...text('name'), 0, 0, 0, 0, ...text('iTunSMPB')]
  const size = 16 + value.length
  const data = [
    0,
    0,
    size >> 8,
    size & 0xff,
    ...text('data'),
    0,
    0,
    0,
    1,
    0,
    0,
    0,
    0,
    ...text(value),
  ]
  const body = [...mean, ...name, ...data]
  return Uint8Array.from([0, 0, 0, 8 + body.length, ...text('----'), ...body])
}

/** One Ogg page: header, segment table and a body of `bodyBytes`. */
function oggPage(granule: bigint, bodyBytes: number, body: number[] = []): number[] {
  const header = new Uint8Array(27)
  header.set(text('OggS'))
  new DataView(header.buffer).setBigInt64(6, granule, true)
  const segments: number[] = []
  for (let left = bodyBytes; left >= 0; left -= 255) segments.push(Math.min(255, left))
  header[26] = segments.length
  const filled = [...body, ...new Array(Math.max(0, bodyBytes - body.length)).fill(0)]
  return [...header, ...segments, ...filled.slice(0, bodyBytes)]
}

describe('mp3Length', () => {
  it('reads the length from the gapless tag', () => {
    const tagged = addGaplessTag(mp3Frames(50), { sourceSamples: 56_000 })
    expect(mp3Length(tagged)).toBe(56_000)
  })

  it('is null without a tag', () => {
    expect(mp3Length(mp3Frames(5))).toBeNull()
  })
})

describe('iTunesGapless', () => {
  it('reads priming, padding and length', () => {
    const atom = iTunesAtom(
      ' 00000000 00000840 000002C4 000000000002B110 00000000 00000000 00000000 00000000',
    )
    const moov = Uint8Array.from([...new Array(40).fill(7), ...atom, ...new Array(9).fill(1)])
    expect(iTunesGapless(moov)).toEqual({ priming: 2112, padding: 708, length: 176_400 })
  })

  it('is null without iTunSMPB or with a broken value', () => {
    expect(iTunesGapless(Uint8Array.from(text('moov')))).toBeNull()
    expect(iTunesGapless(iTunesAtom(' 00000000 zz'))).toBeNull()
  })
})

describe('oggLength', () => {
  const opusHead = [...text('OpusHead'), 1, 2, 0x38, 0x01] // pre-skip 312

  it('takes the last full page granule minus Opus pre-skip', () => {
    const head = Uint8Array.from(oggPage(0n, 19, opusHead))
    const tail = Uint8Array.from([
      ...oggPage(96_000n, 300),
      ...oggPage(192_312n, 40),
      ...oggPage(999_999n, 100).slice(0, 60), // cut off: not a full page
    ])
    expect(oggLength(head, tail)).toBe(192_000)
  })

  it('takes the granule as is for Vorbis', () => {
    const head = Uint8Array.from(oggPage(0n, 30, [1, ...text('vorbis')]))
    expect(oggLength(head, Uint8Array.from(oggPage(176_400n, 10)))).toBe(176_400)
  })

  it('is null for other Ogg codecs or without a page', () => {
    const tail = Uint8Array.from(oggPage(1000n, 10))
    expect(oggLength(Uint8Array.from(oggPage(0n, 10, text('Speex   '))), tail)).toBeNull()
    expect(oggLength(Uint8Array.from(oggPage(0n, 19, opusHead)), new Uint8Array(100))).toBeNull()
  })
})

describe('mp3DecoderDelay', () => {
  const decodedWithDelay = (delay: number) => {
    const out = new Float32Array(6000)
    out.set(markerChirp(44_100), CALIBRATION_CHIRP_AT + CALIBRATION_ENCODER_DELAY + delay)
    return out
  }

  it("finds FFmpeg's 529 samples and Apple's none", () => {
    expect(mp3DecoderDelay(decodedWithDelay(529))).toBe(529)
    expect(mp3DecoderDelay(decodedWithDelay(0))).toBe(0)
    expect(mp3DecoderDelay(decodedWithDelay(1105))).toBe(1105)
  })

  it('is null when the chirp is not there', () => {
    expect(mp3DecoderDelay(new Float32Array(6000))).toBeNull()
  })
})
