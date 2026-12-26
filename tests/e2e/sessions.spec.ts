import { rm, writeFile } from 'node:fs/promises'
import { expect, test as base, type Page } from '@playwright/test'
import { exportChoice, grooveWav, openGroove, show } from './helpers'

/** Saved songs (SPEC §4.7) in the production build: IndexedDB for the records, OPFS for the audio. */

const test = base.extend({
  // Playwright's own WebKit contexts are ephemeral, and those have no OPFS: use a real profile.
  context: async ({ context, browserName, playwright, baseURL }, use, testInfo) => {
    if (browserName !== 'webkit') return use(context)
    const profile = await playwright.webkit.launchPersistentContext(
      testInfo.outputPath('profile'),
      { baseURL: baseURL! },
    )
    await use(profile)
    for (const page of profile.pages().slice(-1))
      await audioCopies(page, true).catch(() => undefined) // shared by all profiles: leave none
    await profile.close()
  },
})

const saved = (page: Page) => page.getByText('Saved on this device')
const readout = (page: Page) => page.locator('.readout')
/** The song's own tempo, at any practice speed. */
const tempo = async (page: Page) => {
  const text = (await readout(page).textContent())!
  return Number((/% of ([\d.]+) BPM/.exec(text) ?? /([\d.]+) BPM/.exec(text))![1])
}
const songs = (page: Page) => page.getByRole('region', { name: 'Your songs' }).getByRole('listitem')
/** The button that brings up Rename and Delete. */
const options = (page: Page, title = 'groove') =>
  page.getByRole('button', { name: `Options for ${title}` })
const openSaved = (page: Page, title = 'groove') =>
  page.getByRole('button', { name: new RegExp(`^${title} .*BPM`) }).click()

/**
 * The size of each song's copy in OPFS, null where there is none; `remove` deletes them. By the
 * songs in this page's database: WebKit's test profiles share one OPFS.
 */
const audioCopies = (page: Page, remove = false) =>
  page.evaluate(async (remove) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('pulse')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const ids = await new Promise<string[]>((resolve, reject) => {
      const request = db.transaction('sessions').objectStore('sessions').getAllKeys()
      request.onsuccess = () => resolve(request.result as string[])
      request.onerror = () => reject(request.error)
    })
    db.close()
    const root = await navigator.storage.getDirectory()
    const folder = await root.getDirectoryHandle('songs', { create: true })
    const sizes: Record<string, number | null> = {}
    for (const id of ids) {
      if (remove) await folder.removeEntry(id).catch(() => undefined)
      const handle = await folder.getFileHandle(id).catch(() => null)
      sizes[id] = handle && (await handle.getFile()).size
    }
    return sizes
  }, remove)

/** Resolves once every song's audio is copied and its session says so. */
const audioKept = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((resolve) => {
          const request = indexedDB.open('pulse')
          request.onsuccess = () => resolve(request.result)
        })
        const rows = await new Promise<{ audio: boolean }[]>((resolve) => {
          const request = db.transaction('sessions').objectStore('sessions').getAll()
          request.onsuccess = () => resolve(request.result as { audio: boolean }[])
        })
        db.close()
        return rows.length > 0 && rows.every((row) => row.audio)
      }),
    )
    .toBe(true)

const audioCopyExists = (page: Page, id: string) =>
  page.evaluate(async (id) => {
    const root = await navigator.storage.getDirectory()
    const folder = await root.getDirectoryHandle('songs', { create: true })
    return folder.getFileHandle(id).then(
      () => true,
      () => false,
    )
  }, id)

async function exported(page: Page) {
  await page.evaluate(() => {
    ;(window as Window & { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined
  })
  await show(page, 'Export')
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export beats (JSON)' }).click(),
  ])
  const chunks: Buffer[] = []
  for await (const chunk of await download.createReadStream()) chunks.push(chunk as Buffer)
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
    title: string
    fileName: string
    edits: string[]
    analysis: { beatMap: { globalBpm: number } }
  }
}

