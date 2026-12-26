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

/** Resolves once the service worker has precached the app and serves this page. */
export async function serviceWorkerReady(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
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

/**
 * Brings a view up: on a phone by its tab (the click sound has a button), with more room by the
 * tab beside practice, which always shows. `part`: a part of Edit, all of which show on a computer.
 */
export async function show(
  page: Page,
  view: 'Practice' | 'Edit' | 'Export' | 'Sound',
  part?: 'Tempo' | 'Bars' | 'Beats' | 'Sections' | 'Analysis',
): Promise<void> {
  const tab = (name: string) => page.getByRole('tab', { name, exact: true })
  const phone = await tab('Practice').isVisible()
  if (view === 'Sound' && phone) {
    await tab('Practice').click()
    const button = page.getByRole('button', { name: 'Click sound' })
    await button.click()
  } else if (phone || view !== 'Practice') await tab(view).click()
  if (part && phone) await tab(part).click()
}

/** The file format in the export panel, and the content of an audio file. */
export const exportChoice = (page: Page, name: 'MP3' | 'WAV' | 'MIDI' | 'More' | RegExp) =>
  page.getByRole('radio', typeof name === 'string' ? { name, exact: true } : { name })
