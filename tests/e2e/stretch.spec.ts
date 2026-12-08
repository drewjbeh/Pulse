import { expect, test } from '@playwright/test'
import { trackForeignRequests } from './helpers'

/**
 * Spike S2 plumbing: every time-stretch engine loads under the app's CSP (same-origin worklet
 * modules, WASM compiled under 'wasm-unsafe-eval'), renders audible output at 50% speed, and
 * keeps the stretched beats near where the click would play them. The spike measures the exact
 * numbers; this only guards that the setup keeps working.
 *
 * The bounds sit well inside the detector's ±60 ms search window (so they can fail), and a few
 * ms outside the worst engine measured on desktop (spike S2: Signalsmith "cheaper" kicks +13 ms,
 * Rubber Band R2 -7 ms at 50%). Output before the start time means an engine ignored it.
 */

const MAX_MEDIAN_MS = 10
const MAX_GROUP_MEDIAN_MS = 18
const MAX_P95_MS = 20
const MAX_PRE_ROLL_PEAK = 0.01

const ENGINES = [
  'signalsmith',
  'signalsmith-cheaper',
  'signalsmith-split',
  'signalsmith-short',
  'rubberband-faster',
  'rubberband-finer',
] as const

interface OfflineRun {
  peak: number
  preRollPeak: number
  errors: string[]
  alignment: {
    matched: string
    medianMs: number
    kickMedianMs: number
    snareMedianMs: number
    p95AbsMs: number
  }
}
type StretchWindow = Window & {
  __pulseStretch?: {
    renderOffline(options: {
      engine: string
      speed: number
      durationSec: number
    }): Promise<OfflineRun>
  }
}

test('every engine renders stretched audio aligned with the beat', async ({
  page,
  context,
  baseURL,
}) => {
  const foreign = trackForeignRequests(context, page, new URL(baseURL!).origin)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/stretch.html')
  await page.waitForFunction(() => Boolean((window as StretchWindow).__pulseStretch))

  for (const engine of ENGINES) {
    const run = await page.evaluate(
      (e) =>
        (window as StretchWindow).__pulseStretch!.renderOffline({
          engine: e,
          speed: 0.5,
          durationSec: 6,
        }),
      engine,
    )
    expect(run.errors, engine).toEqual([])
    expect(run.peak, engine).toBeGreaterThan(0.1)
    expect(run.preRollPeak, engine).toBeLessThan(MAX_PRE_ROLL_PEAK)
    const { alignment } = run
    const [matched, expected] = alignment.matched.split('/').map(Number)
    expect(matched, engine).toBe(expected)
    expect(Math.abs(alignment.medianMs), engine).toBeLessThan(MAX_MEDIAN_MS)
    expect(Math.abs(alignment.kickMedianMs), engine).toBeLessThan(MAX_GROUP_MEDIAN_MS)
    expect(Math.abs(alignment.snareMedianMs), engine).toBeLessThan(MAX_GROUP_MEDIAN_MS)
    expect(alignment.p95AbsMs, engine).toBeLessThan(MAX_P95_MS)
  }
  expect(errors).toEqual([])
  await page.waitForLoadState('networkidle')
  expect(foreign).toEqual([])
})