test('a song comes back after a reload, with its edits, settings and audio', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  const { buffer } = await openGroove(page)
  await expect(saved(page)).toBeVisible()
  await expect.poll(async () => Object.values(await audioCopies(page))).toEqual([buffer.length])
  const before = await tempo(page)
  await show(page, 'Edit', 'Tempo')
  await page.getByRole('button', { name: '×2', exact: true }).click()
  await show(page, 'Sound')
  await page.getByRole('radio', { name: 'Triplets' }).check()
  await show(page, 'Practice')
  await page.getByRole('button', { name: '5% slower' }).click()
  await page.getByRole('combobox', { name: 'Count-in' }).selectOption('2')
  await page.getByRole('button', { name: 'Loop', exact: true }).click()
  await page.getByRole('button', { name: 'Loop', exact: true }).click() // off, but remembered
  await show(page, 'Export')
  await exportChoice(page, 'MP3').check()
  await page.getByRole('combobox', { name: 'Quality' }).selectOption('192')
  await exportChoice(page, /^Loop/).check()
  await page.getByRole('checkbox', { name: 'At 95% speed' }).uncheck()
  await show(page, 'Edit', 'Tempo')
  await page.getByRole('button', { name: '+10 ms' }).click()
  await page.reload() // at once: the last edits are saved as the page closes

  await expect(songs(page)).toHaveCount(1)
  await expect(songs(page)).toContainText(/25\d(\.\d)? BPM\s*4\/4/)
  await openSaved(page)
  await expect(saved(page)).toBeVisible({ timeout: 30_000 })
  expect(await tempo(page)).toBeCloseTo(before * 2, 0)
  await expect(page.locator('canvas')).toBeVisible()
  await expect(page.locator('.speed output')).toHaveText('95%')
  await expect(page.getByRole('combobox', { name: 'Count-in' })).toHaveValue('2')
  await expect(page.getByText(/^\s*Loop off: \S+\s+\(4 bars\)/)).toBeVisible()
  await show(page, 'Sound')
  await expect(page.getByRole('radio', { name: 'Triplets' })).toBeChecked()
  await show(page, 'Export')
  await expect(exportChoice(page, 'MP3')).toBeChecked()
  await expect(page.getByRole('combobox', { name: 'Quality' })).toHaveValue('192')
  await expect(exportChoice(page, /^Loop/)).toBeChecked()
  await expect(page.getByRole('checkbox', { name: 'At 95% speed' })).not.toBeChecked()
  await show(page, 'Edit', 'Tempo')
  await expect(page.getByText('Offset +10 ms')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled()

  // The edits from before the reload and the analysis are still in the export.
  await page.getByRole('button', { name: '+1 ms' }).click()
  const data = await exported(page)
  expect(data.fileName).toBe('groove.wav')
  expect(data.edits).toEqual(['×2', 'Nudge 10 ms', 'Nudge 1 ms'])
  expect(data.analysis.beatMap.globalBpm).toBeCloseTo(before, 1)

  // It plays from Pulse's copy.
  await show(page, 'Practice')
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(
    page.getByLabel('Playhead', { exact: true }).and(page.locator('.time')),
  ).not.toHaveText(/^0:00\.0/)
  expect(errors).toEqual([])
})

test('opening a known file continues its session instead of adding another', async ({ page }) => {
  await page.goto('/')
  await openGroove(page)
  await expect(saved(page)).toBeVisible()
  await show(page, 'Edit', 'Bars')
  await page.getByRole('combobox', { name: 'Meter', exact: true }).selectOption('3/4')
  await page.getByRole('button', { name: 'All songs' }).click()
  await expect(songs(page)).toHaveCount(1)
  await expect(songs(page)).toContainText('3/4')
  await openGroove(page)
  await expect(readout(page)).toContainText('3/4')
  await page.getByRole('button', { name: 'All songs' }).click()
  await expect(songs(page)).toHaveCount(1)
})

test('a beat 1 set by hand is still there after opening the song again', async ({ page }) => {
  await page.goto('/')
  await openGroove(page)
  await expect(saved(page)).toBeVisible()
  await show(page, 'Edit', 'Bars')
  const next = page.getByRole('button', { name: 'Next beat', exact: true })
  const which = page.getByRole('group', { name: 'Which beat' })
  while (!(await which.textContent())?.includes('Bar 3, beat 3 at')) await next.click()
  await page.getByRole('button', { name: 'Make it beat 1' }).click()
  const uneven = page.getByRole('group', { name: 'Uneven bars' })
  await expect(uneven).toContainText('2 uneven bars')
  await page.getByRole('button', { name: 'All songs' }).click()
  await expect(songs(page)).toHaveCount(1)
  await openGroove(page) // the same file: its saved session
  await show(page, 'Edit', 'Bars')
  await expect(uneven).toContainText('2 uneven bars')
})

