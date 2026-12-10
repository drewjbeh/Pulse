import { expect, test } from '@playwright/test'
import { renderDrumTrack } from '../../src/core/audio/synth'
import { encodePcm, wavHeader } from '../../src/core/export/wav'
import { trackForeignRequests } from './helpers'

/**
 * The M1 slice end to end in the production build: open a song (a synthetic 4/4 groove as a
 * WAV, so no personal files are needed), get its tempo and meter, play it, and export the click.
 */

function grooveWav(bpm: number) {
  const track = renderDrumTrack({ bpm, durationSec: 24, pickupBeats: 1, downbeatKickGain: 1.8 })
  const header = wavHeader(track.samples.length, track.sampleRate, 1, 16)
  const data = encodePcm([track.samples], 16)
  return { buffer: Buffer.concat([header, data]), beats: track.beats.length }
}

test('opens a song, finds its beat and bars, plays it and exports the click', async ({
  page,
  context,
  baseURL,
}) => {
  const foreign = trackForeignRequests(context, page, new URL(baseURL!).origin)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')

  const song = grooveWav(126)
  await page.setInputFiles('input[type=file]', {
    name: 'groove.wav',
    mimeType: 'audio/wav',
    buffer: song.buffer,
  })
  await expect(page.locator('#song-title')).toHaveText('groove', { timeout: 60_000 })
  const readout = page.locator('.readout')
  await expect(readout).toContainText(/12[56]\.\d BPM/)
  await expect(readout).toContainText('4/4')
  await expect(page.getByText('WAV, 44.1 kHz, mono')).toBeVisible()

  await page.getByRole('button', { name: 'Play' }).click()
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible()
  await page.getByRole('button', { name: 'Stop' }).click()

  // The save dialog can't be driven here: fall back to a download.
  await page.evaluate(() => {
    ;(window as Window & { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined
  })
  await page.locator('select[aria-label=Export]').selectOption('click')
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export' }).click(),
  ])
  expect(download.suggestedFilename()).toBe('groove – click.wav')
  const stream = await download.createReadStream()
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(chunk as Buffer)
  const wav = Buffer.concat(chunks)
  // Stereo 16-bit at the song's rate, as long as the song.
  expect(wav.readUInt32LE(24)).toBe(44_100)
  expect((wav.length - 44) / 4).toBe((song.buffer.length - 44) / 2)

  expect(errors).toEqual([])
  expect(foreign).toEqual([])
})
