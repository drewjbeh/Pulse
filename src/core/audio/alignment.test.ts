import { describe, expect, it } from 'vitest'
import { calibrated, measureAlignment, type AlignmentResult } from './alignment'
import { renderDrumTrack } from './synth'

describe('measureAlignment', () => {
  const sampleRate = 48_000
  const track = renderDrumTrack({ bpm: 120, durationSec: 12, sampleRate, offbeatHats: false })
  const source = measureAlignment(track.samples, sampleRate, track.beats)
  const kicks = (offsets: (number | null)[]) => offsets.filter((_, i) => i % 2 === 0)
  const snares = (offsets: (number | null)[]) => offsets.filter((_, i) => i % 2 === 1)
  const spread = (offsets: (number | null)[]) => {
    const values = offsets.filter((offset): offset is number => offset !== null)
    return Math.max(...values) - Math.min(...values)
  }

  /** The track with each hit's first `fadeSec` faded in: a softened attack, onset unchanged. */
  function smeared(fadeSec: number): Float32Array {
    const out = track.samples.slice()
    const fade = Math.round(fadeSec * sampleRate)
    for (const beat of track.beats) {
      const start = Math.round(beat * sampleRate)
      for (let i = 0; i < fade && start + i < out.length; i++) out[start + i]! *= i / fade
    }
    return out
  }

  it('matches every beat of the source, with the same bias for identical hits', () => {
    expect(source.matched).toBe(track.beats.length)
    expect(spread(kicks(source.beatOffsetsMs))).toBeLessThan(0.5)
    expect(spread(snares(source.beatOffsetsMs))).toBeLessThan(0.5)
    const self = calibrated(source, source)
    expect(self.maxAbsMs).toBe(0)
  })

  /** The track after 0.1 s of silence, measured as if each onset came `offsetMs` late. */
  const pad = Math.round(0.1 * sampleRate)
  const padded = new Float32Array(track.samples.length + pad)
  padded.set(track.samples, pad)
  const offsetBy = (offsetMs: number) => {
    const expected = track.beats.map((beat) => beat + pad / sampleRate - offsetMs / 1000)
    return calibrated(measureAlignment(padded, sampleRate, expected), source)
  }

  it('measures early and late onsets once the source bias is calibrated out', () => {
    for (const offsetMs of [-69, -30, 12, 40, 49]) {
      const result = offsetBy(offsetMs)
      expect(result.matched).toBe(track.beats.length)
      for (const offset of result.offsetsMs) expect(offset).toBeCloseTo(offsetMs, 1)
    }
  })

  it('reports an onset beyond the search window as unmatched, not clamped to its edge', () => {
    // The steepest rise comes about 10 ms after an onset, so the 60 ms window reads −70 to +50 ms.
    // Just beyond either end, the window's own steepest rise lies a few samples inside its edge.
    for (const offsetMs of [-73, -80, 52.2, 52.9, 55, 80]) {
      expect(offsetBy(offsetMs).matched).toBe(0)
    }
  })

  it('does not take a faint pre-echo for an onset that came a block late', () => {
    // Signalsmith leaves a few % of each hit about one block (~120 ms) early. A render that is
    // a whole block late puts that pre-echo exactly on the expected times.
    const shift = Math.round(0.12 * sampleRate)
    const late = new Float32Array(track.samples.length + shift)
    for (let i = 0; i < late.length; i++) {
      late[i] = (track.samples[i - shift] ?? 0) + 0.03 * (track.samples[i] ?? 0)
    }
    expect(measureAlignment(late, sampleRate, track.beats).matched).toBe(0)
  })

  it('leaves a beat unmatched when only a faint trace of it is left', () => {
    const samples = track.samples.slice()
    const from = Math.round(track.beats[6]! * sampleRate)
    const to = Math.round(track.beats[7]! * sampleRate)
    for (let i = from; i < to; i++) samples[i]! *= 0.03
    const result = measureAlignment(samples, sampleRate, track.beats)
    expect(result.beatOffsetsMs[6]).toBeNull()
    expect(result.matched).toBe(track.beats.length - 1)
  })

  it('places a softened attack near its onset, not on a later cycle of the kick', () => {
    // A 2 ms envelope follows the kick's half-cycles and read this as about +18 ms (spike S2).
    const result = calibrated(measureAlignment(smeared(0.02), sampleRate, track.beats), source)
    expect(result.matched).toBe(track.beats.length)
    expect(result.maxAbsMs).toBeLessThan(8)
    expect(spread(kicks(result.beatOffsetsMs))).toBeLessThan(0.5)
  })

  it('does not let one loud onset raise the bar for the quieter beats', () => {
    // Like a stretcher's first onset out of digital silence, next to some weakened snares.
    const samples = track.samples.slice()
    const beat = (index: number) => Math.round(track.beats[index]! * sampleRate)
    for (let i = beat(0); i < beat(1); i++) samples[i]! *= 4
    for (const index of [5, 9, 13]) {
      for (let i = beat(index); i < beat(index + 1); i++) samples[i]! *= 0.25
    }
    const result = measureAlignment(samples, sampleRate, track.beats)
    expect(result.matched).toBe(track.beats.length)
  })

  it('leaves a hit that the signal cuts off unmatched', () => {
    // A render that ends 5 ms into its last hit: what is left of the attack reads differently.
    const end = Math.round(track.beats[23]! * sampleRate) + Math.round(0.005 * sampleRate)
    const result = measureAlignment(track.samples.subarray(0, end), sampleRate, track.beats)
    expect(result.beatOffsetsMs[23]).toBeNull()
    expect(result.matched).toBe(track.beats.length - 1)
  })

  it('keeps every beat at a fast tempo, where the reach must stop short of the next hit', () => {
    // At 360 BPM the neighbouring hits are 167 ms away, inside the 200 ms reach: without the cap
    // the steeper of two neighbours would unmatch the other.
    const fast = renderDrumTrack({ bpm: 360, durationSec: 4, sampleRate, offbeatHats: false })
    expect(measureAlignment(fast.samples, sampleRate, fast.beats).matched).toBe(fast.beats.length)
  })

  it('does not match a render shifted by half a beat', () => {
    // A stretcher that ignored its start time by half a beat must fail, not score well.
    const shift = Math.round(0.25 * sampleRate)
    const early = track.samples.subarray(shift)
    const result = measureAlignment(early, sampleRate, track.beats)
    expect(result.matched).toBe(0)
  })

  it('reports no match in silence', () => {
    const result = measureAlignment(new Float32Array(sampleRate * 2), sampleRate, [0.5, 1, 1.5])
    expect(result.matched).toBe(0)
    expect(result.beatOffsetsMs).toEqual([null, null, null])
    expect(result.medianMs).toBeNaN()
  })

  it('does not match a noise floor, even when every window holds only noise', () => {
    // One real hit outside the windows; the windows hold nothing but low-level noise.
    const samples = new Float32Array(sampleRate * 3)
    let seed = 7
    for (let i = 0; i < samples.length; i++) {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31
      samples[i] = 0.003 * (seed / 2 ** 30 - 1)
    }
    const hit = Math.round(2.5 * sampleRate)
    samples.set(track.samples.subarray(0, Math.round(0.2 * sampleRate)), hit)
    expect(measureAlignment(samples, sampleRate, [0.5, 1, 1.5]).matched).toBe(0)
  })
})

describe('calibrated', () => {
  const result = (beatOffsetsMs: (number | null)[], medianMs: number): AlignmentResult => ({
    expected: beatOffsetsMs.length,
    matched: beatOffsetsMs.filter((offset) => offset !== null).length,
    beatOffsetsMs,
    offsetsMs: beatOffsetsMs.filter((offset): offset is number => offset !== null),
    medianMs,
    p95AbsMs: 0,
    maxAbsMs: 0,
  })

  it('subtracts the source bias beat by beat, falling back to its median for missed beats', () => {
    const stretched = result([12, 13, null], 13)
    const source = result([10, null, 9], 10)
    expect(calibrated(stretched, source).beatOffsetsMs).toEqual([2, 3, null])
  })
})
