import { expect, test, type Page } from '@playwright/test'
import { exportChoice, grooveWav, openGroove, show } from './helpers'

/**
 * "Open with Pulse" and the share sheet of the Android app (SPEC FR-I1). OpenWithPlugin.java is
 * played by the test; the copies come from the app's own origin, as over Capacitor's file route.
 */

interface Copy {
  name: string
  path: string
  size: number
}
type Offered = { file: Copy } | { pending: string } | { error: string }
type Android = Window & { offer(what: Offered): void; calls: string[] }

async function android(page: Page, first: Offered | null = null): Promise<Copy> {
  await page.addInitScript((first) => {
    let waiting: unknown = first
    let listener: (() => void) | null = null
    const calls: string[] = []
    const promise = { rtype: 'promise' as const }
    Object.assign(window, {
      calls,
      androidBridge: { postMessage: () => undefined },
      Capacitor: {
        convertFileSrc: (path: string) => path,
        PluginHeaders: [
          {
            name: 'OpenWith',
            methods: [
              { name: 'take', ...promise },
              { name: 'decline', ...promise },
              { name: 'discard', ...promise },
              { name: 'addListener' },
              { name: 'removeListener' },
            ],
          },
        ],
        nativePromise: (_plugin: string, method: string, options?: { path?: string }) => {
          if (method !== 'take') {
            calls.push([method, options?.path].filter(Boolean).join(' '))
            return Promise.resolve({})
          }
          const now = waiting
          // A file or a problem is told once; one that is on its way stays so.
          if (!(now && typeof now === 'object' && 'pending' in now)) waiting = null
          return Promise.resolve(now ?? {})
        },
        nativeCallback: (_plugin: string, method: string, _options: unknown, call: () => void) => {
          if (method === 'addListener') listener = call
          return Promise.resolve('1')
        },
      },
      offer: (what: unknown) => {
        waiting = what
        listener?.()
      },
    })
  }, first)
  const body = grooveWav(100).buffer
  await page.route('**/shared/*.wav', (route) => route.fulfill({ body, contentType: 'audio/wav' }))
  await page.route('**/shared/gone', (route) => route.fulfill({ status: 404 }))
  return { name: 'shared.wav', path: '/shared/shared.wav', size: body.length }
}

const offer = (page: Page, what: Offered) =>
  page.evaluate((what) => (window as unknown as Android).offer(what), what)
const calls = (page: Page) => page.evaluate(() => (window as unknown as Android).calls)
const title = (page: Page) => page.locator('#song-title')
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const opened = { timeout: 60_000 }

/** From now on, workers get their work late: an export takes its time. */
async function slowWorkers(page: Page) {
  await page.addInitScript(() => {
    Object.assign(window, { showSaveFilePicker: undefined }) // exports save as downloads
    const post = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
      const send = () => (post as (...args: unknown[]) => void).apply(this, args)
      const { slow = 0 } = window as Window & { slow?: number }
      if (slow) setTimeout(send, slow)
      else send()
    } as typeof post
  })
}
const slow = (page: Page, ms: number) =>
  page.evaluate((slow) => Object.assign(window, { slow }), ms)

async function startExport(page: Page) {
  await show(page, 'Export')
  await exportChoice(page, 'WAV').check()
  await button(page, 'Export').click()
}

test('the file that starts the app is opened, and its copy removed', async ({ page }) => {
  const { size } = await android(page)
  await android(page, { file: { name: 'first.wav', path: '/shared/first.wav', size } })
  await page.goto('/')
  await expect(title(page)).toHaveText('first', opened)
  await expect(page.locator('.readout')).toContainText(/(99|100)\.\d BPM/)
  expect(await calls(page)).toEqual(['discard /shared/first.wav'])
})

