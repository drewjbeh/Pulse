import { expect, test, type Page } from '@playwright/test'
import { exportChoice, openGroove, show } from './helpers'

/** What the interface adds (SPEC §8): the views, the stage view, the loop's handles. */

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const back = (page: Page) =>
  page.evaluate(() => (window as Window & { pulseBack?: () => boolean }).pulseBack!())

test('the stage view counts in and shows the beat', async ({ page }) => {
  await page.goto('/')
  await openGroove(page)
  await button(page, 'Stage view').click()
  const stage = page.getByRole('region', { name: 'Stage view' })
  await expect(stage.getByRole('button', { name: 'Play' })).toBeFocused()
  await expect(page.locator('canvas')).toBeHidden()
  await stage.getByRole('button', { name: 'Count-in: off' }).click()
  await expect(stage.getByRole('button', { name: 'Count-in: 1 bar' })).toBeVisible()
  await stage.getByRole('button', { name: '5% slower' }).click()
  await expect(stage).toContainText('95%')

  // Every number that shows, in order, and whether it was counted in.
  await page.evaluate(() => {
    const seen: string[] = []
    Object.assign(window, { seen })
    const look = () => {
      const number = document.querySelector('.stage-view .number')
      const now = `${number?.textContent?.trim()}${number?.matches('.counting') ? ' in' : ''}`
      if (/^\d/.test(now) && now !== seen.at(-1)) seen.push(now)
      requestAnimationFrame(look)
    }
    look()
  })
  await stage.getByRole('button', { name: 'Play' }).click()
  const seen = () => page.evaluate(() => (window as unknown as { seen: string[] }).seen)
  await expect.poll(async () => (await seen()).length, { timeout: 15_000 }).toBeGreaterThan(10)
  const numbers = await seen()
  const counted = numbers.filter((number) => number.endsWith('in'))
  expect(counted).toHaveLength(4)
  expect(numbers.slice(0, 4)).toEqual(counted)
  // From the count into the song without a break: the click's accent is on every 1 of these.
  const count = numbers.map((number) => parseInt(number))
  count.slice(1).forEach((number, i) => expect(number).toBe((count[i]! % 4) + 1))
  await expect(stage.getByText(/^Bar \d+$/)).toBeVisible()

  // Escape leaves it, and the song plays on.
  await page.keyboard.press('Escape')
  await expect(stage).toHaveCount(0)
  await expect(button(page, 'Stage view')).toBeFocused()
  await expect(button(page, 'Stop')).toBeVisible()
  await expect(page.getByRole('combobox', { name: 'Count-in' })).toHaveValue('1')
})

