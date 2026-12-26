import { describe, expect, it } from 'vitest'
import { playedBeats, trackedBeat } from '../click/events'
import { unevenBars } from '../practice/loop'
import {
  addBeat,
  applyAlternative,
  deleteBeat,
  mergeReanalysis,
  moveBeat,
  scaleSectionTempo,
  scaleTempo,
  sectionAt,
  setBpm,
  setMeter,
  shiftBarsFrom,
  shiftDownbeat,
  splitSection,
  startBars,
  toggleDownbeat,
} from './edit'
import type { BeatMap, Section } from './types'

const FOUR = { num: 4, den: 4 }
const THREE = { num: 3, den: 4 }

/** A beat every half second from 1 s, with these places in the bar. */
function song(positions: (number | null)[], sections?: Section[]): BeatMap {
  return {
    version: 1,
    sourceSampleRate: 44_100,
    duration: 60,
    mode: 'follow',
    suggestedMode: 'follow',
    engine: 'test',
    globalBpm: 120,
    bpmCandidates: [],
    sections: sections ?? [{ start: 0, meter: FOUR, bpm: 120, offset: 1 }],
    beats: positions.map((barPos, i) => ({ t: 1 + 0.5 * i, barPos })),
    offsetMs: 0,
    confidence: 1,
    meterConfidence: 1,
    phaseConfidence: 0.2,
  }
}

const bars = (map: BeatMap) => map.beats.map((beat) => beat.barPos)
/** Written as text: "1234 12 1234", one group per bar. */
const read = (text: string) => [...text.replaceAll(' ', '')].map(Number)
const from = (text: string) => song(read(text))
const write = (map: BeatMap) =>
  bars(map)
    .map((barPos, i) => `${barPos === 1 && i ? ' ' : ''}${barPos ?? '-'}`)
    .join('')

describe('toggleDownbeat', () => {
  it('joins bars that were cut in two, one tap each', () => {
    let map = from('1234 12 12 12 12 1234')
    map = toggleDownbeat(map, 6)
    expect(write(map)).toBe('1234 1234 12 12 1234')
    map = toggleDownbeat(map, 10)
    expect(write(map)).toBe('1234 1234 1234 1234')
    expect(map.beats[10]).toMatchObject({ barPos: 3, userEdited: true, barEdited: true })
    expect(map.beats[11]!.barEdited).toBeUndefined()
  })

  it('cuts a bar in two; the later bars stay', () => {
    expect(write(toggleDownbeat(from('1234 1234 1234'), 6))).toBe('1234 12 12 1234')
  })

  it('twice is nothing', () => {
    for (const text of ['1234 1234 123', '34 1234 12 1234', '1234 12345 12'])
      for (let i = 0; i < read(text).length; i++)
        expect(write(toggleDownbeat(toggleDownbeat(from(text), i), i))).toBe(write(from(text)))
  })

  it('moves beat 1 by a removal and a new one', () => {
    const map = toggleDownbeat(toggleDownbeat(from('1234 123 12345 1234'), 7), 8)
    expect(write(map)).toBe('1234 1234 1234 1234')
  })

  it('decides where the song begins', () => {
    const removed = toggleDownbeat(from('1234 1234'), 0)
    expect(write(removed)).toBe('2345 1234')
    expect(removed.phaseConfidence).toBe(1)
    expect(write(toggleDownbeat(from('2341 234'), 1))).toBe('4 12 1234')
    expect(write(toggleDownbeat(from('34 1234'), 2))).toBe('234567')
    expect(toggleDownbeat(from('1234 1234'), 4).phaseConfidence).toBe(0.2)
  })

  it('counts through a change of section, and not into beats without bars', () => {
    const map = splitSection(from('1234 1234'), 3)
    expect(write(toggleDownbeat(map, 4))).toBe('12345678')
    const loose = song([1, 2, 3, 4, 1, 2, null, null, 1, 2])
    expect(bars(toggleDownbeat(loose, 4))).toEqual([1, 2, 3, 4, 5, 6, null, null, 1, 2])
    expect(() => toggleDownbeat(loose, 6)).toThrow('meter')
  })

  it('changes nothing in its input, and nothing for a beat that is not there', () => {
    const map = from('1234 12 12 1234')
    const before = structuredClone(map)
    toggleDownbeat(map, 6)
    startBars(map, 5, THREE, 4)
    shiftBarsFrom(map, 6, -1)
    expect(map).toEqual(before)
    expect(toggleDownbeat(map, 99)).toBe(map)
    expect(startBars(map, 99, FOUR)).toBe(map)
    expect(shiftBarsFrom(map, 99, 1)).toBe(map)
  })
})