test('songs can be renamed and deleted', async ({ page }) => {
  await page.goto('/')
  const { buffer } = await openGroove(page)
  await expect(saved(page)).toBeVisible()
  await expect.poll(async () => Object.values(await audioCopies(page))).toEqual([buffer.length])
  const id = Object.keys(await audioCopies(page))[0]!
  await page.getByRole('button', { name: 'All songs' }).click()
  await options(page).click()
  await page.getByRole('button', { name: 'Rename groove' }).click()
  await page.getByRole('textbox', { name: 'New name for groove' }).fill('Warm-up')
  await page.keyboard.press('Enter')
  await expect(songs(page)).toContainText('Warm-up')
  await page.reload()
  await openSaved(page, 'Warm-up')
  await expect(page.locator('#song-title')).toHaveText('Warm-up', { timeout: 30_000 })
  const data = await exported(page)
  expect([data.title, data.fileName]).toEqual(['Warm-up', 'groove.wav'])

  await page.getByRole('button', { name: 'All songs' }).click()
  await options(page, 'Warm-up').click()
  await page.getByRole('button', { name: 'Delete Warm-up' }).click()
  await page.getByRole('button', { name: 'Keep' }).click()
  await expect(songs(page)).toHaveCount(1)
  await page.getByRole('button', { name: 'Delete Warm-up' }).click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(songs(page)).toHaveCount(0)
  expect(await audioCopyExists(page, id)).toBe(false)
  await page.reload()
  await expect(page.getByText('Pulse finds the beat in a song')).toBeVisible()
  await expect(songs(page)).toHaveCount(0)
})

test('without its audio copy a song asks for the file, and keeps the edits', async ({ page }) => {
  await page.goto('/')
  const { buffer } = await openGroove(page)
  await expect.poll(async () => Object.values(await audioCopies(page))).toEqual([buffer.length])
  await show(page, 'Edit', 'Bars')
  await page.getByRole('combobox', { name: 'Meter', exact: true }).selectOption('3/4')
  await page.getByRole('button', { name: 'All songs' }).click()
  await expect(songs(page)).toHaveCount(1)
  await audioCopies(page, true)
  await openSaved(page)
  await expect(
    page.getByText('Open the file “groove.wav” again: your edits are kept'),
  ).toBeVisible()
  // On the heading, or still on the song where the list stays.
  await expect(page.getByRole('region', { name: 'Your songs' }).locator(':focus')).toHaveCount(1)
  await openGroove(page)
  await expect(readout(page)).toContainText('3/4')
  await expect.poll(async () => Object.values(await audioCopies(page))).toEqual([buffer.length])
})

test('a song open in one tab does not open in another', async ({ page, context }) => {
  await page.goto('/')
  await openGroove(page)
  await expect(saved(page)).toBeVisible()
  const other = await context.newPage()
  await other.goto('/')
  await openSaved(other)
  await expect(other.getByText('“groove” is already open in another tab')).toBeVisible()
  await page.getByRole('button', { name: 'All songs' }).click()
  await expect(songs(page)).toHaveCount(1)
  await openSaved(other)
  await expect(saved(other)).toBeVisible({ timeout: 30_000 })
})

test('where the audio cannot be kept, the edits still are', async ({ page }) => {
  await page.addInitScript(() => {
    StorageManager.prototype.estimate = () => Promise.resolve({ usage: 999e6, quota: 1000e6 })
  })
  await page.goto('/')
  await openGroove(page)
  await expect(page.getByText('saved, but not the audio: not enough storage. To')).toBeVisible()
  await show(page, 'Edit', 'Bars')
  await page.getByRole('combobox', { name: 'Meter', exact: true }).selectOption('3/4')
  await page.getByRole('button', { name: 'All songs' }).click()
  await expect(songs(page)).toContainText('audio not saved: open the file again')
  await expect(page.getByText('Storage is nearly full')).toBeVisible()
  await openGroove(page)
  await expect(readout(page)).toContainText('3/4')
})

