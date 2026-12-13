import { describe, expect, it } from 'vitest'
import { downbeatProbabilities, trackBars } from './bars'

const FPS = 50
const logit = (p: number) => Math.log(p / (1 - p))

/** Beats every 0.5 s, and a downbeat activation with probability p(i) at beat i. */
function song(count: number, p: (i: number) => number) {
  const beats = Array.from({ length: count }, (_, i) => 1 + i * 0.5)
  const downbeat = new Float32Array(Math.ceil((beats.at(-1)! + 1) * FPS)).fill(logit(0.01))
  beats.forEach((t, i) => (downbeat[Math.round(t * FPS)] = logit(p(i))))
  return {
    beats,
    activation: {
      fps: FPS,
      beat: new Float32Array(downbeat.length),
      downbeat,
      drums: new Float32Array(downbeat.length),
    },
  }
}

describe('downbeatProbabilities', () => {
  it('reads the activation peak within a frame of each beat', () => {
    const { beats, activation } = song(4, (i) => (i === 2 ? 0.9 : 0.1))
    activation.downbeat[Math.round(beats[1]! * FPS) + 1] = logit(0.7) // a frame late
    const p = downbeatProbabilities(beats, activation)
    expect(p[2]).toBeCloseTo(0.9)
    expect(p[1]).toBeCloseTo(0.7)
    expect(p[0]).toBeCloseTo(0.1)
  })
})

describe('trackBars', () => {
  it('counts clean 4/4 from the first downbeat', () => {
    const { beats, activation } = song(32, (i) => ((i + 1) % 4 === 0 ? 0.9 : 0.05))
    const bars = trackBars(beats, activation)!
    expect(bars.beatsPerBar).toBe(4)
    expect(bars.barPositions.slice(0, 8)).toEqual([2, 3, 4, 1, 2, 3, 4, 1])
    expect(bars.clarity).toBeGreaterThan(0.8)
    expect(bars.share).toBe(1)
  })

  it('ignores a stray downbeat peak', () => {
    const { beats, activation } = song(40, (i) => (i % 4 === 0 ? 0.9 : i === 18 ? 0.95 : 0.05))
    const bars = trackBars(beats, activation)!
    expect(bars.barPositions.filter((pos, i) => pos === 1 && i % 4 !== 0)).toEqual([])
    expect(bars.barPositions[18]).toBe(3)
  })

  it('follows a lasting change of meter', () => {
    // 6 bars of 4, then bars of 3.
    const { beats, activation } = song(48, (i) =>
      (i < 24 ? i % 4 === 0 : (i - 24) % 3 === 0) ? 0.9 : 0.05,
    )
    const bars = trackBars(beats, activation)!
    expect(bars.barPositions.slice(0, 8)).toEqual([1, 2, 3, 4, 1, 2, 3, 4])
    expect(bars.barPositions.slice(27, 33)).toEqual([1, 2, 3, 1, 2, 3])
  })

  it('reads two-beat bars as 4/4', () => {
    const { beats, activation } = song(32, (i) => (i % 2 === 0 ? 0.8 : 0.05))
    const bars = trackBars(beats, activation)!
    expect(bars.beatsPerBar).toBe(4)
    expect(bars.clarity).toBeLessThan(0.3) // beat 1 and beat 3 look alike
  })

  it('has no clarity without downbeats', () => {
    const { beats, activation } = song(32, () => 0.02)
    expect(trackBars(beats, activation)!.clarity).toBeLessThan(0.1)
  })

  it('needs two beats', () => {
    expect(trackBars([1], song(2, () => 0.5).activation)).toBeNull()
  })
})