describe('startBars', () => {
  it('counts regular bars to the end, whatever was found there', () => {
    const map = startBars(from('1234 12 12 123 1234 12'), 4, FOUR)
    expect(write(map)).toBe('1234 1234 1234 1234 1')
    expect(map.sections).toHaveLength(1)
    expect(map.beats.filter((beat) => beat.barEdited)).toHaveLength(1)
  })

  it('stops at the end of the selection and leaves the later beat 1s', () => {
    const map = from('1234 12 12 123 1234')
    expect(write(startBars(map, 4, FOUR, map.beats[7]!.t))).toBe('1234 1234 123 1234')
    expect(write(startBars(map, 4, FOUR, map.beats[8]!.t))).toBe('1234 1234 123 1234')
    expect(write(startBars(from('1234 1234 1234'), 3, FOUR, 3.5))).toBe('123 1234 1 1234')
  })

  it('in another meter, makes the stretch a section', () => {
    const map = from('1234 1234 1234 1234')
    const until = startBars(map, 4, THREE, map.beats[9]!.t)
    expect(write(until)).toBe('1234 123 123 12 1234')
    expect(until.sections.map((s) => s.meter?.num)).toEqual([4, 3, 4])
    // They begin just before their first beat, so that moving it a little keeps it in.
    expect(until.sections[1]!.start).toBeCloseTo(2.95)
    expect(until.sections[2]!.start).toBeCloseTo(5.95)
    expect(until.sections[1]).toMatchObject({ bpm: 120, offset: 1 })

    const open = startBars(map, 4, THREE)
    expect(write(open)).toBe('1234 123 123 123 123')
    expect(open.sections.map((s) => s.meter?.num)).toEqual([4, 3])
    // Another meter from the same beat: no further section.
    expect(startBars(open, 4, FOUR).sections).toHaveLength(2)
    expect(startBars(map, 0, THREE).sections.map((s) => s.meter?.num)).toEqual([3])
  })

  it('ends with its section, or runs over several that are selected', () => {
    const map = splitSection(splitSection(from('1234 1234 1234 1234'), 3), 5)
    expect(write(startBars(map, 5, FOUR))).toBe('1234 1 123 1234 1234')
    const all = startBars(map, 5, THREE, 8.5)
    expect(all.sections.map((s) => s.meter?.num)).toEqual([4, 4, 3, 3])
    expect(write(all)).toBe('1234 1 123 123 123 12')
  })

  it('gives bars to beats without any', () => {
    const map = song([null, null, null, null, null], [{ start: 0, meter: null }])
    const counted = startBars(map, 1, THREE)
    expect(bars(counted)).toEqual([null, 1, 2, 3, 1])
    expect(counted.sections.map((s) => s.meter?.num)).toEqual([undefined, 3])
  })

  it('gives the meter to a pickup too', () => {
    const map = startBars(from('34 1234 1234'), 2, THREE)
    expect(map.sections.map((s) => s.meter?.num)).toEqual([3])
    expect(write(map)).toBe('23 123 123 12')
  })

  it('leaves a pickup before the first bar', () => {
    const map = startBars(from('1234 1234'), 2, FOUR)
    expect(write(map)).toBe('12 1234 12')
    expect(write(startBars(from('4 1234 12'), 2, FOUR))).toBe('4 1 1234 1')
  })
})

