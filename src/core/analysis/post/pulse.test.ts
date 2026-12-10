import { describe, expect, it } from 'vitest'
import { dominantInterval, normalizePulse } from './pulse'

const D = 0.5 // 120 BPM

/** Beats from interval lists: [count, interval] pairs, starting at `start`. */
function beatsFrom(start: number, ...parts: [number, number][]): number[] {
  const out = [start]
  for (const [count, interval] of parts)
    for (let k = 0; k < count; k++) out.push(out.at(-1)! + interval)
  return out
}

const grid = (count: number, start = 1, interval = D) =>
  Array.from({ length: count }, (_, k) => start + k * interval)

const close = (actual: number[], expected: number[], tolerance = 1e-9) => {
  expect(actual).toHaveLength(expected.length)
  actual.forEach((t, k) => expect(Math.abs(t - expected[k]!)).toBeLessThan(tolerance))
}

describe('dominantInterval', () => {
  it('picks the level covering the most time, not the most beats', () => {
    // 30 beats at 0.5 s (15 s) and 20 at 1.0 s (20 s): the 1.0 s level covers more time.
    expect(dominantInterval([...new Array(30).fill(0.5), ...new Array(20).fill(1)])).toBe(1)
    expect(dominantInterval([0.49, 0.5, 0.51, 0.5, 1.0])).toBe(0.5)
  })
})

describe('normalizePulse', () => {
  it('leaves a steady pulse alone, jitter included', () => {
    const beats = grid(40).map((t, k) => t + (k % 3) * 0.008)
    const result = normalizePulse(beats)
    expect(result.beats).toEqual(beats)
    expect(result.alternatives).toEqual([])
    expect(result.interval).toBeCloseTo(D, 1)
  })

  it('fills a missed beat and drops a spurious one, without offering them back', () => {
    const missed = grid(20).filter((_, k) => k !== 7)
    close(normalizePulse(missed).beats, grid(20))
    expect(normalizePulse(missed).alternatives).toEqual([])
    const extra = [...grid(20), 1 + 7.5 * D].sort((a, b) => a - b)
    close(normalizePulse(extra).beats, grid(20))
  })

  it('brings a half-time breakdown back to the dominant pulse and keeps it as an alternative', () => {
    const beats = beatsFrom(1, [16, D], [8, 2 * D], [16, D])
    const result = normalizePulse(beats)
    close(result.beats, grid(16 + 16 + 16 + 1))
    expect(result.alternatives).toHaveLength(1)
    expect(result.alternatives[0]).toMatchObject({ factor: 2, start: 1 + 16 * D, end: 1 + 32 * D })
    expect(result.alternatives[0]!.tracked).toHaveLength(9)
  })

  it('drops every other beat of a double-time run, keeping the grid phase', () => {
    const beats = beatsFrom(1, [16, D], [16, D / 2], [16, D])
    close(normalizePulse(beats).beats, grid(16 + 8 + 16 + 1))
  })

  it('re-grids dotted (3/2) and 2/3 runs between tracked beats on the grid', () => {
    close(normalizePulse(beatsFrom(1, [12, D], [4, 1.5 * D], [12, D])).beats, grid(12 + 6 + 12 + 1))
    close(
      normalizePulse(beatsFrom(1, [12, D], [6, (2 / 3) * D], [12, D])).beats,
      grid(12 + 4 + 12 + 1),
    )
  })

  it('follows tempo drift inside a run by re-anchoring on tracked beats', () => {
    // A half-time run whose tracked intervals slow by 0.5% each: every interval gets its midpoint.
    const beats = beatsFrom(1, [16, D])
    for (let k = 0; k < 12; k++) beats.push(beats.at(-1)! + 2 * D * (1 + 0.005 * k))
    beats.push(...beatsFrom(beats.at(-1)!, [16, D]).slice(1))
    const result = normalizePulse(beats)
    const midpoints = result.beats.filter((t) => t > 1 + 16 * D && t < 1 + 16 * D + 25 * D)
    expect(midpoints.length).toBeGreaterThanOrEqual(23)
    for (let k = 1; k < result.beats.length; k++)
      expect(result.beats[k]! - result.beats[k - 1]!).toBeLessThan(1.25 * D)
  })

  it('passes short inputs through', () => {
    expect(normalizePulse([1, 2, 3])).toEqual({ beats: [1, 2, 3], interval: 0, alternatives: [] })
  })
})
