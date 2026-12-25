import { describe, expect, it } from 'vitest'
import { CEILING, Limiter } from './limiter'

const RATE = 44_100

/** Runs `input` through in blocks of these sizes, repeated. */
function limit(input: Float32Array[], sizes = [4410]): Float32Array[] {
  const limiter = new Limiter(RATE, input.length)
  const parts: Float32Array[][] = []
  for (let at = 0, i = 0; at < input[0]!.length; i++) {
    const size = sizes[i % sizes.length]!
    parts.push(limiter.push(input.map((channel) => channel.subarray(at, at + size))))
    at += size
  }
  parts.push(limiter.flush())
  return input.map((_, c) => Float32Array.from(parts.flatMap((part) => Array.from(part[c]!))))
}
const peak = (samples: Float32Array) => samples.reduce((max, v) => Math.max(max, Math.abs(v)), 0)
const sine = (seconds: number, level: number) =>
  Float32Array.from({ length: seconds * RATE }, (_, i) => level * Math.sin(i / 20))

describe('Limiter', () => {
  it('returns what needs no limiting sample for sample, undelayed', () => {
    const quiet = sine(0.5, 0.88)
    expect(limit([quiet])[0]).toEqual(quiet)
  })

  it('never exceeds the ceiling, whatever the block size, with the same result', () => {
    let state = 1
    const noise = Float32Array.from({ length: RATE }, (_, i) => {
      state = (state * 48271) % 0x7fffffff
      const burst = i % 9000 < 40 ? 2.5 : 0.7
      return burst * ((2 * state) / 0x7fffffff - 1)
    })
    const [whole] = limit([noise], [RATE])
    expect(whole!.length).toBe(noise.length)
    expect(peak(noise)).toBeGreaterThan(2)
    expect(peak(whole!)).toBeLessThanOrEqual(CEILING + 1e-6)
    expect(limit([noise], [1, 100, 7, 3000])[0]).toEqual(whole)
  })

  it('turns down only around a peak, both channels alike', () => {
    const left = sine(1, 0.5)
    const right = left.map((v) => v / 2)
    left[RATE / 2] = 1.6
    const [l, r] = limit([left, right])
    const at = (seconds: number) => Math.round(seconds * RATE)
    const gain = (i: number) => l![i]! / left[i]!
    expect(l![at(0.5)]).toBeCloseTo(CEILING, 5)
    expect(l!.subarray(0, at(0.49))).toEqual(left.subarray(0, at(0.49))) // 10 ms before
    expect(gain(at(0.5) + 1)).toBeLessThan(0.6)
    expect(gain(at(0.65))).toBeGreaterThan(0.97) // three time constants later
    expect(l!.subarray(at(0.999))[0]).toBeCloseTo(left[at(0.999)]!, 3)
    for (const i of [at(0.5) - 50, at(0.5) + 1, at(0.55)])
      expect(r![i]! / right[i]!).toBeCloseTo(gain(i), 4)
  })

  it('catches peaks at both ends and in sounds shorter than its look-ahead', () => {
    const short = Float32Array.of(2, 0.1, -2)
    const [out] = limit([short])
    expect(out!.length).toBe(3)
    expect(out![0]).toBeCloseTo(CEILING, 5)
    expect(out![2]).toBeCloseTo(-CEILING, 5)
    expect(limit([new Float32Array(0)])[0]!.length).toBe(0)
  })
})
