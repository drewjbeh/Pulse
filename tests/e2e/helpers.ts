import { expect, type BrowserContext, type Page } from '@playwright/test'
import { renderDrumTrack } from '../../src/core/audio/synth'
import { encodePcm, wavHeader } from '../../src/core/export/wav'

/**
 * Records every request and WebSocket whose origin differs from the app's (SPEC NFR-1). Listens
 * on the context, not the page, so requests from workers and (in Chromium) the service worker are
 * included. Attach it before the first navigation.
 */
export function trackForeignRequests(
  context: BrowserContext,
  page: Page,
  appOrigin: string,
): string[] {
  const foreign: string[] = []
  context.on('request', (request) => {
    if (new URL(request.url()).origin !== appOrigin) foreign.push(request.url())
  })
  page.on('websocket', (socket) => foreign.push(socket.url()))
  return foreign
}

/** Resolves once the service worker is active, i.e. after its install step precached the app. */
export async function serviceWorkerReady(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
}

/** A synthetic 4/4 groove as a WAV, so no personal files are needed. */
export function grooveWav(bpm: number) {
  const track = renderDrumTrack({ bpm, durationSec: 24, pickupBeats: 1, downbeatKickGain: 1.8 })
  const header = wavHeader(track.samples.length, track.sampleRate, 1, 16)
  const data = encodePcm([track.samples], 16)
  return { buffer: Buffer.concat([header, data]), beats: track.beats.length }
}

export async function openGroove(page: Page, song = grooveWav(126)) {
  await page.setInputFiles('input[type=file]', {
    name: 'groove.wav',
    mimeType: 'audio/wav',
    buffer: song.buffer,
  })
  await expect(page.locator('#song-title')).toHaveText('groove', { timeout: 60_000 })
  return song
}
