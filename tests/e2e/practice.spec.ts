import { expect, test, type Page } from '@playwright/test'
import { calibrated, measureAlignment } from '../../src/core/audio/alignment'
import { renderDrumTrack } from '../../src/core/audio/synth'
import type { Timeline } from '../../src/core/practice/timeline'
import type { PracticeMessage, PracticeReply } from '../../src/playback/protocol'
import { openGroove, show } from './helpers'

/**
 * Practice playback (SPEC §4.4) in the production build: the shipped worklet rendered offline
 * (the plan's sync test), and the transport by what it asks the worklet to play.
 */

type Sent = PracticeMessage & { type: 'play' | 'change' | 'stop' }
interface Hooks {
  /** The type of every message, in order. */
  all: string[]
  sent: PracticeMessage[]
  worklet: string
  module: WebAssembly.Module
  resumeDelay: number
}

/** Records what the page tells the worklet, and can make the audio slow to start. */
const hook = (page: Page) =>
  page.addInitScript(() => {
    const hooks = { sent: [], all: [], worklet: '', resumeDelay: 0 } as unknown as Hooks
    Object.assign(window, { hooks })
    const post = MessagePort.prototype.postMessage
    MessagePort.prototype.postMessage = function (message: PracticeMessage, ...rest: unknown[]) {
      hooks.all.push(message?.type)
      if (message?.type === 'init') hooks.module = message.module
      if (['play', 'change', 'stop'].includes(message?.type)) hooks.sent.push(message)
      return post.apply(this, [message, ...rest] as unknown as Parameters<typeof post>)
    }
    const add = AudioWorklet.prototype.addModule
    AudioWorklet.prototype.addModule = function (url, ...rest) {
      hooks.worklet = String(url)
      return add.call(this, url, ...rest)
    }
    const resume = AudioContext.prototype.resume
    AudioContext.prototype.resume = async function () {
      await new Promise((resolve) => setTimeout(resolve, hooks.resumeDelay))
      return resume.call(this)
    }
  })

const sent = (page: Page, type?: Sent['type']) =>
  page.evaluate(
    (type) =>
      (window as unknown as { hooks: Hooks }).hooks.sent
        .filter((message) => !type || message.type === type)
        .map((message) =>
          'countIn' in message && message.countIn
            ? { ...message, countIn: [...message.countIn.frames] }
            : message,
        ),
    type,
  ) as Promise<
    { type: string; from: number; speed: number; loop: Timeline['loop']; countIn?: number[] }[]
  >
const slowStart = (page: Page, ms: number) =>
  page.evaluate((ms) => {
    ;(window as unknown as { hooks: Hooks }).hooks.resumeDelay = ms
  }, ms)

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const playhead = async (page: Page) => {
  const [minutes, seconds] = (await page.locator('.time').textContent())!.split(':')
  return Number(minutes) * 60 + Number(seconds)
}

