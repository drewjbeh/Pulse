import { describe, expect, it } from 'vitest'
import { findLag } from './correlate'
import { markerChirp } from './marker'
import { resample, resampledLength, StreamResampler } from './resample'

/** Silence of `seconds` at `rate` with the marker chirp at each of `times`. */
function chirps(rate: number, seconds: number, times: number[]): Float32Array {
  const out = new Float32Array(Math.round(rate * seconds))
  const chirp = markerChirp(rate)
  for (const t of times) out.set(chirp, Math.round(t * rate))
  return out
}

function sine(rate: number, hz: number, seconds: number): Float32Array {
  const out = new Float32Array(Math.round(rate * seconds))
  for (let i = 0; i < out.length; i++) out[i] = Math.sin((2 * Math.PI * hz * i) / rate)
  return out
}

const rms = (x: Float32Array, from = 0, to = x.length) => {
  let sum = 0
  for (let i = from; i < to; i++) sum += x[i]! * x[i]!
  return Math.sqrt(sum / (to - from))
}

describe('StreamResampler', () => {
  it.each([
    [48_000, 44_100],
    [96_000, 44_100],
    [32_000, 44_100],
    [22_050, 44_100],
    [44_056, 44_100], // 11 025 phases: coefficients per output sample
  ])('moves no marker: %i Hz → %i Hz', (from, to) => {
    const times = [0.5, 2.25, 3.9]
    const out = resample(chirps(from, 4.2, times), from, to)
    expect(out.length).toBe(resampledLength(Math.round(from * 4.2), from, to))
    const reference = markerChirp(to)
    for (const t of times) {
      // The chirp was placed at a whole input sample; that is the expected time.
      const expected = (Math.round(t * from) / from) * to
      const found = findLag(out, reference, expected, 50)!
      // Correlation is read at the nearest whole lag, so a fractional position lowers it a little.
      expect(found.correlation).toBeGreaterThan(0.95)
      expect(Math.abs(found.lag)).toBeLessThan(0.02) // samples: no offset, no drift
    }
  })

  it('gives the same output whatever the chunking', () => {
    const input = sine(48_000, 1234, 1)
    for (let i = 0; i < input.length; i += 997) input[i] = 0.9 // some broadband content
    const whole = resample(input, 48_000, 44_100)
    const resampler = new StreamResampler(48_000, 44_100)
    const parts: Float32Array[] = []
    let at = 0
    for (const size of [1, 7, 4096, 3, 10_000, 1152, 30_000]) {
      parts.push(resampler.push(input.subarray(at, Math.min(at + size, input.length))))
      at = Math.min(at + size, input.length)
    }
    parts.push(resampler.push(input.subarray(at)))
    parts.push(resampler.flush())
    const streamed = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
    let offset = 0
    for (const part of parts) {
      streamed.set(part, offset)
      offset += part.length
    }
    expect(streamed).toEqual(whole)
  })

  it('keeps the passband and rejects what would alias', () => {
    const pass = resample(sine(48_000, 1000, 1), 48_000, 44_100)
    expect(rms(pass, 2000, pass.length - 2000)).toBeCloseTo(Math.SQRT1_2, 3)
    // Flat (within 0.05 dB) to 17 kHz; −0.5 dB at 18 kHz, −2.4 dB at 19 kHz: enough for analysis.
    const high = resample(sine(48_000, 17_000, 1), 48_000, 44_100)
    expect(20 * Math.log10(rms(high, 2000, high.length - 2000) / Math.SQRT1_2)).toBeGreaterThan(
      -0.05,
    )
    // 30 kHz at 96 kHz would fold to 14.1 kHz at 44.1 kHz.
    const alias = resample(sine(96_000, 30_000, 1), 96_000, 44_100)
    expect(20 * Math.log10(rms(alias, 2000, alias.length - 2000))).toBeLessThan(-70)
  })

  it('refuses to take input after flush, and bad rates', () => {
    const resampler = new StreamResampler(48_000, 44_100)
    resampler.flush()
    expect(() => resampler.push(new Float32Array(1))).toThrow(/after flush/)
    expect(() => new StreamResampler(0, 44_100)).toThrow(/bad rates/)
    expect(() => new StreamResampler(44_100.5, 44_100)).toThrow(/bad rates/)
  })
})
