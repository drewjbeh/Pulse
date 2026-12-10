#!/usr/bin/env node
// Bad inputs for the import's error paths (FR-I2, FR-I3): bench/codecs/errors/ plus a manifest
// the desktop runner reads with `errors` as filter. Needs ffmpeg and the S4 fixtures.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = new URL('../..', import.meta.url).pathname
const codecs = join(root, 'bench/codecs')
const out = join(codecs, 'errors')
mkdirSync(out, { recursive: true })
const ffmpeg = (...args) =>
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args])
const cut = (from, to, share) => {
  const bytes = readFileSync(join(codecs, from))
  writeFileSync(join(out, to), bytes.subarray(0, Math.floor(bytes.length * share)))
}

cut('long-4min-mp3-cbr320-44.1k.mp3', 'truncated.mp3', 0.4)
cut('long-4min-m4a-aac-44.1k.m4a', 'truncated.m4a', 0.4)
ffmpeg(
  '-f',
  'lavfi',
  '-i',
  'sine=frequency=440:duration=960',
  '-ac',
  '1',
  '-b:a',
  '32k',
  join(out, 'too-long-16min.mp3'),
)
ffmpeg(
  '-f',
  'lavfi',
  '-i',
  'sine=frequency=440:duration=2',
  '-c:a',
  'pcm_mulaw',
  join(out, 'ulaw.wav'),
)
ffmpeg(
  '-f',
  'lavfi',
  '-i',
  'sine=frequency=440:duration=2',
  '-c:a',
  'pcm_mulaw',
  join(out, 'ulaw.aifc'),
)
writeFileSync(
  join(out, 'song.mid'),
  Buffer.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96]),
)
writeFileSync(
  join(out, 'cover.png'),
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 0]),
)
writeFileSync(join(out, 'notes.txt'), 'hello, these are lyrics, not audio\n')
writeFileSync(join(out, 'empty.mp3'), Buffer.alloc(0))
const junk = Buffer.alloc(20_000)
for (let i = 0; i < junk.length; i++) junk[i] = (i * 7919) % 251
writeFileSync(
  join(out, 'id3-junk.mp3'),
  Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 10]), Buffer.alloc(10), junk]),
)

const files = [
  'truncated.mp3',
  'truncated.m4a',
  'too-long-16min.mp3',
  'ulaw.wav',
  'ulaw.aifc',
  'song.mid',
  'cover.png',
  'notes.txt',
  'empty.mp3',
  'id3-junk.mp3',
]
writeFileSync(
  join(out, 'manifest.json'),
  JSON.stringify(
    files.map((file) => ({ id: `errors-${file}`, file: `errors/${file}` })),
    null,
    1,
  ),
)
console.log(files.length, 'error fixtures in', out)
