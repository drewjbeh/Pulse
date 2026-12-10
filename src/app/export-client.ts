import type { DecodedSong } from '../core/decode/sink'
import type { ExportRequest, ExportResponse } from '../workers/protocol'

export type ExportSettings = Omit<ExportRequest, 'type' | 'id' | 'playback' | 'rate'>

/**
 * Renders a WAV export in a fresh export worker (SPEC §6.5). The playback copy is copied to the
 * worker, so playback keeps working meanwhile; M5 streams instead (memory, NFR-6).
 */
export function exportWav(
  song: DecodedSong,
  settings: ExportSettings,
): Promise<{ wav: Blob; renderMs: number }> {
  const worker = new Worker(new URL('../workers/export.worker.ts', import.meta.url), {
    type: 'module',
    name: 'pulse-export',
  })
  return new Promise<{ wav: Blob; renderMs: number }>((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<ExportResponse>) => {
      const reply = event.data
      if (reply.type === 'error') reject(new Error(reply.message))
      else resolve({ wav: new Blob([reply.wav], { type: 'audio/wav' }), renderMs: reply.renderMs })
    }
    worker.onerror = (event) => reject(new Error(event.message || 'the export worker crashed'))
    const request: ExportRequest = {
      type: 'export',
      id: 1,
      playback: song.playback,
      rate: song.sourceRate,
      ...settings,
    }
    worker.postMessage(request)
  }).finally(() => worker.terminate())
}
