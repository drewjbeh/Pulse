import { expect, test, type BrowserContext, type Page } from '@playwright/test'

/**
 * SPEC NFR-1 / NFR-2: Pulse never talks to another origin, and works offline once installed.
 *
 * This test is the real enforcement of NFR-1: the CSP <meta> tag only covers the document (and
 * blob: workers and worklets), not URL-loaded workers or the service worker.
 */

/**
 * Records every request whose origin differs from the app's. Listens on the context, not the page,
 * so requests from workers and (in Chromium) the service worker are included.
 */
function trackForeignRequests(context: BrowserContext, appOrigin: string): string[] {
  const foreign: string[] = []
  context.on('request', (request) => {
    if (new URL(request.url()).origin !== appOrigin) foreign.push(request.url())
  })
  return foreign
}

/** Resolves once the service worker is active, i.e. after its install step precached the app. */
async function serviceWorkerReady(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
}

test('loads without requesting any other origin', async ({
  page,
  context,
  baseURL,
  browserName,
}) => {
  const foreign = trackForeignRequests(context, new URL(baseURL!).origin)
  page.on('websocket', (socket) => foreign.push(socket.url()))

  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Pulse', level: 1 })).toBeVisible()
  // The system check exercises workers, audio and storage APIs; wait for it to finish.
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
  await expect(page.getByRole('heading', { name: 'Compute' })).toBeVisible()
  await expect(
    page.locator('dt', { hasText: /^Module worker$/ }).locator('xpath=following-sibling::dd[1]'),
  ).toHaveText('yes')
})
