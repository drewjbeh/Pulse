#!/usr/bin/env node
// Spike S4: generates the codec test files into bench/codecs/ (git-ignored) and a manifest.json.
//
// - Short fixtures (4 s): silence with marker chirps at known times (src/core/audio/marker.ts),
//   in every container/codec of SPEC FR-I2, mono and stereo, 22.05–96 kHz. Each is decoded on each
//   platform and checked for duration, channels and the chirps' positions.
// - Long fixtures (4 and 15 min): a drum loop with a chirp every 30 s, for decode time and memory.
// - Songs: every audio file in bench/personal/ gets a reference decode by ffmpeg (mono, 44.1 kHz):
//   three 0.5 s excerpts the platforms' decodes are aligned against, with and without ffmpeg's
//   gapless trimming. The songs themselves are not copied.
//
// Needs ffmpeg/ffprobe (with libmp3lame and libopus) and, for Apple's encoders, macOS afconvert.
// Usage: node scripts/codec-fixtures.mjs [--no-long] [--no-songs]
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { markerLayout, markerChirp, renderMarkerTrack } from '../src/core/audio/marker.ts'
import { renderDrumTrack } from '../src/core/audio/synth.ts'

const root = new URL('..', import.meta.url).pathname
const out = join(root, 'bench/codecs')
const work = join(out, '.work')
const personal = join(root, 'bench/personal')
const args = new Set(process.argv.slice(2))

rmSync(out, { recursive: true, force: true })
mkdirSync(work, { recursive: true })
mkdirSync(join(out, 'songs'), { recursive: true })

const SHORT_SEC = 4
const LOOP_SEC = 30
const fixtures = []

// ---------------------------------------------------------------------------------------------
// WAV writer: exact control over the header, which ffmpeg doesn't give (it writes
// WAVE_FORMAT_EXTENSIBLE for every format above 16 bits or 48 kHz).

const GUID_TAIL = [0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71]

function chunk(id, body) {
  const header = Buffer.alloc(8)
  header.write(id, 0, 'ascii')
  header.writeUInt32LE(body.length, 4)
  return Buffer.concat([header, body, body.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)])
}

/** @param {{ float?: boolean, bits: number, extensible?: boolean, extra?: string[] }} format */
function wav(channels, sampleRate, format) {
  const { float = false, bits, extensible = false, extra = [] } = format
  const frames = channels[0].length
  const bytes = bits / 8
  const blockAlign = bytes * channels.length
  const data = Buffer.alloc(frames * blockAlign)
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels.length; c++) {
      const value = Math.max(-1, Math.min(1, channels[c][i]))
      const offset = i * blockAlign + c * bytes
      if (float) data.writeFloatLE(value, offset)
      else if (bits === 16) data.writeInt16LE(Math.round(value * 32767), offset)
      else if (bits === 24) data.writeIntLE(Math.round(value * 8388607), offset, 3)
      else throw new Error(`unsupported bits ${bits}`)
    }
  }
  const tag = extensible ? 0xfffe : float ? 3 : 1
  const fmt = Buffer.alloc(extensible ? 40 : float ? 18 : 16)
  fmt.writeUInt16LE(tag, 0)
  fmt.writeUInt16LE(channels.length, 2)
  fmt.writeUInt32LE(sampleRate, 4)
  fmt.writeUInt32LE(sampleRate * blockAlign, 8)
  fmt.writeUInt16LE(blockAlign, 12)
  fmt.writeUInt16LE(bits, 14)
  if (extensible) {
    fmt.writeUInt16LE(22, 16)
    fmt.writeUInt16LE(bits, 18)
    fmt.writeUInt32LE(channels.length === 1 ? 0x4 : 0x3, 20)
    fmt.writeUInt32LE(float ? 3 : 1, 24)
    Buffer.from(GUID_TAIL).copy(fmt, 28)
  } else if (float) fmt.writeUInt16LE(0, 16)

  const chunks = []
  // DAW exports put chunks such as JUNK (Pro Tools, Logic) and bext (broadcast WAV) before fmt.
  if (extra.includes('JUNK')) chunks.push(chunk('JUNK', Buffer.alloc(28)))
  if (extra.includes('bext')) chunks.push(chunk('bext', Buffer.alloc(602)))
  chunks.push(chunk('fmt ', fmt))
  // Every non-PCM format needs a fact chunk, extensible IEEE float included.
  if (float) {
    const fact = Buffer.alloc(4)
    fact.writeUInt32LE(frames, 0)
    chunks.push(chunk('fact', fact))
  }
  if (extra.includes('LIST')) {
    const info = Buffer.concat([Buffer.from('INFO'), chunk('INAM', Buffer.from('Pulse fixture\0'))])
    chunks.push(chunk('LIST', info))
  }
  chunks.push(chunk('data', data))
  const body = Buffer.concat([Buffer.from('WAVE'), ...chunks])
  return chunk('RIFF', body)
}