test('where songs cannot be saved, Pulse says so and still works', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(IDBFactory.prototype, 'open', {
      value: () => {
        throw new DOMException('storage is turned off', 'SecurityError')
      },
    })
  })
  await page.goto('/')
  await expect(page.getByText("Songs can't be saved here: storage is turned off")).toBeVisible()
  await openGroove(page)
  await expect(page.getByText("Your edits aren't being saved: storage is turned off")).toBeVisible()
  const before = await tempo(page)
  await show(page, 'Edit', 'Tempo')
  await page.getByRole('button', { name: '×2', exact: true }).click()
  await expect.poll(() => tempo(page)).toBeCloseTo(before * 2, 0)
})

/** Makes every IndexedDB write fail while `window.failSaves` is set. */
const breakableSaves = (page: Page) =>
  page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, value: unknown) {
      if ((window as Window & { failSaves?: boolean }).failSaves)
        throw new DOMException('', 'QuotaExceededError') // as Chrome's: no message
      return put.call(this, value)
    }
  })
const failSaves = (page: Page, fail: boolean) =>
  page.evaluate((fail) => {
    ;(window as Window & { failSaves?: boolean }).failSaves = fail
  }, fail)

test('a song whose edits cannot be saved stays open, and is saved once they can', async ({
  page,
}) => {
  await breakableSaves(page)
  await page.goto('/')
  await openGroove(page)
  await expect(saved(page)).toBeVisible()
  await audioKept(page) // or the failure is about that
  await failSaves(page, true)
  await show(page, 'Edit', 'Bars')
  await page.getByRole('combobox', { name: 'Meter', exact: true }).selectOption('3/4')
  await page.getByRole('button', { name: 'All songs' }).press('Enter') // Safari focuses no clicked button
  await expect(page.getByRole('alert')).toContainText("aren't being saved: not enough storage")
  await expect(page.getByRole('button', { name: 'Leave without saving' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'All songs' })).toBeFocused()
  await expect(readout(page)).toContainText('3/4')
  // Another file doesn't push it out either.
  await page.setInputFiles('input[type=file]', {
    name: 'other.wav',
    mimeType: 'audio/wav',
    buffer: grooveWav(100).buffer,
  })
  await expect(page.locator('#song-title')).toHaveText('groove')

  await failSaves(page, false)
  await expect(saved(page)).toBeVisible({ timeout: 10_000 }) // tried again without an edit
  await page.getByRole('button', { name: 'All songs' }).click()
  await expect(songs(page)).toContainText('3/4')
})

test('a song can be left without saving when the user says so', async ({ page }) => {
  await breakableSaves(page)
  await page.goto('/')
  await openGroove(page)
  await expect(saved(page)).toBeVisible()
  await audioKept(page) // or the failure is about that
  await failSaves(page, true)
  await show(page, 'Edit', 'Bars')
  await page.getByRole('combobox', { name: 'Meter', exact: true }).selectOption('3/4')
  await page.getByRole('button', { name: 'All songs' }).click()
  await page.getByRole('button', { name: 'Leave without saving' }).click()
  await expect(songs(page)).toContainText('4/4')
})

test('a song whose first save fails is saved by a later one', async ({ page }) => {
  await breakableSaves(page)
  await page.addInitScript(() => {
    ;(window as Window & { failSaves?: boolean }).failSaves = true
  })
  await page.goto('/')
  await openGroove(page)
  await expect(page.getByRole('alert')).toContainText('not enough storage')
  await show(page, 'Edit', 'Bars')
  await page.getByRole('combobox', { name: 'Meter', exact: true }).selectOption('3/4')
  await failSaves(page, false)
  await expect(saved(page)).toBeVisible({ timeout: 10_000 })
  await page.reload()
  await expect(songs(page)).toContainText('3/4')
})

