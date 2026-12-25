import { describe, expect, it } from 'vitest'
import type { BeatMap } from '../beatmap/types'
import type { PlayedBeat } from '../click/events'
import { loopFrom, loopLength, loopPoints, snapLoop, startPlan } from './loop'

/** Beats every half second from 1 s on, a one-beat pickup, then bars of `num`. */
const grid = (count: number, num: number | null): PlayedBeat[] =>
  Array.from({ length: count }, (_, i) => ({
    t: 1 + i / 2,
    barPos: num === null ? null : ((i - 1 + num) % num) + 1,
  }))
const mapOf = (num: number | null) =>
  ({
    offsetMs: 0,
    sections: [{ start: 0, meter: num === null ? null : { num, den: 4 } }],
  }) as unknown as BeatMap

describe('loops', () => {
  it('snap to bars, the end of the last whole bar included', () => {
    const points = loopPoints(mapOf(4), grid(13, 4), 60) // pickup and 3 bars
    expect(points).toEqual([1.5, 3.5, 5.5, 7.5])
    expect(snapLoop(points, { start: 3.1, end: 5.2 })).toEqual({ start: 3.5, end: 5.5 })
    expect(snapLoop(points, { start: 3.4, end: 3.6 })).toEqual({ start: 3.5, end: 5.5 })
    expect(snapLoop(points, { start: 9, end: 10 })).toEqual({ start: 5.5, end: 7.5 })
    // Part of a bar loops that bar, also from its second half.
    expect(snapLoop(points, { start: 4.6, end: 5.4 })).toEqual({ start: 3.5, end: 5.5 })
    expect(snapLoop(points, { start: 4.6, end: 5.6 })).toEqual({ start: 3.5, end: 5.5 })
    expect(snapLoop(points, { start: 0, end: 0.5 })).toEqual({ start: 1.5, end: 3.5 })
    expect(loopPoints(mapOf(4), grid(12, 4), 60)).toEqual([1.5, 3.5, 5.5]) // the last bar is cut short
    expect(loopPoints(mapOf(4), grid(13, 4), 7.2)).toEqual([1.5, 3.5, 5.5]) // the song ends before it does
  })

  it('can end with the song’s last bar, even the only one in its meter', () => {
    const map = {
      offsetMs: 0,
      sections: [
        { start: 0, meter: null },
        { start: 2, meter: { num: 3, den: 4 } },
      ],
    } as unknown as BeatMap
    const played = [null, null, 1, 2, 3].map((barPos, i) => ({ t: 1 + i / 2, barPos }))
    expect(loopPoints(map, played, 60)).toEqual([1, 1.5, 2, 3.5])
  })

  it('snap to beats without bars', () => {
    const played = grid(4, null)
    const points = loopPoints(mapOf(played[0]!.barPos && 4), played, 60)
    expect(points).toEqual([1, 1.5, 2, 2.5, 3])
    const loop = snapLoop(points, { start: 1.4, end: 2.6 })!
    expect(loop).toEqual({ start: 1.5, end: 2.5 })
    expect(loopLength(played, loop)).toBe('2 beats')
  })

  it('begin with 4 bars at the playhead', () => {
    const played = grid(41, 4)
    const points = loopPoints(mapOf(played[0]!.barPos && 4), played, 60)
    const loop = loopFrom(points, 4)!
    expect(loop).toEqual({ start: 3.5, end: 11.5 })
    expect(loopLength(played, loop)).toBe('4 bars')
    expect(loopFrom(points, 0)!.start).toBe(1.5)
    expect(loopFrom(points, 99)).toEqual({ start: 19.5, end: 21.5 })
    expect(loopFrom([3], 0)).toBeNull()
  })
})

describe('startPlan', () => {
  const plan = (
    position: number,
    countInBars: 0 | 1 | 2,
    {
      num = 4 as number | null,
      loop = null as { start: number; end: number } | null,
      accent = true,
    } = {},
  ) => startPlan(position, { countInBars }, loop, mapOf(num), grid(41, num), accent)
  const times = (events: { t: number }[]) => events.map((event) => event.t)

  it('starts where the playhead is, or at the loop', () => {
    expect(plan(4.2, 0)).toEqual({ from: 4.2, countIn: [], numbers: [] })
    expect(plan(4.2, 0, { loop: { start: 5.5, end: 7.5 } }).from).toBe(5.5)
    expect(plan(6, 0, { loop: { start: 5.5, end: 7.5 } }).from).toBe(6)
    expect(plan(7.5, 0, { loop: { start: 5.5, end: 7.5 } }).from).toBe(5.5)
  })

  it('counts one or two bars into the bar at the playhead', () => {
    const one = plan(4.2, 1)
    expect(one.from).toBe(3.5)
    expect(times(one.countIn)).toEqual([1.5, 2, 2.5, 3])
    expect(one.countIn.map((event) => event.kind)).toEqual(['downbeat', 'beat', 'beat', 'beat'])
    expect(plan(3.45, 1).from).toBe(3.5) // tapped a little early
    expect(plan(4.2, 2).countIn.length).toBe(8)
    expect(plan(4, 1, { num: 3 }).countIn.length).toBe(3)
    expect(plan(4.2, 1, { accent: false }).countIn.every((event) => event.kind === 'beat')).toBe(
      true,
    )
  })

  it('counts 4 or 8 beats without bars', () => {
    const one = plan(4.2, 1, { num: null })
    expect(one.from).toBe(4)
    expect(times(one.countIn)).toEqual([2, 2.5, 3, 3.5])
    expect(one.countIn.every((event) => event.kind === 'beat')).toBe(true)
    expect(plan(4.2, 2, { num: null }).countIn.length).toBe(8)
  })

  it('counts into the first beat over the intro, its pickup included', () => {
    const { from, countIn, numbers } = plan(0, 1)
    expect(from).toBe(0)
    // The first beat is beat 4 of its bar: the count starts on a 4.
    expect(numbers).toEqual([4, 1, 2, 3])
    expect(countIn).toEqual([
      { t: -1, kind: 'beat' },
      { t: -0.5, kind: 'downbeat' },
      { t: 0, kind: 'beat' },
      { t: 0.5, kind: 'beat' },
    ])
  })

  it('starts a loop from its beginning when stopped just before its end', () => {
    const { from, countIn } = plan(7.45, 1, { loop: { start: 3.5, end: 7.5 } })
    expect(from).toBe(3.5)
    expect(times(countIn)).toEqual([1.5, 2, 2.5, 3])
  })

  it('stays where the music has no beats', () => {
    // After the last beat (21 s) at the last tempo; in a break, into the next beat.
    expect(times(plan(40, 1).countIn)).toEqual([38, 38.5, 39, 39.5])
    expect(plan(40, 1).from).toBe(40)
    const late = grid(9, 4).map((beat) => ({ ...beat, t: beat.t + 30 }))
    const gap = startPlan(20, { countInBars: 1 }, null, mapOf(4), [...grid(9, 4), ...late], true)
    expect(gap.from).toBe(20)
    expect(times(gap.countIn)).toEqual([29, 29.5, 30, 30.5])
  })

  it('takes the usual tempo where two grids put a beat twice', () => {
    const beats = [1, 1.5, 2, 2.01, 2.5].map((t, i) => ({ t, barPos: (i % 4) + 1 }))
    const { countIn } = startPlan(1, { countInBars: 1 }, null, mapOf(4), beats, true)
    expect(countIn[0]!.t).toBeCloseTo(-1, 1) // the average would give -0.5
  })
})