// ---------------------------------------------------------------------------------------------

function ffmpeg(...ffArgs) {
  const result = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...ffArgs])
  if (result.status !== 0) throw new Error(`ffmpeg ${ffArgs.join(' ')}\n${result.stderr}`)
}

function probe(file) {
  const json = execFileSync('ffprobe', [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    file,
  ])
  return JSON.parse(String(json))
}

const masters = new Map()
/** Float WAV master with the marker layout, for ffmpeg to encode. */
function master(sampleRate, channelCount) {
  const key = `${sampleRate}-${channelCount}`
  if (!masters.has(key)) {
    const { channels } = renderMarkerTrack({
      sampleRate,
      channels: channelCount,
      durationSec: SHORT_SEC,
    })
    const path = join(work, `master-${key}.wav`)
    writeFileSync(path, wav(channels, sampleRate, { float: true, bits: 32, extensible: true }))
    masters.set(key, { path, channels })
  }
  return masters.get(key)
}

let cover
function coverArt() {
  if (!cover) {
    cover = join(work, 'cover.jpg')
    ffmpeg(
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1400x1400:rate=1',
      '-frames:v',
      '1',
      '-q:v',
      '3',
      cover,
    )
  }
  return cover
}

/**
 * Encoders by fixture kind: returns the extension and writes the file. `src` is the float master;
 * kinds marked `wav` are written directly.
 */