describe('shiftBarsFrom', () => {
  it('moves the later beat 1s together; uneven bars keep their lengths', () => {
    const map = from('1234 1234 12 1234 123')
    expect(write(shiftBarsFrom(map, 4, 1))).toBe('12345 1234 12 1234 12')
    expect(write(shiftBarsFrom(map, 4, -1))).toBe('123 1234 12 1234 1234')
    expect(write(shiftBarsFrom(map, 6, 1))).toBe('1234 12345 12 1234 12')
  })

  it('there and back is nothing', () => {
    const map = from('1234 1234 12 1234 123')
    for (const i of [1, 4, 5, 9])
      for (const delta of [1, -1] as const) {
        const moved = shiftBarsFrom(map, i, delta)
        // The first beat 1 may have moved to before `i`.
        const again = shiftBarsFrom(
          moved,
          delta === -1 && map.beats[i]!.barPos === 1 ? i - 1 : i,
          delta === 1 ? -1 : 1,
        )
        expect(write(again)).toBe(write(map))
      }
  })

  it('from the first bar on, leaves a pickup', () => {
    const moved = shiftBarsFrom(from('1234 1234'), 0, 1)
    expect(write(moved)).toBe('4 1234 123')
    expect(moved.phaseConfidence).toBe(1)
  })
})

describe('uneven bars survive the other edits', () => {
  it('a shifted downbeat', () => {
    expect(write(shiftDownbeat(from('1234 12 1234 123'), 1))).toBe('4 1234 12 1234 12')
    expect(write(shiftDownbeat(from('1234 12 1234 1234'), -1))).toBe('234 12 1234 1234 1')
  })

  it('×2', () => {
    const doubled = scaleTempo(from('1234 12 1234 1'), 2)
    expect(write(doubled)).toBe('1234 1234 1234 1234 1234 1')
    const odd = scaleTempo(from('123 1234 1'), 2)
    expect(write(odd)).toBe('1234 12 1234 1234 1')
  })

  it('an added or deleted beat: its bar alone changes', () => {
    const map = from('1234 123 1234 12 1234')
    expect(write(addBeat(map, 4.25))).toBe('1234 1234 1234 12 1234')
    expect(write(deleteBeat(map, 8))).toBe('1234 123 123 12 1234')
    expect(write(deleteBeat(map, 7))).toBe('1234 123 123 12 1234')
    expect(write(deleteBeat(from('1234 1 1234'), 4))).toBe('1234 1234')
    expect(write(addBeat(from('34 1234 12 1234'), 0.5))).toBe('234 1234 12 1234')
    // Before the first bar there is a pickup.
    expect(write(deleteBeat(from('1234 12 1234'), 0))).toBe('234 12 1234')
    expect(write(deleteBeat(from('1234 1234'), 0))).toBe('234 1234')
  })

  it('bars before an added or deleted beat never change', () => {
    expect(write(deleteBeat(from('1234 12 1234 123 1234 12'), 18))).toBe('1234 12 1234 123 1234 1')
    expect(write(deleteBeat(from('1234 12 12345 1234 1234'), 11))).toBe('1234 12 12345 1234 123')
    expect(write(deleteBeat(from('1234 12 1234 1234'), 6))).toBe('1234 12 1234 123')
    // The last beat of a section.
    const map = splitSection(from('1234 12 1234 1234'), 6)
    expect(write(deleteBeat(map, 9))).toBe('1234 12 123 1234')
    expect(write(addBeat(from('1234 12 1234 123'), 7.5))).toBe('1234 12 1234 1234')
  })

  it('a restored alternative', () => {
    const map = from('1234 1234 12 1234')
    map.alternatives = [{ start: 3, end: 4.5, factor: 0.5, tracked: [3, 3.25, 3.5, 3.75, 4, 4.5] }]
    expect(write(applyAlternative(map, 0))).toBe('1234 1234 12 12 1234')

    const restore = (text: string, start: number, end: number) => {
      const tracked = Array.from({ length: 4 * (end - start) + 1 }, (_, i) => start + i / 4)
      const alternatives = [{ start, end, factor: 0.5, tracked }]
      return write(applyAlternative({ ...from(text), alternatives }, 0))
    }
    expect(restore('1234 1234 12 1234 123 1234', 1, 2.5)).toBe('1234 123 1234 12 1234 123 1234')
    expect(restore('34 1234 12', 1, 1.5)).toBe('234 1234 12')
    expect(restore('1234 12345 1234 1234', 5.5, 6.5)).toBe('1234 12345 1234 1234 12')
    expect(restore('1234 12345 1234 1234 12 1', 5.5, 6.5)).toBe('1234 12345 1234 12 1234 12 1')
  })

  it('a new analysis: what the user set or removed stays', () => {
    const fresh = from('1234 12 12 1234 12')
    const edited = moveBeat(toggleDownbeat(from('1234 1234 1234 12'), 9), 4, 3.02)
    const merged = mergeReanalysis(edited, fresh)
    // Beat 1 set at the tenth beat; the moved fifth one begins a bar as the fresh one does.
    expect(write(merged)).toBe('1234 12 12 1 123 12')
    expect(merged.beats[4]!.t).toBe(3.02)
    const removed = toggleDownbeat(from('1234 12 12 1234 12'), 6)
    expect(write(mergeReanalysis(removed, fresh))).toBe('1234 1234 1234 12')
  })
})

