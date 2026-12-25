import { describe, expect, it } from 'vitest'
import { playedBeats } from '../click/events'
import {
  addBeat,
  applyAlternative,
  applyTempo,
  deleteBeat,
  mergeReanalysis,
  moveBeat,
  nudge,
  refitRange,
  renumberBars,
  scaleTempo,
  sectionAt,
  scaleSectionTempo,
  setBpm,
  setMeter,
  shiftDownbeat,
  shiftSectionDownbeat,
  splitSection,
  tapBpm,
} from './edit'
import type { BeatMap, Section } from './types'

const FOUR = { num: 4, den: 4 }
const THREE = { num: 3, den: 4 }

/** `count` beats every `period` s from `start`, 4/4 with the downbeat on the first. */
function song(count = 16, period = 0.5, start = 1, sections?: Section[]): BeatMap {
  return {
    version: 1,
    sourceSampleRate: 44_100,
    duration: 60,
    mode: 'follow',
    suggestedMode: 'follow',
    engine: 'test',
    globalBpm: 60 / period,
    bpmCandidates: [],
    sections: sections ?? [{ start: 0, meter: FOUR, bpm: 60 / period, offset: start }],
    beats: Array.from({ length: count }, (_, k) => ({
      t: start + k * period,
      barPos: (k % 4) + 1,
    })),
    offsetMs: 0,
    confidence: 1,
    meterConfidence: 1,
    phaseConfidence: 1,
  }
}

const times = (map: BeatMap) => map.beats.map((b) => b.t)
const bars = (map: BeatMap) => map.beats.map((b) => b.barPos)

describe('edit commands are pure', () => {
  it('never change their input', () => {
    const map = song()
    const frozen = structuredClone(map)
    scaleTempo(map, 2)
    scaleTempo(map, 0.5, [2, 4])
    shiftDownbeat(map, 1)
    setMeter(map, THREE)
    setBpm(map, 100)
    moveBeat(map, 3, 2.6)
    addBeat(map, 1.25)
    deleteBeat(map, 2)
    refitRange(map, [1, 3])
    expect(map).toEqual(frozen)
  })
})

describe('renumberBars', () => {
  it('counts from the first downbeat, with a pickup before it', () => {
    const map = song(6)
    map.beats[0]!.barPos = 4
    map.beats[1]!.barPos = 1
    map.beats[2]!.barPos = null
    expect(bars(renumberBars(map))).toEqual([4, 1, 2, 3, 4, 1])
  })

  it('leaves beats-only sections without bars', () => {
    const map = song(4, 0.5, 1, [{ start: 0, meter: null, bpm: 120, offset: 1 }])
    expect(bars(renumberBars(map))).toEqual([null, null, null, null])
  })
})

describe('scaleTempo (×2, ×½)', () => {
  it('×2 adds midpoints, keeps the downbeats and doubles the tempo', () => {
    const doubled = scaleTempo(song(4), 2)
    expect(times(doubled)).toEqual([1, 1.25, 1.5, 1.75, 2, 2.25, 2.5])
    expect(bars(doubled)).toEqual([1, 2, 3, 4, 1, 2, 3])
    expect(doubled.globalBpm).toBe(240)
    expect(doubled.sections[0]!.bpm).toBe(240)
  })

  it('×½ keeps every other beat from the first downbeat and moves the grid onto it', () => {
    const map = song(9)
    map.beats = map.beats.map((b, k) => ({ ...b, barPos: ((k + 3) % 4) + 1 })) // pickup: 4 1 2 3 …
    map.sections[0]!.offset = 1
    const halved = scaleTempo(map, 0.5)
    expect(times(halved)).toEqual([1.5, 2.5, 3.5, 4.5])
    expect(halved.globalBpm).toBe(60)
    expect(halved.sections[0]!.bpm).toBe(60)
    expect(halved.sections[0]!.offset).toBeCloseTo(1.5, 9)
  })

  it('in a range, splits sections there and leaves the rest alone', () => {
    const scaled = scaleTempo(song(16), 2, [3, 5])
    expect(scaled.sections.map((s) => [s.start, s.bpm])).toEqual([
      [0, 120],
      [3, 240],
      [5, 120],
    ])
    expect(times(scaled).filter((t) => t < 3)).toEqual([1, 1.5, 2, 2.5])
    expect(times(scaled).filter((t) => t >= 3 && t <= 5)).toHaveLength(9)
    expect(times(scaled).filter((t) => t > 5)).toHaveLength(7)
    expect(scaled.globalBpm).toBe(120)
  })

  it('×2 then ×½ gives the beats back', () => {
    const map = song(8)
    expect(times(scaleTempo(scaleTempo(map, 2), 0.5))).toEqual(times(map))
  })
})