for (const speed of [0.5, 0.75, 1])
  test(`the shipped worklet keeps clicks and music together at ${speed}`, async ({ page }) => {
    await hook(page)
    await page.goto('/')
    await openGroove(page)
    await expect
      .poll(() =>
        page.evaluate(() => Boolean((window as unknown as { hooks: Hooks }).hooks.module)),
      )
      .toBe(true)

    const rate = 44_100
    const track = renderDrumTrack({
      bpm: 120,
      durationSec: 6,
      sampleRate: rate,
      offbeatHats: false,
    })
    const source = measureAlignment(track.samples, rate, track.beats)
    const seconds = 6 / speed + 0.5
    const result = await page.evaluate(
      async ({ samples, beats, speed, rate, seconds }) => {
        const { worklet, module } = (window as unknown as { hooks: Hooks }).hooks
        const context = new OfflineAudioContext(3, Math.ceil(seconds * rate), rate)
        await context.audioWorklet.addModule(worklet)
        const node = new AudioWorkletNode(context, 'pulse-practice', {
          numberOfInputs: 0,
          numberOfOutputs: 2,
          outputChannelCount: [2, 1],
        })
        const merger = context.createChannelMerger(3)
        const splitter = context.createChannelSplitter(2)
        node.connect(splitter, 0)
        splitter.connect(merger, 0, 0)
        splitter.connect(merger, 1, 1)
        node.connect(merger, 1, 2)
        merger.connect(context.destination)
        const reports: PracticeReply[] = []
        const report = (type: PracticeReply['type']) =>
          new Promise<void>((resolve) => {
            node.port.onmessage = (event: MessageEvent<PracticeReply>) => {
              reports.push(event.data)
              if (event.data.type === type) resolve()
            }
          })
        const send = (message: PracticeMessage) => node.port.postMessage(message)
        const ready = report('ready')
        send({ type: 'init', module, channels: 2 })
        await ready
        const song = Int16Array.from(samples)
        const impulse = Float32Array.of(1)
        send({ type: 'song', channels: [song, song.slice()] })
        send({
          type: 'clicks',
          clicks: {
            frames: Float64Array.from(beats, (t) => Math.round(t * rate)),
            kinds: new Uint8Array(beats.length),
          },
        })
        send({
          type: 'sound',
          samples: { accent: impulse, normal: impulse },
          levels: { downbeat: 0, beat: 0, subdivision: 0 },
        })
        send({ type: 'play', id: 1, from: 0, speed, loop: null })
        // The messages reach the audio thread before it renders.
        await new Promise((resolve) => setTimeout(resolve, 200))
        const planned = report('run')
        const rendered = await context.startRendering()
        await planned
        const [left, right, click] = [0, 1, 2].map((c) => rendered.getChannelData(c))
        return {
          clicks: [...click!.entries()].filter(([, v]) => v > 0.5).map(([frame]) => frame),
          music: Array.from(left!, (v) => Math.round(v * 32767)),
          same: left!.every((v, i) => v === right![i]),
          reports,
        }
      },
      {
        samples: Array.from(track.samples, (v) => Math.round(v * 32767)),
        beats: track.beats,
        speed,
        rate,
        seconds,
      },
    )
    const run = result.reports.find((report) => report.type === 'run') as { timeline: Timeline }
    const { start } = run.timeline
    expect(result.reports.filter((report) => /error|starved/.test(report.type))).toEqual([])
    expect(result.same).toBe(true)
    // Within 5 ms, says the plan; here to the sample.
    expect(result.clicks.length).toBe(track.beats.length)
    result.clicks.forEach((frame, i) =>
      expect(Math.abs(frame - start - (track.beats[i]! / speed) * rate)).toBeLessThan(2),
    )
    const music = Float32Array.from(result.music, (v) => v / 32767)
    const expected = track.beats.map((t) => start / rate + t / speed)
    const alignment = calibrated(measureAlignment(music, rate, expected), source)
    expect(alignment.matched, `${speed}`).toBe(alignment.expected)
    expect(Math.abs(alignment.medianMs), `${speed}`).toBeLessThan(10)
    expect(alignment.p95AbsMs, `${speed}`).toBeLessThan(20)
  })

test('pressing Play twice while the audio starts plays the song once', async ({ page }) => {
  await hook(page)
  await page.goto('/')
  await openGroove(page)
  await slowStart(page, 300)
  await button(page, 'Play').dblclick()
  await expect(button(page, 'Stop')).toBeVisible()
  expect((await sent(page, 'play')).length).toBe(1)
})

test('a place chosen while the audio starts is where it plays from', async ({ page }) => {
  await hook(page)
  await page.goto('/')
  await openGroove(page)
  await slowStart(page, 1500)
  const waveform = page.locator('canvas')
  const { width, height } = (await waveform.boundingBox())!
  await button(page, 'Play').click()
  await waveform.click({ position: { x: width * 0.75, y: height / 2 } })
  await expect(button(page, 'Stop')).toBeVisible()
  const [play] = await sent(page, 'play')
  expect(play!.from / 44_100).toBeGreaterThan(10)
})

