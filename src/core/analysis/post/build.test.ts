import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { renderDrumTrack } from '../../audio/synth'
import type { RawBeats } from '../engine'
import { EssentiaEngine, type EssentiaLike } from '../essentia-engine'
import { beatFMeasure } from '../evaluate'
import {
  buildBeatMap,
  defaultAccent,
  globalTempo,
  regularityConfidence,
  tempoCandidates,
} from './build'
import { retrackAtTempo } from './hint'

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

describe('globalTempo', () => {
  it('averages out a frame grid and follows the tempo most of the song plays', () => {
    // 128 BPM beats rounded to an 11.6 ms grid.
    const grid = 512 / 44_100
    const quantized = Array.from(
      { length: 200 },
      (_, k) => Math.round((k * 60) / 128 / grid) * grid,
    )
    expect(globalTempo(quantized)).toBeCloseTo(128, 0)
    // 150 beats at 100 BPM, then a 40-beat stretch at 300: still 100.
    const mixed = Array.from({ length: 150 }, (_, k) => k * 0.6)
    for (let k = 1; k <= 40; k++) mixed.push(mixed[149]! + k * 0.2)
    expect(globalTempo(mixed)).toBeCloseTo(100, 6)
    expect(globalTempo([1])).toBe(0)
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

describe('buildBeatMap with an engine’s downbeats', () => {
  it('follows the engine’s bars, and falls back to the heuristic when they are one beat long', () => {
    const track = renderDrumTrack({
      bpm: 120,
      durationSec: 30,
      pickupBeats: 1,
      downbeatKickGain: 1.8,
    })
    const withBars = buildBeatMap(
      { ...raw(track.beats, 120), downbeats: track.downbeats },
      track.samples,
      options,
    )
    expect(withBars.beatMap.sections[0]!.meter).toEqual({ num: 4, den: 4 })
    expect(withBars.beatMap.beats.filter((b) => b.barPos === 1).map((b) => b.t)).toEqual(
      track.downbeats,
    )
    expect(defaultAccent(withBars.beatMap)).toBe(true)
    // A "downbeat" on every beat: not bars at all.
    const everyBeat = buildBeatMap(
      { ...raw(track.beats, 120), downbeats: track.beats },
      track.samples,
      options,
    )
    expect(everyBeat.beatMap.sections[0]!.meter?.num).toBe(4)
    expect(
      beatFMeasure(
        everyBeat.beatMap.beats.filter((b) => b.barPos === 1).map((b) => b.t),
        track.downbeats,
      ).fMeasure,
    ).toBeGreaterThan(0.9)
  })
})

describe('engine bars of two beats', () => {
  it('read as 4/4, Pulse picking beat 1 from beats 1 and 3', () => {
    const track = renderDrumTrack({
      bpm: 120,
      durationSec: 30,
      pickupBeats: 1,
      downbeatKickGain: 1.8,
    })
    const halfBars = track.beats.filter((_, k) => (k - 1) % 2 === 0) // the engine's "downbeats": 1 and 3
    const { beatMap } = buildBeatMap(
      { ...raw(track.beats, 120), downbeats: halfBars },
      track.samples,
      options,
    )
    expect(beatMap.sections[0]!.meter).toEqual({ num: 4, den: 4 })
    expect(beatMap.beats.filter((b) => b.barPos === 1).map((b) => b.t)).toEqual(track.downbeats)
    expect(defaultAccent(beatMap)).toBe(true)
  })

  it('keep the bars but start the accent off when beat 1 against 3 is unclear (Q15)', () => {
    const track = renderDrumTrack({ bpm: 120, durationSec: 30, pickupBeats: 1 }) // no bar-level cue
    const halfBars = track.beats.filter((_, k) => (k - 1) % 2 === 0)
    const { beatMap } = buildBeatMap(
      { ...raw(track.beats, 120), downbeats: halfBars },
      track.samples,
      options,
    )
    expect(beatMap.sections[0]!.meter).toEqual({ num: 4, den: 4 })
    expect(beatMap.phaseConfidence).toBeLessThan(0.5)
    expect(defaultAccent(beatMap)).toBe(false)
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

describe('buildBeatMap with frame activations (Beat This!)', () => {
  const FPS = 50
  const logit = (p: number) => Math.log(p / (1 - p))

  /**
   * Triplet feel at 140 BPM as Beat This! `small0` hears *Laid to Rest*: beat peaks on every
   * second triplet eighth (quarter-note triplets, 210 BPM) with a spurious one now and then,
   * while the drums accent every third (the quarter notes). Downbeats every fourth quarter.
   */
  function tripletSong(durationSec: number) {
    const frames = durationSec * FPS
    const tatum = 60 / 140 / 3
    const beat = new Float32Array(frames).fill(-6)
    const downbeat = new Float32Array(frames).fill(-6)
    const drums = new Float32Array(frames)
    const modelBeats: number[] = []
    for (let k = 0; 0.5 + k * tatum < durationSec - 0.5; k++) {
      const t = 0.5 + k * tatum
      const f = Math.round(t * FPS)
      drums[f] = k % 3 === 0 ? 1.2 : 0.4
      if (k % 2 === 0) {
        beat[f] = 3
        modelBeats.push(t)
      }
      if (k % 12 === 0) downbeat[f] = logit(0.9)
    }
    // Spurious peaks: double clicks between tracked beats.
    for (const t of [5.05, 11.2, 17.6]) beat[Math.round(t * FPS)] = 2
    const raw: RawBeats = {
      beats: [...modelBeats, 5.05, 11.2, 17.6].sort((a, b) => a - b),
      bpm: 210,
      bpmCandidates: [{ bpm: 210, score: 1 }],
      confidence: null,
      activation: { fps: FPS, beat, downbeat, drums },
    }
    return { raw, modelBeats }
  }

  const audio = new Float32Array(44_100 * 30)
  const opts = { ...options, durationSec: 30 }

  it('re-tracks at a hinted level, on the drums, without double clicks, in 4/4', () => {
    const { raw } = tripletSong(30)
    const { beatMap, level } = buildBeatMap(raw, audio, { ...opts, tempoHint: 140 })
    expect(level?.factor).toBeCloseTo(2 / 3)
    expect(beatMap.globalBpm).toBeGreaterThan(137)
    expect(beatMap.globalBpm).toBeLessThan(143)
    const t = beatMap.beats.map((b) => b.t)
    const intervals = t.slice(1).map((x, i) => x - t[i]!)
    expect(Math.min(...intervals)).toBeGreaterThan(0.38)
    expect(beatMap.sections[0]!.meter).toEqual({ num: 4, den: 4 })
    // Bars from the downbeat activation: beat 1 on the downbeats (every 12 tatums from 0.5 s).
    const bar = (60 / 140) * 4
    for (const b of beatMap.beats.filter((b) => b.barPos === 1)) {
      const phase = (((b.t - 0.5) % bar) + bar) % bar
      expect(Math.min(phase, bar - phase)).toBeLessThan(0.03)
    }
  })

  it("offers the model's own level back as an alternative", () => {
    const { raw } = tripletSong(30)
    const { beatMap } = buildBeatMap(raw, audio, { ...opts, tempoHint: 140 })
    expect(beatMap.alternatives).toHaveLength(1)
    expect(beatMap.alternatives![0]!.factor).toBeCloseTo(2 / 3)
    const tracked = beatMap.alternatives![0]!.tracked
    expect(tracked.length).toBeGreaterThan(beatMap.beats.length)
    // Re-tracked at the model's level: none of its double clicks.
    const gaps = tracked.slice(1).map((t, i) => t - tracked[i]!)
    expect(Math.min(...gaps)).toBeGreaterThan(0.25)
  })

  it("keeps the model's level without a hint, minus its double clicks", () => {
    const { raw } = tripletSong(30)
    const { level, beatMap } = buildBeatMap(raw, audio, opts)
    expect(level).toEqual({ factor: 1, fromHint: false })
    expect(beatMap.globalBpm).toBeGreaterThan(205)
    expect(beatMap.globalBpm).toBeLessThan(215)
    const t = beatMap.beats.map((b) => b.t)
    const intervals = t.slice(1).map((x, i) => x - t[i]!)
    expect(Math.min(...intervals)).toBeGreaterThan(0.25) // the spurious peaks are gone
    expect(beatMap.alternatives).toEqual([])
  })

  it('re-tracks at a tempo chip as re-analysis with that hint would, without the audio', () => {
    const { raw } = tripletSong(30)
    const { beatMap: analysed } = buildBeatMap(raw, audio, opts)
    const chip = analysed.bpmCandidates.find(
      (c) => Math.abs(c.bpm / analysed.globalBpm - 2 / 3) < 0.02,
    )
    expect(chip).toBeDefined()
    const map = retrackAtTempo(raw, analysed, chip!.bpm)!
    const hinted = buildBeatMap(raw, audio, { ...opts, tempoHint: chip!.bpm }).beatMap
    expect(map.beats).toEqual(hinted.beats)
    expect(map.globalBpm).toBeGreaterThan(137)
    expect(map.globalBpm).toBeLessThan(143)
    expect(map.sections[0]!.meter).toEqual({ num: 4, den: 4 })
  })

  it('re-tracks at a chip an octave off the level too (×2/3, then ×½)', () => {
    const { raw } = tripletSong(30)
    const { beatMap: analysed } = buildBeatMap(raw, audio, opts)
    const bpm = retrackAtTempo(raw, analysed, 70)!.globalBpm
    expect(bpm).toBeGreaterThan(68.5)
    expect(bpm).toBeLessThan(71.5)
  })

  it('needs frame activations', () => {
    const { raw } = tripletSong(30)
    const { beatMap: analysed } = buildBeatMap(raw, audio, opts)
    expect(retrackAtTempo({ ...raw, activation: undefined }, analysed, 140)).toBeNull()
  })

  it('keeps the model’s beats as they are with re-tracking off (the bench baseline)', () => {
    const { raw } = tripletSong(30)
    const { level, beatMap } = buildBeatMap(raw, audio, { ...opts, retrack: false })
    expect(level).toBeNull()
    expect(beatMap.globalBpm).toBeGreaterThan(200)
  })
})
