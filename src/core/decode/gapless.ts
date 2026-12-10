import { findLag } from '../audio/correlate'
import { markerChirp } from '../audio/marker'
import { readGaplessTag, scanFrames } from '../audio/mp3-tag'
import {
  CALIBRATION_CHIRP_AT,
  CALIBRATION_ENCODER_DELAY,
  CALIBRATION_RATE,
} from './mp3-calibration'

/**
 * Where a song really ends, from the container's own gapless information (M1, D9). Mediabunny
 * trims the encoder's priming from the start but keeps its padding at the end, so the streaming
 * decode would come out up to 1 680 samples (38 ms) longer than `decodeAudioData`'s. These
 * readers find the true length in the bytes `decodeAudioData` itself uses:
 * - MP3: the LAME/Xing tag (frames × samples per frame − delay − padding);
 * - MP4/M4A from iTunes or Apple's encoder: the `iTunSMPB` comment (the original length);
 *   ffmpeg-made files use an edit list, which Mediabunny already applies;
 * - Ogg Vorbis and Opus: the granule position of the last page (minus Opus pre-skip).
 * Each returns the number of frames at the decoder's output rate, or null if the file doesn't say.
 */

/** MP3 frames-based length, from the gapless tag at the start of the file (`head`). */
export function mp3Length(head: Uint8Array): number | null {
  const tag = readGaplessTag(head)
  const first = scanFrames(head)[0]
  if (!tag || !first || tag.frames === 0) return null
  const length = tag.frames * first.header.samplesPerFrame - tag.delay - tag.padding
  return length > 0 ? length : null
}

const ascii = (bytes: Uint8Array, at: number, length: number) =>
  String.fromCharCode(...bytes.subarray(at, at + length))

function indexOf(bytes: Uint8Array, text: string, from = 0): number {
  const first = text.charCodeAt(0)
  outer: for (let i = bytes.indexOf(first, from); i !== -1; i = bytes.indexOf(first, i + 1)) {
    if (i + text.length > bytes.length) return -1
    for (let j = 1; j < text.length; j++) if (bytes[i + j] !== text.charCodeAt(j)) continue outer
    return i
  }
  return -1
}

export interface ITunesGapless {
  priming: number
  padding: number
  length: number
}

/**
 * The `iTunSMPB` comment: " 00000000 <priming> <padding> <length> …" in hex, stored in a `data`
 * atom after the name. Search the bytes that hold `moov` (start or end of the file).
 */
export function iTunesGapless(bytes: Uint8Array): ITunesGapless | null {
  const name = indexOf(bytes, 'iTunSMPB')
  if (name === -1) return null
  const data = indexOf(bytes, 'data', name)
  if (data === -1 || data - name > 64) return null
  // 'data' atom: size(4) 'data'(4) type(4) locale(4) value — `data` points at the type field - 4.
  const view = new DataView(bytes.buffer, bytes.byteOffset)
  const size = view.getUint32(data - 4)
  const text = ascii(bytes, data + 12, Math.max(0, Math.min(size - 16, bytes.length - data - 12)))
  const fields = text.trim().split(/\s+/)
  if (fields.length < 4) return null
  const [priming, padding, length] = fields.slice(1, 4).map((field) => parseInt(field, 16))
  if (![priming, padding, length].every((n) => Number.isFinite(n) && n! >= 0) || length === 0)
    return null
  return { priming: priming!, padding: padding!, length: length! }
}

/** Granule position of the last complete Ogg page in `tail` (the file's last bytes). */
function lastGranule(tail: Uint8Array): number | null {
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength)
  for (let at = tail.length - 27; at >= 0; at--) {
    if (tail[at] !== 0x4f || ascii(tail, at, 4) !== 'OggS' || tail[at + 4] !== 0) continue
    const segments = tail[at + 26]!
    if (at + 27 + segments > tail.length) continue
    let body = 0
    for (let i = 0; i < segments; i++) body += tail[at + 27 + i]!
    if (at + 27 + segments + body > tail.length) continue // cut off: not the last full page
    const granule = Number(view.getBigInt64(at + 6, true))
    if (granule >= 0) return granule
  }
  return null
}

/** Ogg Opus or Vorbis length; `head` holds the identification header, `tail` the last page. */
export function oggLength(head: Uint8Array, tail: Uint8Array): number | null {
  const granule = lastGranule(tail)
  if (granule === null) return null
  const opus = indexOf(head, 'OpusHead')
  if (opus !== -1) {
    const preSkip = head[opus + 10]! | (head[opus + 11]! << 8)
    return granule - preSkip > 0 ? granule - preSkip : null
  }
  if (indexOf(head, '\x01vorbis') !== -1) return granule > 0 ? granule : null
  return null
}

/**
 * The MP3 decoder delay shown by a decode of the calibration file (`mp3-calibration.ts`), from
 * where its chirp landed: FFmpeg (Chromium, the Android WebView) 529, Apple (WebKit) 0. Mediabunny
 * trims a tagged MP3 as if it were 529, so on a decoder without delay the song starts 529
 * samples (12 ms) early unless corrected. Null if the chirp isn't clearly there.
 */
export function mp3DecoderDelay(decoded: Float32Array): number | null {
  const chirp = markerChirp(CALIBRATION_RATE)
  const nominal = CALIBRATION_CHIRP_AT + CALIBRATION_ENCODER_DELAY
  // Search from no delay to two frames of it.
  const found = findLag(decoded, chirp, nominal + 1152, 1152)
  if (!found || found.correlation < 0.8) return null
  const delay = Math.round(1152 + found.lag)
  return delay >= 0 && delay <= 2304 ? delay : null
}
