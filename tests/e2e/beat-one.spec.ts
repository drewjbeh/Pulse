import { expect, test, type Page } from '@playwright/test'
import { openGroove, show } from './helpers'

/** Beat 1 by hand (SPEC FR-E8). The groove is in 4/4 throughout. */

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const which = (page: Page) => page.getByRole('group', { name: 'Which beat' })
const uneven = (page: Page) => page.getByRole('group', { name: 'Uneven bars' })
const undoTitle = (page: Page, title: string | RegExp) =>
  expect(button(page, 'Undo')).toHaveAttribute('title', title)

/** Steps through the beats by button until this one. */
async function goTo(page: Page, name: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    if ((await which(page).textContent())?.includes(`${name} at`)) return
    await button(page, 'Next beat').click()
  }
  throw new Error(`no ${name}`)
}

test('beat 1 set and removed, and the later bars follow', async ({ page }) => {
  await page.goto('/')
  await openGroove(page)
  await show(page, 'Edit', 'Bars')
  await expect(uneven(page)).toBeHidden()

  // A bar in two, and joined again.
  await goTo(page, 'Bar 3, beat 3')
  await button(page, 'Make it beat 1').click()
  await undoTitle(page, 'Undo Set beat 1')
  await expect(which(page)).toContainText('Bar 4, beat 1')
  await expect(which(page)).toContainText('in a bar of 2')
  await expect(uneven(page)).toContainText('2 uneven bars')
  await button(page, 'Not beat 1').click()
  await expect(which(page)).toContainText('Bar 3, beat 3')
  await expect(uneven(page)).toBeHidden()

  // An odd bar: everything after it shifts along, or is counted anew.
  await button(page, 'Make it beat 1').click()
  await goTo(page, 'Bar 5, beat 1')
  await button(page, 'Later bars one beat later').click()
  await expect(which(page)).toContainText('Bar 4, beat 3')
  await expect(uneven(page)).toContainText('2 uneven bars')
  await button(page, 'Previous uneven bar').click()
  await expect(which(page)).toContainText('Bar 4, beat 1')
  await button(page, 'Count').click()
  await expect(uneven(page)).toContainText('1 uneven bar')
  await expect(button(page, 'Undo')).toHaveAttribute('title', /^Undo Bars of 4\/4 from 0:/)

  // From here on in 3.
  await page.getByLabel('Meter from here').selectOption('3/4')
  await button(page, 'Count').click()
  await goTo(page, 'Bar 5, beat 3')
  await button(page, 'Next beat').click()
  await expect(which(page)).toContainText('Bar 6, beat 1')
  await show(page, 'Edit', 'Sections')
  await expect(page.getByLabel(/^Meter of section/)).toHaveCount(2)
  await expect(page.getByLabel('Meter of section 2')).toHaveValue('3/4')
})

test('tapping beats at the waveform, in both modes, and by keyboard', async ({ page }) => {
  await page.goto('/')
  await openGroove(page)
  for (const [mode, bar] of [
    [/^Fixed grid/, 3],
    [/^Follow/, 7],
  ] as const) {
    await show(page, 'Edit', 'Tempo')
    await page.getByRole('radio', { name: mode }).check()
    await show(page, 'Edit', 'Bars')
    await page.getByRole('radio', { name: 'Beat 1', exact: true }).check()

    // The chosen beat is in the middle once it was scrolled to, unless the song begins there.
    const canvas = page.locator('canvas').last()
    const box = (await canvas.boundingBox())!
    await goTo(page, `Bar ${bar}, beat 2`)
    for (let i = 0; i < 4; i++) await button(page, 'Zoom in').click()
    await button(page, 'Next beat').click()
    await canvas.click({ position: { x: box.width / 2, y: box.height / 2 } })
    await undoTitle(page, 'Undo Set beat 1')
    await expect(which(page)).toContainText(`Bar ${bar + 1}, beat 1`)
    await expect(uneven(page)).toContainText('2 uneven bars')
    await canvas.click({ position: { x: box.width / 2, y: box.height / 2 } })
    await undoTitle(page, 'Undo Remove beat 1')

    // Keyboard: to the next beat, and 1.
    await canvas.press('ArrowRight')
    await expect(which(page)).toContainText(`Bar ${bar}, beat 4`)
    await canvas.press('1')
    await expect(which(page)).toContainText(`Bar ${bar + 1}, beat 1`)
    await button(page, 'Undo').click()
    await button(page, 'Whole song').click()
  }
})

