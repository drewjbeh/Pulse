import { addGaplessTag, readGaplessTag, webkitShiftTail } from '../audio/mp3-tag'
import type { Stereo } from './limiter'

/**
 * MP3 encoding (SPEC FR-X2, spike S5): LAME, plus Pulse's own gapless tag, so the file decodes
 * sample-exact against the WAV.
 */

/** The part of wasm-media-encoders' encoder that is used here. */
export interface Mp3Encoder {
  configure(options: { channels: 2; sampleRate: number; bitrate: 128 | 192 | 256 | 320 }): void
  /** Returns a view that the next call overwrites. */
  encode(planes: readonly Float32Array[]): Uint8Array
  finalize(): Uint8Array
}

/** LAME's delay, and the least it pads the end with; samples per frame at 32–48 kHz. */
const DELAY = 576
const DECODER_DELAY = 529
const FRAME = 1152
/** Fed at once: 32 frames, as measured in S5. */
const BLOCK = 32 * FRAME

/** The silence to append for WebKit (`webkitShiftTail`), predicted from the length. */
export function predictTail(samples: number, rate: number): number {
  const frames = Math.ceil((samples + DELAY + DECODER_DELAY) / FRAME)
  return webkitShiftTail({ frames, padding: frames * FRAME - DELAY - samples }, rate)
}

/** `render` gives the sound from its start each time it is called: once, very rarely twice. */
export async function encodeMp3(
  render: () => AsyncIterable<Stereo>,
  rate: number,
  kbps: 128 | 192 | 256 | 320,
  samples: number,
  encoder: Mp3Encoder,
): Promise<Uint8Array> {
  const encode = async (tail: number) => {
    encoder.configure({ channels: 2, sampleRate: rate, bitrate: kbps })
    const parts: Uint8Array[] = []
    const feed = (left: Float32Array, right: Float32Array) => {
      for (let at = 0; at < left.length; at += BLOCK)
        parts.push(
          encoder.encode([left.subarray(at, at + BLOCK), right.subarray(at, at + BLOCK)]).slice(),
        )
    }
    let sourceSamples = tail
    for await (const [left, right] of render()) {
      feed(left, right)
      sourceSamples += left.length
    }
    const silence = new Float32Array(tail)
    feed(silence, silence)
    parts.push(encoder.finalize().slice())
    const raw = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
    let at = 0
    for (const part of parts.splice(0)) {
      raw.set(part, at)
      at += part.length
    }
    return addGaplessTag(raw, { sourceSamples })
  }
  const mp3 = await encode(predictTail(samples, rate))
  // LAME now and then writes a frame more than predicted.
  const missed = webkitShiftTail(readGaplessTag(mp3)!, rate)
  return missed ? encode(missed) : mp3
}