describe('shiftDownbeat', () => {
  it('moves beat 1 one beat later or earlier', () => {
    expect(bars(shiftDownbeat(song(5), 1))).toEqual([4, 1, 2, 3, 4])
    expect(bars(shiftDownbeat(song(5), -1))).toEqual([2, 3, 4, 1, 2])
    // The user knows where beat 1 is.
    expect(shiftDownbeat({ ...song(5), phaseConfidence: 0.2 }, 1).phaseConfidence).toBe(1)
  })

  it('in a range only', () => {
    expect(bars(shiftDownbeat(song(8), 1, [3, 5]))).toEqual([1, 2, 3, 4, 4, 1, 2, 3])
  })
})

describe('per section', () => {
  // song(8): beats at 1, 1.5, … 4.5; a section from 3 s (the fifth beat) to the end.
  const split = () => splitSection(song(8), 3)

  it('moves one section’s downbeat, the rest stay', () => {
    expect(bars(shiftSectionDownbeat(split(), 1, 1))).toEqual([1, 2, 3, 4, 4, 1, 2, 3])
    expect(bars(shiftSectionDownbeat(split(), 1, -1))).toEqual([1, 2, 3, 4, 2, 3, 4, 1])
    expect(bars(shiftSectionDownbeat(split(), 0, 1))).toEqual([4, 1, 2, 3, 1, 2, 3, 4])
    expect(shiftSectionDownbeat(split(), 5, 1)).toEqual(split())
  })

  it('×2 and ×½ in one section only, without touching its neighbour’s first beat', () => {
    const doubled = scaleSectionTempo(split(), 0, 2)
    expect(doubled.beats.map((b) => b.t)).toEqual([
      1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.5, 4, 4.5,
    ])
    expect(doubled.globalBpm).toBe(split().globalBpm)
    const halved = scaleSectionTempo(split(), 0, 0.5)
    expect(halved.beats.map((b) => b.t)).toEqual([1, 2, 3, 3.5, 4, 4.5])
    expect(scaleSectionTempo(song(8), 0, 2).globalBpm).toBe(song(8).globalBpm * 2)
  })
})

describe('setMeter', () => {
  it('re-counts bars, or drops them for beats only', () => {
    expect(bars(setMeter(song(7), THREE))).toEqual([1, 2, 3, 1, 2, 3, 1])
    expect(bars(setMeter(song(3), null))).toEqual([null, null, null])
  })

  it('per section', () => {
    const map = splitSection(song(8), 3)
    expect(bars(setMeter(map, THREE, 1))).toEqual([1, 2, 3, 4, 1, 2, 3, 1])
  })
})

describe('setBpm', () => {
  it('keeps the first grid beat, switches to Fixed and plays the new tempo', () => {
    const map = setBpm(song(16), 100)
    expect(map.mode).toBe('fixed')
    expect(map.globalBpm).toBe(100)
    const played = playedBeats(map)
    expect(played[0]!.t).toBeCloseTo(1, 9)
    expect(played[1]!.t - played[0]!.t).toBeCloseTo(0.6, 9)
  })

  it('per section leaves the others', () => {
    const map = setBpm(splitSection(song(16), 5), 90, 1)
    expect(map.sections.map((s) => s.bpm)).toEqual([120, 90])
    expect(map.sections[1]!.offset).toBeCloseTo(5, 9)
    expect(map.globalBpm).toBe(120)
  })

  it('refuses tempos out of range', () => {
    expect(() => setBpm(song(), 5)).toThrow(RangeError)
  })
})

describe('nudge', () => {
  it('moves what is played', () => {
    const map = nudge(nudge(song(4), 12), -2)
    expect(map.offsetMs).toBe(10)
    expect(playedBeats(map, 'follow').map((b) => b.t)).toEqual([1.01, 1.51, 2.01, 2.51])
    expect(playedBeats(map, 'fixed')[0]!.t).toBeCloseTo(1.01, 9)
  })
})