test("Android's Back leaves what is on top first", async ({ page }) => {
  await page.goto('/')
  await button(page, 'System check').click()
  await expect(page.getByRole('dialog')).toBeVisible()
  expect(await back(page)).toBe(true)
  await expect(page.getByRole('dialog')).toBeHidden()

  await openGroove(page)
  await button(page, 'Stage view').click()
  expect(await back(page)).toBe(true)
  await expect(page.locator('canvas')).toBeVisible()
  if (await page.getByRole('tab', { name: 'Practice' }).isVisible()) {
    await show(page, 'Export')
    expect(await back(page)).toBe(true)
    await expect(page.getByRole('tab', { name: 'Practice' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  }
  await expect(page.locator('#song-title')).toBeVisible()
  expect(await back(page)).toBe(true)
  await expect(page.locator('#song-title')).toHaveCount(0)
})

test('the tabs work by keyboard', async ({ page }) => {
  await page.goto('/')
  await openGroove(page)
  const tab = (name: string) => page.getByRole('tab', { name, exact: true })
  await show(page, 'Edit')
  await tab('Edit').focus()
  await page.keyboard.press('ArrowRight')
  await expect(tab('Export')).toBeFocused()
  await expect(tab('Export')).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('tabpanel', { name: 'Export' })).toBeVisible()
  await expect(page.getByRole('tabpanel', { name: 'Edit' })).toHaveCount(0)
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByRole('tabpanel', { name: 'Edit' })).toBeVisible()
})

test("the loop's ends can be dragged, and a tap there still moves the playhead", async ({
  page,
}) => {
  await page.goto('/')
  await openGroove(page)
  await button(page, 'Loop').click()
  await expect(page.getByText(/^\s*Loop 0:0\S+\s+\(4 bars\)\s*$/)).toBeVisible()
  const box = (await page.locator('canvas').boundingBox())!
  // The whole song shows: 24 s, with the loop from beat 1 on.
  const x = (t: number) => box.x + (t / 24) * box.width
  const beat = 60 / 126
  const y = box.y + 21
  await page.mouse.move(x(beat * 17), y)
  await page.mouse.down()
  await page.mouse.move(x(beat * 25), y, { steps: 5 })
  await page.mouse.up()
  await expect(page.getByText(/^\s*Loop 0:00\S+\s+\(6 bars\)\s*$/)).toBeVisible()
  await expect(button(page, 'Loop')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.time')).toHaveText(/^0:00/)

  await page.mouse.click(x(beat * 25), y)
  await expect(page.locator('.time')).toHaveText(/^0:1[12]/)
  await expect(page.getByText(/^\s*Loop 0:00\S+\s+\(6 bars\)\s*$/)).toBeVisible()
})

test('a loop that is off is cleared by a tap elsewhere, and the next one begins there', async ({
  page,
}) => {
  await page.goto('/')
  await openGroove(page)
  const box = (await page.locator('canvas').boundingBox())!
  // The whole song shows: 24 s. Below the loop's handles.
  const tap = (t: number) => page.mouse.click(box.x + (t / 24) * box.width, box.y + box.height / 2)
  const text = page.getByText(/^\s*Loop (off: )?0:\S+\s+\(4 bars\)\s*$/)
  await button(page, 'Loop').click()
  await expect(text).toHaveText(/Loop 0:00/)
  // On, it stays, wherever the tap is.
  await tap(12)
  await expect(page.locator('.time')).toHaveText(/^0:1[12]/)
  await expect(text).toHaveText(/Loop 0:00/)
  await button(page, 'Loop').click()
  await expect(text).toHaveText(/Loop off: 0:00/)
  await tap(4)
  await expect(page.locator('.time')).toHaveText(/^0:0[34]/)
  await expect(text).toHaveText(/Loop off: 0:00/)
  await tap(12.5)
  await expect(text).toHaveCount(0)
  await button(page, 'Loop').click()
  await expect(text).toHaveText(/Loop 0:1[12]/)
})

test('a re-analysis is told where the user is by then', async ({ page }) => {
  // Slow enough to be somewhere else before it is done.
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
      const send = () => (post as (...args: unknown[]) => void).apply(this, args)
      if ((window as Window & { slow?: boolean }).slow) setTimeout(send, 2000)
      else send()
    } as typeof post
  })
  await page.goto('/')
  await openGroove(page)
  await page.evaluate(() => Object.assign(window, { slow: true }))
  await show(page, 'Edit', 'Analysis')
  await button(page, 'Re-analyze').click()
  await show(page, 'Export')
  await expect(page.getByText(/^Analyzing again: /)).toBeVisible()
  const done = page.locator('.alerts').getByText(/^Re-analyzed with/)
  await expect(done).toBeVisible({ timeout: 60_000 })
  await expect(page.getByText(/^Analyzing again: /)).toHaveCount(0)
  // Seen in its own place, it isn't said twice.
  await show(page, 'Edit', 'Analysis')
  await expect(page.getByRole('status').getByText(/^Re-analyzed with/)).toBeVisible()
  await expect(done).toHaveCount(0)
})

test('the export panel says how long and how large the file will be', async ({ page }) => {
  await page.goto('/')
  await openGroove(page)
  await show(page, 'Export')
  await expect(page.getByText('0:24 long, about 4 MB')).toBeVisible()
  await exportChoice(page, 'MP3').check()
  await page.getByRole('combobox', { name: 'Quality' }).selectOption('128')
  await expect(page.getByText('0:24 long, about 390 KB')).toBeVisible()
  await exportChoice(page, 'MIDI').check()
  await expect(page.getByText('0:24 long', { exact: true })).toBeVisible()
})
