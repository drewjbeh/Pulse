import { expect, test } from '@playwright/test'
import { serviceWorkerReady, trackForeignRequests } from './helpers'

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
