import { describe, expect, it } from 'vitest'
import type { BeatMap } from '../beatmap/types'
import { clickEvents, playedBeats } from './events'
import { clickFrame, renderClicks } from './render'
import { clickSamples } from './sounds'

function map(
  beats: { t: number; barPos: number | null }[],
  sections: BeatMap['sections'],
): BeatMap {
  return {
    version: 1,
    sourceSampleRate: 44_100,
    duration: 60,
    mode: 'fixed',
    suggestedMode: 'fixed',
    engine: 'test',
    globalBpm: 120,
    bpmCandidates: [],
    sections,
    beats,
    offsetMs: 0,
    confidence: 1,
    meterConfidence: 1,
    phaseConfidence: 1,
  }
}

const fourFour = (count: number, start: number, period: number, pickup = 0) =>
  Array.from({ length: count }, (_, k) => ({
    t: start + k * period + (k % 2 ? 0.004 : -0.004),
    barPos: ((k + 4 - pickup) % 4) + 1,
  }))

describe('playedBeats', () => {
  it('Follow plays the tracked beats', () => {
    const beats = fourFour(8, 1, 0.5)
    expect(playedBeats(map(beats, []), 'follow')).toEqual(
      beats.map(({ t, barPos }) => ({ t, barPos })),
    )
  })

  it('Fixed plays the section grid within the tracked beats, keeping bar positions', () => {
    const beats = fourFour(16, 2, 0.5, 1)
    const played = playedBeats(
      map(beats, [{ start: 0, meter: { num: 4, den: 4 }, bpm: 120, offset: 2 }]),
    )
    expect(played).toHaveLength(16)
    played.forEach((beat, k) => {
      expect(beat.t).toBeCloseTo(2 + k * 0.5, 9)
      expect(beat.barPos).toBe(beats[k]!.barPos)
    })
  })

  it('Fixed switches grids at a section start and carries the bar count over a gap', () => {
    const beats = [
      ...fourFour(8, 0, 0.5),
      ...fourFour(8, 4, 0.4).map((b, k) => ({ ...b, barPos: (k % 4) + 1 })),
    ]
    const gap = beats.filter((_, k) => k !== 10) // a tracked beat missing in section 2
    const played = playedBeats(
      map(gap, [
        { start: 0, meter: { num: 4, den: 4 }, bpm: 120, offset: 0 },
        { start: 4, meter: { num: 4, den: 4 }, bpm: 150, offset: 4 },
      ]),
    )
    expect(played).toHaveLength(16)
    expect(played[8]!.t).toBeCloseTo(4, 9)
    expect(played[9]!.t - played[8]!.t).toBeCloseTo(0.4, 9)
    expect(played.map((b) => b.barPos)).toEqual([1, 2, 3, 4, 1, 2, 3, 4, 1, 2, 3, 4, 1, 2, 3, 4])
  })

  it('Fixed with beats only has no bar positions', () => {
    const beats = fourFour(8, 0, 0.5).map((b) => ({ ...b, barPos: null }))
    expect(
      playedBeats(map(beats, [{ start: 0, meter: null, bpm: 120, offset: 0 }])).every(
        (b) => b.barPos === null,
      ),
    ).toBe(true)
  })
})

describe('clickEvents', () => {
  const beats = [
    { t: 0, barPos: 1 },
    { t: 0.5, barPos: 2 },
    { t: 1.1, barPos: 3 }, // slower: subdivisions follow
  ]

  it('accents beat 1 only when the accent is on (FR-C5)', () => {
    expect(clickEvents(beats, { subdivision: 1, accentDownbeat: true }).map((e) => e.kind)).toEqual(
      ['downbeat', 'beat', 'beat'],
    )
    expect(
      clickEvents(beats, { subdivision: 1, accentDownbeat: false }).map((e) => e.kind),
    ).toEqual(['beat', 'beat', 'beat'])
  })

  it('spaces subdivisions evenly between the beats around them (FR-C3)', () => {
    const events = clickEvents(beats, { subdivision: 2, accentDownbeat: true })
    const expected = [0, 0.25, 0.5, 0.8, 1.1, 1.4]
    events.forEach((e, k) => expect(e.t).toBeCloseTo(expected[k]!, 12))
    expect(events).toHaveLength(expected.length)
    const triplets = clickEvents(beats.slice(0, 2), { subdivision: 3, accentDownbeat: false })
    expect(triplets.filter((e) => e.kind === 'subdivision')).toHaveLength(4)
  })
})

describe('click sounds', () => {
  it.each(['woodblock', 'beep', 'sidestick', 'cowbell'] as const)(
    '%s: accent and normal, sounding at once',
    (sound) => {
      const { accent, normal } = clickSamples(sound, 48_000)
      for (const s of [accent, normal]) {
        expect(Math.max(...s.map(Math.abs))).toBeCloseTo(0.8, 5)
        // Within the first millisecond it is already sounding.
        expect(Math.max(...s.subarray(0, 48).map(Math.abs))).toBeGreaterThan(0.05)
      }
      expect(accent).not.toEqual(normal)
    },
  )
})

describe('renderClicks', () => {
  const rate = 44_100
  const samples = { accent: Float32Array.of(1, 0.5), normal: Float32Array.of(0.25, 0.125) }
  const levels = { downbeat: 0, beat: -6.0206, subdivision: -12 }
  const events = clickEvents(
    [
      { t: 0.1, barPos: 1 },
      { t: 0.3333, barPos: 2 },
    ],
    { subdivision: 1, accentDownbeat: true },
  )

  it('places each click on the nearest frame at its level', () => {
    const out = new Float32Array(rate)
    renderClicks(out, 0, rate, events, samples, levels)
    expect(out[4410]).toBe(1)
    expect(out[4411]).toBe(0.5)
    const at = clickFrame(0.3333, rate)
    expect(at).toBe(14_699)
    expect(out[at]).toBeCloseTo(0.125, 5)
    expect(out.reduce((n, v) => n + (v !== 0 ? 1 : 0), 0)).toBe(4)
  })

  it('renders the same in chunks as in one go, also across a chunk edge', () => {
    const whole = new Float32Array(20_000)
    renderClicks(whole, 0, rate, events, samples, levels)
    const chunked = new Float32Array(20_000)
    for (let start = 0; start < 20_000; start += 4411) {
      const part = new Float32Array(Math.min(4411, 20_000 - start))
      renderClicks(part, start, rate, events, samples, levels)
      chunked.set(part, start)
    }
    expect(chunked).toEqual(whole)
  })
})
