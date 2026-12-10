/**
 * Deterministic synthetic drum tracks with known beat times, for unit tests and the benchmark
 * page. Not music: a stand-in whose ground truth is exact, so engine plumbing, speed and memory
 * can be measured before real annotated songs are available.
 */

export interface DrumTrackOptions {
  bpm: number
  durationSec: number
  sampleRate?: number
  /** Beats per bar. Kick on beat 1 (and 3 in 4/4), snare on the backbeats. Default 4. */
  beatsPerBar?: number
  /** Tempo change over the whole track, in percent (e.g. 4 = ends 4% faster). Default 0. */
  driftPercent?: number
  /** Seed for the noise generator; same seed, same audio. Default 1. */
  seed?: number
  /**
   * Hi-hats halfway between beats. Default true. Off for alignment checks: there an off-beat
   * onset lets a whole-pattern shift by half a beat match too.
   */
  offbeatHats?: boolean
  /** Beats before the first downbeat (a pickup), 0 to beatsPerBar − 1. Default 0. */
  pickupBeats?: number
  /** Kick on every beat (four-on-the-floor) instead of beats 1 and 3. Default false. */
  kickEveryBeat?: boolean
  /** Kick gain on the downbeat relative to the other kicks (a bar-level cue). Default 1. */
  downbeatKickGain?: number
}

export interface DrumTrack {
  samples: Float32Array
  sampleRate: number
  /** Ground-truth beat times, seconds. */
  beats: number[]
  /** Ground-truth downbeat times, seconds. */
  downbeats: number[]
}

/** mulberry32: small, fast, seedable PRNG. Returns values in [-1, 1). */
function noiseSource(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 31 - 1
  }
}

function kick(sampleRate: number): Float32Array {
  const length = Math.round(0.18 * sampleRate)
  const out = new Float32Array(length)
  let phase = 0
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate
    const frequency = 50 + 90 * Math.exp(-t / 0.03) // pitch sweep 140 Hz → 50 Hz
    phase += (2 * Math.PI * frequency) / sampleRate
    out[i] = 0.9 * Math.sin(phase) * Math.exp(-t / 0.06)
  }
  return out
}

function snare(sampleRate: number, noise: () => number): Float32Array {
  const length = Math.round(0.16 * sampleRate)
  const out = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate
    const body = 0.35 * Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t / 0.03)
    out[i] = body + 0.45 * noise() * Math.exp(-t / 0.05)
  }
  return out
}

function hiHat(sampleRate: number, noise: () => number): Float32Array {
  const length = Math.round(0.04 * sampleRate)
  const out = new Float32Array(length)
  let previous = 0
  for (let i = 0; i < length; i++) {
    const white = noise()
    out[i] = 0.25 * (white - previous) * Math.exp(-i / sampleRate / 0.01) // first difference = high-pass
    previous = white
  }
  return out
}

function mixAt(target: Float32Array, sound: Float32Array, start: number, gain = 1): void {
  const end = Math.min(target.length, start + sound.length)
  for (let i = start; i < end; i++) target[i]! += gain * sound[i - start]!
}

export function renderDrumTrack(options: DrumTrackOptions): DrumTrack {
  const {
    bpm,
    durationSec,
    sampleRate = 44_100,
    beatsPerBar = 4,
    driftPercent = 0,
    seed = 1,
    offbeatHats = true,
    pickupBeats = 0,
    kickEveryBeat = false,
    downbeatKickGain = 1,
  } = options
  if (!(bpm > 0) || !(durationSec > 0)) throw new RangeError('bpm and durationSec must be positive')

  const noise = noiseSource(seed)
  const samples = new Float32Array(Math.round(durationSec * sampleRate))
  const sounds = {
    kick: kick(sampleRate),
    snare: snare(sampleRate, noise),
    hat: hiHat(sampleRate, noise),
  }
  const beats: number[] = []
  const downbeats: number[] = []

  // Tempo ramps linearly over the track; integrate beat by beat.
  let t = 0
  let beatIndex = 0
  // Half a sample short of the end: summing beat lengths in floating point can land a hair below
  // durationSec (5.999999 for 18 beats at 180 BPM), which would add a beat with no audio.
  while (t < durationSec - 0.5 / sampleRate) {
    const progress = t / durationSec
    const beatLength = 60 / (bpm * (1 + (driftPercent / 100) * progress))
    const position = (beatIndex + beatsPerBar - (pickupBeats % beatsPerBar)) % beatsPerBar
    beats.push(t)
    if (position === 0) downbeats.push(t)

    const at = (time: number) => Math.round(time * sampleRate)
    if (kickEveryBeat || position === 0 || (beatsPerBar === 4 && position === 2))
      mixAt(samples, sounds.kick, at(t), position === 0 ? downbeatKickGain : 1)
    if (position % 2 === 1) mixAt(samples, sounds.snare, at(t))
    mixAt(samples, sounds.hat, at(t))
    if (offbeatHats) mixAt(samples, sounds.hat, at(t + beatLength / 2))

    t += beatLength
    beatIndex++
  }

  // Quiet noise floor, so silence between hits isn't digital zero.
  let peak = 0
  for (let i = 0; i < samples.length; i++) {
    samples[i]! += 0.003 * noise()
    peak = Math.max(peak, Math.abs(samples[i]!))
  }
  // Overlapping hits can exceed full scale; normalize to a 0.9 peak so nothing clips.
  if (peak > 0) for (let i = 0; i < samples.length; i++) samples[i]! *= 0.9 / peak
  return { samples, sampleRate, beats, downbeats }
}
