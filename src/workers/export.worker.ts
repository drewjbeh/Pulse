/// <reference lib="webworker" />
import { clickSamples } from '../core/click/sounds'
import { renderWav } from '../core/export/mix'
import type { ExportRequest, ExportResponse } from './protocol'

/**
 * Export worker (SPEC §6.5): renders click, mix or split stereo from the playback copy and the
 * click events into a WAV file, off the main thread. M5 adds MP3, ranges, practice speed and
 * writing to a file as the chunks render.
 */
const scope = self as unknown as DedicatedWorkerGlobalScope

scope.onmessage = (event: MessageEvent<ExportRequest>) => {
  const request = event.data
  try {
    const started = performance.now()
    const wav = renderWav(
      { playback: request.playback, rate: request.rate },
      {
        mode: request.mode,
        splitClickSide: request.splitClickSide,
        musicGainDb: request.musicGainDb,
        clickGainDb: request.clickGainDb,
        levels: request.levels,
        samples: clickSamples(request.sound, request.rate),
        events: request.events,
      },
      request.bits,
    )
    const reply: ExportResponse = {
      type: 'exported',
      id: request.id,
      wav: wav.buffer as ArrayBuffer,
      renderMs: Math.round(performance.now() - started),
    }
    scope.postMessage(reply, [wav.buffer])
  } catch (error) {
    const reply: ExportResponse = {
      type: 'error',
      id: request.id,
      message: error instanceof Error ? error.message : String(error),
    }
    scope.postMessage(reply)
  }
}