test('a shared file takes the place of the open song, whose edits are kept', async ({ page }) => {
  const shared = await android(page)
  await page.goto('/')
  await openGroove(page)
  await show(page, 'Edit', 'Bars')
  await show(page, 'Practice')
  await button(page, 'Stage view').click()
  // The edit and the file in one go: the edit isn't saved yet.
  await page.evaluate((file) => {
    const meter = [...document.querySelectorAll('select')].find((select) =>
      select.closest('label')?.textContent?.includes('Meter'),
    )!
    meter.value = '3/4'
    meter.dispatchEvent(new Event('change', { bubbles: true }))
    ;(window as unknown as Android).offer({ file })
  }, shared)
  await expect(title(page)).toHaveText('shared', opened)
  await expect(page.getByRole('region', { name: 'Stage view' })).toHaveCount(0)
  await page.evaluate(() => (window as Window & { pulseBack?: () => boolean }).pulseBack!())
  const songs = page.getByRole('region', { name: 'Your songs' }).getByRole('listitem')
  await expect(songs).toHaveCount(2)
  await expect(songs.filter({ hasText: 'groove' })).toContainText('3/4')
})

test('a file shared while another one opens waits for the user, the latest one', async ({
  page,
}) => {
  const shared = await android(page)
  await page.route('**/shared/slow.wav', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await route.fulfill({ body: grooveWav(126).buffer, contentType: 'audio/wav' })
  })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Pulse', level: 1 })).toBeVisible()
  const size = grooveWav(126).buffer.length
  await offer(page, { file: { name: 'slow.wav', path: '/shared/slow.wav', size } })
  await expect(page.getByText('Decoding slow.wav')).toBeVisible()
  await offer(page, { file: { ...shared, name: 'skipped.wav', path: '/shared/skipped.wav' } })
  await expect(page.getByText('“skipped.wav” can be opened after this.')).toBeVisible()
  await offer(page, { file: shared })
  await expect(page.getByText('“shared.wav” can be opened after this.')).toBeVisible()
  await expect(title(page)).toHaveText('slow', opened)
  await expect(page.getByText('Open “shared.wav”?')).toBeVisible()
  expect(await calls(page)).toEqual(['discard /shared/skipped.wav', 'discard /shared/slow.wav'])
  await button(page, 'Open').click()
  await expect(title(page)).toHaveText('shared', opened)
})

test('a file shared while the open song is being saved is the one that opens', async ({ page }) => {
  const shared = await android(page)
  await page.goto('/')
  await openGroove(page)
  await show(page, 'Edit', 'Bars')
  await page.evaluate((file) => {
    const { offer } = window as unknown as Android
    const saving = new MutationObserver(() => {
      if (!document.body.textContent?.includes('Saving …')) return
      saving.disconnect()
      offer({ file })
    })
    saving.observe(document.body, { subtree: true, childList: true, characterData: true })
    const meter = [...document.querySelectorAll('select')].find((select) =>
      select.closest('label')?.textContent?.includes('Meter'),
    )!
    meter.value = '3/4'
    meter.dispatchEvent(new Event('change', { bubbles: true }))
    offer({ file: { ...file, name: 'earlier.wav', path: '/shared/earlier.wav' } })
  }, shared)
  await expect(title(page)).toHaveText('shared', opened)
  await expect(page.getByText(/shared.wav”/)).toHaveCount(0)
  expect(await calls(page)).toEqual(['discard /shared/earlier.wav', 'discard /shared/shared.wav'])
})

test('a file that takes a while to arrive is announced, and can be declined', async ({ page }) => {
  const shared = await android(page)
  await page.goto('/')
  await openGroove(page)
  await offer(page, { pending: 'late.wav' })
  await expect(page.getByText('Waiting for “late.wav” from the other app …')).toBeVisible()
  await button(page, "Don't open").click()
  await expect(page.getByText(/late.wav/)).toHaveCount(0)
  expect(await calls(page)).toEqual(['decline'])

  // The user has seen that it takes long, and may be busy with the song by now.
  await offer(page, { pending: 'shared.wav' })
  await expect(page.getByText('Waiting for “shared.wav” from the other app …')).toBeVisible()
  await offer(page, { file: shared })
  await expect(page.getByText('Open “shared.wav”?')).toBeVisible()
  await expect(title(page)).toHaveText('groove')
  await button(page, 'Open').click()
  await expect(title(page)).toHaveText('shared', opened)
})