describe('what the user said, on re-analysis', () => {
  it('moves along with the beat 1s', () => {
    const set = toggleDownbeat(from('1234 12345678 1234'), 8)
    const moved = shiftDownbeat(set, 1)
    expect(moved.beats[8]!.barEdited).toBeUndefined()
    expect(moved.beats[9]).toMatchObject({ barPos: 1, barEdited: true })
    const later = shiftBarsFrom(set, 8, -1)
    expect(later.beats[7]).toMatchObject({ barPos: 1, barEdited: true })
    expect(later.beats[8]!.barEdited).toBeUndefined()
  })

  it('ends when another command counts the beat differently', () => {
    const set = toggleDownbeat(from('1234 12345678 1234'), 8)
    const inThree = setMeter(set, THREE)
    expect(inThree.beats[8]!.barEdited).toBeUndefined()
    const fresh = from('1234 1234 1234 1234')
    expect(write(mergeReanalysis(inThree, fresh))).toBe('1234 1234 1234 1234')
    // Beats without bars: neither set nor removed.
    expect(setMeter(set, null).beats[8]!.barEdited).toBeUndefined()
  })
})

describe('in Fixed mode', () => {
  const fixed = (map: BeatMap): BeatMap => ({ ...map, mode: 'fixed' })
  const played = (map: BeatMap) =>
    playedBeats(map)
      .map((beat) => beat.barPos)
      .join('')

  it('the grid plays what was set', () => {
    const map = fixed(from('1234 12 12 1234'))
    expect(played(toggleDownbeat(map, 6))).toBe('123412341234')
    expect(played(startBars(map, 4, FOUR))).toBe('123412341234')
  })

  it('counts clicks where no beat was tracked', () => {
    const map = fixed(from('1234 1234 1234'))
    map.beats.splice(5, 1)
    expect(played(startBars(map, 0, THREE))).toBe('123123123123')
    expect(played(toggleDownbeat(toggleDownbeat(map, 4), 4))).toBe('123412341234')
  })

  it('moves beat 1s by clicks, also over missing beats', () => {
    const map = fixed(from('1234 1234 1234 1234'))
    map.beats.splice(5, 1)
    expect(played(shiftDownbeat(map, 1))).toBe('4123412341234123')
    expect(played(shiftDownbeat(map, -1))).toBe('2341234123412341')
    expect(played(shiftBarsFrom(map, 0, 1))).toBe('4123412341234123')
    map.beats.splice(6, 4) // and a break of a bar
    expect(played(map)).toBe('1234123412341234')
    expect(played(shiftDownbeat(map, 1))).toBe('4123412341234123')
  })

  it('beat 1 can be removed after missing beats', () => {
    const map = fixed(from('1234 1234 1234 1234'))
    map.beats.splice(7, 1)
    expect(played(toggleDownbeat(map, 7))).toBe('1234123456781234')
    const pause = fixed(from('1234 1234 1234 1234'))
    pause.beats.splice(4, 4)
    expect(played(toggleDownbeat(pause, 4))).toBe('1234123456781234')
  })

  it('two beats at one click are one', () => {
    const map = fixed(from('1234 1234 1234'))
    map.beats.splice(5, 0, { t: 3.2, barPos: 2 })
    let toggled = map
    for (const expected of ['123456781234', '123412341234', '123456781234']) {
      toggled = toggleDownbeat(toggled, 4)
      expect(played(toggled)).toBe(expected)
    }
    // Twice as many beats as clicks: never two beat 1s at one.
    const half = startBars(setBpm(from('1234 1234 1234 1234'), 60), 0, FOUR)
    expect(bars(half).filter((barPos) => barPos === 1)).toHaveLength(2)
    expect(played(toggleDownbeat(half, trackedBeat(half, 5)))).toBe('12345678')
  })

  it('finds the tracked beat of a click', () => {
    const map = { ...fixed(from('1234 1234')), offsetMs: 20 }
    map.beats[2]!.t += 0.1
    expect(trackedBeat(map, 2.02)).toBe(2)
    map.beats.splice(5, 1)
    expect(trackedBeat(map, 3.52)).toBe(-1)
    expect(trackedBeat({ ...map, mode: 'follow' }, 3.02)).toBe(4)
  })
})

