import { afterEach, describe, expect, it, vi } from 'vitest'
import { heardTime, type OutputClock } from './clock'

const context = (fields: OutputClock) => fields

describe('heardTime', () => {
  afterEach(() => vi.restoreAllMocks())

  it('extrapolates the output timestamp to now', () => {
    vi.spyOn(performance, 'now').mockReturnValue(1_050)
    const stamp = { contextTime: 10, performanceTime: 1_000 }
    const at = heardTime(context({ currentTime: 10.3, getOutputTimestamp: () => stamp }))
    expect(at).toBeCloseTo(10.05, 9)
  })

  it('never runs ahead of the rendered audio', () => {
    vi.spyOn(performance, 'now').mockReturnValue(2_000)
    const stamp = { contextTime: 10, performanceTime: 1_000 }
    expect(heardTime(context({ currentTime: 10.3, getOutputTimestamp: () => stamp }))).toBe(10.3)
  })

  it('falls back to the reported latencies before the first timestamp', () => {
    const at = heardTime(
      context({
        currentTime: 1,
        baseLatency: 0.02,
        outputLatency: 0.2,
        getOutputTimestamp: () => ({ contextTime: 0, performanceTime: 0 }),
      }),
    )
    expect(at).toBeCloseTo(0.78, 9)
  })

  it('works where neither is reported', () => {
    expect(heardTime(context({ currentTime: 1 }))).toBe(1)
  })
})