test('a file after one that was late opens at once', async ({ page }) => {
  await android(page)
  await page.goto('/')
  await offer(page, { pending: 'late.wav' })
  await expect(page.getByText('Waiting for “late.wav” from the other app …')).toBeVisible()
  await offer(page, { error: 'unreadable' })
  const body = grooveWav(110).buffer
  await page.route('**/shared/prompt.wav', (route) =>
    route.fulfill({ body, contentType: 'audio/wav' }),
  )
  await offer(page, {
    file: { name: 'prompt.wav', path: '/shared/prompt.wav', size: body.length },
  })
  await expect(title(page)).toHaveText('prompt', opened)
})

test('a file that comes just as the user declines it stays closed', async ({ page }) => {
  const shared = await android(page)
  await page.goto('/')
  await openGroove(page)
  await offer(page, { pending: shared.name })
  await expect(page.getByText('Waiting for “shared.wav” from the other app …')).toBeVisible()
  await page.evaluate((file) => {
    ;(window as unknown as Android).offer({ file })
    const no = [...document.querySelectorAll('button')].find((b) => b.textContent === "Don't open")
    no!.click()
  }, shared)
  await expect.poll(() => calls(page)).toEqual(['decline', 'discard /shared/shared.wav'])
  await expect(page.getByText(/shared.wav/)).toHaveCount(0)
  await expect(title(page)).toHaveText('groove')
  // After that, another one opens at once.
  await offer(page, { file: shared })
  await expect(title(page)).toHaveText('shared', opened)
})

test('a file that arrives soon opens without a word about waiting', async ({ page }) => {
  const shared = await android(page)
  await page.goto('/')
  await openGroove(page)
  await page.evaluate((file) => {
    const { offer } = window as unknown as Android
    offer({ pending: file.name })
    setTimeout(() => offer({ file }), 200)
  }, shared)
  await expect(title(page)).toHaveText('shared', opened)
})

test('a shared file does not stop a running export unless the user says so', async ({ page }) => {
  await slowWorkers(page)
  const shared = await android(page)
  await page.goto('/')
  await openGroove(page)

  // The export ends, with its result to be seen, and then the file is asked about.
  await slow(page, 1500)
  await startExport(page)
  await offer(page, { file: shared })
  await expect(page.getByText('Opening “shared.wav” now would stop the export.')).toBeVisible()
  await expect(page.getByText('Open “shared.wav”?')).toBeVisible(opened)
  await expect(title(page)).toHaveText('groove')
  // Here it couldn't save, as the test plays no other plugin; what counts is that it is told.
  await expect(page.getByText(/^Exporting “groove – click mix.wav”/)).toBeVisible()
  await button(page, "Don't open").click()
  await expect(page.getByText(/“shared.wav”/)).toHaveCount(0)
  expect(await calls(page)).toEqual(['discard /shared/shared.wav'])

  await slow(page, 20_000)
  await startExport(page)
  await offer(page, { file: shared })
  await slow(page, 0)
  await button(page, 'Open now').click()
  await expect(title(page)).toHaveText('shared', opened)
})

test('what cannot be opened is said, and the open song stays', async ({ page }) => {
  await android(page)
  await page.goto('/')
  await offer(page, { error: 'unsupported' })
  await expect(page.getByText(/^Pulse can't open what the other app sent/)).toBeVisible()
  await button(page, 'OK').click()
  await expect(page.getByText(/^Pulse can't open/)).toHaveCount(0)
  await openGroove(page)
  await show(page, 'Practice')
  await button(page, 'Stage view').click()
  await offer(page, { error: 'unreadable' })
  await expect(page.getByText(/^The file from the other app could not be read/)).toBeVisible()
  await button(page, 'OK').click()
  await expect(title(page)).toHaveText('groove')
  // Gone after it was offered: too late for the open song, which is saved.
  await page.keyboard.press('Escape')
  await offer(page, { file: { name: 'gone', path: '/shared/gone', size: 10 } })
  await expect(page.getByText(/“gone” could not be read/)).toBeVisible()
  await expect(page.getByRole('region', { name: 'Your songs' })).toContainText('groove')
})