describe('unevenBars', () => {
  const uneven = (map: BeatMap) => unevenBars(map, playedBeats(map))

  it('finds bars of another length, but no pickup and no cut-off end', () => {
    expect(uneven(from('34 1234 12 12345 1234 12'))).toEqual([
      { index: 6, beats: 2 },
      { index: 8, beats: 5 },
    ])
    expect(uneven(song([1, 2, null, null, 1, 2, 3, 4, 1]))).toEqual([])
  })

  it('goes by the meter of each section', () => {
    expect(uneven(startBars(from('1234 1234 1234 1'), 4, THREE))).toEqual([])
  })
})

describe('what the user said', () => {
  const analysed = from('1234 1234 1234 1234 1234')

  it('stays with a beat 1 when the bars after it are shifted', () => {
    const before = from('1234 12345678 1234')
    const set = toggleDownbeat(before, 8)
    const map = shiftBarsFrom(set, 9, -1)
    expect(map.beats[8]).toMatchObject({ barPos: 1, barEdited: true })
    expect(write(mergeReanalysis(map, before))).toBe('1234 1234 1234 1234')
  })

  it('does not turn round when a beat before it is deleted', () => {
    const map = deleteBeat(startBars(analysed, 8, FOUR), 7)
    expect(map.beats[7]).toMatchObject({ barPos: 4 })
    expect(map.beats[7]!.barEdited).toBeUndefined()
    expect(write(mergeReanalysis(map, analysed))).toBe('1234 1234 1234 1234 1234')
  })

  it('is no longer known after an analysis without bars', () => {
    const none = setMeter(analysed, null)
    const map = mergeReanalysis(startBars(analysed, 8, FOUR), none)
    expect(map.beats[8]).toEqual({ t: 5, barPos: null, userEdited: true })
    expect(write(mergeReanalysis(map, analysed))).toBe(write(analysed))
    // As sessions from before may have it.
    const old = {
      ...none,
      beats: none.beats.map((b) => ({ ...b, userEdited: true, barEdited: true })),
    }
    expect(write(mergeReanalysis(old, analysed))).toBe(write(analysed))
  })
})

describe('an added beat after re-analysis', () => {
  /** Beat 7 was missed, and the bars counted across the hole. */
  const missed = (text: string) => {
    const map = from(text)
    return {
      ...map,
      beats: map.beats.map((beat, i) => (i < 6 ? beat : { ...beat, t: beat.t + 0.5 })),
    }
  }

  it('moves the regular bars along, as when it was added', () => {
    const fresh = missed('1234 1234 1234 1234 1')
    const map = addBeat(fresh, 4)
    expect(write(map)).toBe('1234 1234 1234 1234 12')
    expect(write(mergeReanalysis(map, fresh))).toBe(write(map))
  })

  it('leaves uneven bars, and those counted anew after it', () => {
    const uneven = missed('1234 1234 12 1234 1')
    const map = addBeat(uneven, 4)
    expect(write(map)).toBe('1234 12345 12 1234 1')
    expect(write(mergeReanalysis(map, uneven))).toBe(write(map))

    const fresh = missed('1234 1234 1234 1234 1')
    const set = toggleDownbeat(addBeat(fresh, 4), 13)
    expect(write(set)).toBe('1234 1234 1234 1 123 12')
    expect(write(mergeReanalysis(set, fresh))).toBe(write(set))
    const counted = startBars(addBeat(fresh, 4), 13, FOUR)
    expect(write(counted)).toBe('1234 1234 1234 1 1234 1')
    expect(write(mergeReanalysis(counted, fresh))).toBe(write(counted))
  })
})

