import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { RubberBandInterface } from 'rubberband-wasm'
import { beforeAll, describe, expect, it } from 'vitest'
import { calibrated, measureAlignment, median } from '../audio/alignment'
import { renderDrumTrack } from '../audio/synth'
import type { ClickEvent } from '../click/events'
import { packClicks } from './clicks'
import { PracticeEngine, type EngineEvent } from './engine'
import { Stretcher } from './stretcher'
import { sourceAt, withRun, type LoopFrames, type Timeline } from './timeline'

/** The engine as the worklet runs it, 128 frames at a time, with the real Rubber Band. */

const RATE = 44_100
const BLOCK = 128
/** One sample long, so each click shows as one sample at its exact frame. */
const IMPULSE = { accent: Float32Array.of(1), normal: Float32Array.of(0.5) }
const LEVELS = { downbeat: 0, beat: 0, subdivision: 0 }

let module: WebAssembly.Module
beforeAll(async () => {
  const path = createRequire(import.meta.url).resolve('rubberband-wasm/dist/rubberband.wasm')
  module = await WebAssembly.compile(readFileSync(path))
})

const toInt16 = (samples: Float32Array) =>
  Int16Array.from(samples, (v) => Math.round(Math.max(-1, Math.min(1, v)) * 32767))

const eventsAt = (times: readonly number[]): ClickEvent[] =>
  times.map((t, i) => ({ t, kind: i % 4 ? 'beat' : 'downbeat' }))

async function setup(song: Float32Array, events: ClickEvent[] = []) {
  const rb = await RubberBandInterface.initialize(module)
  const reports: EngineEvent[] = []
  const engine = new PracticeEngine(
    RATE,
    1,
    [new Stretcher(rb, RATE, 1), new Stretcher(rb, RATE, 1)],
    (event) => reports.push(event),
  )
  engine.setSong([toInt16(song)])
  engine.setClicks(packClicks(events, RATE))
  engine.setSound(IMPULSE, LEVELS)
  let frame = 0
  const music: Float32Array[] = []
  const click: Float32Array[] = []
  const concat = (parts: Float32Array[]) => {
    const out = new Float32Array(parts.length * BLOCK)
    parts.forEach((part, i) => out.set(part, i * BLOCK))
    return out
  }
  return {
    engine,
    reports,
    get frame() {
      return frame
    },
    render(seconds: number) {
      for (const end = frame + seconds * RATE; frame < end; frame += BLOCK) {
        const m = new Float32Array(BLOCK)
        const c = new Float32Array(BLOCK)
        engine.render([m], c, frame)
        music.push(m)
        click.push(c)
      }
    },
    get music() {
      return concat(music)
    },
    /** Frames and heights of the clicks. */
    get clicks() {
      return [...concat(click).entries()].filter(([, v]) => v !== 0)
    },
    get runs(): Timeline[] {
      return reports.flatMap((report) => (report.type === 'run' ? [report.timeline] : []))
    },
  }
}

const sine = (seconds: number, hz = 220) =>
  Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) =>
    Math.sin((2 * Math.PI * hz * i) / RATE),
  )

/** The largest jump between neighbouring samples. */
function maxStep(samples: Float32Array, from: number, to: number) {
  let max = 0
  for (let i = from + 1; i < to; i++) max = Math.max(max, Math.abs(samples[i]! - samples[i - 1]!))
  return max
}

const loopOf = (start: number, end: number): LoopFrames => ({
  start: Math.round(start * RATE),
  end: Math.round(end * RATE),
})