test('edits come back even if the analysis record is lost', async ({ page }) => {
  await page.goto('/')
  await openGroove(page)
  await expect(saved(page)).toBeVisible()
  await show(page, 'Edit', 'Bars')
  await page.getByRole('combobox', { name: 'Meter', exact: true }).selectOption('3/4')
  await page.getByRole('button', { name: 'All songs' }).click()
  await expect(songs(page)).toHaveCount(1)
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('pulse')
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const transaction = request.result.transaction('analyses', 'readwrite')
          transaction.objectStore('analyses').clear()
          transaction.oncomplete = () => resolve()
        }
      }),
  )
  await openSaved(page)
  await expect(readout(page)).toContainText('3/4', { timeout: 30_000 })
  await expect(page.locator('canvas')).toBeVisible()
})

test('a song open in another tab cannot be renamed or deleted', async ({ page, context }) => {
  await page.goto('/')
  await openGroove(page)
  await expect(saved(page)).toBeVisible()
  const other = await context.newPage()
  await other.goto('/')
  await options(other).click()
  await other.getByRole('button', { name: 'Rename groove' }).click()
  await other.getByRole('textbox', { name: 'New name for groove' }).fill('New name')
  await other.keyboard.press('Enter')
  await expect(other.getByText("“groove” wasn't changed: it is open in another tab")).toBeVisible()
  await other.getByRole('button', { name: 'Delete groove' }).click()
  await other.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(other.getByText("“groove” wasn't changed: it is open in another tab")).toBeVisible()
  await expect(songs(other)).toContainText('groove')
})

test('two files of one size, alike at both ends, are two songs', async ({ page }) => {
  const quietEnds = (volume: number) => {
    const { buffer, beats } = grooveWav(126)
    const samples = new Int16Array(buffer.buffer, buffer.byteOffset + 44, (buffer.length - 44) / 2)
    const edge = 150_000
    samples.fill(0, 0, edge).fill(0, samples.length - edge)
    samples.forEach((sample, i) => (samples[i] = Math.round(sample * volume)))
    return { buffer, beats }
  }
  await page.goto('/')
  for (const volume of [1, 0.5]) {
    await openGroove(page, quietEnds(volume))
    await expect(saved(page)).toBeVisible()
    await page.getByRole('button', { name: 'All songs' }).click()
    await expect(songs(page)).toHaveCount(volume === 1 ? 1 : 2)
  }
})

test('volumes are saved with their song, and a new song starts from the defaults', async ({
  page,
}) => {
  const music = page.getByRole('slider', { name: 'Music' })
  const click = page.getByRole('slider', { name: 'Click' })
  await page.goto('/')
  await openGroove(page)
  await expect(music).toHaveValue('-3')
  await expect(click).toHaveValue('0')
  await music.fill('-10')
  await click.fill('4')
  await expect(saved(page)).toBeVisible()
  await page.getByRole('button', { name: 'All songs' }).click()

  await openSaved(page)
  // The song has the keyboard now, not its row in the list: Space plays.
  await expect(page.locator('#song-title')).toBeFocused({ timeout: 30_000 })
  await page.keyboard.press('Space')
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
  await expect(music).toHaveValue('-10')
  await expect(click).toHaveValue('4')
  await openGroove(page, grooveWav(100)) // straight from the other song
  await expect(page.locator('.readout')).toContainText(/(99|100)\.\d BPM/)
  await expect(music).toHaveValue('-3')
  await expect(click).toHaveValue('0')
})

