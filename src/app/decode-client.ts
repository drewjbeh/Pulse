import type { DecodedSong } from '../core/decode/sink'
import type { DecodeInfo, DecodeRequest, DecodeResponse } from '../workers/protocol'

export interface StreamDecodeResult {
  song: DecodedSong
  info: DecodeInfo
}

/** A decode fails if the worker reports nothing for this long (SPEC §6.3: decode time limit). */
const STALL_MS = 30_000

/**
 * Streaming decode in a worker (SPEC §6.3, D9). One worker per decode: it is terminated
 * afterwards, so the decoder's memory goes with it. The worker reports progress every few
 * seconds of audio; silence for STALL_MS fails the decode instead of waiting forever.
 */
export function streamDecode(
  file: Blob,
  onProgress?: (decodedSec: number, durationSec: number) => void,
  stallMs = STALL_MS,
): Promise<StreamDecodeResult> {
  const worker = new Worker(new URL('../workers/decode.worker.ts', import.meta.url), {
    type: 'module',
    name: 'pulse-decode',
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  return new Promise<StreamDecodeResult>((resolve, reject) => {
    const arm = () => {
      clearTimeout(timer)
      timer = setTimeout(
        () => reject(new Error(`decoding stalled: nothing for ${stallMs / 1000} s`)),
        stallMs,
      )
    }
    arm()
    worker.onmessage = (event: MessageEvent<DecodeResponse>) => {
      arm()
      const message = event.data
      if (message.type === 'progress') onProgress?.(message.decodedSec, message.durationSec)
      else if (message.type === 'decoded') resolve({ song: message.song, info: message.info })
      else reject(new Error(message.message))
    }
    worker.onerror = (event) => reject(new Error(event.message || 'decode worker crashed'))
    worker.postMessage({ type: 'decode', id: 1, file } satisfies DecodeRequest)
  }).finally(() => {
    clearTimeout(timer)
    worker.terminate()
  })
}
