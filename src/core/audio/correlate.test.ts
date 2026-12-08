import { describe, expect, it } from 'vitest'
import { findLag } from './correlate'
import { markerChirp, renderMarkerTrack } from './marker'

describe('findLag', () => {
  const sampleRate = 44_100
  const chirp = markerChirp(sampleRate)

  /** The chirp at `startSec` (any fraction of a sample), rendered analytically, plus noise. */
  function placed(startSec: number, gain = 1, noise = 0): Float32Array {
    const signal = new Float32Array(sampleRate)
    const n = chirp.length
    let seed = 3
    for (let i = 0; i < signal.length; i++) {
      // Sample the continuous chirp at t = i / sampleRate - startSec.
      const k = i - startSec * sampleRate
      let value = 0
      if (k >= 0 && k <= n - 1) {
        const t = k / sampleRate
        const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (n - 1))
        const rate = (8000 - 500) / 0.01
        value = 0.8 * window * Math.sin(2 * Math.PI * (500 * t + 0.5 * rate * t * t))
      }
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31
      signal[i] = gain * value + noise * (seed / 2 ** 30 - 1)
    }
    return signal
  }

  it('finds a whole-sample delay exactly', () => {
    const result = findLag(placed(0.2 + 37 / sampleRate), chirp, 0.2 * sampleRate, 400)
    expect(result?.lag).toBeCloseTo(37, 2)
    expect(result?.correlation).toBeCloseTo(1, 3)
    expect(result?.rms).toBeGreaterThan(0.1)
  })

  it('resolves a fraction of a sample', () => {
    for (const fraction of [0.25, 0.5, 0.8]) {
      const result = findLag(
        placed(0.3 + (12 + fraction) / sampleRate),
        chirp,
        0.3 * sampleRate,
        400,
      )
      expect(result!.lag).toBeCloseTo(12 + fraction, 1)
    }
  })

  it('reports an inverted signal with a negative correlation, to a fraction of a sample', () => {
    const whole = findLag(placed(0.4, -0.5), chirp, 0.4 * sampleRate, 400)
    expect(whole?.lag).toBeCloseTo(0, 2)
    expect(whole?.correlation).toBeCloseTo(-1, 3)
    const fractional = findLag(placed(0.4 + 12.5 / sampleRate, -0.5), chirp, 0.4 * sampleRate, 400)
    expect(fractional!.lag).toBeCloseTo(12.5, 1)
  })

  it('normalizes by the signal under the reference, not by what came before it', () => {
    // Loud noise into the search range, ending before the chirp: the running window energy must
    // drop every sample of it again, the first included.
    const signal = placed(0.3 + 25 / sampleRate)
    let seed = 11
    for (let i = Math.round(0.25 * sampleRate); i < Math.round(0.3 * sampleRate) - 100; i++) {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31
      signal[i] = 0.9 * (seed / 2 ** 30 - 1)
    }
    // The first start searched gets a full-scale sample, so an off-by-one in the running sum shows.
    signal[Math.round(0.3 * sampleRate) - 400] = 0.95
    const result = findLag(signal, chirp, 0.3 * sampleRate, 400)
    expect(result?.lag).toBeCloseTo(25, 1)
    expect(result?.correlation).toBeCloseTo(1, 3)
  })

  it('reports the level under the match, which the correlation ignores', () => {
    const loud = findLag(placed(0.2), chirp, 0.2 * sampleRate, 10)
    const faint = findLag(placed(0.2, 1e-5), chirp, 0.2 * sampleRate, 10)
    // A Hann-windowed sine at 0.8 has an RMS of 0.8 · √(3/8 · 1/2) ≈ 0.346.
    expect(loud?.rms).toBeCloseTo(0.346, 2)
    expect(faint?.correlation).toBeCloseTo(1, 3)
    expect(20 * Math.log10(faint!.rms / loud!.rms)).toBeCloseTo(-100, 1)
  })

  it('still finds the chirp under noise', () => {
    const result = findLag(placed(0.5 - 90 / sampleRate, 1, 0.05), chirp, 0.5 * sampleRate, 400)
    expect(result?.lag).toBeCloseTo(-90, 0)
    expect(result?.correlation).toBeGreaterThan(0.8)
  })

  it('searches only within the maximum lag', () => {
    // The chirp sits 500 samples late; a 400-sample search sees only its silence and noise.
    const result = findLag(placed(0.2 + 500 / sampleRate, 1, 0.01), chirp, 0.2 * sampleRate, 400)
    expect(Math.abs(result!.correlation)).toBeLessThan(0.5)
  })

  it('returns null when the reference cannot fit, or the signal is silent', () => {
    expect(findLag(new Float32Array(100), chirp, 0, 10)).toBeNull()
    expect(findLag(new Float32Array(sampleRate), chirp, 1000, 10)).toBeNull()
  })
})

describe('renderMarkerTrack', () => {
  it('puts left- and right-only markers on their own channel, and all of them in mono', () => {
    const sampleRate = 48_000
    const stereo = renderMarkerTrack({ sampleRate, channels: 2, durationSec: 4 })
    const mono = renderMarkerTrack({ sampleRate, channels: 1, durationSec: 4 })
    const chirp = markerChirp(sampleRate)
    const at = (signal: Float32Array, timeSec: number) =>
      findLag(signal, chirp, timeSec * sampleRate, 50)?.correlation ?? 0
    const [left, right] = stereo.channels
    expect(stereo.markers.map((marker) => marker.timeSec)).toEqual([0.5, 1.5, 2.5, 3.5])
    expect(at(left!, 1.5)).toBeGreaterThan(0.999)
    expect(at(right!, 1.5)).toBe(0)
    expect(at(right!, 2.5)).toBeGreaterThan(0.999)
    expect(at(left!, 2.5)).toBe(0)
    for (const marker of mono.markers)
      expect(at(mono.channels[0]!, marker.timeSec)).toBeGreaterThan(0.999)
    expect(left!.length).toBe(4 * sampleRate)
  })
})
