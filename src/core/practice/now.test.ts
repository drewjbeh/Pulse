import { describe, expect, it } from 'vitest'
import { beatAt, beatsInBar, countedAt, countInNumbers } from './now'

describe('beatAt', () => {
  const times = [1, 1.5, 2, 2.5, 6, 6.5]

  it('is the last beat at or before the time', () => {
    expect(beatAt(times, 1)).toBe(0)
    expect(beatAt(times, 1.49)).toBe(0)
    expect(beatAt(times, 1.4995)).toBe(1) // on the beat but for a rounding error
    expect(beatAt(times, 2.7)).toBe(3)
  })

  it('is none before the first beat, in a break and after the end', () => {
    expect(beatAt(times, 0.5)).toBe(-1)
    expect(beatAt(times, 3.3)).toBe(3)
    expect(beatAt(times, 3.5)).toBe(-1)
    expect(beatAt(times, 6)).toBe(4)
    expect(beatAt(times, 9)).toBe(-1)
    expect(beatAt([], 1)).toBe(-1)
    expect(beatAt([1], 30)).toBe(0)
  })

  it('stays on a beat where two tempo sections meet', () => {
    // The first section's last beat lies just before the second one's first.
    const meeting = [6.5, 7, 7.5, 7.98, 8, 8.52, 9.04, 9.56, 10.08]
    expect(beatAt(meeting, 8.4)).toBe(4)
    // From two beats a second to one.
    expect(beatAt([1, 1.5, 2, 2.5, 3, 4, 5, 6, 7], 3.95)).toBe(4)
  })
})

describe('beatsInBar', () => {
  const bar = (...positions: number[]) => positions.map((barPos, t) => ({ t, barPos }))

  it('is the meter, or more in a bar that is counted on', () => {
    expect(beatsInBar(bar(1, 2, 3, 1, 2, 3), 1, 3)).toBe(3)
    expect(beatsInBar(bar(1, 2, 3, 4, 1, 2, 3), 0, 3)).toBe(4)
    expect(beatsInBar(bar(1, 2, 3, 4, 1, 2, 3), 3, 3)).toBe(4)
    expect(beatsInBar(bar(1, 2, 1, 2, 3, 4), 0, 4)).toBe(4)
  })
})

describe('countInNumbers', () => {
  it('are the places in the bar, or 1 to 4 without bars', () => {
    const beats = (...positions: (number | null)[]) => positions.map((barPos, t) => ({ t, barPos }))
    expect(countInNumbers(beats(4, 1, 2, 3))).toEqual([4, 1, 2, 3])
    expect(countInNumbers(beats(null, null, null, null, null))).toEqual([1, 2, 3, 4, 1])
  })
})

describe('countedAt', () => {
  it('counts the clicks, and ends where the next beat is', () => {
    const clicks = [-400, -300, -200, -100]
    expect([-500, -400, -350, -100, -10].map((at) => countedAt(clicks, at))).toEqual([
      0, 1, 1, 4, 4,
    ])
    expect(countedAt(clicks, 0)).toBeNull()
    expect(countedAt([], 0)).toBeNull()
  })
})