test('a chosen beat stays chosen through edits, and is said', async ({ page }) => {
  await page.goto('/')
  await openGroove(page)
  await show(page, 'Edit', 'Bars')
  await goTo(page, 'Bar 3, beat 3')
  const said = page.getByRole('status').filter({ hasText: /^Bar \d+, beat \d/ })
  await expect(said).toContainText('Bar 3, beat 3')
  await button(page, 'Make it beat 1').click()
  await expect(said).toContainText('Bar 4, beat 1')
  await button(page, 'Undo').click()
  await expect(which(page)).toContainText('Bar 3, beat 3')
  await button(page, 'Redo').click()
  await expect(which(page)).toContainText('Bar 4, beat 1')

  // The meter picked for the next count is for that one only.
  const meter = page.getByLabel('Meter from here')
  await meter.selectOption('3/4')
  await button(page, 'Next beat').click()
  await expect(meter).toHaveValue('3/4')
  await button(page, 'Undo').click()
  await meter.selectOption('4/4')
  await button(page, 'Count').click()
  await expect(meter).toHaveValue('4/4')
})

test('while the song plays, a button acts on the beat it was pressed at', async ({ page }) => {
  await page.goto('/')
  await openGroove(page)
  await show(page, 'Edit', 'Bars')
  await button(page, 'Play').click()
  await expect(button(page, 'Stop')).toBeVisible()
  const tool = page.getByRole('button', { name: /^(Make it|Not) beat 1$/ })
  await tool.hover()
  await page.mouse.down()
  const pressed = await which(page).textContent()
  await page.waitForTimeout(1500)
  expect(await which(page).textContent()).toBe(pressed) // it no longer runs along
  await expect(button(page, 'Undo')).toBeDisabled()
  await page.mouse.up()
  // Once it is done, the tools run along again: the next press is for the beat then.
  await undoTitle(page, /^Undo (Set|Remove) beat 1$/)
  const place = (text: string | null) => / at (\S+)/.exec(text ?? '')?.[1]
  await expect.poll(async () => place(await which(page).textContent())).not.toBe(place(pressed))

  // Let go beside the button: nothing happens, and the tools go on.
  await tool.hover()
  await page.mouse.down()
  const letGo = await which(page).textContent()
  await page.mouse.move(2, 2)
  await page.mouse.up()
  await expect.poll(async () => place(await which(page).textContent())).not.toBe(place(letGo))

  // A beat the user went to stays chosen when the song stops, until it plays again.
  await button(page, 'Previous beat').click()
  const chosen = await which(page).textContent()
  await button(page, 'Stop').click()
  expect(await which(page).textContent()).toBe(chosen)
  await button(page, 'Play').click()
  await expect.poll(() => which(page).textContent()).not.toBe(chosen)
})

test('the key 1 changes the beat the panel names, chosen or not', async ({ page }) => {
  await page.goto('/')
  await openGroove(page)
  await show(page, 'Edit', 'Bars')
  await page.getByRole('radio', { name: 'Beat 1', exact: true }).check()
  // Where the song begins; WebKit finds a pickup there.
  const down = (await which(page).textContent())!.includes('beat 1 at')
  await page.locator('canvas').last().press('1')
  await undoTitle(page, down ? 'Undo Remove beat 1' : 'Undo Set beat 1')
})

test('going to a beat keeps a loop that is off; keys of the browser stay its own', async ({
  page,
}) => {
  await page.goto('/')
  await openGroove(page)
  await show(page, 'Edit', 'Bars')
  await goTo(page, 'Bar 3, beat 2')
  await page.getByRole('radio', { name: 'Beat 1', exact: true }).check()
  const canvas = page.locator('canvas').last()
  await canvas.press('Control+1')
  await canvas.press('Alt+ArrowRight')
  await expect(which(page)).toContainText('Bar 3, beat 2')
  await expect(button(page, 'Undo')).toBeDisabled()
  await expect(canvas).toHaveAttribute('aria-label', /1 changes it/)
})

test('beats too close to pick: the first tap zooms in', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 })
  await page.goto('/')
  await openGroove(page)
  await show(page, 'Edit', 'Bars')
  await page.getByRole('radio', { name: 'Beat 1', exact: true }).check()
  const canvas = page.locator('canvas').last()
  const box = (await canvas.boundingBox())!
  await canvas.click({ position: { x: box.width / 2, y: box.height / 2 } })
  await expect(button(page, 'Undo')).toBeDisabled()
  await canvas.click({ position: { x: box.width / 2, y: box.height / 2 } })
  await expect(button(page, 'Undo')).toBeEnabled()
  await expect(button(page, 'Undo')).toHaveAttribute('title', /^Undo (Set|Remove) beat 1$/)
})
