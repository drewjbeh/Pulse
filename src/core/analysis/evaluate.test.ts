import { describe, expect, it } from 'vitest'
import { beatFMeasure, medianTempo, tempoAccuracy } from './evaluate'

const grid = (start: number, step: number, count: number) =>
  Array.from({ length: count }, (_, i) => start + i * step)

describe('beatFMeasure', () => {
  const reference = grid(0, 0.5, 40) // 120 BPM, 20 s

  it('is 1 for a perfect match and tolerates offsets within 70 ms', () => {
    expect(beatFMeasure(reference, reference).fMeasure).toBe(1)
    expect(
      beatFMeasure(
        reference.map((t) => t + 0.06),
        reference,
      ).fMeasure,
    ).toBe(1)
  })

  it('is 0 when every beat is outside the window', () => {
    expect(
      beatFMeasure(
        reference.map((t) => t + 0.08),
        reference,
      ).fMeasure,
    ).toBe(0)
  })

  it('penalises double tempo through precision', () => {
    const score = beatFMeasure(grid(0, 0.25, 80), reference)
    expect(score.recall).toBe(1)
    expect(score.precision).toBeCloseTo(0.5, 1)
  })

  it('ignores the first 5 seconds, like mir_eval', () => {
    const late = reference.filter((t) => t >= 5)
    expect(beatFMeasure(late, reference).fMeasure).toBe(1)
  })
})

describe('medianTempo', () => {
  it('is the tempo of the median beat interval', () => {
    expect(medianTempo(grid(0, 0.5, 40))).toBeCloseTo(120, 9)
    // Intervals 0.5, 0.5, 0.4, 0.4: median 0.45 s.
    expect(medianTempo([0, 0.5, 1, 1.4, 1.8])).toBeCloseTo(60 / 0.45, 9)
    expect(medianTempo([1])).toBe(0)
  })
})

describe('tempoAccuracy', () => {
  it('accepts 4% for acc1 and octave errors for acc2', () => {
    expect(tempoAccuracy(124, 120)).toEqual({ acc1: true, acc2: true })
    expect(tempoAccuracy(240, 120)).toEqual({ acc1: false, acc2: true })
    expect(tempoAccuracy(100, 120)).toEqual({ acc1: false, acc2: false })
  })
})