test('the song list works by keyboard, and a held key cannot delete a song', async ({ page }) => {
  await page.goto('/')
  await openGroove(page)
  await expect(saved(page)).toBeVisible()
  await page.getByRole('button', { name: 'All songs' }).click()
  await expect(page.getByRole('heading', { name: 'Your songs' })).toBeFocused()
  await options(page).focus()
  await page.keyboard.press('Enter')
  await expect(options(page)).toHaveAttribute('aria-expanded', 'true')
  await page.getByRole('button', { name: 'Rename groove' }).focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Rename groove' })).toBeFocused()
  await page.getByRole('button', { name: 'Delete groove' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: 'Keep' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: 'Delete groove' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(options(page)).toBeFocused()
  await expect(page.getByRole('button', { name: 'Delete groove' })).toHaveCount(0)
  await expect(songs(page)).toHaveCount(1)
})

test('leaving a song stops its re-analysis', async ({ page }) => {
  await page.goto('/')
  await openGroove(page)
  await expect(saved(page)).toBeVisible()
  await show(page, 'Edit', 'Analysis')
  await page.getByRole('button', { name: 'Re-analyze', exact: true }).click()
  await page.getByRole('button', { name: 'All songs' }).click()
  await openSaved(page)
  await expect(saved(page)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeEnabled()
  await show(page, 'Edit', 'Analysis')
  await expect(page.getByRole('button', { name: 'Re-analyze', exact: true })).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled()
})

test('a lost database connection is opened again', async ({ page }) => {
  await page.addInitScript(() => {
    // As in Safari: an open connection stops working, without a close event.
    const dead = new WeakSet<IDBDatabase>()
    const seen: IDBDatabase[] = []
    const transaction = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (...args) {
      if (dead.has(this)) throw new DOMException('the connection was lost', 'InvalidStateError')
      seen.push(this)
      return transaction.apply(this, args)
    }
    Object.assign(window, { loseConnection: () => seen.forEach((db) => dead.add(db)) })
  })
  const lose = () =>
    page.evaluate(() => (window as unknown as { loseConnection: () => void }).loseConnection())
  await page.goto('/')
  await openGroove(page)
  await expect(saved(page)).toBeVisible()
  await lose()
  await show(page, 'Edit', 'Bars')
  await page.getByRole('combobox', { name: 'Meter', exact: true }).selectOption('3/4')
  await page.getByRole('button', { name: 'All songs' }).click()
  await expect(songs(page)).toContainText('3/4')
  await lose()
  await openGroove(page) // the known file: its session, not a new analysis
  await expect(readout(page)).toContainText('3/4')
  await page.getByRole('button', { name: 'All songs' }).click()
  await expect(songs(page)).toHaveCount(1)
})

test('edits made just before the page closes are kept', async ({ page, context }) => {
  await page.goto('/')
  const { buffer } = await openGroove(page)
  await expect(saved(page)).toBeVisible()
  await expect.poll(async () => Object.values(await audioCopies(page))).toEqual([buffer.length])
  const drafts = (page: Page) =>
    page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('pulse-draft-')))
  // In one go, so that no slow test machine gives the usual save time to run.
  await page.evaluate(() => {
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent === '×2')!
    button.click()
    setTimeout(() => (location.href = 'about:blank'))
  })
  await page.waitForURL('about:blank')
  const next = await context.newPage()
  await page.close()
  await next.goto('/')
  await expect(songs(next)).toContainText(/25\d(\.\d)? BPM/)
  expect(await drafts(next)).toEqual([]) // in the database now
  await openSaved(next)
  await expect(readout(next)).toContainText(/25\d\.\d BPM/, { timeout: 30_000 })
})

test('edits are saved while more keep coming', async ({ page }) => {
  await page.goto('/')
  await openGroove(page)
  await expect(saved(page)).toBeVisible()
  const nudges = await page.evaluate(async () => {
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent === '+1 ms')!
    const timer = setInterval(() => button.click(), 60)
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open('pulse')
      request.onsuccess = () => resolve(request.result)
    })
    const bodies = await new Promise<{ edits: string[] }[]>((resolve) => {
      const request = db.transaction('bodies').objectStore('bodies').getAll()
      request.onsuccess = () => resolve(request.result as { edits: string[] }[])
    })
    db.close()
    clearInterval(timer)
    return bodies[0]!.edits.length
  })
  expect(nudges).toBeGreaterThan(3)
})

test('the list tells while the audio is still being copied', async ({ page }) => {
  await page.addInitScript(() => {
    // As in Android's WebView, which leaves the audio copies out.
    const estimate = { usage: 1e6, quota: 10e9, usageDetails: { indexedDB: 1e6 } }
    StorageManager.prototype.estimate = () => Promise.resolve(estimate)
    const post = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
      const send = () => (post as (...args: unknown[]) => void).apply(this, args)
      if ((args[0] as { folder?: string } | null)?.folder === 'songs') setTimeout(send, 3000)
      else send()
    } as typeof post
  })
  await page.goto('/')
  await openGroove(page)
  await expect(saved(page)).toBeVisible()
  await page.getByRole('button', { name: 'All songs' }).click()
  await expect(songs(page)).toContainText('saving its audio')
  await expect(songs(page)).not.toContainText('saving its audio', { timeout: 15_000 })
  await expect(songs(page)).not.toContainText('audio not saved')
  // The audio copy counts in what Pulse says it uses: the groove is 2.1 MB
  // (and in WebKit those of other tests, see above).
  await expect(page.getByText(/Pulse uses (2\.9|[3-9](\.\d)?|\d\d+) MB of/)).toBeVisible()
})

