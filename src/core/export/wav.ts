/**
 * WAV encoder (SPEC FR-X2): 16- or 24-bit PCM, interleaved. The header is written first with
 * the final size, so the data can follow chunk by chunk (export renders in 10 s chunks).
 */

export type WavBits = 16 | 24

/** The 44-byte RIFF/WAVE header for `frames` frames. */
export function wavHeader(
  frames: number,
  rate: number,
  channels: number,
  bits: WavBits,
): Uint8Array {
  const bytesPerSample = bits / 8
  const dataBytes = frames * channels * bytesPerSample
  if (dataBytes + 36 > 0xffffffff) throw new RangeError('too long for a WAV file (4 GB)')
  const header = new Uint8Array(44)
  const view = new DataView(header.buffer)
  const ascii = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) header[at + i] = text.charCodeAt(i)
  }
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, channels, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * channels * bytesPerSample, true)
  view.setUint16(32, channels * bytesPerSample, true)
  view.setUint16(34, bits, true)
  ascii(36, 'data')
  view.setUint32(40, dataBytes, true)
  return header
}

/**
 * Interleaves planar float samples (±1 full scale) into PCM bytes. Values are rounded to the
 * nearest step and clipped; the mix is limited before it gets here (FR-X6).
 */
export function encodePcm(planes: readonly Float32Array[], bits: WavBits): Uint8Array {
  const channels = planes.length
  const frames = planes[0]?.length ?? 0
  const bytesPerSample = bits / 8
  const out = new Uint8Array(frames * channels * bytesPerSample)
  const view = new DataView(out.buffer)
  const max = bits === 16 ? 0x7fff : 0x7fffff
  for (let f = 0, at = 0; f < frames; f++) {
    for (let c = 0; c < channels; c++, at += bytesPerSample) {
      const value = Math.max(-max - 1, Math.min(max, Math.round(planes[c]![f]! * (max + 1))))
      if (bits === 16) view.setInt16(at, value, true)
      else {
        out[at] = value & 0xff
        out[at + 1] = (value >> 8) & 0xff
        out[at + 2] = (value >> 16) & 0xff
      }
    }
  }
  return out
}

/** The export as a WAV file, piece by piece: the header, then each chunk as it renders. */
export async function* encodeWav(
  chunks: AsyncIterable<readonly Float32Array[]>,
  frames: number,
  rate: number,
  bits: WavBits,
): AsyncGenerator<Uint8Array> {
  yield wavHeader(frames, rate, 2, bits)
  for await (const planes of chunks) yield encodePcm(planes, bits)
}