describe('Fixed grids where a beat was not tracked', () => {
  const heard = (map: BeatMap) =>
    playedBeats(map)
      .map(({ barPos }, i) => `${barPos === 1 && i ? ' ' : ''}${barPos}`)
      .join('')
  const missing = (index: number, text = '1234 1234 1234 1234 1234'): BeatMap => {
    const map = from(text)
    return { ...map, mode: 'fixed', beats: map.beats.toSpliced(index, 1) }
  }

  it('a bar before a beat 1 gets longer, not a bar of one beat', () => {
    expect(heard(shiftBarsFrom(missing(8), 5, 1))).toBe('1234 12345 1234 1234 123')
    const map = missing(4)
    expect(heard(toggleDownbeat(map, 0))).toBe('2345 1234 1234 1234 1234')
  })

  it('×2 and ×½ go by the clicks', () => {
    const map = missing(5)
    expect(heard(scaleTempo(map, 2))).toBe(Array(10).fill('1234').join(' ').slice(0, -1))
    const half = scaleTempo(map, 0.5)
    expect(heard(half)).toBe('1234 1234 12')
    // Every click has its beat, so that each can be made beat 1.
    for (const { t } of playedBeats(half)) expect(trackedBeat(half, t)).toBeGreaterThanOrEqual(0)
  })
})

describe('×½ of a part of a Fixed grid', () => {
  const regular = (bpm: number, meter = FOUR, beats = 32): BeatMap => ({
    ...song([], [{ start: 0, meter, bpm, offset: 0.9 }]),
    mode: 'fixed',
    beats: Array.from({ length: beats }, (_, i) => ({
      t: 0.9 + (i * 60) / bpm,
      barPos: (i % meter.num) + 1,
    })),
  })

  it('has one click where the next section begins', () => {
    for (let bpm = 60; bpm <= 200; bpm += 0.5) {
      let map = regular(bpm)
      for (const i of [8, 24]) map = splitSection(map, playedBeats(map)[i]!.t)
      for (const scaled of [scaleSectionTempo(map, 1, 0.5), scaleSectionTempo(map, 1, 2)]) {
        const times = playedBeats(scaled).map(({ t }) => t)
        const gaps = times.slice(1).map((t, i) => t - times[i]!)
        expect(Math.min(...gaps), `${bpm} BPM`).toBeGreaterThan(29 / bpm)
        expect(times.length).toBe(scaled.beats.length)
      }
    }
  })

  it('leaves the click before it, whose beat was tracked a little late', () => {
    const map = regular(120, THREE, 24)
    const late = {
      ...map,
      beats: map.beats.map((b, i) => (i === 9 ? { ...b, t: b.t + 0.015 } : b)),
    }
    const click = 0.9 + 4.5
    const next = scaleTempo(late, 0.5, [click + 0.01, click + 4])
    expect(playedBeats(next).find(({ t }) => Math.abs(t - click) < 1e-6)?.barPos).toBe(1)
    expect(trackedBeat(next, click)).toBe(9)
  })
})

