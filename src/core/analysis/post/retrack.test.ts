import { describe, expect, it } from 'vitest'
import { drumsFromMel } from '../beatthis/engine'
import { logMelSpectrogram, MEL_FPS, MEL_RATE } from '../beatthis/melspec'
import { chooseLevel, localPeriod, retrack, trackFrames } from './retrack'

const FPS = MEL_FPS
const RATE = MEL_RATE

/** Seeded noise, so the tests don't vary. */
function noise(seed = 1) {
  let s = seed
  return () => {
    s = (s * 1_103_515_245 + 12_345) % 2 ** 31
    return s / 2 ** 30 - 1
  }
}

/** Mono audio with 15 ms noise bursts at `times` (seconds), each `gain` loud. */
function bursts(durationSec: number, hits: { t: number; gain: number }[]): Float32Array {
  const audio = new Float32Array(Math.round(durationSec * RATE))
  const random = noise()
  for (const { t, gain } of hits) {
    const start = Math.round(t * RATE)
    for (let i = 0; i < 0.015 * RATE && start + i < audio.length; i++)
      audio[start + i] = gain * random() * Math.exp(-i / (0.004 * RATE))
  }
  return audio
}

/**
 * Triplet feel at 140 BPM: a hit on every triplet eighth (1/7 s apart at 50 fps, ~7 frames),
 * accented on the quarter notes (every third).
 */
function tripletFeel(durationSec: number) {
  const tatum = 60 / 140 / 3
  const hits: { t: number; gain: number }[] = []
  for (let k = 0; k * tatum < durationSec - 0.1; k++)
    hits.push({ t: 0.5 + k * tatum, gain: k % 3 === 0 ? 0.9 : 0.1 })
  return hits.filter((h) => h.t < durationSec - 0.1)
}

/** The drum envelope as the app computes it: from Beat This!'s mel spectrogram. */
const drums = (audio: Float32Array) => drumsFromMel(logMelSpectrogram(audio))

describe('drumsFromMel', () => {
  it('peaks within a frame of each hit', () => {
    const times = [1, 1.5, 2.25, 3]
    const env = drums(
      bursts(
        4,
        times.map((t) => ({ t, gain: 0.5 })),
      ),
    )
    for (const t of times) {
      const f = Math.round(t * FPS)
      const local = Math.max(env[f - 1]!, env[f]!, env[f + 1]!)
      expect(local).toBeGreaterThan(0.8)
      // Quiet between hits.
      expect(env[f + 10]!).toBeLessThan(0.1)
    }
  })
})

describe('localPeriod', () => {
  it('follows the steady stretches and holds across erratic ones', () => {
    const steadyA = Array.from({ length: 20 }, (_, i) => i * 0.5)
    const erratic = [10.1, 10.25, 10.9, 11.05, 11.6, 11.7, 12.3]
    const steadyB = Array.from({ length: 20 }, (_, i) => 13 + i * 0.4)
    const period = localPeriod([...steadyA, ...erratic, ...steadyB])!
    expect(period(5)).toBeCloseTo(0.5, 2)
    expect(period(18)).toBeCloseTo(0.4, 2)
    // Across the erratic stretch: between the two, never its 0.1–0.15 s intervals.
    expect(period(11)).toBeGreaterThan(0.39)
    expect(period(11)).toBeLessThan(0.51)
  })

  it('ignores a few steady beats at another level (Nomad: 4 triplet eighths)', () => {
    // A song at 140 whose model holds 4/3 of the beat for 6 beats at the start, then is lost.
    const beat = 60 / 140
    const other = Array.from({ length: 7 }, (_, i) => 0.5 + i * beat * (4 / 3))
    const lost = [4.3, 4.45, 4.9, 5.3, 5.42, 6.0, 6.2, 6.33, 7.0, 7.2, 7.3]
    const song = Array.from({ length: 60 }, (_, i) => 8 + i * beat)
    const period = localPeriod([...other, ...lost, ...song])!
    expect(period(1)).toBeCloseTo(beat, 2)
    expect(period(6)).toBeCloseTo(beat, 2)
  })

  it('is null without two beats', () => {
    expect(localPeriod([1])).toBeNull()
  })
})