test('loops, slows down and counts in', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await hook(page)
  await page.goto('/')
  await openGroove(page)
  const bar = (4 * 60) / 126

  await button(page, 'Loop').click()
  await expect(button(page, 'Loop')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText(/^\s*Loop 0:0\S+\s+\(4 bars\)\s*$/)).toBeVisible()
  await page.getByRole('combobox', { name: 'Count-in' }).selectOption('1')
  await button(page, '5% slower').click()
  await page.keyboard.press(',')
  await expect(page.locator('.speed output')).toHaveText('90%')
  await expect(page.locator('.readout')).toContainText(/113\.\d BPM\s+90% of 12[56]\.\d BPM/)

  await button(page, 'Play').click()
  await expect(button(page, 'Stop')).toBeVisible()
  const [play] = await sent(page, 'play')
  expect(play!.speed).toBe(0.9)
  expect(play!.from).toBe(play!.loop!.start)
  expect((play!.loop!.end - play!.loop!.start) / 44_100).toBeCloseTo(4 * bar, 1)
  expect(play!.countIn!.length).toBe(4)
  expect((play!.from - play!.countIn![0]!) / 44_100).toBeCloseTo(bar, 1)

  // The playhead waits for the count-in, then moves through the loop.
  const start = await playhead(page)
  await expect.poll(() => playhead(page), { timeout: 15_000 }).toBeGreaterThan(start + 0.5)

  // While it plays: a new speed and the loop off take effect without a new start.
  await page.keyboard.press('.')
  await page.keyboard.press('l')
  await expect(button(page, 'Loop')).toHaveAttribute('aria-pressed', 'false')
  await expect
    .poll(async () => (await sent(page, 'change')).at(-1))
    .toMatchObject({
      speed: 0.95,
      loop: null,
    })
  expect((await sent(page, 'play')).length).toBe(1)
  await button(page, 'Stop').click()
  expect(await playhead(page)).toBeGreaterThan(start)
  expect(errors).toEqual([])
})

test('loops the selection, and wraps around', async ({ page }) => {
  await hook(page)
  await page.goto('/')
  await openGroove(page)
  const loopABar = async () => {
    await show(page, 'Edit')
    await page.getByRole('radio', { name: 'Select range' }).check()
    await button(page, 'Whole song').click()
    const box = (await page.locator('canvas').boundingBox())!
    const y = box.y + box.height / 2
    await page.mouse.move(box.x + box.width * 0.5, y)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.53, y, { steps: 4 })
    await page.mouse.up()
    await button(page, 'Loop selection').click()
    await show(page, 'Practice')
  }
  await loopABar()
  await expect(page.getByText(/^\s*Loop 0:1\S+\s+\(1 bar\)\s*$/)).toBeVisible()

  // The loop can also be moved without a pointer, and back.
  await button(page, '4 bars from here').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText(/^\s*Loop 0:0\S+\s+\(4 bars\)\s*$/)).toBeVisible()
  await loopABar()

  await button(page, 'Play').click()
  await expect(button(page, 'Stop')).toBeVisible()
  const [play] = await sent(page, 'play')
  const [from, to] = [play!.loop!.start / 44_100, play!.loop!.end / 44_100]
  // A bar takes 1.9 s: watch it for longer than that.
  const seen: number[] = []
  for (let i = 0; i < 30; i++) {
    seen.push(await playhead(page))
    await page.waitForTimeout(100)
  }
  expect(Math.min(...seen)).toBeGreaterThan(from - 0.02)
  expect(Math.max(...seen)).toBeLessThan(to + 0.02)
  expect(seen.some((t, i) => i > 0 && t < seen[i - 1]! - 1)).toBe(true)
})

test('quick speed changes, a seek and a re-analysis keep their place', async ({ page }) => {
  await hook(page)
  await page.goto('/')
  await openGroove(page)
  await button(page, 'Play').click()
  await expect.poll(() => playhead(page), { timeout: 15_000 }).toBeGreaterThan(3)
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press(',')
    await page.waitForTimeout(40)
    expect(await playhead(page)).toBeGreaterThan(2.9)
  }
  await expect(page.locator('.speed output')).toHaveText('60%')
  await page.waitForTimeout(1000)
  expect(await playhead(page)).toBeGreaterThan(3)
  expect((await sent(page, 'play')).length).toBe(1)
  expect((await sent(page, 'change')).at(-1)!.speed).toBe(0.6)

  // A seek while it plays, then the whole song again after a re-analysis freed the audio.
  const waveform = page.locator('canvas')
  const { width, height } = (await waveform.boundingBox())!
  await waveform.click({ position: { x: width * 0.75, y: height / 2 } })
  await expect.poll(() => playhead(page)).toBeGreaterThan(18.2)
  await show(page, 'Edit', 'Analysis')
  await button(page, 'Re-analyze').click()
  await expect(page.getByText(/Re-analyzed with/)).toBeVisible({ timeout: 60_000 })
  await show(page, 'Practice')
  await button(page, 'Play').click()
  await expect(button(page, 'Stop')).toBeVisible()
  const types = await page.evaluate(() =>
    (window as unknown as { hooks: Hooks }).hooks.all.filter((type) =>
      ['song', 'unload', 'sound'].includes(type),
    ),
  )
  expect(types).toEqual(['sound', 'song', 'unload', 'song'])
})