describe('PracticeEngine', () => {
  // The plan's sync test: clicks within 5 ms of where they belong, the music within spike S2's
  // bounds of the clicks. The long track shows that the two don't drift apart.
  it.each([
    [0.5, 20],
    [0.75, 20],
    [0.85, 120],
    [1, 20],
    [1.25, 20],
  ])(
    'keeps click and music together at %f speed',
    async (speed, durationSec) => {
      const track = renderDrumTrack({ bpm: 120, durationSec, sampleRate: RATE, offbeatHats: false })
      const run = await setup(track.samples, eventsAt(track.beats))
      run.engine.play({ id: 1, from: 0, speed, loop: null })
      run.render(durationSec / speed + 1)
      const { start } = run.runs[0]!

      expect(run.clicks.length).toBe(track.beats.length)
      run.clicks.forEach(([frame], i) => {
        expect(Math.abs(frame - start - (track.beats[i]! / speed) * RATE)).toBeLessThanOrEqual(1.5)
      })

      const expected = track.beats.map((t) => start / RATE + t / speed)
      const result = calibrated(
        measureAlignment(run.music, RATE, expected),
        measureAlignment(track.samples, RATE, track.beats),
      )
      expect(result.matched).toBe(result.expected)
      const group = (parity: number) =>
        median(
          result.beatOffsetsMs
            .filter((v): v is number => v !== null)
            .filter((_, i) => i % 2 === parity),
        )
      expect(Math.abs(result.medianMs)).toBeLessThan(10)
      expect(Math.abs(group(0))).toBeLessThan(18)
      expect(Math.abs(group(1))).toBeLessThan(18)
      expect(result.p95AbsMs).toBeLessThan(20)
      expect(
        run.music
          .subarray(0, Math.max(0, start - Math.round(0.15 * RATE)))
          .every((v) => Math.abs(v) < 0.01),
      ).toBe(true)
      expect(run.reports.some((report) => report.type === 'starved')).toBe(false)
      expect(run.reports.at(-1)).toEqual({ type: 'ended', id: 1 })
    },
    30_000,
  )

  it('paces the priming over the lead', async () => {
    const run = await setup(sine(4))
    run.engine.play({ id: 1, from: 0, speed: 0.5, loop: null })
    run.render(1)
    const primed = run.reports.find((report) => report.type === 'primed')
    expect(primed).toMatchObject({ late: false })
    expect(primed).toHaveProperty('steps')
    expect((primed as { steps: number }).steps).toBeLessThan(20)
  })

  it('plays the song unprocessed at full speed', async () => {
    const song = sine(2)
    const run = await setup(song)
    run.engine.play({ id: 1, from: 1000, speed: 1, loop: null })
    run.render(1)
    const { start } = run.runs[0]!
    for (let i = 200; i < 20_000; i += 97)
      expect(run.music[start + i]).toBeCloseTo(song[1000 + i]!, 3)
  })

  it.each([1, 0.7])('loops without a step, a gap or a lost click at %f speed', async (speed) => {
    // The loop's length is no whole number of sine periods: a hard cut would step by up to 1.
    const beats = [0.5, 1, 1.5013, 2]
    const run = await setup(sine(3), eventsAt(beats))
    const loop = loopOf(0.5, 1.5013)
    run.engine.play({ id: 1, from: loop.start, speed, loop })
    run.render(8)
    const { start } = run.runs[0]!
    const pass = (loop.end - loop.start) / speed
    const expected = Array.from(
      { length: 8 },
      (_, i) => start + Math.floor(i / 2) * pass + ((i % 2) * (0.5 * RATE)) / speed,
    )
    run.clicks.slice(0, 8).forEach(([frame, height], i) => {
      expect(Math.abs(frame - expected[i]!)).toBeLessThanOrEqual(1.5)
      expect(height).toBe(i % 2 ? 0.5 : 1)
    })
    const [from, to] = [start + 1000, run.music.length]
    expect(maxStep(run.music, from, to)).toBeLessThan(0.1)
    for (let at = from; at + 2000 < to; at += 2000)
      expect(Math.max(...run.music.subarray(at, at + 2000))).toBeGreaterThan(0.4)
    // The page's playhead agrees.
    expect(sourceAt(run.runs[0]!, start + 2.5 * pass)).toBeCloseTo((loop.start + loop.end) / 2, 3)
  })

  it('changes speed and loop while playing: no gap, every click once', async () => {
    const beats = Array.from({ length: 100 }, (_, i) => 0.1 * i)
    const run = await setup(sine(10), eventsAt(beats))
    run.engine.play({ id: 1, from: 0, speed: 1, loop: null })
    run.render(1)
    ;[0.95, 0.5, 0.55, 1.25, 1].forEach((speed, i) => {
      run.engine.change({ id: i + 2, speed, loop: null })
      run.render(0.777)
    })
    expect(run.runs.map((timeline) => timeline.speed)).toEqual([1, 0.95, 0.5, 0.55, 1.25, 1])
    const { clicks } = run
    const positions = clicks.map(([frame]) => {
      const timeline = run.runs.findLast((candidate) => candidate.start <= frame)!
      return sourceAt(timeline, frame) / RATE
    })
    positions.forEach((t, i) => expect(t).toBeCloseTo(beats[i]!, 3))
    const from = run.runs[0]!.start + 1000
    for (let at = from; at + 1000 < run.music.length; at += 1000)
      expect(Math.max(...run.music.subarray(at, at + 1000))).toBeGreaterThan(0.4)
    expect(maxStep(run.music, from, run.music.length)).toBeLessThan(0.12)
  })

  it('takes the last of many changes, and keeps a seek that has not sounded yet', async () => {
    const run = await setup(sine(10))
    run.engine.play({ id: 1, from: 0, speed: 0.8, loop: null })
    run.render(1)
    run.engine.change({ id: 2, from: 5 * RATE, speed: 0.8, loop: null })
    run.render(0.05)
    for (let i = 0; i < 9; i++) {
      run.engine.change({ id: 3 + i, speed: 0.75 - i * 0.02, loop: null })
      run.render(0.01)
    }
    run.render(1)
    expect(run.runs.at(-1)).toMatchObject({ from: 5 * RATE, speed: 0.75 - 8 * 0.02 })
  })

  it('jumps to a loop turned on elsewhere, and plays on from it when it is turned off', async () => {
    const run = await setup(sine(10))
    run.engine.play({ id: 1, from: 0, speed: 1, loop: null })
    run.render(1)
    const loop = loopOf(5, 6)
    run.engine.change({ id: 2, speed: 1, loop })
    run.render(2.5)
    expect(run.runs.at(-1)!.from).toBe(loop.start)
    run.engine.change({ id: 3, speed: 1, loop: null })
    run.render(0.2)
    const { from } = run.runs.at(-1)!
    expect(from).toBeGreaterThan(loop.start)
    expect(from).toBeLessThan(loop.end)
  })

  it('counts in before the music, also from the start of the song', async () => {
    const run = await setup(sine(4), eventsAt([0, 0.5, 1]))
    const countIn = packClicks(eventsAt([-2, -1.5, -1, -0.5]), RATE)
    run.engine.play({ id: 1, from: 0, speed: 0.5, loop: null, countIn })
    run.render(6)
    const { start } = run.runs[0]!
    expect(start / RATE).toBeGreaterThan(4)
    expect(start / RATE).toBeLessThan(4.2)
    expect(run.clicks.map(([frame]) => Math.round((frame - start) / RATE))).toEqual([
      -4, -3, -2, -1, 0, 1,
    ])
    expect(run.music.subarray(0, start).every((v) => v === 0)).toBe(true)
  })

  it('stops within a few milliseconds, without a step, and starts again', async () => {
    const run = await setup(sine(10), eventsAt([0, 0.5, 1, 1.5]))
    run.engine.play({ id: 1, from: 0, speed: 0.9, loop: null })
    run.render(1)
    const stopped = run.frame
    run.engine.stop(stopped)
    run.render(0.5)
    expect(run.engine.active).toBe(false)
    expect(maxStep(run.music, run.runs[0]!.start + 1000, run.music.length)).toBeLessThan(0.1)
    expect(run.music.subarray(stopped + 400).every((v) => v === 0)).toBe(true)
    run.engine.play({ id: 2, from: 2 * RATE, speed: 0.9, loop: null })
    run.engine.stop(run.frame)
    run.engine.play({ id: 3, from: 3 * RATE, speed: 0.9, loop: null })
    run.render(1)
    expect(run.runs.at(-1)!.from).toBe(3 * RATE)
    expect(Math.max(...run.music.subarray(run.music.length - 2000))).toBeGreaterThan(0.4)
  })

  it('tells the page what sounds, however fast the changes come', async () => {
    const run = await setup(sine(20))
    const loop = loopOf(2, 3)
    // What the page would show, heard 0.26 s after it is rendered.
    const heardAt = (frame: number) => {
      let runs: Timeline[] = []
      for (const report of run.reports)
        if (report.type === 'run') runs = withRun(runs, report.timeline, report.at)
      const heard = frame - 0.26 * RATE
      const current = runs.findLast((timeline) => timeline.start <= heard)
      return current && sourceAt(current, heard) / RATE
    }
    run.engine.play({ id: 1, from: 10 * RATE, speed: 1, loop: null })
    run.render(2)
    let before = heardAt(run.frame)!
    expect(before).toBeGreaterThan(11)
    for (let i = 0; i < 40; i++) {
      // The loop far away is never on for long enough to take over.
      if (i < 12)
        run.engine.change({ id: i + 2, speed: 0.95 - (i % 9) * 0.05, loop: i % 2 ? null : loop })
      if (i === 12) run.engine.change({ id: 20, speed: 0.6, loop: null })
      run.render(0.06)
      const now = heardAt(run.frame)!
      expect(now - before).toBeGreaterThan(0)
      expect(now - before).toBeLessThan(0.1)
      before = now
    }
  })

  it('goes on with a count-in over the intro after a change', async () => {
    const run = await setup(sine(10), eventsAt([5, 5.5]))
    const countIn = packClicks(eventsAt([3, 3.5, 4, 4.5]), RATE)
    run.engine.play({ id: 1, from: 0, speed: 1, loop: null, countIn })
    run.render(3.2)
    run.engine.change({ id: 2, speed: 0.5, loop: null })
    run.render(6)
    const positions = run.clicks.map(
      ([frame]) =>
        sourceAt(
          run.runs.findLast((timeline) => timeline.start <= frame)!,
          frame,
        ) / RATE,
    )
    ;[3, 3.5, 4, 4.5, 5, 5.5].forEach((t, i) => expect(positions[i]).toBeCloseTo(t, 3))
  })

  it('ends even if the loop goes on and off just before the end, and can seek from there', async () => {
    const run = await setup(sine(3))
    run.engine.play({ id: 1, from: 0, speed: 0.5, loop: null })
    run.render(6.2)
    run.engine.change({ id: 2, speed: 0.5, loop: loopOf(1, 2) })
    run.render(0.06)
    run.engine.change({ id: 3, speed: 0.5, loop: null })
    run.render(2)
    expect(run.reports.at(-1)?.type).toBe('ended')
    expect(run.engine.active).toBe(false)
    run.engine.change({ id: 4, from: RATE, speed: 0.5, loop: null })
    run.render(1)
    expect(run.runs.at(-1)!.from).toBe(RATE)
    expect(run.engine.active).toBe(true)
  })

  it.each([1, 0.5])('plays silence before the song at %f speed', async (speed) => {
    const run = await setup(sine(2))
    run.engine.play({ id: 1, from: -441, speed, loop: null })
    run.render(1)
    expect(run.music.some(Number.isNaN)).toBe(false)
    expect(Math.max(...run.music.subarray(run.music.length - 2000))).toBeGreaterThan(0.4)
  })

  it('does not count in again after the loop has wrapped', async () => {
    const beats = Array.from({ length: 20 }, (_, i) => i / 2)
    const run = await setup(sine(10), eventsAt(beats))
    const countIn = packClicks(eventsAt([2, 2.5, 3, 3.5]), RATE)
    run.engine.play({ id: 1, from: 4 * RATE, speed: 1, loop: loopOf(0, 8), countIn })
    run.render(6.5)
    run.engine.change({ id: 2, speed: 0.9, loop: loopOf(0, 8) })
    run.render(6)
    expect(run.clicks.length).toBeGreaterThan(18)
    expect(run.clicks.every(([, height]) => height <= 1)).toBe(true)
  })

  it.each([1, 0.75])(
    'keeps the pulse when the loop goes on just before its end, at %f speed',
    async (speed) => {
      const run = await setup(sine(20), eventsAt(Array.from({ length: 40 }, (_, i) => i / 2)))
      run.engine.play({ id: 1, from: 10 * RATE, speed, loop: null })
      // To a moment before 12 s; what is heard then is earlier still.
      run.render(1.97 / speed + run.frame / RATE + (speed === 1 ? 0.1 : 0.37))
      run.engine.change({ id: 2, speed, loop: loopOf(4, 12) })
      run.render(3)
      expect(run.runs.at(-1)!.from).toBeLessThan(4.6 * RATE)
      const frames = run.clicks.map(([frame]) => frame)
      for (let i = 1; i < frames.length; i++)
        expect((frames[i]! - frames[i - 1]!) / RATE).toBeCloseTo(0.5 / speed, 2)
    },
  )

  it('loops a first bar nudged to before the song', async () => {
    const run = await setup(sine(4), eventsAt([-0.02, 0.48, 0.98, 1.48, 1.98]))
    const loop = loopOf(-0.02, 1.98)
    run.engine.play({ id: 1, from: loop.start, speed: 1, loop })
    run.render(6)
    const { start } = run.runs[0]!
    run.clicks.forEach(([frame, height], i) => {
      expect(frame - start).toBeCloseTo((i / 2) * RATE, -1)
      expect(height).toBe(i % 4 ? 0.5 : 1)
    })
    expect(run.music.some(Number.isNaN)).toBe(false)
  })
})