describe('chooseLevel', () => {
  // The model counts quarter-note triplets: beats at 210 BPM.
  const modelBeats = Array.from({ length: 140 }, (_, i) => 0.5 + (i * 60) / 210)

  it("keeps the model's level without a hint", () => {
    expect(chooseLevel(modelBeats)).toEqual({ factor: 1, fromHint: false })
  })

  it('takes the level nearest a tap-tempo hint, octaves aside', () => {
    expect(chooseLevel(modelBeats, 140).factor).toBeCloseTo(2 / 3)
    expect(chooseLevel(modelBeats, 70).factor).toBeCloseTo(2 / 3)
    expect(chooseLevel(modelBeats, 105).factor).toBe(1) // ½ of 210: an octave, for applyTempoHint
    expect(chooseLevel(modelBeats, 315).factor).toBeCloseTo(3 / 2)
    expect(chooseLevel(modelBeats, 140).fromHint).toBe(true)
  })
})

describe('trackFrames', () => {
  it('keeps one beat per period through spurious peaks and gaps', () => {
    const obs = new Float32Array(1000)
    for (let f = 10; f < 1000; f += 25) obs[f] = 1
    obs[310] = 0.9 // spurious, between beats
    obs[322] = 0.8
    for (let f = 585; f <= 660; f += 25) obs[f] = 0 // a gap of four beats
    const frames = trackFrames(obs, new Float64Array(1000).fill(25))
    const intervals = frames.slice(1).map((f, i) => f - frames[i]!)
    expect(Math.min(...intervals)).toBeGreaterThanOrEqual(22)
    expect(Math.max(...intervals)).toBeLessThanOrEqual(28)
    expect(frames).toContain(310 + 0) // the real beat at 310 stays
    expect(frames).not.toContain(322)
  })
})

describe('retrack', () => {
  it('re-tracks triplet feel at a hinted quarter note, on the accented triplet eighths', () => {
    const durationSec = 40
    const env = drums(bursts(durationSec, tripletFeel(durationSec)))
    const frames = env.length
    // The model's activation: peaks on every second tatum (quarter-note triplets).
    const modelBeats = Array.from({ length: 130 }, (_, i) => 0.5 + (i * 60) / 210).filter(
      (t) => t < durationSec - 1,
    )
    const beat = new Float32Array(frames).fill(-6)
    for (const t of modelBeats) beat[Math.round(t * FPS)] = 4
    const result = retrack(
      { fps: FPS, beat, downbeat: new Float32Array(frames).fill(-6), drums: env },
      modelBeats,
      140,
    )!
    expect(result.level.factor).toBeCloseTo(2 / 3)
    const intervals = result.beats.slice(1).map((t, i) => t - result.beats[i]!)
    const median = [...intervals].sort((a, b) => a - b)[intervals.length >> 1]!
    expect(60 / median).toBeGreaterThan(136)
    expect(60 / median).toBeLessThan(144)
    // On the accented tatums (the quarters), within a frame.
    const quarter = 60 / 140
    for (const t of result.beats.slice(2, -2)) {
      const phase = (((t - 0.5) % quarter) + quarter) % quarter
      expect(Math.min(phase, quarter - phase)).toBeLessThan(0.025)
    }
    expect(result.beats[0]!).toBeGreaterThan(modelBeats[0]! - quarter / 2 - 1e-9)
    expect(result.beats.at(-1)!).toBeLessThan(modelBeats.at(-1)! + quarter / 2 + 1e-9)
  })

  it("keeps the model's level without a hint, dropping its double clicks", () => {
    const frames = 30 * FPS
    const modelBeats = Array.from({ length: 100 }, (_, i) => 0.5 + i * 0.28).filter((t) => t < 29)
    const beat = new Float32Array(frames).fill(-6)
    for (const t of modelBeats) beat[Math.round(t * FPS)] = 4
    for (const t of [3.2, 10.06, 17.5]) beat[Math.round(t * FPS)] = 2 // between beats
    const result = retrack(
      { fps: FPS, beat, downbeat: new Float32Array(frames), drums: new Float32Array(frames) },
      [...modelBeats, 3.2, 10.06, 17.5].sort((a, b) => a - b),
    )!
    expect(result.level.factor).toBe(1)
    expect(result.beats).toHaveLength(modelBeats.length)
    result.beats.forEach((t, i) => expect(t).toBeCloseTo(modelBeats[i]!, 1))
  })
})