const ENCODERS = {
  'wav-s16': { ext: 'wav', wav: { bits: 16 } },
  'wav-s24': { ext: 'wav', wav: { bits: 24 } },
  'wav-f32': { ext: 'wav', wav: { float: true, bits: 32 } },
  'wav-s16-ext': { ext: 'wav', wav: { bits: 16, extensible: true } },
  'wav-s24-ext': { ext: 'wav', wav: { bits: 24, extensible: true } },
  'wav-f32-ext': { ext: 'wav', wav: { float: true, bits: 32, extensible: true } },
  'wav-s24-daw': { ext: 'wav', wav: { bits: 24, extra: ['JUNK', 'bext', 'LIST'] } },
  'aiff-s16': { ext: 'aiff', ff: ['-c:a', 'pcm_s16be', '-f', 'aiff'] },
  'aiff-s24': { ext: 'aiff', ff: ['-c:a', 'pcm_s24be', '-f', 'aiff'] },
  'aifc-f32': { ext: 'aifc', ff: ['-c:a', 'pcm_f32be', '-f', 'aiff'] },
  'aifc-sowt': { ext: 'aifc', ff: ['-c:a', 'pcm_s16le', '-f', 'aiff'] },
  'mp3-cbr320': { ext: 'mp3', ff: ['-c:a', 'libmp3lame', '-b:a', '320k'] },
  'mp3-cbr128': { ext: 'mp3', ff: ['-c:a', 'libmp3lame', '-b:a', '128k'] },
  'mp3-vbr-v2': { ext: 'mp3', ff: ['-c:a', 'libmp3lame', '-q:a', '2'] },
  'mp3-noinfo': { ext: 'mp3', ff: ['-c:a', 'libmp3lame', '-b:a', '320k', '-write_xing', '0'] },
  'mp3-id3-cover': {
    ext: 'mp3',
    ff: (src) => [
      '-i',
      src,
      '-i',
      coverArt(),
      '-map',
      '0:a',
      '-map',
      '1:v',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '320k',
      '-c:v',
      'copy',
      '-disposition:v:0',
      'attached_pic',
      '-id3v2_version',
      '3',
      '-write_id3v1',
      '1',
      '-metadata',
      'title=Pulse fixture',
      '-metadata',
      'artist=Pulse',
    ],
  },
  'm4a-aac': { ext: 'm4a', ff: ['-c:a', 'aac', '-b:a', '256k'] },
  'm4a-aac-at': { ext: 'm4a', ff: ['-c:a', 'aac_at', '-b:a', '256k'] },
  'm4a-aac-itunes': { ext: 'm4a', afconvert: ['-f', 'm4af', '-d', 'aac', '-b', '256000'] },
  'm4a-heaac-itunes': { ext: 'm4a', afconvert: ['-f', 'm4af', '-d', 'aach', '-b', '64000'] },
  'aac-adts': { ext: 'aac', ff: ['-c:a', 'aac', '-b:a', '256k', '-f', 'adts'] },
  'm4a-alac': { ext: 'm4a', ff: ['-c:a', 'alac', '-sample_fmt', 's16p'] },
  'm4a-alac-24': {
    ext: 'm4a',
    ff: ['-c:a', 'alac', '-sample_fmt', 's32p', '-bits_per_raw_sample', '24'],
  },
  // ffmpeg's own (experimental) Vorbis encoder: this build has no libvorbis.
  'ogg-vorbis': { ext: 'ogg', ff: ['-c:a', 'vorbis', '-strict', '-2', '-q:a', '6'] },
  'ogg-opus': { ext: 'opus', ff: ['-c:a', 'libopus', '-b:a', '160k'] },
  'webm-opus': { ext: 'webm', ff: ['-c:a', 'libopus', '-b:a', '160k', '-f', 'webm'] },
  'flac-16': { ext: 'flac', ff: ['-c:a', 'flac', '-sample_fmt', 's16'] },
  'flac-24': {
    ext: 'flac',
    ff: ['-c:a', 'flac', '-sample_fmt', 's32', '-bits_per_raw_sample', '24'],
  },
}

function encode(kind, sampleRate, channelCount, group) {
  const encoder = ENCODERS[kind]
  const id = `${kind}-${sampleRate / 1000}k-${channelCount === 1 ? 'mono' : 'stereo'}`
  const file = `${id}.${encoder.ext}`
  const path = join(out, file)
  const { path: src, channels } = master(sampleRate, channelCount)
  try {
    if (encoder.wav) writeFileSync(path, wav(channels, sampleRate, encoder.wav))
    else if (encoder.afconvert) execFileSync('afconvert', [...encoder.afconvert, src, path])
    else if (typeof encoder.ff === 'function') ffmpeg(...encoder.ff(src), path)
    else ffmpeg('-i', src, ...encoder.ff, path)
  } catch (error) {
    rmSync(path, { force: true })
    console.log(`skipped ${id}: ${String(error.message).split('\n').slice(0, 2).join(' ')}`)
    return
  }
  const info = probe(path)
  const stream = info.streams.find((s) => s.codec_type === 'audio')
  fixtures.push({
    id,
    file,
    group,
    kind,
    codec: stream?.codec_name,
    container: info.format.format_name,
    sampleRate,
    channels: channelCount,
    durationSec: SHORT_SEC,
    markers: markerLayout(SHORT_SEC),
    bytes: readFileSync(path).length,
    ffprobe: {
      durationSec: Number(info.format.duration),
      startTimeSec: Number(stream?.start_time ?? 0),
      sampleRate: Number(stream?.sample_rate),
    },
  })
}

