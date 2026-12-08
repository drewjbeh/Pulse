import { describe, expect, it } from 'vitest'
import { renderDrumTrack } from './synth'

describe('renderDrumTrack', () => {
  it('places beats on the tempo grid with downbeats every bar', () => {
    const track = renderDrumTrack({ bpm: 120, durationSec: 10 })
    expect(track.samples.length).toBe(441_000)
    expect(track.beats).toHaveLength(20)
    expect(track.beats[1]).toBeCloseTo(0.5)
    expect(track.downbeats).toEqual([0, 2, 4, 6, 8].map((t) => expect.closeTo(t, 9)))
  })

  it('is deterministic for a seed and differs between seeds', () => {
    const a = renderDrumTrack({ bpm: 100, durationSec: 2, seed: 7 }).samples
    const b = renderDrumTrack({ bpm: 100, durationSec: 2, seed: 7 }).samples
    const c = renderDrumTrack({ bpm: 100, durationSec: 2, seed: 8 }).samples
    expect(a).toEqual(b)
    expect(a).not.toEqual(c)
  })

  it('speeds up over the track when drift is set', () => {
    const { beats } = renderDrumTrack({ bpm: 120, durationSec: 60, driftPercent: 10 })
    const first = beats[1]! - beats[0]!
    const last = beats.at(-1)! - beats.at(-2)!
    expect(first / last).toBeGreaterThan(1.08)
  })

  it('adds no beat at the very end of the track, where it would have no audio', () => {
    // 18 beats of 1/3 s add up to a hair under 6 s in floating point.
    const { beats } = renderDrumTrack({ bpm: 180, durationSec: 6 })
    expect(beats).toHaveLength(18)
    expect(beats.at(-1)).toBeCloseTo(17 / 3)
  })

  it('leaves the off-beats silent without off-beat hats', () => {
    const sampleRate = 44_100
    const offbeat = (samples: Float32Array) => {
      let peak = 0
      for (let i = Math.round(0.25 * sampleRate); i < Math.round(0.28 * sampleRate); i++) {
        peak = Math.max(peak, Math.abs(samples[i]!))
      }
      return peak
    }
    const options = { bpm: 120, durationSec: 2, sampleRate }
    expect(offbeat(renderDrumTrack(options).samples)).toBeGreaterThan(0.05)
    expect(offbeat(renderDrumTrack({ ...options, offbeatHats: false }).samples)).toBeLessThan(0.05)
  })

  it('stays within [-1, 1]', () => {
    const { samples } = renderDrumTrack({ bpm: 180, durationSec: 5 })
    let peak = 0
    for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
    expect(peak).toBeGreaterThan(0.5)
    expect(peak).toBeLessThanOrEqual(1)
  })
})
