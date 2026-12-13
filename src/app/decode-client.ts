import type { DecodedSong } from '../core/decode/sink'
import type {
  DecodeInfo,
  DecodeResponse,
  DecodeWorkerRequest,
  InspectInfo,
} from '../workers/protocol'

export interface WorkerDecodeResult {
  song: DecodedSong
  info: DecodeInfo
}

/** The worker failed on the file itself ('format': named in the message) or while decoding. */
export class DecodeWorkerError extends Error {
  override name = 'DecodeWorkerError'
  constructor(
    message: string,
    readonly kind: 'format' | 'decode' | 'stalled' | 'crashed',
  ) {
    super(message)
  }
}

/** A request without its id (distributes over the union). */
type Unsent<T> = T extends unknown ? Omit<T, 'id'> : never

/** A request fails if the worker reports nothing for this long (SPEC §6.3: decode time limit). */
const STALL_MS = 30_000

type Waiter = {
  resolve: (message: DecodeResponse) => void
  reject: (error: Error) => void
  onProgress?: (decodedSec: number, durationSec: number) => void
  arm: () => void
  timer?: ReturnType<typeof setTimeout>
}

/**
 * Main-thread handle to one decode worker (SPEC §6.3, D9). One per import: `terminate()` it
 * afterwards so the decoder's memory goes with it. Progress messages keep a request alive;
 * silence for `stallMs` fails it instead of waiting forever.
 */
export class DecodeWorker {
  private readonly worker: Worker
  private nextId = 1
  private readonly waiters = new Map<number, Waiter>()

  constructor(private readonly stallMs = STALL_MS) {
    this.worker = new Worker(new URL('../workers/decode.worker.ts', import.meta.url), {
      type: 'module',
      name: 'pulse-decode',
    })
    this.worker.onmessage = (event: MessageEvent<DecodeResponse>) => {
      const waiter = this.waiters.get(event.data.id)
      if (!waiter) return
      waiter.arm()
      const message = event.data
      if (message.type === 'progress') {
        waiter.onProgress?.(message.decodedSec, message.durationSec)
        return
      }
      this.settle(message.id)
      if (message.type === 'error')
        waiter.reject(new DecodeWorkerError(message.message, message.kind))
      else waiter.resolve(message)
    }
    this.worker.onerror = (event) =>
      this.failAll(new DecodeWorkerError(event.message || 'the decode worker crashed', 'crashed'))
  }

  private settle(id: number) {
    clearTimeout(this.waiters.get(id)?.timer)
    this.waiters.delete(id)
  }

  private failAll(error: Error) {
    for (const [id, waiter] of this.waiters) {
      this.settle(id)
      waiter.reject(error)
    }
  }

  private request(
    message: Unsent<DecodeWorkerRequest>,
    onProgress?: Waiter['onProgress'],
  ): Promise<DecodeResponse> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        onProgress,
        arm: () => {
          clearTimeout(waiter.timer)
          waiter.timer = setTimeout(() => {
            this.settle(id)
            reject(
              new DecodeWorkerError(
                `decoding stalled: nothing for ${this.stallMs / 1000} s`,
                'stalled',
              ),
            )
          }, this.stallMs)
        },
      }
      waiter.arm()
      this.waiters.set(id, waiter)
      this.worker.postMessage({ ...message, id } as DecodeWorkerRequest)
    })
  }

  async inspect(file: Blob): Promise<InspectInfo> {
    const reply = await this.request({ type: 'inspect', file })
    if (reply.type !== 'inspected') throw new Error(`unexpected reply ${reply.type}`)
    return reply.info
  }

  async decode(
    file: Blob,
    path: 'pcm' | 'stream',
    onProgress?: (decodedSec: number, durationSec: number) => void,
    analysisOnly = false,
  ): Promise<WorkerDecodeResult> {
    const reply = await this.request({ type: 'decode', file, path, analysisOnly }, onProgress)
    if (reply.type !== 'decoded') throw new Error(`unexpected reply ${reply.type}`)
    return { song: reply.song, info: reply.info }
  }

  terminate() {
    this.failAll(new DecodeWorkerError('the decode was cancelled', 'decode'))
    this.worker.terminate()
  }
}

/** Streaming decode in a fresh worker (the D9 prototype's harness, `codecs.html`). */
export async function streamDecode(
  file: Blob,
  onProgress?: (decodedSec: number, durationSec: number) => void,
): Promise<WorkerDecodeResult> {
  const worker = new DecodeWorker()
  try {
    return await worker.decode(file, 'stream', onProgress)
  } finally {
    worker.terminate()
  }
}
