import { expect, test, type Download, type Page } from '@playwright/test'
import { parseMidi } from 'midi-file'
import { exportChoice, grooveWav, openGroove, show } from './helpers'

/** Exports (SPEC §4.6) in the production build: what the files hold, and how they are saved. */

const field = (page: Page, name: string) => page.getByRole('combobox', { name, exact: true })
const exportButton = (page: Page) => page.getByRole('button', { name: 'Export', exact: true })

/** The save dialog can't be driven here: fall back to downloads. */
const withoutDialog = (page: Page) =>
  page.evaluate(() => {
    ;(window as Window & { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined
  })

async function bytesOf(download: Download): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of await download.createReadStream()) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}

async function exported(page: Page): Promise<{ name: string; bytes: Buffer }> {
  const [download] = await Promise.all([page.waitForEvent('download'), exportButton(page).click()])
  return { name: download.suggestedFilename(), bytes: await bytesOf(download) }
}

/** Decodes both files in the browser and compares them; `lag`: how many frames `b` is late. */
const compare = (page: Page, a: Buffer, b: Buffer, rate: number) =>
  page.evaluate(
    async ([a, b, rate]) => {
      const decode = async (base64: string) => {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
        const buffer = await new OfflineAudioContext(2, 1, rate).decodeAudioData(bytes.buffer)
        return { length: buffer.length, left: buffer.getChannelData(0) }
      }
      const [x, y] = [await decode(a), await decode(b)]
      let best = { lag: NaN, difference: Infinity }
      for (let lag = -1200; lag <= 1200; lag++) {
        let difference = 0
        for (let i = 1200; i < x.length - 1200; i += 41)
          difference += Math.abs(x.left[i]! - (y.left[i + lag] ?? 0))
        if (difference < best.difference) best = { lag, difference }
      }
      const level = x.left.reduce((sum, v) => sum + Math.abs(v), 0) / x.length
      return {
        lengths: [x.length, y.length],
        lag: best.lag,
        difference: best.difference / (x.length / 41) / level,
      }
    },
    [a.toString('base64'), b.toString('base64'), rate] as const,
  )

test('an MP3 of the loop at practice speed matches the WAV to the sample', async ({ page }) => {
  await page.goto('/')
  await openGroove(page)
  await withoutDialog(page)
  await page.getByRole('button', { name: 'Loop', exact: true }).click()
  for (let i = 0; i < 5; i++) await page.getByRole('button', { name: '5% slower' }).click()
  await show(page, 'Export')
  await expect(page.getByRole('checkbox', { name: 'At 75% speed' })).toBeChecked()
  await exportChoice(page, /^Loop/).check()
  await field(page, 'Start with').selectOption('1')
  const wav = await exported(page)
  expect(wav.name).toBe('groove – click mix – loop – 75%.wav')
  // 5 bars of 4 at 126 BPM and 75% speed.
  const frames = (wav.bytes.length - 44) / 4
  expect(frames / 44_100).toBeCloseTo((20 * 60) / 126 / 0.75, 1)

  await exportChoice(page, 'MP3').check()
  const mp3 = await exported(page)
  expect(mp3.name).toBe('groove – click mix – loop – 75%.mp3')
  expect(mp3.bytes.length / (frames / 44_100)).toBeCloseTo(320_000 / 8, -4)
  const result = await compare(page, wav.bytes, mp3.bytes, 44_100)
  expect(result.lengths[1]).toBe(result.lengths[0])
  expect(result.lag).toBe(0)
  expect(result.difference).toBeLessThan(0.1)

  // At another rate: the same length in seconds.
  await exportChoice(page, 'WAV').check()
  await field(page, 'Quality').selectOption('24-bit')
  await field(page, 'Sample rate').selectOption('48000')
  const at48 = await exported(page)
  expect(at48.bytes.readUInt32LE(24)).toBe(48_000)
  expect((at48.bytes.length - 44) / 6).toBe(Math.round((frames * 48_000) / 44_100))
})

test('exports the click as MIDI and the beats as CSV and labels, at one tempo', async ({
  page,
}) => {
  await page.goto('/')
  await openGroove(page, grooveWav(120))
  await withoutDialog(page)
  await show(page, 'Edit', 'Tempo')
  await page.getByRole('radio', { name: 'Fixed grid' }).check()
  await show(page, 'Export')
  await expect(page.getByRole('group', { name: 'Content' })).toBeVisible()
  await exportChoice(page, 'More').check()
  await expect(page.getByRole('group', { name: 'Content' })).toHaveCount(0)
  const csv = await exported(page)
  expect(csv.name).toBe('groove – beats.csv')
  const [head, ...rows] = csv.bytes.toString('utf8').trim().split('\n')
  expect(head).toBe('time,bar,beat')
  const times = rows.map((row) => Number(row.split(',')[0]))
  expect(rows.length).toBeGreaterThan(40)

  await field(page, 'File').selectOption('audacity')
  const labels = await exported(page)
  expect(labels.name).toBe('groove – labels.txt')
  expect(labels.bytes.toString('utf8').trim().split('\n').length).toBe(rows.length)

  await exportChoice(page, 'MIDI').check()
  const midi = await exported(page)
  expect(midi.name).toBe('groove – click.mid')
  const { header, tracks } = parseMidi(midi.bytes)
  expect(header.format).toBe(1)
  const notes = tracks[1]!.filter((event) => event.type === 'noteOn')
  expect(notes.length).toBe(rows.length)
  const tempi = tracks[0]!.flatMap((event) =>
    event.type === 'setTempo' ? [6e7 / event.microsecondsPerBeat] : [],
  )
  expect(tempi.at(-1)).toBeCloseTo((60 * (rows.length - 1)) / (times.at(-1)! - times[0]!), 1)
})

