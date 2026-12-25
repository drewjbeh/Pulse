import type { StretchJob, StretchPool } from '../core/export/segments'
import type { StretchReply, StretchSetup } from './stretch.worker'

/** Each one holds two segments of the song at most, about 25 MB. */
const MAX_WORKERS = 4

interface Task {
  job: StretchJob
  resolve: (out: Float32Array<ArrayBuffer>[]) => void
  reject: (error: Error) => void
}

/** Workers that stretch segments, started by the export worker and ended with it. */
export function createStretchPool(setup: StretchSetup): StretchPool {
  // One core for the mix and the encoder, one for the page and what plays.
  const size = Math.min(MAX_WORKERS, Math.max(2, navigator.hardwareConcurrency - 2))
  const waiting: Task[] = []
  const idle: Worker[] = []
  const running = new Map<Worker, Task>()
  let failure: Error | null = null

  /** The export needs every segment: one failure ends it. */
  const fail = (error: Error) => {
    failure ??= error
    for (const task of [...running.values(), ...waiting.splice(0)]) task.reject(failure)
    running.clear()
  }
  const next = () => {
    if (!idle.length || !waiting.length) return
    const worker = idle.pop()!
    const task = waiting.shift()!
    running.set(worker, task)
    worker.postMessage(
      task.job,
      task.job.input.map((channel) => channel.buffer),
    )
  }

  for (let i = 0; i < size; i++) {
    const worker = new Worker(new URL('./stretch.worker.ts', import.meta.url), {
      type: 'module',
      name: `pulse-stretch-${i + 1}`,
    })
    worker.onmessage = ({ data }: MessageEvent<StretchReply>) => {
      if ('error' in data) return fail(new Error(data.error))
      running.get(worker)?.resolve(data.out)
      running.delete(worker)
      idle.push(worker)
      next()
    }
    // From the start: its script may fail to load before there is anything to stretch.
    worker.onerror = (event) => fail(new Error(event.message || 'a stretch worker crashed'))
    worker.postMessage(setup)
    idle.push(worker)
  }
  return {
    size,
    stretch: (job) =>
      new Promise((resolve, reject) => {
        if (failure) return reject(failure)
        waiting.push({ job, resolve, reject })
        next()
      }),
  }
}