test('a song is analyzed again after its file was deleted', async ({ page }, testInfo) => {
  const path = testInfo.outputPath('groove.wav')
  const { buffer } = grooveWav(126)
  await writeFile(path, buffer)
  await page.goto('/')
  await page.setInputFiles('input[type=file]', path)
  await expect(saved(page)).toBeVisible({ timeout: 60_000 })
  await audioKept(page)
  await rm(path)
  await show(page, 'Edit', 'Analysis')
  // Pulse turns to its copy a moment after that: a first click may still come too early.
  await expect(async () => {
    await page.getByRole('button', { name: 'Re-analyze', exact: true }).click()
    await expect(page.getByText(/Re-analyzed with/)).toBeVisible({ timeout: 10_000 })
  }).toPass()
})

test('in the Android app a picked file is read once, as a stream', async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { androidBridge: { postMessage: () => undefined }, reads: [] })
    const reads = (window as unknown as { reads: string[] }).reads
    let picked: Blob | null = null
    document.addEventListener(
      'change',
      (event) => (picked ??= (event.target as HTMLInputElement).files?.[0] ?? null),
      true,
    )
    for (const how of ['slice', 'stream', 'arrayBuffer'] as const) {
      const original = Blob.prototype[how] as (...args: unknown[]) => unknown
      Blob.prototype[how] = function (this: Blob, ...args: unknown[]) {
        if (this === picked) reads.push(how)
        return original.apply(this, args)
      } as never
    }
  })
  await page.goto('/')
  await openGroove(page)
  await audioKept(page)
  expect(await page.evaluate(() => (window as unknown as { reads: string[] }).reads)).toEqual([
    'stream',
  ])
})

test("Android's Back closes the open song, and leaves the app from the home screen", async ({
  page,
}) => {
  const back = () =>
    page.evaluate(() => (window as Window & { pulseBack?: () => boolean }).pulseBack!())
  await page.goto('/')
  await openGroove(page)
  await expect(saved(page)).toBeVisible()
  await show(page, 'Edit', 'Bars')
  await page.getByRole('combobox', { name: 'Meter', exact: true }).selectOption('3/4')
  await show(page, 'Practice')
  expect(await back()).toBe(true)
  await expect(songs(page)).toContainText('3/4')
  expect(await back()).toBe(false)
})

test('on a computer the songs stay beside the open one', async ({ page, isMobile }) => {
  test.skip(isMobile, 'A phone shows one of them at a time')
  await page.goto('/')
  await openGroove(page)
  await expect(saved(page)).toBeVisible()
  const row = songs(page).getByRole('button').first()
  await expect(songs(page)).toHaveCount(1)
  await expect(row).toHaveAttribute('aria-current', 'true')
  // As it is now, before that is saved.
  await page.getByRole('combobox', { name: 'Meter', exact: true }).selectOption('3/4')
  await expect(songs(page)).toContainText('3/4')
  await expect(page.getByRole('button', { name: /^Options for/ })).toHaveCount(0)
  await row.click() // it is open already
  await expect(page.locator('#song-title')).toBeVisible()

  await openGroove(page, grooveWav(100))
  await expect(page.locator('.readout')).toContainText(/(99|100)\.\d BPM/)
  await expect(songs(page)).toHaveCount(2)
  await songs(page)
    .getByRole('button', { name: /^groove 126(\.\d)? BPM/ })
    .click()
  await expect(page.locator('.readout')).toContainText(/12[56]\.\d BPM/, { timeout: 30_000 })
  await expect(page.locator('.readout')).toContainText('3/4')
  await expect(page.getByRole('button', { name: 'Options for groove' })).toHaveCount(1)
})
