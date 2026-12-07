import { expect, test, type Page } from '@playwright/test'
import { serviceWorkerReady, trackForeignRequests } from './helpers'

/**
 * Essentia runs in the analysis worker of the production build: loaded as a URL module worker
 * under the app's CSP, and from the service-worker cache when offline (spike S1). The worker runs
 * ~2.5 MB of third-party code and no CSP applies inside it, so these tests also check that it
 * never contacts another origin (SPEC NFR-1).
 */

/** The part of src/bench/bench.ts's `window.__pulseBench` these tests use. */
interface BenchRun {
  bpm: number
  beatF?: number
  acc1?: boolean
  confidence: number | null
}
type Method = 'multifeature' | 'degara'
type BenchWindow = Window & {
  __pulseBench?: {
    runSynthetic(options: { durationSec: number; bpm?: number; method?: Method }): Promise<BenchRun>
  }
}

async function analyzeSynthetic(page: Page, method: Method): Promise<BenchRun> {
  await page.waitForFunction(() => Boolean((window as BenchWindow).__pulseBench))
  return page.evaluate(
    (m) =>
      (window as BenchWindow).__pulseBench!.runSynthetic({ durationSec: 20, bpm: 120, method: m }),
    method,
  )
}

test('analysis worker finds the tempo and beats of a synthetic track', async ({
  page,
  context,
  baseURL,
}) => {
  const foreign = trackForeignRequests(context, page, new URL(baseURL!).origin)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/bench.html')

  const multifeature = await analyzeSynthetic(page, 'multifeature')
  expect(multifeature.acc1).toBe(true)
  expect(multifeature.beatF).toBeGreaterThan(0.9)
  expect(multifeature.confidence).toBeGreaterThan(0)

  const degara = await analyzeSynthetic(page, 'degara')
  expect(degara.acc1).toBe(true)
  expect(degara.confidence).toBeNull()
  expect(errors).toEqual([])
  await page.waitForLoadState('networkidle')
  expect(foreign).toEqual([])
})

test('analysis works offline from the service-worker cache', async ({
  page,
  context,
  baseURL,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    'Service-worker offline emulation is reliable in Chromium only',
  )
  const foreign = trackForeignRequests(context, page, new URL(baseURL!).origin)
  // The app entry registers the service worker; its root scope also covers bench.html.
  await page.goto('/')
  await serviceWorkerReady(page)

  await context.setOffline(true)
  // The page, the worker script and the Essentia chunks it imports must all come from the precache.
  await page.goto('/bench.html')
  const run = await analyzeSynthetic(page, 'degara')
  expect(run.acc1).toBe(true)
  // Offline, a foreign request would fail silently; it still shows up here.
  expect(foreign).toEqual([])
})
