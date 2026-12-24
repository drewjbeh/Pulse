import { expect, test, type Page } from '@playwright/test'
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

async function openGroove(page: Page) {
  const song = grooveWav(126)
  await page.setInputFiles('input[type=file]', {
    name: 'groove.wav',
    mimeType: 'audio/wav',
    buffer: song.buffer,
  })
  await expect(page.locator('#song-title')).toHaveText('groove', { timeout: 60_000 })
  return song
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

  const song = await openGroove(page)
  const readout = page.locator('.readout')
  await expect(readout).toContainText(/12[56]\.\d BPM/)
  await expect(readout).toContainText('4/4')
  await expect(page.getByText('WAV, 44.1 kHz, mono')).toBeVisible()

  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Stop', exact: true }).click()

  // The save dialog can't be driven here: fall back to a download.
  await page.evaluate(() => {
    ;(window as Window & { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined
  })
  await page.locator('select[aria-label=Export]').selectOption('click')
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export', exact: true }).click(),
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

test('edits the beat map with undo and redo, and exports it as JSON', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await openGroove(page)
  const readout = page.locator('.readout')
  await expect(page.locator('canvas')).toBeVisible()

  const tempo = async () => Number((await readout.textContent())!.match(/([\d.]+) BPM/)![1])
  const before = await tempo()
  await page.getByRole('button', { name: '×2', exact: true }).click()
  await expect.poll(tempo).toBeCloseTo(before * 2, 0)
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(tempo).toBeCloseTo(before, 0)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect.poll(tempo).toBeCloseTo(before * 2, 0)
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(tempo).toBeCloseTo(before, 0)

  await page.getByRole('combobox', { name: 'Meter', exact: true }).selectOption('3/4')
  await expect(readout).toContainText('3/4')
  await page.getByRole('button', { name: '+10 ms' }).click()
  await expect(page.getByText('Offset +10 ms')).toBeVisible()

  await page.evaluate(() => {
    ;(window as Window & { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined
  })
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export beats (JSON)' }).click(),
  ])
  expect(download.suggestedFilename()).toBe('groove – beats.json')
  const chunks: Buffer[] = []
  for await (const chunk of await download.createReadStream()) chunks.push(chunk as Buffer)
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
    beatMap: { offsetMs: number; sections: { meter: { num: number } }[] }
    clicks: { t: number; barPos: number }[]
    analysis: { beatMap: { offsetMs: number; sections: { meter: { num: number } }[] } }
    edits: string[]
  }
  expect(data.beatMap.offsetMs).toBe(10)
  expect(data.beatMap.sections[0]!.meter.num).toBe(3)
  expect(data.clicks.length).toBeGreaterThan(40)
  expect(new Set(data.clicks.map((c) => c.barPos))).toEqual(new Set([1, 2, 3]))
  // What the analysis found, and the edits since (the undone ×2 left out).
  expect(data.analysis.beatMap.offsetMs).toBe(0)
  expect(data.analysis.beatMap.sections[0]!.meter.num).toBe(4)
  expect(data.edits).toEqual(['Meter 3/4', 'Nudge 10 ms'])

  expect(errors).toEqual([])
})

test('re-analyzes with a tempo hint, as one undo step', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await openGroove(page)
  const readout = page.locator('.readout')
  const tempo = async () => Number((await readout.textContent())!.match(/([\d.]+) BPM/)![1])
  const before = await tempo()

  await page.getByRole('checkbox', { name: 'Tempo hint' }).check()
  await page
    .getByRole('spinbutton', { name: 'Tempo hint in BPM' })
    .fill(String(Math.round(before * 2)))
  await page.getByRole('button', { name: 'Re-analyze', exact: true }).click()
  await expect(page.getByText(/Re-analyzed with .* in [\d.]+ s/)).toBeVisible({ timeout: 60_000 })
  await expect.poll(tempo).toBeCloseTo(before * 2, 0)
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute(
    'title',
    /Undo Re-analyze \(.*hint/,
  )
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(tempo).toBeCloseTo(before, 0)
  expect(errors).toEqual([])
})

test('a touch moves the playhead unless Edit beats is on; sections shift on their own', async ({
  page,
}) => {
  await page.goto('/')
  await openGroove(page)
  await page.getByRole('radio', { name: /^Follow/ }).check()
  const canvas = page.locator('canvas')
  const box = (await canvas.boundingBox())!
  const deleteBeat = page.getByRole('button', { name: 'Delete beat' })
  const playhead = page.getByLabel('Playhead', { exact: true }).and(page.locator('.time'))

  // Whole-song view: beat markers lie a few pixels apart, so any tap is within reach of one.
  await canvas.click({ position: { x: box.width * 0.6, y: box.height / 2 } })
  await expect(playhead).not.toHaveText('0:00.0')
  await expect(deleteBeat).toBeDisabled()

  await page.getByRole('radio', { name: 'Edit beats' }).check()
  await canvas.click({ position: { x: box.width * 0.3, y: box.height / 2 } })
  await expect(deleteBeat).toBeEnabled()
  await page.getByRole('radio', { name: 'Playhead' }).check()
  await expect(deleteBeat).toBeDisabled()

  await page.getByRole('button', { name: 'Split at playhead' }).click()
  await page.getByRole('button', { name: 'Section 2: downbeat one beat later' }).click()
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute(
    'title',
    'Undo Section 2 downbeat later',
  )
  await page.getByRole('radio', { name: /^Fixed grid/ }).check()
  await expect(page.getByRole('radio', { name: 'Edit beats' })).toBeDisabled()
})
