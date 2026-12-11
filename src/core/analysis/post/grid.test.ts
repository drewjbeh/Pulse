import { describe, expect, it } from 'vitest'
import { beatJitter, fitSections, gridIndices, stableBeats, suggestMode } from './grid'

/** Deterministic jitter in [-amount, amount]. */
function jitter(amount: number, seed = 7) {
  let state = seed
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31
    return (state / 2 ** 30 - 1) * amount
  }
}

/** Beats at the given tempo sections: [bpm, beats] pairs, from `start`, with ±`noise` s jitter. */
function beats(start: number, sections: [number, number][], noise = 0): number[] {
  const wobble = jitter(noise)
  const out: number[] = []
  let t = start
  for (const [bpm, count] of sections) {
    for (let k = 0; k < count; k++) {
      out.push(t)
      t += 60 / bpm
    }
  }
  return out.map((b) => b + wobble())
}

describe('gridIndices', () => {
  it('steps over a missed beat', () => {
    const b = beats(0, [[120, 20]]).filter((_, k) => k !== 5)
    const indices = gridIndices(b)
    expect(indices.slice(3, 7)).toEqual([3, 4, 6, 7])
    expect(indices.at(-1)).toBe(19)
  })
})

describe('beatJitter', () => {
  it('estimates the jitter of a steady grid and ignores a tempo step', () => {
    const b = beats(0, [[120, 200]], 0.01)
    // Uniform ±10 ms jitter has σ = 10/√3 ≈ 5.8 ms.
    expect(beatJitter(b)).toBeGreaterThan(0.004)
    expect(beatJitter(b)).toBeLessThan(0.008)
    expect(
      beatJitter(
        beats(0, [
          [100, 100],
          [130, 100],
        ]),
      ),
    ).toBe(0.002) // the floor
  })
})

describe('fitSections', () => {
  it('fits one section to a steady song', () => {
    const b = beats(0.73, [[123.4, 300]], 0.008)
    const sections = fitSections(b)
    expect(sections).toHaveLength(1)
    expect(sections[0]!.bpm).toBeCloseTo(123.4, 1)
    expect(Math.abs(sections[0]!.offset - 0.73)).toBeLessThan(0.005)
  })

  it('splits at a tempo step and gets each tempo right', () => {
    const b = beats(
      0,
      [
        [100, 120],
        [112, 120],
      ],
      0.006,
    )
    const sections = fitSections(b)
    expect(sections).toHaveLength(2)
    expect(Math.abs(sections[0]!.to - 120)).toBeLessThanOrEqual(1)
    expect(sections[0]!.bpm).toBeCloseTo(100, 0)
    expect(sections[1]!.bpm).toBeCloseTo(112, 0)
    expect(Math.abs(sections[1]!.offset - b[sections[1]!.from]!)).toBeLessThan(0.01)
  })

  it('finds a slower middle section and returns to the first tempo', () => {
    const sections = fitSections(
      beats(
        0,
        [
          [140, 96],
          [100, 64],
          [140, 96],
        ],
        0.005,
      ),
    )
    expect(sections.map((s) => Math.round(s.bpm))).toEqual([140, 100, 140])
  })

  it('merges sections less than 3% apart', () => {
    expect(
      fitSections(
        beats(
          0,
          [
            [100, 120],
            [102, 120],
          ],
          0.004,
        ),
      ),
    ).toHaveLength(1)
  })

  it('never makes a section shorter than 8 bars', () => {
    // A 20-beat interlude shifts the phase, so the grid splits around it, but in 8-bar pieces.
    const sections = fitSections(
      beats(
        0,
        [
          [100, 80],
          [120, 20],
          [100, 80],
        ],
        0.004,
      ),
    )
    for (const s of sections) expect(s.to - s.from).toBeGreaterThanOrEqual(32)
    expect(sections.some((s) => Math.abs(s.bpm - 120) < 1)).toBe(false)
  })

  it('uses the meter for the minimum length', () => {
    // 3/4: 8 bars = 24 beats, so the 28-beat section at 120 BPM stands alone; in 4/4 (32) it can't.
    const b = beats(
      0,
      [
        [90, 60],
        [120, 28],
        [90, 60],
      ],
      0.003,
    )
    expect(fitSections(b, 3).map((s) => Math.round(s.bpm))).toEqual([90, 120, 90])
    for (const s of fitSections(b, 4)) expect(s.to - s.from).toBeGreaterThanOrEqual(32)
  })

  it('handles a missed beat without a new section', () => {
    const b = beats(0, [[120, 200]], 0.004).filter((_, k) => k !== 77)
    const sections = fitSections(b)
    expect(sections).toHaveLength(1)
    expect(sections[0]!.bpm).toBeCloseTo(120, 1)
  })
})

describe('suggestMode', () => {
  it('suggests Fixed for a steady song with tracker jitter, even at 180 BPM', () => {
    const b = beats(0, [[180, 400]], 0.008)
    expect(suggestMode(b, fitSections(b)).mode).toBe('fixed')
  })

  it('suggests Fixed for clean tempo steps', () => {
    const b = beats(
      0,
      [
        [100, 120],
        [112, 120],
      ],
      0.004,
    )
    expect(suggestMode(b, fitSections(b)).mode).toBe('fixed')
  })

  it('suggests Follow for drift and for rubato', () => {
    // 6% gradual speed-up over the song.
    const drift: number[] = []
    let t = 0
    for (let k = 0; k < 300; k++) {
      drift.push(t)
      t += 60 / (120 * (1 + 0.06 * (k / 300)))
    }
    expect(suggestMode(drift, fitSections(drift)).mode).toBe('follow')
    // Rubato: the tempo swings ±4% over 8-beat phrases.
    const rubato: number[] = []
    t = 0
    for (let k = 0; k < 300; k++) {
      rubato.push(t)
      t += 60 / (90 * (1 + 0.04 * Math.sin((2 * Math.PI * k) / 8)))
    }
    expect(suggestMode(rubato, fitSections(rubato)).mode).toBe('follow')
  })
})

describe('stableBeats', () => {
  it('keeps steady stretches and drops an erratic intro', () => {
    const intro = [0, 0.28, 1.25, 1.54, 1.82, 1.96, 2.15, 2.4, 2.97, 3.27]
    const steady = beats(3.7, [[140, 100]], 0.004)
    const all = [...intro, ...steady]
    const kept = stableBeats(all)
    expect(kept.filter((i) => i < intro.length)).toEqual([])
    expect(kept.filter((i) => i >= intro.length + 5).length).toBe(steady.length - 5)
  })

  it('keeps a whole steady song, and a tempo step', () => {
    expect(stableBeats(beats(0, [[120, 64]], 0.005))).toHaveLength(64)
    expect(
      stableBeats(
        beats(
          0,
          [
            [100, 64],
            [130, 64],
          ],
          0.004,
        ),
      ).length,
    ).toBeGreaterThan(120)
  })
})
