import { createRequire } from 'node:module'
import { beforeAll, describe, expect, it } from 'vitest'
import { renderDrumTrack } from '../audio/synth'
import {
  DEFAULT_MAX_BPM,
  DEFAULT_MIN_BPM,
  ESSENTIA_TEMPO_LIMITS,
  EssentiaEngine,
  candidatesFromEstimates,
  clampTempoRange,
  type EssentiaLike,
  type EssentiaVector,
} from './essentia-engine'
import { beatFMeasure, tempoAccuracy } from './evaluate'

// Node uses the UMD build of the same WASM the worker loads as an ES module.
interface EssentiaUmd {
  EssentiaWASM: { HEAPU8: Uint8Array }
  Essentia: new (wasm: unknown) => EssentiaLike
}
const { EssentiaWASM, Essentia } = createRequire(import.meta.url)('essentia.js') as EssentiaUmd

const signal = () => new AbortController().signal
let essentia: EssentiaLike

beforeAll(() => {
  essentia = new Essentia(EssentiaWASM)
})

describe('clampTempoRange', () => {
  const { minTempo, maxTempo, minSpan } = ESSENTIA_TEMPO_LIMITS
  const isAccepted = (range: { minTempo: number; maxTempo: number }) =>
    range.minTempo >= minTempo.min &&
    range.minTempo <= minTempo.max &&
    range.maxTempo >= maxTempo.min &&
    range.maxTempo <= maxTempo.max &&
    range.maxTempo - range.minTempo >= minSpan

  it('keeps values inside the range RhythmExtractor2013 accepts', () => {
    expect(clampTempoRange(30, 300)).toEqual({ minTempo: 40, maxTempo: 250 })
    expect(clampTempoRange(195, 260)).toEqual({ minTempo: 180, maxTempo: 250 })
    expect(clampTempoRange(40, 50)).toEqual({ minTempo: 40, maxTempo: 60 })
  })

  it('swaps reversed bounds and widens ranges narrower than 20 BPM around their centre', () => {
    expect(clampTempoRange(100, 20)).toEqual({ minTempo: 40, maxTempo: 100 })
    expect(clampTempoRange(51, 69)).toEqual({ minTempo: 50, maxTempo: 70 })
    expect(clampTempoRange(120, 120)).toEqual({ minTempo: 110, maxTempo: 130 })
  })

  it('falls back to the defaults for non-finite bounds', () => {
    expect(clampTempoRange(Number.NaN, Number.NaN)).toEqual({
      minTempo: DEFAULT_MIN_BPM,
      maxTempo: DEFAULT_MAX_BPM,
    })
    expect(clampTempoRange(40, Number.NaN)).toEqual({ minTempo: 40, maxTempo: DEFAULT_MAX_BPM })
    expect(isAccepted(clampTempoRange(-Infinity, Infinity))).toBe(true)
  })

  it('accepts every ±15% tap-tempo hint from 20 to 400 BPM (FR-A6)', () => {
    for (let tapped = 20; tapped <= 400; tapped += 0.5) {
      const range = clampTempoRange(tapped * 0.85, tapped * 1.15)
      expect(isAccepted(range), `tapped ${tapped}`).toBe(true)
    }
  })
})

// A fake Essentia that records every vector it hands out, so vector lifetimes can be checked
// exactly, on every path, without running the real (slow) analysis.
interface FakeVector extends EssentiaVector {
  deletes: number
}
function fakeVector(values: readonly number[]): FakeVector {
  const vector: FakeVector = {
    deletes: 0,
    size: () => values.length,
    get: (i) => values[i]!,
    delete: () => {
      vector.deletes++
    },
  }
  return vector
}
function fakeEssentia(run: () => { bpm: number; confidence?: number }) {
  const vectors: FakeVector[] = []
  const make = (values: readonly number[]) => {
    const vector = fakeVector(values)
    vectors.push(vector)
    return vector
  }
  const fake: EssentiaLike = {
    version: 'fake',
    arrayToVector: () => make([]),
    RhythmExtractor2013: () => {
      const { bpm, confidence = 2.66 } = run()
      return {
        bpm,
        confidence,
        ticks: make([0.5, 1, 1.5]),
        estimates: make([bpm, bpm]),
        bpmIntervals: make([0.5, 0.5]),
      }
    },
  }
  return { fake, vectors }
}

describe('EssentiaEngine vector lifetimes and degenerate results', () => {
  const audio = new Float32Array(1000).fill(0.5)

  it('deletes the input and all three result vectors exactly once', async () => {
    const { fake, vectors } = fakeEssentia(() => ({ bpm: 120 }))
    const result = await new EssentiaEngine(fake).analyze(audio, { signal: signal() })
    expect(result.bpm).toBe(120)
    expect(result.confidence).toBeCloseTo(0.5, 2)
    expect(vectors).toHaveLength(4)
    expect(vectors.map((v) => v.deletes)).toEqual([1, 1, 1, 1])
  })

  it('deletes the input and reports a native (numeric) exception as an Error', async () => {
    const { fake, vectors } = fakeEssentia(() => {
      throw 5_123_456
    })
    await expect(new EssentiaEngine(fake).analyze(audio, { signal: signal() })).rejects.toThrow(
      'Essentia threw a native exception (5123456)',
    )
    expect(vectors.map((v) => v.deletes)).toEqual([1])
  })

  it('reports no tempo for a result outside the requested range, or 0 BPM', async () => {
    for (const bpm of [738.3, 0, Number.NaN]) {
      const { fake, vectors } = fakeEssentia(() => ({ bpm }))
      const result = await new EssentiaEngine(fake).analyze(audio, {
        signal: signal(),
        minBpm: 60,
        maxBpm: 120,
      })
      expect(result).toEqual({ beats: [], bpm: 0, bpmCandidates: [], confidence: 0 })
      expect(vectors.map((v) => v.deletes)).toEqual([1, 1, 1, 1])
    }
  })

  it('reports no tempo for silence without calling Essentia', async () => {
    const { fake, vectors } = fakeEssentia(() => ({ bpm: 738.3 }))
    const result = await new EssentiaEngine(fake).analyze(new Float32Array(44_100), {
      signal: signal(),
    })
    expect(result.beats).toEqual([])
    expect(vectors).toHaveLength(0)
  })
})