describe('per-beat edits', () => {
  it('moveBeat stays between its neighbours and marks the beat', () => {
    const moved = moveBeat(song(4), 1, 1.6)
    expect(moved.beats[1]).toEqual({ t: 1.6, barPos: 2, userEdited: true })
    expect(moveBeat(song(4), 1, 5).beats[1]!.t).toBeCloseTo(1.98, 9)
    expect(moveBeat(song(4), 0, -3).beats[0]!.t).toBe(0)
  })

  it('addBeat counts on from the new beat; bars before it stay', () => {
    const added = addBeat(song(6), 2.25)
    expect(times(added)).toEqual([1, 1.5, 2, 2.25, 2.5, 3, 3.5])
    expect(bars(added)).toEqual([1, 2, 3, 4, 1, 2, 3])
    expect(added.beats[3]!.userEdited).toBe(true)
  })

  it('addBeat ignores a beat on top of another', () => {
    const map = song(4)
    expect(addBeat(map, 1.51)).toBe(map)
  })

  it('deleteBeat counts on from the gap', () => {
    const deleted = deleteBeat(song(6), 1)
    expect(times(deleted)).toEqual([1, 2, 2.5, 3, 3.5])
    expect(bars(deleted)).toEqual([1, 2, 3, 4, 1])
  })

  it('refitRange evens out a range, keeping the count', () => {
    const map = song(6)
    map.beats[2]!.t += 0.08
    map.beats[3]!.t -= 0.05
    const fitted = refitRange(map, [1, 3.5])
    const gaps = times(fitted)
      .slice(1)
      .map((t, i) => t - times(fitted)[i]!)
    for (const gap of gaps) expect(gap).toBeCloseTo(gaps[0]!, 9)
    expect(fitted.beats).toHaveLength(6)
    expect(fitted.beats.every((b) => b.userEdited)).toBe(true)
  })
})

describe('sections', () => {
  it('splitSection copies the meter and grid; splitting at a start is a no-op', () => {
    const split = splitSection(song(), 4)
    expect(split.sections).toEqual([
      { start: 0, meter: FOUR, bpm: 120, offset: 1 },
      { start: 4, meter: FOUR, bpm: 120, offset: 1 },
    ])
    expect(splitSection(split, 4)).toBe(split)
    expect(sectionAt(split, 3.9)).toBe(0)
    expect(sectionAt(split, 4)).toBe(1)
  })
})

describe('applyAlternative', () => {
  it('restores the tracked beats of a range and uses the alternative up', () => {
    const map = song(8)
    map.alternatives = [{ start: 2, end: 3, factor: 2, tracked: [2, 3] }]
    const restored = applyAlternative(map, 0)
    expect(times(restored)).toEqual([1, 1.5, 2, 3, 3.5, 4, 4.5])
    expect(restored.alternatives).toEqual([])
  })
})

describe('applyTempo (tempo chips)', () => {
  it('×2 and ×½ chips re-count the beats; others set the grid', () => {
    expect(applyTempo(song(4), 240).beats).toHaveLength(7)
    expect(applyTempo(song(8), 60).beats).toHaveLength(4)
    const other = applyTempo(song(8), 180)
    expect(other.beats).toHaveLength(8)
    expect(other.sections[0]!.bpm).toBe(180)
    expect(other.mode).toBe('fixed')
  })

  it('re-tracks other chips where it can, else sets the grid; never ×2 or ×½', () => {
    const retracked = song(6, 0.5, 2 / 3)
    const calls: number[] = []
    const retrack = (_: unknown, bpm: number) => (calls.push(bpm), retracked)
    expect(applyTempo(song(8), 180, retrack)).toBe(retracked)
    expect(applyTempo(song(4), 240, retrack).beats).toHaveLength(7)
    expect(calls).toEqual([180])
    expect(applyTempo(song(8), 180, () => null).sections[0]!.bpm).toBe(180)
  })
})

describe('mergeReanalysis', () => {
  it('keeps edited beats in place of the fresh ones near them', () => {
    const previous = moveBeat(song(8), 2, 2.1)
    const fresh = song(8, 0.5, 1.02)
    const merged = mergeReanalysis(previous, fresh)
    expect(merged.beats).toHaveLength(8)
    expect(merged.beats[2]).toMatchObject({ t: 2.1, userEdited: true })
    expect(merged.beats[3]!.t).toBeCloseTo(2.52, 9)
  })

  it('is the fresh analysis when nothing was edited, with the nudge and mode kept', () => {
    const fresh = song(8, 0.5, 1.02)
    const previous = { ...nudge(song(8), 12), mode: 'fixed' as const }
    expect(mergeReanalysis(previous, fresh)).toEqual({ ...fresh, offsetMs: 12, mode: 'fixed' })
  })
})

describe('tapBpm', () => {
  it('needs three taps, then gives the median', () => {
    expect(tapBpm([0, 0.5])).toBeNull()
    expect(tapBpm([0, 0.5, 1, 1.52, 2])).toBe(120)
  })

  it('starts over after a pause', () => {
    expect(tapBpm([0, 0.4, 0.8, 5, 5.5, 6])).toBe(120)
    expect(tapBpm([0, 0.4, 0.8, 5, 5.5])).toBeNull()
  })
})
