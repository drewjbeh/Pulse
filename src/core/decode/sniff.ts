import { id3v2Bytes } from '../audio/mp3-tag'
import { pcmContainer } from './pcm'

/**
 * Recognizes a file from its first bytes (SPEC FR-I2), so that an error can name the format:
 * the platforms report every decode failure as the same `EncodingError` (S4).
 */

export type AudioKind =
  | 'wav'
  | 'aiff'
  | 'mp3'
  | 'mp4'
  | 'adts'
  | 'flac'
  | 'ogg'
  | 'webm'
  | 'caf'
  | 'not-audio'
  | 'unknown'

export interface Sniffed {
  kind: AudioKind
  /** For people: "MP3", "Ogg Opus", "MIDI file", … */
  label: string
}

const ascii = (bytes: Uint8Array, at: number, length: number) =>
  String.fromCharCode(...bytes.subarray(at, at + length))

const contains = (bytes: Uint8Array, text: string, limit = 256) =>
  ascii(bytes, 0, Math.min(bytes.length, limit)).includes(text)

/** MPEG audio or ADTS frame sync at `at`. */
function frameSync(bytes: Uint8Array, at: number): Sniffed | null {
  if (bytes[at] !== 0xff || (bytes[at + 1]! & 0xe0) !== 0xe0) return null
  const layer = (bytes[at + 1]! >> 1) & 3
  if (layer === 0)
    return (bytes[at + 1]! & 0xf6) === 0xf0 ? { kind: 'adts', label: 'AAC (ADTS)' } : null
  const names = { 1: 'MP3', 2: 'MPEG Layer II', 3: 'MPEG Layer I' } as const
  return { kind: 'mp3', label: names[layer as 1 | 2 | 3] }
}

/**
 * Identifies `head`, the file's first bytes (64 KB is plenty, except after a large ID3 tag:
 * then pass the bytes from `id3v2Bytes(head)` on as well, or the result says "MP3" by assumption).
 */
export function sniff(head: Uint8Array, afterId3?: Uint8Array): Sniffed {
  if (head.length < 4) return { kind: 'unknown', label: 'an empty or very short file' }
  const pcm = pcmContainer(head)
  if (pcm === 'wav') return { kind: 'wav', label: 'WAV' }
  if (pcm === 'aiff')
    return { kind: 'aiff', label: ascii(head, 8, 4) === 'AIFC' ? 'AIFF-C' : 'AIFF' }
  const magic = ascii(head, 0, 4)
  if (magic === 'fLaC') return { kind: 'flac', label: 'FLAC' }
  if (magic === 'OggS') {
    if (contains(head, 'OpusHead')) return { kind: 'ogg', label: 'Ogg Opus' }
    if (contains(head, '\x01vorbis')) return { kind: 'ogg', label: 'Ogg Vorbis' }
    if (contains(head, '\x7fFLAC')) return { kind: 'ogg', label: 'Ogg FLAC' }
    return { kind: 'ogg', label: 'Ogg' }
  }
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3)
    return { kind: 'webm', label: contains(head, 'webm', 64) ? 'WebM' : 'Matroska' }
  if (head.length >= 12 && ascii(head, 4, 4) === 'ftyp') {
    const brand = ascii(head, 8, 4)
    return { kind: 'mp4', label: brand === 'M4A ' || brand === 'M4B ' ? 'M4A' : 'MP4' }
  }
  if (magic === 'caff') return { kind: 'caf', label: 'Core Audio (CAF)' }
  const id3 = id3v2Bytes(head)
  if (id3 > 0) {
    const after = afterId3 ?? (id3 + 4 <= head.length ? head.subarray(id3) : null)
    return (after && frameSync(after, 0)) ?? { kind: 'mp3', label: 'MP3' }
  }
  const sync = frameSync(head, 0)
  if (sync) return sync

  // Things people pick by mistake: say what they are.
  if (magic === 'MThd') return { kind: 'not-audio', label: 'a MIDI file' }
  if (magic === '%PDF') return { kind: 'not-audio', label: 'a PDF document' }
  if (head[0] === 0x89 && magic.slice(1) === 'PNG')
    return { kind: 'not-audio', label: 'a PNG image' }
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)
    return { kind: 'not-audio', label: 'a JPEG image' }
  if (magic === 'PK\x03\x04') return { kind: 'not-audio', label: 'a ZIP archive' }
  return { kind: 'unknown', label: 'a file Pulse does not recognize' }
}
