import { describe, expect, it } from 'vitest'
import { MAX_SPEED, MIN_SPEED, bpmAtSpeed, stepSpeed, toPlaybackTime, toSourceTime } from './timing'

describe('practice-speed timing', () => {
  it('stretches source time by 1/speed', () => {
    expect(toPlaybackTime(30, 0.75)).toBeCloseTo(40)
    expect(toPlaybackTime(30, 1)).toBe(30)
  })

  it('round-trips between source and playback time', () => {
    for (const speed of [MIN_SPEED, 0.65, 0.8, 1, MAX_SPEED]) {
      expect(toSourceTime(toPlaybackTime(123.456, speed), speed)).toBeCloseTo(123.456, 9)
    }
  })

  it('scales the tempo with speed', () => {
    expect(bpmAtSpeed(120, 0.5)).toBe(60)
    expect(bpmAtSpeed(200, 0.75)).toBe(150)
  })

  it('rejects speeds outside the supported range', () => {
    for (const speed of [0, 0.49, 1.26, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => toPlaybackTime(1, speed)).toThrow(RangeError)
    }
  })
})

describe('stepSpeed', () => {
  it('reaches both ends of the range exactly by repeated 5% steps', () => {
    let down = 1
    for (let i = 0; i < 10; i++) down = stepSpeed(down, -1)
    expect(down).toBe(MIN_SPEED)

    let up = 1
    for (let i = 0; i < 5; i++) up = stepSpeed(up, +1)
    expect(up).toBe(MAX_SPEED)

    // Every value on the way is accepted by the timing functions.
    expect(() => toPlaybackTime(1, up)).not.toThrow()
    expect(() => toPlaybackTime(1, down)).not.toThrow()
  })

  it('clamps at the ends and snaps off-grid values', () => {
    expect(stepSpeed(MIN_SPEED, -1)).toBe(MIN_SPEED)
    expect(stepSpeed(MAX_SPEED, +3)).toBe(MAX_SPEED)
    expect(stepSpeed(0.72, 0)).toBe(0.7)
    expect(stepSpeed(0.7, 1)).toBe(0.75)
  })

  it('accepts accumulated floating-point drift at the range ends', () => {
    expect(() => toPlaybackTime(1, 1.2500000000000002)).not.toThrow()
    expect(() => toPlaybackTime(1, 0.49999999999999994)).not.toThrow()
  })
})
