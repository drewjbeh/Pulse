import { describe, expect, it } from 'vitest'
import { PowerSpectrum } from '../../audio/fft'
import { renderDrumTrack, type DrumTrackOptions } from '../../audio/synth'
import { beatFeatures, detectMeter } from './downbeat'

function meterOf(options: Omit<DrumTrackOptions, 'durationSec'>) {
  const track = renderDrumTrack({ ...options, durationSec: 30 })
  return detectMeter(beatFeatures(track.samples, track.sampleRate, track.beats))
}

describe('PowerSpectrum', () => {
  it('puts a sine in its bin', () => {
    const size = 1024
    const signal = Float32Array.from({ length: size }, (_, i) =>
      Math.sin((2 * Math.PI * 37 * i) / size),
    )
    const power = new PowerSpectrum(size).compute(signal, 0)
    const peak = power.indexOf(Math.max(...power))
    expect(peak).toBe(37)
    expect(power[100]! / power[37]!).toBeLessThan(1e-6)
    expect(() => new PowerSpectrum(1000)).toThrow(/power of two/)
  })
})

describe('detectMeter', () => {
  it.each([0, 1, 2, 3])('finds 4/4 and its downbeat after a %i-beat pickup', (pickupBeats) => {
    const result = meterOf({ bpm: 120, pickupBeats, downbeatKickGain: 1.8 })
    expect(result.beatsPerBar).toBe(4)
    expect(result.phase).toBe(pickupBeats)
    expect(result.confidence).toBeGreaterThan(0.5)
  })

  it.each([0, 1, 2])('finds 3/4 after a %i-beat pickup', (pickupBeats) => {
    const result = meterOf({ bpm: 140, beatsPerBar: 3, pickupBeats })
    expect(result.beatsPerBar).toBe(3)
    expect(result.phase).toBe(pickupBeats)
    expect(result.confidence).toBeGreaterThan(0.5)
  })

  it('leans on the snare when the kick is on every beat', () => {
    const result = meterOf({ bpm: 125, kickEveryBeat: true, downbeatKickGain: 1.8, pickupBeats: 2 })
    expect(result.beatsPerBar).toBe(4)
    expect(result.phase).toBe(2)
  })

  it('copes with tempo drift and fast tempos', () => {
    expect(meterOf({ bpm: 96, driftPercent: 5, downbeatKickGain: 1.8 })).toMatchObject({
      beatsPerBar: 4,
      phase: 0,
    })
    expect(meterOf({ bpm: 190, downbeatKickGain: 1.8, pickupBeats: 1 })).toMatchObject({
      beatsPerBar: 4,
      phase: 1,
    })
  })

  it('knows 4/4 but not beat 1 from beat 3 without a bar-level cue, and says so', () => {
    const result = meterOf({ bpm: 120, pickupBeats: 1 })
    expect(result.beatsPerBar).toBe(4)
    expect([1, 3]).toContain(result.phase)
    expect(result.confidence).toBeLessThan(0.5)
  })

  it('has no confidence with too few beats', () => {
    const track = renderDrumTrack({ bpm: 120, durationSec: 3 })
    expect(detectMeter(beatFeatures(track.samples, track.sampleRate, track.beats)).confidence).toBe(
      0,
    )
  })
})