console.log('short fixtures...')
for (const kind of Object.keys(ENCODERS)) encode(kind, 44_100, 2, 'formats')
for (const kind of ['wav-s16', 'mp3-cbr320', 'm4a-aac', 'ogg-vorbis', 'ogg-opus', 'flac-16']) {
  encode(kind, 44_100, 1, 'mono')
}
for (const kind of [
  'wav-s24',
  'aiff-s24',
  'mp3-cbr320',
  'm4a-aac',
  'm4a-alac',
  'ogg-vorbis',
  'ogg-opus',
  'flac-24',
]) {
  encode(kind, 48_000, 2, '48k')
}
for (const kind of [
  'wav-s24',
  'wav-f32-ext',
  'aiff-s24',
  'm4a-aac',
  'm4a-alac-24',
  'ogg-vorbis',
  'ogg-opus',
  'flac-24',
]) {
  encode(kind, 96_000, 2, '96k')
}
// MPEG-2 Layer III (22.05 kHz), as in old low-bitrate MP3s.
encode('mp3-cbr128', 22_050, 1, 'low-rate')

// ---------------------------------------------------------------------------------------------
if (!args.has('--no-long')) {
  console.log('long fixtures...')
  const loops = new Map()
  /** A 30 s stereo drum loop with a chirp at 0.5 s, as an s16 WAV for ffmpeg to loop. */
  function loop(sampleRate) {
    if (!loops.has(sampleRate)) {
      const drums = renderDrumTrack({ bpm: 120, durationSec: LOOP_SEC, sampleRate }).samples
      const right = drums.map((value, i) => 0.9 * value + 0.1 * (drums[i - 7] ?? 0))
      const chirp = markerChirp(sampleRate)
      const at = Math.round(0.5 * sampleRate)
      for (const channel of [drums, right]) {
        for (let i = 0; i < chirp.length; i++) channel[at + i] = 0.5 * channel[at + i] + chirp[i]
      }
      const path = join(work, `loop-${sampleRate}.wav`)
      writeFileSync(path, wav([drums, right], sampleRate, { bits: 16 }))
      loops.set(sampleRate, path)
    }
    return loops.get(sampleRate)
  }
  const LONG = [
    ['mp3-cbr320', 44_100, [240, 900]],
    ['m4a-aac', 44_100, [240, 900]],
    ['flac-16', 44_100, [240, 900]],
    ['wav-s16', 44_100, [240, 900]],
    ['ogg-opus', 44_100, [240, 900]],
    ['ogg-vorbis', 44_100, [240]],
    ['mp3-cbr320', 48_000, [900]],
    ['flac-24', 96_000, [900]],
  ]
  for (const [kind, sampleRate, lengths] of LONG) {
    const encoder = ENCODERS[kind]
    for (const seconds of lengths) {
      const id = `long-${seconds / 60}min-${kind}-${sampleRate / 1000}k`
      const file = `${id}.${encoder.ext}`
      const path = join(out, file)
      const ff = encoder.ff ?? ['-c:a', 'pcm_s16le']
      ffmpeg('-stream_loop', '-1', '-i', loop(sampleRate), '-t', String(seconds), ...ff, path)
      const last = Math.floor((seconds - 1) / LOOP_SEC) * LOOP_SEC + 0.5
      fixtures.push({
        id,
        file,
        group: 'long',
        kind,
        sampleRate,
        channels: 2,
        durationSec: seconds,
        markers: [
          { timeSec: 0.5, channel: 'both' },
          { timeSec: last, channel: 'both' },
        ],
        bytes: readFileSync(path).length,
      })
    }
  }
}

