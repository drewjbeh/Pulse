import type { AudioKind } from './sniff'

/**
 * Which decoder a file goes through (SPEC §6.3, D9), and the length limits (FR-I3).
 *
 * - `pcm`: WAV and AIFF, read by Pulse (`pcm.ts`), streamed into the copies;
 * - `stream`: Mediabunny + WebCodecs, chunk by chunk (long files: memory);
 * - `native`: `decodeAudioData` (short files in Chromium: 2–4× faster on the Pixel; and formats
 *   without a WebCodecs decoder on the platform, such as Vorbis in WebKit, or ALAC in Safari).
 */
export type DecodePath = 'pcm' | 'stream' | 'native'

/** FR-I3: songs up to 15 minutes. A second of slack for rounding in headers. */
export const MAX_DURATION_SEC = 15 * 60 + 1

/**
 * From these lengths on, compressed files stream (measured on the Pixel in M1, NFR-6 counts the
 * page's ~180–210 MB baseline): `decodeAudioData` plus Pulse's copies peaked at +300 MB for a
 * 4-minute MP3 or FLAC (about 75 MB a minute), +406 MB for 4 minutes of Opus and, in S4, 77 MB a
 * minute for AAC, against about 400 MB of room.
 */
export const STREAM_FROM_SEC = { aac: 4 * 60, opus: 3 * 60, other: 5 * 60 } as const

export interface RouteInput {
  kind: AudioKind
  /** Mediabunny's codec name ('aac', 'mp3', 'opus', …), null if unknown. */
  codec: string | null
  /** Length before decoding, from the container; null if it doesn't say. */
  durationSec: number | null
  /** Whether this platform's WebCodecs can decode the track. */
  canStream: boolean
  /**
   * WebKit's `decodeAudioData` is quadratic for AAC (S4), puts some MP3s a frame early (S5) and
   * ignores mono MP3 tags; its streaming path is exact (M1). There everything WebCodecs decodes
   * streams, whatever its length.
   */
  webkit: boolean
}

export function chooseDecodePath({
  kind,
  codec,
  durationSec,
  canStream,
  webkit,
}: RouteInput): DecodePath {
  if (kind === 'wav' || kind === 'aiff') return 'pcm'
  if (!canStream) return 'native'
  if (webkit) return 'stream'
  if (durationSec === null) return 'stream' // unknown length: the memory-safe path
  const limit =
    codec === 'aac' || kind === 'adts'
      ? STREAM_FROM_SEC.aac
      : codec === 'opus'
        ? STREAM_FROM_SEC.opus
        : STREAM_FROM_SEC.other
  return durationSec >= limit ? 'stream' : 'native'
}

/**
 * A decode that came back more than 1% (plus a quarter second) shorter than the container said
 * is reported as truncated (SPEC §6.3: Chromium resolves with whatever it decoded before an
 * error). The slack covers containers whose duration includes priming and padding (HE-AAC: 2%
 * on a 4-second file).
 */
export const TRUNCATED_BELOW = 0.99
export const TRUNCATION_SLACK_SEC = 0.25

export function isTruncated(decodedSec: number, expectedSec: number | null): boolean {
  return (
    expectedSec !== null &&
    expectedSec > 0 &&
    decodedSec < expectedSec * TRUNCATED_BELOW - TRUNCATION_SLACK_SEC
  )
}
