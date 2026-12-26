import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanName, readShared } from './shared-file'

const song = (size: number) => ({ name: 'song.wav', path: '/cache/shared/1', size })
const answer = (body: BodyInit | null, status = 200) =>
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(body, { status })))

afterEach(() => vi.unstubAllGlobals())

describe('readShared', () => {
  it('reads all of it, under its name', async () => {
    answer(new Uint8Array(3000))
    const file = await readShared(song(3000))
    expect([file.name, file.size]).toEqual(['song.wav', 3000])
  })

  it('refuses a copy that is cut short or gone', async () => {
    const failed = '“song.wav” could not be read. Share it again.'
    answer(new Uint8Array(2000))
    await expect(readShared(song(3000))).rejects.toThrow(failed)
    answer(null, 404)
    await expect(readShared(song(3000))).rejects.toThrow(failed)
  })
})

describe('cleanName', () => {
  it('keeps an ordinary name', () => {
    for (const name of [
      'Nomad.mp3',
      'Größe – 100%.flac',
      '東京 ドラム.m4a',
      'no extension',
      'a.b.c.wav',
    ])
      expect(cleanName(name)).toBe(name)
  })

  it('takes away paths, and what is invisible or turns text around', () => {
    expect(cleanName('../../data/song.mp3')).toBe('song.mp3')
    expect(cleanName('C:\\Music\\song.mp3')).toBe('song.mp3')
    expect(cleanName('song\u202Egpj.mp3')).toBe('songgpj.mp3')
    expect(cleanName('a\u0000b\nc\u2028.wav')).toBe('abc.wav')
    expect(cleanName('  ..hidden.mp3 ')).toBe('hidden.mp3')
  })

  it('keeps the joiners that scripts and emoji need', () => {
    for (const name of ['می\u200Cخواهم.mp3', '👩\u200D🎤.wav']) expect(cleanName(name)).toBe(name)
  })

  it('shortens a long name but keeps its extension', () => {
    const name = cleanName(`${'🥁'.repeat(500)}.flac`)
    expect(name).toBe(`${'🥁'.repeat(120)}.flac`)
  })

  it('names what has no name', () => {
    for (const name of ['', '   ', '...', '/', '\u202E', '\u200D'])
      expect(cleanName(name)).toBe('Shared audio')
    expect(cleanName('music/ .mp3')).toBe('mp3')
  })
})