// ---------------------------------------------------------------------------------------------
const songs = []
const EXCERPT_SEC = 0.5
if (!args.has('--no-songs') && existsSync(personal)) {
  console.log('song references...')
  const audio = readdirSync(personal).filter((name) =>
    ['.mp3', '.m4a', '.aac', '.ogg', '.opus', '.flac', '.wav', '.aif', '.aiff', '.webm'].includes(
      extname(name).toLowerCase(),
    ),
  )
  audio.sort().forEach((name, index) => {
    const path = join(personal, name)
    const id = `song-${index + 1}`
    const decode = (...extra) =>
      new Float32Array(
        new Uint8Array(
          execFileSync(
            'ffmpeg',
            ['-v', 'error', ...extra, '-i', path, '-ac', '1', '-ar', '44100', '-f', 'f32le', '-'],
            {
              maxBuffer: 1 << 30,
            },
          ),
        ).buffer,
      )
    const trimmed = decode()
    // Untrimmed: ffmpeg's decoders keep the encoder delay and padding.
    const untrimmed = decode('-flags2', '+skip_manual')
    const info = probe(path)
    const stream = info.streams.find((s) => s.codec_type === 'audio')
    // The gapless header sits in the first MPEG frame, right after the ID3v2 tag (cover art can
    // make that tag large). Its size is synchsafe: 7 bits per byte.
    const bytes = readFileSync(path)
    const id3End =
      bytes.toString('latin1', 0, 3) === 'ID3'
        ? 10 + ((bytes[6] << 21) | (bytes[7] << 14) | (bytes[8] << 7) | bytes[9])
        : 0
    const head = bytes.subarray(id3End, id3End + 4096).toString('latin1')
    const header = ['Xing', 'Info', 'LAME', 'Lavc', 'VBRI'].filter((tag) => head.includes(tag))

    // Three loud 0.5 s excerpts around 20%, 50% and 80% of the song.
    const n = Math.round(EXCERPT_SEC * 44_100)
    const excerpts = [0.2, 0.5, 0.8].map((share) => {
      const target = Math.round(share * trimmed.length)
      let bestStart = target
      let bestEnergy = -1
      for (let start = target - 5 * 44_100; start <= target + 5 * 44_100; start += 2205) {
        if (start < 0 || start + n > trimmed.length) continue
        let energy = 0
        for (let i = start; i < start + n; i++) energy += trimmed[i] * trimmed[i]
        if (energy > bestEnergy) [bestEnergy, bestStart] = [energy, start]
      }
      return bestStart
    })
    const reference = new Float32Array(n * excerpts.length)
    excerpts.forEach((start, i) => reference.set(trimmed.subarray(start, start + n), i * n))
    writeFileSync(join(out, 'songs', `${id}.ref.f32`), Buffer.from(reference.buffer))

    // Where the untrimmed decode starts relative to the trimmed one: ffmpeg's own trim.
    const probeStart = excerpts[0]
    let trimSamples = 0
    let bestDot = -Infinity
    for (let lag = 0; lag <= 4096; lag++) {
      let dot = 0
      for (let i = 0; i < 4410; i++)
        dot += trimmed[probeStart + i] * (untrimmed[probeStart + lag + i] ?? 0)
      if (dot > bestDot) [bestDot, trimSamples] = [dot, lag]
    }

    songs.push({
      id,
      // Relative to bench/personal/; stays on this machine (and the test device).
      file: name,
      bytes: bytes.length,
      id3Bytes: id3End,
      codec: stream?.codec_name,
      sampleRate: Number(stream?.sample_rate),
      channels: stream?.channels,
      durationSec: Number(info.format.duration),
      startTimeSec: Number(stream?.start_time ?? 0),
      header,
      hasCover: info.streams.some((s) => s.codec_type === 'video'),
      reference: {
        file: `songs/${id}.ref.f32`,
        sampleRate: 44_100,
        excerptSamples: n,
        excerptStarts: excerpts,
        trimmedLength: trimmed.length,
        untrimmedLength: untrimmed.length,
        ffmpegTrimSamples: trimSamples,
      },
    })
    console.log(
      `  ${id}: ${(trimmed.length / 44_100).toFixed(2)} s, ffmpeg trims ${trimSamples} samples, header ${header.join('/') || 'none'}`,
    )
  })
}

rmSync(work, { recursive: true, force: true })
writeFileSync(
  join(out, 'manifest.json'),
  JSON.stringify({ chirpSec: 0.01, fixtures, songs }, null, 1),
)
console.log(`${fixtures.length} fixtures, ${songs.length} songs -> bench/codecs/`)
