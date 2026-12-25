import { describe, expect, it } from 'vitest'
import {
  barNumbers,
  barStep,
  clampView,
  fitView,
  follow,
  formatTime,
  lowerBound,
  MIN_SEC_PER_PX,
  nearestBeat,
  tickStep,
  timeAt,
  xAt,
  zoomAt,
} from './view'

describe('view geometry', () => {
  it('fits the song, and maps x to time and back', () => {
    const view = fitView(200, 1000)
    expect(view).toEqual({ start: 0, secPerPx: 0.2 })
    expect(timeAt(view, 500)).toBe(100)
    expect(xAt(view, 100)).toBe(500)
  })

  it('zooms around the pointer and keeps the time under it', () => {
    const view = zoomAt(fitView(200, 1000), 4, 250, 200, 1000)
    expect(view.secPerPx).toBe(0.05)
    expect(timeAt(view, 250)).toBeCloseTo(50, 9)
  })

  it('stays within the song and the zoom limits', () => {
    expect(clampView({ start: -5, secPerPx: 1 }, 200, 1000)).toEqual({ start: 0, secPerPx: 0.2 })
    expect(clampView({ start: 199, secPerPx: 0.01 }, 200, 1000)).toEqual({
      start: 190,
      secPerPx: 0.01,
    })
    expect(clampView({ start: 0, secPerPx: 1e-6 }, 200, 1000).secPerPx).toBe(MIN_SEC_PER_PX)
  })

  it('turns the page when the playhead passes 90%', () => {
    const view = { start: 0, secPerPx: 0.01 } // 10 s on 1000 px
    expect(follow(view, 8, 200, 1000)).toBe(view)
    expect(follow(view, 9.5, 200, 1000).start).toBeCloseTo(8.5, 9)
    expect(follow(view, 50, 200, 1000).start).toBeCloseTo(49, 9)
  })
})

describe('beats on screen', () => {
  const times = [1, 1.5, 2, 2.5]

  it('lowerBound finds the first beat at or after a time', () => {
    expect(lowerBound(times, 0)).toBe(0)
    expect(lowerBound(times, 1.5)).toBe(1)
    expect(lowerBound(times, 1.6)).toBe(2)
    expect(lowerBound(times, 9)).toBe(4)
  })

  it('nearestBeat hits within the distance only', () => {
    expect(nearestBeat(times, 1.58, 0.1)).toBe(1)
    expect(nearestBeat(times, 1.8, 0.1)).toBe(-1)
    expect(nearestBeat(times, 2.58, 0.1)).toBe(3)
    expect(nearestBeat([], 1, 1)).toBe(-1)
  })

  it('numbers bars from the downbeats, a pickup as bar 0', () => {
    const beats = [4, 1, 2, 3, 4, 1, 2].map((barPos, k) => ({ t: k, barPos }))
    expect(barNumbers(beats)).toEqual([0, 1, 1, 1, 1, 2, 2])
  })
})

describe('labels', () => {
  it('thins bar lines to every 2nd, 4th, … bar when bars get close', () => {
    expect(barStep(40, 8)).toBe(1)
    expect(barStep(5, 8)).toBe(2)
    expect(barStep(1.2, 28)).toBe(32)
  })

  it('spaces time ticks by zoom', () => {
    expect(tickStep(0.2)).toBe(15)
    expect(tickStep(0.001)).toBe(0.1)
  })

  it('formats times', () => {
    expect(formatTime(75)).toBe('1:15')
    expect(formatTime(5)).toBe('0:05')
    expect(formatTime(5.25, 0.25)).toBe('0:05.25')
    expect(formatTime(65.5, 0.5)).toBe('1:05.5')
    expect(formatTime(59.7)).toBe('1:00')
    expect(formatTime(119.996, 0.1)).toBe('2:00.00')
  })
})