/** A save dialog that records what happens to its file. */
const mockDialog = (page: Page, answer: 'file' | 'cancel') =>
  page.evaluate((answer) => {
    const log: string[] = []
    Object.assign(window, {
      saveLog: log,
      showSaveFilePicker: async (options: { suggestedName: string; types: unknown }) => {
        log.push(`dialog ${options.suggestedName} ${JSON.stringify(options.types)}`)
        if (answer === 'cancel') throw new DOMException('cancelled', 'AbortError')
        return {
          getFile: async () => new File([], options.suggestedName),
          remove: async () => void log.push('removed'),
          createWritable: async () => ({
            write: async (data: Blob) => void log.push(`write ${data.size}`),
            close: async () => void log.push('close'),
            abort: async () => void log.push('abort'),
          }),
        }
      },
    })
  }, answer)
const saveLog = (page: Page) =>
  page.evaluate(() => (window as Window & { saveLog?: string[] }).saveLog)

test('asks where to save first, and exports nothing if that is cancelled', async ({ page }) => {
  await page.goto('/')
  const { buffer } = await openGroove(page)
  await mockDialog(page, 'cancel')
  await show(page, 'Export')
  await exportButton(page).click()
  await expect.poll(async () => (await saveLog(page))!.length).toBe(1)
  await expect(exportButton(page)).toHaveAttribute('aria-disabled', 'false')

  await mockDialog(page, 'file')
  await exportButton(page).click()
  await expect(page.getByText(/Exported “groove – click mix\.wav” \(4\.\d MB\)/)).toBeVisible()
  expect(await saveLog(page)).toEqual([
    'dialog groove – click mix.wav [{"description":"WAV audio","accept":{"audio/wav":[".wav"]}}]',
    `write ${44 + (buffer.length - 44) * 2}`,
    'close',
  ])
})

test('Cancel works while the file is being written, and never touches the next song', async ({
  page,
}) => {
  await page.goto('/')
  await openGroove(page)
  await mockDialog(page, 'file')
  // A disk that never finishes writing.
  await page.evaluate(() => {
    const own = window as unknown as {
      saveLog: string[]
      showSaveFilePicker: (options: unknown) => Promise<object>
    }
    const picker = own.showSaveFilePicker
    own.showSaveFilePicker = async (options) => ({
      ...(await picker(options)),
      createWritable: async () => ({
        write: () => new Promise(() => own.saveLog.push('write')),
        close: async () => void own.saveLog.push('close'),
        abort: async () => void own.saveLog.push('abort'),
      }),
    })
  })
  await show(page, 'Export')
  await exportButton(page).click()
  await expect.poll(async () => (await saveLog(page))!.at(-1)).toBe('write')
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByText('Export cancelled.')).toBeVisible()
  expect((await saveLog(page))!.slice(1)).toEqual(['write', 'abort', 'removed'])

  // Closed while it writes: the next song starts with nothing running.
  await exportButton(page).click()
  await expect.poll(async () => (await saveLog(page))!.at(-1)).toBe('write')
  await openGroove(page, grooveWav(100))
  await expect(page.locator('.readout')).toContainText(/(99|100)\.\d BPM/)
  await show(page, 'Export')
  await expect(page.getByRole('progressbar', { name: 'Export progress' })).toHaveCount(0)
  await expect(page.getByText(/failed: the song was closed\./)).toBeVisible()
})

test.describe('while an export runs', () => {
  // The worker's script never arrives, so that the export stays unfinished.
  test.use({ serviceWorkers: 'block' })
  test.beforeEach(async ({ page }) => {
    await page.route(/export\.worker/, () => {})
    await page.goto('/')
    await openGroove(page)
    await mockDialog(page, 'file')
    await show(page, 'Export')
    await exportButton(page).click()
    await expect(page.getByRole('progressbar', { name: 'Export progress' })).toBeVisible()
  })

  test('Cancel ends it and removes the empty file', async ({ page }) => {
    await exportButton(page).click({ force: true }) // does nothing
    await page.getByRole('button', { name: 'Cancel' }).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByText('Export cancelled. The empty file was removed.')).toBeVisible()
    await expect(page.getByRole('progressbar', { name: 'Export progress' })).toHaveCount(0)
    await expect(exportButton(page)).toBeFocused()
    expect((await saveLog(page))!.slice(1)).toEqual(['removed'])
  })

  test('the browser asks before the page is closed', async ({ page }) => {
    const asked = page.waitForEvent('dialog')
    const closed = page.close({ runBeforeUnload: true })
    const dialog = await asked
    expect(dialog.type()).toBe('beforeunload')
    await dialog.accept()
    await closed
  })

  test('closing the song ends it and says so', async ({ page }) => {
    await page.getByRole('button', { name: 'All songs' }).click()
    await expect(
      page.getByText('Exporting “groove – click mix.wav” failed: the song was closed.'),
    ).toBeVisible()
    expect((await saveLog(page))!.slice(1)).toEqual(['removed'])
  })
})
