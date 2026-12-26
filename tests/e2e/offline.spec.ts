import { expect, test, type Page } from '@playwright/test'
import { exportChoice, openGroove, serviceWorkerReady, show, trackForeignRequests } from './helpers'

/**
 * SPEC NFR-1 / NFR-2: Pulse never talks to another origin, and works offline once installed.
 *
 * This test is the real enforcement of NFR-1: the CSP <meta> tag only covers the document (and
 * blob: workers and worklets), not URL-loaded workers or the service worker.
 */

test('loads without requesting any other origin', async ({
  page,
  context,
  baseURL,
  browserName,
}) => {
  const foreign = trackForeignRequests(context, page, new URL(baseURL!).origin)

  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Pulse', level: 1 })).toBeVisible()
  // The system check exercises workers, audio and storage APIs; wait for it to finish.
  await page.getByRole('button', { name: 'System check' }).click()
  await expect(page.getByRole('heading', { name: 'Compute' })).toBeVisible()
  // Only Chromium reports service-worker network events; wait for its precache to complete.
  if (browserName === 'chromium') await serviceWorkerReady(page)
  await page.waitForLoadState('networkidle')
  expect(foreign).toEqual([])
})

test('system check runs a module worker', async ({ page }) => {
  await page.goto('/')
  const workerRow = page
    .locator('dt', { hasText: /^Module worker$/ })
    .locator('xpath=following-sibling::dd[1]')
  await expect(workerRow).toHaveText('yes')
})

test('keeps working offline after the first visit', async ({ page, context, browserName }) => {
  test.skip(
    browserName !== 'chromium',
    'Service-worker offline emulation is reliable in Chromium only',
  )

  await page.goto('/')
  await serviceWorkerReady(page)

  await context.setOffline(true)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Pulse', level: 1 })).toBeVisible()
  // The worker script must come from the precache too, or the system check can't finish.
  await page.getByRole('button', { name: 'System check' }).click()
  await expect(page.getByRole('heading', { name: 'Compute' })).toBeVisible()
  await expect(
    page.locator('dt', { hasText: /^Module worker$/ }).locator('xpath=following-sibling::dd[1]'),
  ).toHaveText('yes')
})

/** What fails to load, and errors nobody handled. */
function trackFailures(page: Page): string[] {
  const failures: string[] = []
  page.on('requestfailed', (request) => failures.push(request.url()))
  page.on('pageerror', (error) => failures.push(error.message))
  return failures
}

test('works offline right after the first visit, without a reload', async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'as above')
  await page.addInitScript(() => Object.assign(window, { showSaveFilePicker: undefined }))
  await page.goto('/')
  await serviceWorkerReady(page)
  await context.setOffline(true)
  await openGroove(page)
  // Loaded only now: the stretcher, by the page itself, …
  await page.getByRole('button', { name: '5% slower' }).click()
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(page.locator('.time')).toHaveText(/^0:0[1-9]/, { timeout: 10_000 })
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  // … and the export worker with the MP3 encoder.
  await show(page, 'Export')
  await exportChoice(page, 'MP3').check()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  expect((await download).suggestedFilename()).toBe('groove – click mix – 95%.mp3')
})

test('every step from opening to export works offline', async ({
  page,
  context,
  baseURL,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'as above')
  await page.addInitScript(() => Object.assign(window, { showSaveFilePicker: undefined }))
  const foreign = trackForeignRequests(context, page, new URL(baseURL!).origin)
  await page.goto('/')
  await serviceWorkerReady(page)
  await context.setOffline(true)
  await page.reload()
  const failures = trackFailures(page)

  await openGroove(page)
  await expect(page.getByText('Saved on this device')).toBeVisible()
  // Slower than the original: the stretcher in the worklet.
  for (let i = 0; i < 5; i++) await page.getByRole('button', { name: '5% slower' }).click()
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(page.locator('.time')).toHaveText(/^0:0[2-9]/, { timeout: 15_000 })
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  // The export worker with its stretchers, and the MP3 encoder.
  await show(page, 'Export')
  await exportChoice(page, 'MP3').check()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  expect((await download).suggestedFilename()).toBe('groove – click mix – 75%.mp3')

  // The saved song after a new start.
  await page.reload()
  const row = page.getByRole('region', { name: 'Your songs' }).getByRole('listitem')
  await row.getByRole('button').first().click()
  await expect(page.locator('#song-title')).toHaveText('groove', { timeout: 30_000 })
  await expect(page.locator('.speed output')).toHaveText('75%')
  expect(failures).toEqual([])
  expect(foreign).toEqual([])
})
