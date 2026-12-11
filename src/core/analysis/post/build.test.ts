import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { renderDrumTrack } from '../../audio/synth'
import type { RawBeats } from '../engine'
import { EssentiaEngine, type EssentiaLike } from '../essentia-engine'
import { beatFMeasure } from '../evaluate'
import { buildBeatMap, defaultAccent, regularityConfidence, tempoCandidates } from './build'

const options = { engine: 'test', sourceSampleRate: 44_100, durationSec: 40 }

function raw(beats: number[], bpm: number): RawBeats {
  return {
    beats,
    bpm,
    bpmCandidates: [
      { bpm, score: 0.8 },
      { bpm: bpm * 2, score: 0.2 },
    ],
    confidence: 0.9,
  }
}

describe('tempoCandidates', () => {
  it('puts the detected tempo first, then the fixes the engine supports', () => {
    const candidates = tempoCandidates(100, [
      { bpm: 100, score: 3 },
      { bpm: 150.5, score: 1 },
      { bpm: 50, score: 0.5 },
    ])
    expect(candidates.map((c) => Math.round(c.bpm))).toEqual([100, 150, 50, 200, 67])
    expect(candidates[0]!.score).toBe(1)
  })

  it('keeps candidates inside 40–260 BPM, and ×2 always when it fits', () => {
    expect(tempoCandidates(200, []).map((c) => Math.round(c.bpm))).toEqual([200, 100, 133])
    expect(tempoCandidates(90, []).map((c) => c.bpm)).toContain(180)
    expect(tempoCandidates(0, [])).toEqual([])
  })
})

describe('regularityConfidence', () => {
  it('is high for a steady grid and falls with jitter', () => {
    const steady = Array.from({ length: 40 }, (_, k) => k * 0.5)
    const sloppy = steady.map((t, k) => t + (k % 2 ? 0.03 : -0.03))
    expect(regularityConfidence(steady, 0.5)).toBeGreaterThan(0.8)
    expect(regularityConfidence(sloppy, 0.5)).toBeLessThan(regularityConfidence(steady, 0.5))
    expect(regularityConfidence([1, 2], 0.5)).toBe(0)
  })
})

describe('buildBeatMap', () => {
  it('turns tracked beats of a 4/4 groove into bars, one section and Fixed mode', () => {
    const track = renderDrumTrack({
      bpm: 120,
      durationSec: 40,
      pickupBeats: 1,
      downbeatKickGain: 1.8,
    })
    // The tracker missed one beat and counted a stretch at half tempo.
    const tracked = track.beats.filter((_, k) => k !== 20 && !(k > 40 && k < 56 && k % 2 === 1))
    const { beatMap, meter } = buildBeatMap(raw(tracked, 120), track.samples, options)
    expect(beatMap.beats.map((b) => b.t)).toHaveLength(track.beats.length)
    expect(
      beatFMeasure(
        beatMap.beats.map((b) => b.t),
        track.beats,
      ).fMeasure,
    ).toBeGreaterThan(0.99)
    expect(meter?.beatsPerBar).toBe(4)
    const downbeats = beatMap.beats.filter((b) => b.barPos === 1).map((b) => b.t)
    expect(beatFMeasure(downbeats, track.downbeats).fMeasure).toBeGreaterThan(0.99)
    expect(beatMap.sections).toHaveLength(1)
    expect(beatMap.sections[0]).toMatchObject({ start: 0, meter: { num: 4, den: 4 } })
    expect(beatMap.globalBpm).toBeCloseTo(120, 1)
    expect(beatMap.suggestedMode).toBe('fixed')
    expect(beatMap.alternatives).toHaveLength(1)
    expect(beatMap.alternatives![0]!.factor).toBe(2)
    expect(beatMap.bpmCandidates[0]!.bpm).toBeCloseTo(120, 1)
    expect(defaultAccent(beatMap)).toBe(true)
  })

  it('keeps 4/4 bars but starts the accent off when beat 1 against beat 3 is unclear', () => {
    const track = renderDrumTrack({ bpm: 120, durationSec: 40 }) // no bar-level cue
    const { beatMap } = buildBeatMap(raw(track.beats, 120), track.samples, options)
    expect(beatMap.meterConfidence).toBeGreaterThan(0.5)
    expect(beatMap.phaseConfidence).toBeLessThan(0.5)
    expect(beatMap.sections[0]!.meter).toEqual({ num: 4, den: 4 })
    expect(beatMap.beats.every((b) => b.barPos !== null)).toBe(true)
    expect(defaultAccent(beatMap)).toBe(false)
  })

  it('falls back to beats only when even the meter is unclear', () => {
    // A steady tone: no beat-to-beat pattern at all.
    const audio = Float32Array.from({ length: 44_100 * 20 }, (_, i) => 0.3 * Math.sin(i / 10))
    const beats = Array.from({ length: 40 }, (_, k) => 0.25 + k * 0.5)
    const { beatMap } = buildBeatMap(raw(beats, 120), audio, options)
    expect(beatMap.meterConfidence).toBeLessThan(0.5)
    expect(beatMap.beats.every((b) => b.barPos === null)).toBe(true)
    expect(beatMap.sections[0]!.meter).toBeNull()
    expect(defaultAccent(beatMap)).toBe(false)
  })

  it('returns an empty map when no tempo was found', () => {
    const empty = buildBeatMap(
      { beats: [], bpm: 0, bpmCandidates: [], confidence: 0 },
      new Float32Array(10),
      options,
    )
    expect(empty.beatMap).toMatchObject({ beats: [], sections: [], globalBpm: 0, confidence: 0 })
  })

  it('derives a confidence when the engine has none', () => {
    const track = renderDrumTrack({ bpm: 100, durationSec: 20 })
    const { beatMap } = buildBeatMap(
      { ...raw(track.beats, 100), confidence: null },
      track.samples,
      options,
    )
    expect(beatMap.confidence).toBeGreaterThan(0.8)
  })
})

describe('Essentia → buildBeatMap', () => {
  interface EssentiaUmd {
    EssentiaWASM: unknown
    Essentia: new (wasm: unknown) => EssentiaLike
  }
  const { EssentiaWASM, Essentia } = createRequire(import.meta.url)('essentia.js') as EssentiaUmd

  it.each([
    [4, 128, 2],
    [3, 150, 1],
  ])(
    'finds %i/4 at %i BPM with a %i-beat pickup from audio alone',
    async (beatsPerBar, bpm, pickupBeats) => {
      const track = renderDrumTrack({
        bpm,
        durationSec: 30,
        beatsPerBar,
        pickupBeats,
        downbeatKickGain: 1.8,
      })
      const engine = new EssentiaEngine(new Essentia(EssentiaWASM), 'degara')
      const rawBeats = await engine.analyze(track.samples, { signal: new AbortController().signal })
      const { beatMap } = buildBeatMap(rawBeats, track.samples, { ...options, durationSec: 30 })
      expect(beatMap.sections[0]!.meter?.num).toBe(beatsPerBar)
      const downbeats = beatMap.beats.filter((b) => b.barPos === 1).map((b) => b.t)
      expect(beatFMeasure(downbeats, track.downbeats).fMeasure).toBeGreaterThan(0.9)
      expect(beatMap.globalBpm).toBeCloseTo(bpm, 0)
    },
    30_000,
  )
})
