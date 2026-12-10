import { describe, expect, it } from 'vitest'
import { chooseDecodePath, isTruncated, type RouteInput } from './route'
import { sniff } from './sniff'

const bytes = (...parts: (string | number[])[]) =>
  Uint8Array.from(
    parts.flatMap((p) => (typeof p === 'string' ? Array.from(p, (c) => c.charCodeAt(0)) : p)),
  )

describe('sniff', () => {
  it.each([
    [bytes('RIFF', [0, 0, 0, 0], 'WAVE'), 'wav', 'WAV'],
    [bytes('FORM', [0, 0, 0, 0], 'AIFC'), 'aiff', 'AIFF-C'],
    [bytes('fLaC', [0, 0, 0, 34]), 'flac', 'FLAC'],
    [bytes('OggS', new Array(24).fill(0), 'OpusHead'), 'ogg', 'Ogg Opus'],
    [bytes('OggS', new Array(24).fill(0), [1], 'vorbis'), 'ogg', 'Ogg Vorbis'],
    [bytes([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84], 'webm'), 'webm', 'WebM'],
    [bytes([0, 0, 0, 32], 'ftyp', 'M4A ', [0, 0, 0, 0]), 'mp4', 'M4A'],
    [bytes([0, 0, 0, 32], 'ftyp', 'isom', [0, 0, 0, 0]), 'mp4', 'MP4'],
    [bytes([0xff, 0xfb, 0x90, 0x00]), 'mp3', 'MP3'],
    [bytes([0xff, 0xfd, 0x90, 0x00]), 'mp3', 'MPEG Layer II'],
    [bytes([0xff, 0xf1, 0x50, 0x80]), 'adts', 'AAC (ADTS)'],
    [bytes('caff', [0, 1, 0, 0]), 'caf', 'Core Audio (CAF)'],
    [bytes('MThd', [0, 0, 0, 6]), 'not-audio', 'a MIDI file'],
    [bytes([0x89], 'PNG', [13, 10]), 'not-audio', 'a PNG image'],
    [bytes([0xff, 0xd8, 0xff, 0xe0]), 'not-audio', 'a JPEG image'],
    [bytes('hello world'), 'unknown', 'a file Pulse does not recognize'],
    [bytes('ab'), 'unknown', 'an empty or very short file'],
  ])('%#: %s → %s', (head, kind, label) => {
    expect(sniff(head)).toEqual({ kind, label })
  })

  it('looks behind an ID3 tag, or assumes MP3 when it is longer than the head', () => {
    const id3 = (size: number) => [0x49, 0x44, 0x33, 4, 0, 0, 0, 0, size >> 7, size & 0x7f]
    expect(sniff(bytes(id3(4), [0, 0, 0, 0], [0xff, 0xf1, 0x50, 0x80]))).toEqual({
      kind: 'adts',
      label: 'AAC (ADTS)',
    })
    expect(sniff(bytes(id3(4), [0, 0, 0, 0], [0xff, 0xfb, 0x90, 0x00])).kind).toBe('mp3')
    expect(sniff(bytes(id3(1000), [0, 0]))).toEqual({ kind: 'mp3', label: 'MP3' })
    expect(sniff(bytes(id3(1000)), bytes([0xff, 0xf9, 0x50, 0x80])).kind).toBe('adts')
  })
})

describe('chooseDecodePath', () => {
  const base: RouteInput = {
    kind: 'mp3',
    codec: 'mp3',
    durationSec: 200,
    canStream: true,
    webkit: false,
  }
  it('reads WAV and AIFF itself', () => {
    expect(chooseDecodePath({ ...base, kind: 'aiff', canStream: false })).toBe('pcm')
    expect(chooseDecodePath({ ...base, kind: 'wav' })).toBe('pcm')
  })
  it('streams long files: Opus from 3 minutes, AAC from 4, others from 5', () => {
    expect(chooseDecodePath({ ...base, durationSec: 299 })).toBe('native')
    expect(chooseDecodePath({ ...base, durationSec: 300 })).toBe('stream')
    expect(chooseDecodePath({ ...base, kind: 'ogg', codec: 'opus', durationSec: 179 })).toBe(
      'native',
    )
    expect(chooseDecodePath({ ...base, kind: 'ogg', codec: 'opus', durationSec: 180 })).toBe(
      'stream',
    )
    expect(chooseDecodePath({ ...base, kind: 'mp4', codec: 'aac', durationSec: 239 })).toBe(
      'native',
    )
    expect(chooseDecodePath({ ...base, kind: 'mp4', codec: 'aac', durationSec: 240 })).toBe(
      'stream',
    )
  })
  it('streams everything WebCodecs decodes on WebKit, and unknown lengths', () => {
    const webkit = { ...base, durationSec: 10, webkit: true }
    expect(chooseDecodePath({ ...webkit, kind: 'adts', codec: 'aac' })).toBe('stream')
    expect(chooseDecodePath(webkit)).toBe('stream')
    expect(chooseDecodePath({ ...webkit, kind: 'wav' })).toBe('pcm')
    expect(chooseDecodePath({ ...base, durationSec: null })).toBe('stream')
  })

  it('falls back to decodeAudioData where WebCodecs cannot decode', () => {
    const vorbis = { ...base, kind: 'ogg' as const, codec: 'vorbis', canStream: false }
    expect(chooseDecodePath({ ...vorbis, durationSec: 800 })).toBe('native')
    expect(chooseDecodePath({ ...vorbis, webkit: true })).toBe('native')
  })
})

describe('isTruncated', () => {
  it('flags a decode more than 1% and a quarter second short', () => {
    expect(isTruncated(98.7, 100)).toBe(true)
    expect(isTruncated(98.8, 100)).toBe(false)
    expect(isTruncated(4, 4.085)).toBe(false) // HE-AAC: the container counts priming and padding
    expect(isTruncated(3, 4.085)).toBe(true)
    expect(isTruncated(50, null)).toBe(false)
  })
})
