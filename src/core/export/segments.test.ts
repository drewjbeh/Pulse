import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { RubberBandInterface } from 'rubberband-wasm'
import { beforeAll, describe, expect, it } from 'vitest'
import { renderDrumTrack } from '../audio/synth'
import type { BeatMap } from '../beatmap/types'
import { Stretcher } from '../practice/stretcher'
import { forRepeat, planExport } from './plan'
import { stretchInOne } from './render'
import { canSegment, stretchInSegments, stretchSegment, type StretchPool } from './segments'

const RATE = 44_100

let rubberband: WebAssembly.Module
beforeAll(async () => {
  const path = createRequire(import.meta.url).resolve('rubberband-wasm/dist/rubberband.wasm')
  rubberband = await WebAssembly.compile(readFileSync(path))
})
const stretcher = async (rate = RATE) =>
  new Stretcher(await RubberBandInterface.initialize(rubberband), rate, 1)

/** One stretcher takes the segments in turn, each with what the others left in it. */
async function onePool(rate = RATE): Promise<StretchPool & { jobs: number }> {
  const one = await stretcher(rate)
  const pool = {
    size: 2,
    jobs: 0,
    stretch: async (job: Parameters<StretchPool['stretch']>[0]) => {
      pool.jobs++
      return stretchSegment(one, job)
    },
  }
  return pool
}

const toInt16 = (samples: Float32Array) => Int16Array.from(samples, (v) => Math.round(v * 32767))
const planFor = (
  song: Int16Array,
  speed: number,
  loop: { start: number; end: number } | null,
  rate = RATE,
) =>
  planExport({
    map: { offsetMs: 0, sections: [] } as unknown as BeatMap,
    played: [],
    clicks: [],
    accentDownbeat: false,
    rate,
    songFrames: song.length,
    loop,
    speed,
    countInBars: 0,
  })

async function concat(blocks: AsyncIterable<Float32Array[]>) {
  const all: Float32Array[] = []
  for await (const [left] of blocks) all.push(left!)
  const out = new Float32Array(all.reduce((sum, block) => sum + block.length, 0))
  let at = 0
  for (const block of all) {
    out.set(block, at)
    at += block.length
  }
  return out
}

/** The first frame that differs, −1 if none does: `toEqual` takes minutes on this much audio. */
const firstDifference = (a: Float32Array, b: Float32Array) => a.findIndex((v, i) => v !== b[i])

describe('stretchInSegments', () => {
  const drums = (seconds: number) =>
    toInt16(renderDrumTrack({ bpm: 97, durationSec: seconds, sampleRate: RATE }).samples)

  it.each([0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95])(
    'gives what one run gives, to the bit, at %f',
    async (speed) => {
      const song = drums(33)
      const plan = planFor(song, speed, null)
      const seams: boolean[] = []
      const [one, joined] = [
        await concat(stretchInOne(plan, [song], await stretcher())),
        await concat(
          stretchInSegments(plan, [song], await onePool(), (exact) => seams.push(exact)),
        ),
      ]
      expect(seams).toEqual([true])
      expect(joined.length).toBe(plan.frames)
      expect(firstDifference(joined, one)).toBe(-1)
    },
    30_000,
  )

  it.each([8000, 11_025, 22_050, 32_000, 48_000, 88_200, 96_000, 192_000])(
    'does so at %i Hz',
    async (rate) => {
      const { samples } = renderDrumTrack({ bpm: 97, durationSec: 31, sampleRate: rate })
      const song = toInt16(samples)
      const plan = planFor(song, 0.85, null, rate)
      const joined = await concat(stretchInSegments(plan, [song], await onePool(rate)))
      const one = await concat(stretchInOne(plan, [song], await stretcher(rate)))
      expect(firstDifference(joined, one)).toBe(-1)
    },
    30_000,
  )

  it('does so for a loop that repeats, from before its end over its start', async () => {
    const song = drums(40)
    const plan = forRepeat(planFor(song, 0.75, { start: 2.123, end: 37.5 }), RATE)
    expect(plan.preroll).toBeGreaterThan(0)
    const one = await concat(stretchInOne(plan, [song], await stretcher()))
    const joined = await concat(stretchInSegments(plan, [song], await onePool()))
    expect(firstDifference(joined, one)).toBe(-1)
  })

  it('does so for a loop, whose end fades into its start', async () => {
    const song = drums(40)
    const plan = planFor(song, 0.75, { start: 2.123, end: 37.5 })
    const one = await concat(stretchInOne(plan, [song], await stretcher()))
    const joined = await concat(stretchInSegments(plan, [song], await onePool()))
    expect(joined.length).toBe(plan.frames)
    expect(firstDifference(joined, one)).toBe(-1)
  })

  it('fades over a seam in music without attacks, and keeps the length', async () => {
    const pad = Int16Array.from({ length: 45 * RATE }, (_, i) =>
      Math.round(8000 * (Math.sin(i / 31) + Math.sin(i / 47.3) * Math.sin(i / 90_000))),
    )
    const plan = planFor(pad, 0.5, null)
    const seams: boolean[] = []
    const pool = await onePool()
    const joined = await concat(stretchInSegments(plan, [pad], pool, (exact) => seams.push(exact)))
    expect(pool.jobs).toBe(2)
    expect(seams).toEqual([false])
    expect(joined.length).toBe(plan.frames)
    let step = 0
    for (let i = 5000; i < joined.length - 5000; i++)
      step = Math.max(step, Math.abs(joined[i]! - joined[i - 1]!))
    expect(step).toBeLessThan(0.03) // the pad's own steepest step is about 0.02
  })

  it('is only for slowed-down exports of some length', () => {
    const long = new Int16Array(60 * RATE)
    expect(canSegment(planFor(long, 0.5, null))).toBe(true)
    expect(canSegment(planFor(long, 1.1, null))).toBe(false)
    expect(canSegment(planFor(long, 1, null))).toBe(false)
    expect(canSegment(planFor(long.subarray(0, 25 * RATE), 0.5, null))).toBe(false)
  })
})
