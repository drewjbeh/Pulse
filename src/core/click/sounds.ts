import type { ClickSound } from '../beatmap/types'

/**
 * The four built-in click sounds (SPEC FR-C1), synthesized at any rate so no sample files ship
 * and nothing is resampled. Each has an accent (higher, brighter) and a normal version. None
 * has a silent lead-in: each starts sounding on its first sample, where the click is placed.
 */

export interface ClickSamples {
  accent: Float32Array
  normal: Float32Array
}

/** Deterministic noise, so every render of a sound is identical. */
function noise(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let x = Math.imul(state ^ (state >>> 15), 1 | state)
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x)
    return ((x ^ (x >>> 14)) >>> 0) / 2 ** 31 - 1
  }
}

function render(rate: number, seconds: number, sample: (t: number, i: number) => number) {
  const out = new Float32Array(Math.round(rate * seconds))
  for (let i = 0; i < out.length; i++) out[i] = sample(i / rate, i)
  let peak = 0
  for (const v of out) peak = Math.max(peak, Math.abs(v))
  for (let i = 0; i < out.length; i++) out[i]! *= 0.8 / (peak || 1)
  return out
}

const decay = (t: number, seconds: number) => Math.exp(-t / seconds)

function woodblock(rate: number, hz: number) {
  return render(
    rate,
    0.08,
    (t) =>
      decay(t, 0.012) *
      (Math.sin(2 * Math.PI * hz * t) + 0.4 * Math.sin(2 * Math.PI * hz * 2.7 * t)),
  )
}

function beep(rate: number, hz: number) {
  // A 1 ms fade at the end keeps the cut-off from clicking.
  return render(rate, 0.05, (t) => Math.sin(2 * Math.PI * hz * t) * Math.min(1, (0.05 - t) / 0.001))
}

function sidestick(rate: number, hz: number, seed: number) {
  const next = noise(seed)
  let low = 0
  return render(rate, 0.06, (t) => {
    low += 0.35 * (next() - low) // one-pole lowpass on the noise: a wooden crack
    return decay(t, 0.008) * (0.8 * (next() - low) + 0.6 * Math.sin(2 * Math.PI * hz * t))
  })
}

function cowbell(rate: number, scale: number) {
  const square = (hz: number, t: number) => (Math.sin(2 * Math.PI * hz * t) >= 0 ? 1 : -1)
  return render(rate, 0.25, (t) => {
    const body = square(540 * scale, t) + square(800 * scale, t)
    return body * (0.6 * decay(t, 0.02) + 0.4 * decay(t, 0.12))
  })
}

/** Both versions of `sound` at `rate` Hz. */
export function clickSamples(sound: ClickSound, rate: number): ClickSamples {
  switch (sound) {
    case 'woodblock':
      return { accent: woodblock(rate, 1600), normal: woodblock(rate, 1100) }
    case 'beep':
      return { accent: beep(rate, 1500), normal: beep(rate, 1000) }
    case 'sidestick':
      return { accent: sidestick(rate, 900, 1), normal: sidestick(rate, 650, 2) }
    case 'cowbell':
      return { accent: cowbell(rate, 1.25), normal: cowbell(rate, 1) }
  }
}
