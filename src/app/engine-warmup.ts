import type { EngineInfo } from '../workers/protocol'
import { AnalysisClient } from './analysis-client'

/**
 * Loads the beat engine before a song is picked, so its load (4–5.6 s for Beat This! on the
 * Pixel, M2b) doesn't add to the wait after decoding. At most one warm engine exists. It is
 * started when the app opens without a song and when the user reaches for a file (pressing the
 * open button, dragging a file over the page): choosing a file takes a few seconds anyway. It is
 * not started after an analysis: an idle engine holds its runtime and GPU memory (about 250 MB
 * in the renderer plus GPU buffers) while the user practises.
 */

interface WarmEngine {
  client: AnalysisClient
  ready: Promise<EngineInfo | undefined>
}

let warm: WarmEngine | null = null

function start(): WarmEngine {
  const client = new AnalysisClient()
  // A failed load surfaces when the analysis runs; the warm-up itself never throws.
  return { client, ready: client.load().catch(() => undefined) }
}

/** Starts loading the engine if none is warm. */
export function warmEngine(): void {
  warm ??= start()
}

/** Hands over the warm engine (or a newly started one); the caller disposes it. */
export function takeEngine(): WarmEngine {
  const taken = warm ?? start()
  warm = null
  return taken
}

/** Drops a warm engine that won't be used (e.g. the app closes). */
export function releaseEngine(): void {
  warm?.client.dispose()
  warm = null
}
