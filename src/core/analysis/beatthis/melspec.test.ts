import { describe, expect, it } from 'vitest'
import fixture from './melspec.fixture.json'
import { logMelSpectrogram, MEL_BANDS, melFrames } from './melspec'

/** The signal bench/beatthis/fixture.py feeds Beat This!'s own LogMelSpect. */
function testSignal(n: number): Float32Array {
  const out = new Float32Array(n)
  let state = 12345
  for (let i = 0; i < n; i++) {
    state = (state * 48_271) % 2_147_483_647 // Park–Miller: products stay exact in doubles
    const noise = (state / 2_147_483_647) * 2 - 1
    const t = i / 22_050
    const click = i % 11_025 < 40 ? 0.8 : 0
    out[i] =
      0.3 * Math.sin(2 * Math.PI * 220 * t) +
      0.2 * Math.sin(2 * Math.PI * 3300 * t) +
      0.05 * noise +
      click
  }
  return out
}

describe('logMelSpectrogram', () => {
  it('matches Beat This! (torchaudio) frame for frame', () => {
    const spect = logMelSpectrogram(testSignal(fixture.samples))
    expect(melFrames(fixture.samples)).toBe(fixture.frames)
    expect(spect.length).toBe(fixture.frames * MEL_BANDS)
    let worst = 0
    for (const [frame, row] of Object.entries(fixture.rows)) {
      const f = Number(frame)
      row.forEach((expected, m) => {
        worst = Math.max(worst, Math.abs(spect[f * MEL_BANDS + m]! - expected))
      })
    }
    // Values are 0–10; float32 FFTs and rounding in the fixture leave ~1e-4.
    expect(worst).toBeLessThan(2e-3)
  })
})
