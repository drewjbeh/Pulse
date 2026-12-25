import type { ExportRequest, ExportResponse } from '../workers/protocol'

/**
 * Renders an audio export in a worker of its own (SPEC §6.5). `onProgress` gets 0 to 1; aborting
 * ends the worker and rejects with the signal's reason.
 */
export function renderAudio(
  request: ExportRequest,
  { signal, onProgress }: { signal: AbortSignal; onProgress: (done: number) => void },
): Promise<Blob> {
  signal.throwIfAborted()
  const worker = new Worker(new URL('../workers/export.worker.ts', import.meta.url), {
    type: 'module',
    name: 'pulse-export',
  })
  return new Promise<Blob>((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason as Error))
    worker.onmessage = (event: MessageEvent<ExportResponse>) => {
      const reply = event.data
      if (reply.type === 'progress') onProgress(reply.done)
      else if (reply.type === 'error') reject(new Error(reply.message))
      else {
        const { file, renderMs, seams } = reply
        console.info(`Export rendered in ${renderMs} ms, ${seams.count} seams`, seams)
        resolve(file)
      }
    }
    worker.onerror = (event) => reject(new Error(event.message || 'the export worker crashed'))
    worker.postMessage(request)
  }).finally(() => worker.terminate())
}
