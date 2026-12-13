import { describe, expect, it } from 'vitest'
import type { BeatMap } from '../../beatmap/types'
import { applyTempoHint, hintRange } from './hint'

function map(bpm: number, count = 32): BeatMap {
  const period = 60 / bpm
  return {
    version: 1,
    sourceSampleRate: 44_100,
    duration: 60,
    mode: 'fixed',
    suggestedMode: 'fixed',
    engine: 'test',
    globalBpm: bpm,
    bpmCandidates: [],
    sections: [{ start: 0, meter: { num: 4, den: 4 }, bpm, offset: 1 }],
    beats: Array.from({ length: count }, (_, k) => ({ t: 1 + k * period, barPos: (k % 4) + 1 })),
    offsetMs: 0,
    confidence: 1,
    meterConfidence: 1,
    phaseConfidence: 1,
  }
}

describe('hintRange (Essentia)', () => {
  it('is ±15% of the hint, and of half a hint over 200 BPM', () => {
    const near = hintRange(120)
    expect(near.minBpm).toBeCloseTo(102, 9)
    expect(near.maxBpm).toBeCloseTo(138, 9)
    const fast = hintRange(240)
    expect(fast.minBpm).toBeCloseTo(102, 9)
    expect(fast.maxBpm).toBeCloseTo(138, 9)
  })
})

describe('applyTempoHint', () => {
  it('leaves a tempo near the hint alone', () => {
    const tracked = map(120)
    expect(applyTempoHint(tracked, 128)).toBe(tracked)
  })

  it('doubles half-time tracking, and doubles an Essentia result for a hint over 200', () => {
    const doubled = applyTempoHint(map(110), 220)
    expect(doubled.globalBpm).toBe(220)
    expect(doubled.beats).toHaveLength(63)
    expect(doubled.sections[0]!.bpm).toBe(220)
  })

  it('halves double-time tracking, keeping the downbeats', () => {
    const halved = applyTempoHint(map(180), 92)
    expect(halved.globalBpm).toBe(90)
    expect(halved.beats).toHaveLength(16)
    expect(halved.beats[0]!.barPos).toBe(1)
  })

  it('goes two levels at most', () => {
    expect(applyTempoHint(map(50), 400).globalBpm).toBe(200)
  })
})