describe('candidatesFromEstimates', () => {
  it('ranks the dominant estimate first', () => {
    const candidates = candidatesFromEstimates(120, [120, 120.4, 119.8, 60, 240])
    expect(candidates[0]).toEqual({ bpm: 120, score: 0.6 })
    // 120.4 and 119.8 merge into 120; the octave alternatives stay.
    expect(candidates.map((c) => c.bpm)).toEqual([120, 60, 240])
  })

  it('falls back to the global bpm when there are no estimates', () => {
    expect(candidatesFromEstimates(97.25, [])).toEqual([{ bpm: 97.3, score: 1 }])
  })
})

// Real WASM analyses take 0.2–1 s each on an Apple M3; the explicit timeout leaves room for
// slower machines.
describe('EssentiaEngine on synthetic drums', { timeout: 30_000 }, () => {
  const track = renderDrumTrack({ bpm: 120, durationSec: 30 })

  it('multifeature finds tempo and beats, with a 0..1 confidence', async () => {
    const result = await new EssentiaEngine(essentia, 'multifeature').analyze(track.samples, {
      signal: signal(),
    })
    expect(tempoAccuracy(result.bpm, 120).acc1).toBe(true)
    expect(beatFMeasure(result.beats, track.beats).fMeasure).toBeGreaterThan(0.9)
    expect(result.confidence).toBeGreaterThan(0)
    expect(result.confidence).toBeLessThanOrEqual(1)
    expect(result.bpmCandidates[0]?.bpm).toBeCloseTo(120, 0)
  })

  it('degara reports no confidence (null)', async () => {
    const result = await new EssentiaEngine(essentia, 'degara').analyze(track.samples, {
      signal: signal(),
    })
    expect(result.confidence).toBeNull()
    expect(beatFMeasure(result.beats, track.beats).fMeasure).toBeGreaterThan(0.9)
  })

  it('accepts tempo limits outside Essentia’s range without throwing', async () => {
    const result = await new EssentiaEngine(essentia).analyze(track.samples, {
      signal: signal(),
      minBpm: 10,
      maxBpm: 400,
    })
    expect(tempoAccuracy(result.bpm, 120).acc2).toBe(true)
  })

  it('accepts a narrow tap-tempo hint without a native exception', async () => {
    const result = await new EssentiaEngine(essentia).analyze(track.samples, {
      signal: signal(),
      minBpm: 51,
      maxBpm: 69,
    })
    expect(Number.isFinite(result.bpm)).toBe(true)
  })

  it('reports no tempo for real digital silence', async () => {
    const result = await new EssentiaEngine(essentia).analyze(new Float32Array(44_100 * 20), {
      signal: signal(),
    })
    expect(result).toEqual({ beats: [], bpm: 0, bpmCandidates: [], confidence: 0 })
  })

  it('rejects an aborted request and empty audio', async () => {
    const controller = new AbortController()
    controller.abort()
    const engine = new EssentiaEngine(essentia)
    await expect(engine.analyze(track.samples, { signal: controller.signal })).rejects.toThrow()
    await expect(engine.analyze(new Float32Array(0), { signal: signal() })).rejects.toThrow(
      RangeError,
    )
  })
})

// Spike S1: what SPEC FR-A6 and FR-A8 rely on for fast songs. If an engine change breaks these,
// revisit FR-A8's ×2 strategy.
describe('EssentiaEngine on fast tempos', { timeout: 30_000 }, () => {
  it('returns the exact half-time pulse at 180 BPM with the default range', async () => {
    const track = renderDrumTrack({ bpm: 180, durationSec: 20 })
    const result = await new EssentiaEngine(essentia).analyze(track.samples, { signal: signal() })
    expect(tempoAccuracy(result.bpm, 90).acc1).toBe(true)
    expect(beatFMeasure(result.beats, track.beats).precision).toBeGreaterThan(0.95)
  })

  it('tracks 200 BPM directly when the tempo hint raises minBpm', async () => {
    const track = renderDrumTrack({ bpm: 200, durationSec: 20 })
    const result = await new EssentiaEngine(essentia).analyze(track.samples, {
      signal: signal(),
      minBpm: 150,
      maxBpm: 250,
    })
    expect(tempoAccuracy(result.bpm, 200).acc1).toBe(true)
    expect(beatFMeasure(result.beats, track.beats).fMeasure).toBeGreaterThan(0.9)
  })

  it('returns the exact half-time pulse at 240 BPM, so doubling recovers every beat', async () => {
    const track = renderDrumTrack({ bpm: 240, durationSec: 20 })
    const result = await new EssentiaEngine(essentia).analyze(track.samples, { signal: signal() })
    expect(tempoAccuracy(result.bpm, 120).acc1).toBe(true)
    const score = beatFMeasure(result.beats, track.beats)
    expect(score.precision).toBeGreaterThan(0.95)
    expect(score.recall).toBeCloseTo(0.5, 1)
  })
})
