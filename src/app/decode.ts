import { ANALYSIS_SAMPLE_RATE } from '../core/analysis/engine'

export interface DecodedAudio {
  /** Mono downmix at ANALYSIS_SAMPLE_RATE. */
  mono: Float32Array
  sourceChannels: number
  durationSec: number
}

/**
 * Decodes an audio file to the mono 44.1 kHz copy that analysis needs.
 *
 * decodeAudioData resamples to its context's rate, so decoding through a 44.1 kHz
 * OfflineAudioContext also does the resampling. Prototype: M1 moves resampling into a worker
 * and handles the memory peak of long stereo files (SPEC NFR-6).
 */
export async function decodeForAnalysis(file: Blob): Promise<DecodedAudio> {
  const context = new OfflineAudioContext(1, 1, ANALYSIS_SAMPLE_RATE)
  const buffer = await context.decodeAudioData(await file.arrayBuffer())

  const mono = new Float32Array(buffer.length)
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const data = buffer.getChannelData(channel)
    for (let i = 0; i < data.length; i++) mono[i]! += data[i]! / buffer.numberOfChannels
  }
  return { mono, sourceChannels: buffer.numberOfChannels, durationSec: buffer.duration }
}
