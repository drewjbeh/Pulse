import { describe, expect, it } from 'vitest'
import { BASE_SAMPLES_PER_BIN, computePeaks, peakColumns } from './peaks'

const RATE = 44_100

describe('computePeaks', () => {
  it('scales the loudest sample to ±127 and keeps min and max per bin', () => {
    const samples = new Float32Array(BASE_SAMPLES_PER_BIN * 3)
    samples[5] = 0.5
    samples[BASE_SAMPLES_PER_BIN + 7] = -0.25
    samples[2 * BASE_SAMPLES_PER_BIN] = 0.125
    const { levels } = computePeaks(samples, RATE)
    expect(Array.from(levels[0]!.data)).toEqual([0, 127, -63, 0, 0, 32]) // −63.5 rounds up
  })

  it('builds coarser levels 4× apart, each the min and max of the finer bins', () => {
    const length = RATE * 240
    const samples = new Float32Array(length).map((_, i) => Math.sin(i / 50) * (i / length))
    const { levels } = computePeaks(samples, RATE)
    expect(levels.length).toBeGreaterThan(2)
    levels.slice(1).forEach((level, k) => {
      const finer = levels[k]!
      expect(level.samplesPerBin).toBe(finer.samplesPerBin * 4)
      for (const b of [0, 17, level.data.length / 2 - 1]) {
        const slice = finer.data.slice(8 * b, 8 * b + 8)
        expect(level.data[2 * b]).toBe(Math.min(...slice.filter((_, i) => i % 2 === 0)))
        expect(level.data[2 * b + 1]).toBe(Math.max(...slice.filter((_, i) => i % 2 === 1)))
      }
    })
    expect(levels.at(-1)!.data.length / 2).toBeGreaterThanOrEqual(2048)
  })

  it('handles silence', () => {
    expect(Array.from(computePeaks(new Float32Array(300), RATE).levels[0]!.data)).toEqual([
      0, 0, 0, 0, 0, 0,
    ])
  })
})

describe('peakColumns', () => {
  it('reads the loudness of each pixel column at any zoom', () => {
    const samples = new Float32Array(RATE * 20)
    samples.fill(0.5, RATE * 10, RATE * 11) // loud second at 10 s
    const peaks = computePeaks(samples, RATE)
    // Whole song in 200 px: the loud second is columns 100–109 (a bin across an edge shows in
    // both columns).
    const all = peakColumns(peaks, 0, 0.1, 200)
    expect(all[2 * 98 + 1]).toBe(0)
    for (let x = 100; x < 110; x++) expect(all[2 * x + 1]).toBe(1)
    expect(all[2 * 111 + 1]).toBe(0)
    // Zoomed in to 1 ms per pixel around 10 s.
    const near = peakColumns(peaks, 9.99, 0.001, 20)
    expect(near[2 * 5 + 1]).toBe(0)
    expect(near[2 * 15 + 1]).toBe(1)
  })

  it('is silent before the start and after the end', () => {
    const peaks = computePeaks(new Float32Array(RATE).fill(0.3), RATE)
    const columns = peakColumns(peaks, -1, 0.5, 7)
    expect(Array.from(columns.filter((_, i) => i % 2 === 1))).toEqual([0, 0, 1, 1, 1, 0, 0])
  })
})