describe('any song', () => {
  /** Always the same numbers, so that a failure can be repeated. */
  function random(seed: number) {
    return (below: number) => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0
      return Math.floor((seed / 2 ** 32) * below)
    }
  }
  const FIVE = { num: 5, den: 4 }

  /** Uneven bars in one to three sections; in Fixed mode some beats weren't tracked. */
  function anySong(pick: (below: number) => number, follow = false): BeatMap {
    let text = '234'.slice(pick(4))
    for (let bar = 0; bar < 12; bar++) text += '12345678'.slice(0, pick(3) ? 4 : 1 + pick(8))
    let map = from(text)
    for (let i = pick(3); i > 0; i--) {
      map = splitSection(map, 2 + 0.5 * pick(30))
      const meter = [THREE, FOUR, FIVE][pick(3)]!
      map = { ...map, sections: map.sections.map((s, k) => (k === 1 ? { ...s, meter } : s)) }
    }
    if (follow || pick(2)) return map
    // Not two in a row, so that the numbers beside each tell its own.
    const gone = new Set(Array.from({ length: pick(5) }, () => 2 * (1 + pick(10))))
    return { ...map, mode: 'fixed', beats: map.beats.filter((_, i) => !gone.has(i)) }
  }
  /** Where beat 1 clicks, at tracked beats. */
  const downs = (map: BeatMap) =>
    playedBeats(map).flatMap(({ t, barPos }) =>
      barPos === 1 && trackedBeat(map, t) >= 0 ? [t] : [],
    )
  const without = (times: number[], t: number) => times.filter((other) => other !== t)

  it('one beat 1 set or removed leaves all others; twice is nothing', () => {
    for (let seed = 0; seed < 400; seed++) {
      const pick = random(seed)
      const map = anySong(pick)
      const input = structuredClone(map)
      const index = pick(map.beats.length)
      const { t } = map.beats[index]!
      const once = toggleDownbeat(map, index)
      expect(downs(once).includes(t), `seed ${seed}`).toBe(!downs(map).includes(t))
      expect(without(downs(once), t), `seed ${seed}`).toEqual(without(downs(map), t))
      expect(downs(toggleDownbeat(once, index)), `seed ${seed}`).toEqual(downs(map))
      expect(map).toEqual(input)
    }
  })

  it('regular bars change nothing before them, nor after the next beat 1', () => {
    for (let seed = 0; seed < 400; seed++) {
      const pick = random(seed)
      const map = anySong(pick)
      const index = pick(map.beats.length)
      const { t } = map.beats[index]!
      const until = t + 0.5 * (1 + pick(12))
      const meter = [THREE, FOUR, FIVE][pick(3)]!
      const next = startBars(map, index, meter, until)
      const wanted = playedBeats(next).filter((beat) => beat.t >= t && beat.t <= until)
      const label = `seed ${seed}`
      expect(
        wanted.map((beat) => beat.barPos),
        label,
      ).toEqual(wanted.map((_, i) => (i % meter.num) + 1))
      const before = (times: number[]) => times.filter((other) => other < t)
      expect(before(downs(next)), label).toEqual(before(downs(map)))
      const later = downs(map).filter((other) => other > until)
      expect(downs(next), label).toEqual(expect.arrayContaining(later))
    }
  })

  it('later bars move together, and the earlier ones stay', () => {
    // By the clicks, whether a beat was tracked there or not.
    const downs = (map: BeatMap) =>
      playedBeats(map).flatMap(({ t, barPos }) => (barPos === 1 ? [t] : []))
    for (let seed = 0; seed < 400; seed++) {
      const pick = random(seed)
      const map = anySong(pick)
      const index = 1 + pick(map.beats.length - 1)
      const { t } = map.beats[index]!
      const delta = pick(2) ? 1 : -1
      const next = shiftBarsFrom(map, index, delta)
      const last = map.beats.at(-1)!.t
      const wanted = downs(map).map((other) => (other >= t ? other + 0.5 * delta : other))
      const label = `seed ${seed}`
      expect(
        downs(next).filter((other) => other < last),
        label,
      ).toEqual([...new Set(wanted)].filter((other) => other < last))
    }
  })

  it('×2 keeps every beat 1 and counts on from it', () => {
    for (let seed = 0; seed < 400; seed++) {
      const map = anySong(random(seed))
      const before = playedBeats(map)
      const after = playedBeats(scaleTempo(map, 2))
      expect(after.length, `seed ${seed}`).toBe(2 * before.length - 1)
      const first = before.findIndex(({ barPos }) => barPos === 1)
      let count = 0
      after.slice(2 * first).forEach((beat, i) => {
        const meter = map.sections[sectionAt(map, beat.t)]!.meter!.num
        const begins = i % 2 === 0 && before[first + i / 2]!.barPos === 1
        count = begins ? 1 : (count % meter) + 1
        if (map.sections.length === 1) expect(beat.barPos, `seed ${seed}, ${i}`).toBe(count)
        else if (begins) expect(beat.barPos, `seed ${seed}, ${i}`).toBe(1)
      })
    }
  })

  it('an added or deleted beat changes no earlier bar', () => {
    for (let seed = 0; seed < 400; seed++) {
      const pick = random(seed)
      const map = anySong(pick, true)
      const index = 1 + pick(map.beats.length - 1)
      const { t } = map.beats[index]!
      const early = (next: BeatMap) => next.beats.filter((beat) => beat.t < t)
      const started = early(map).some((beat) => beat.barPos === 1)
      for (const next of [deleteBeat(map, index), addBeat(map, t + 0.25)])
        if (started) expect(early(next), `seed ${seed}`).toEqual(early(map))
    }
  })
})
