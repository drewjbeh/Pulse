import { PowerSpectrum } from '../../audio/fft'

/**
 * The input of Beat This! (M2b): its log-mel spectrogram, matching `beat_this.preprocessing.
 * LogMelSpect` (torchaudio's MelSpectrogram) number for number. 22.05 kHz mono; 1024-point
 * periodic-Hann STFT, hop 441 (50 frames a second), centred with reflect padding; magnitudes
 * scaled by 1/√1024 (`normalized="frame_length"`); 128 Slaney mel bands from 30 Hz to 11 kHz
 * without area normalization; then log(1 + 1000·x).
 */

export const MEL_RATE = 22_050
export const MEL_FPS = 50
export const MEL_BANDS = 128
const N_FFT = 1024
const HOP = 441
const F_MIN = 30
const F_MAX = 11_000
const LOG_MULTIPLIER = 1000

/** Slaney mel scale: linear below 1 kHz, logarithmic above (torchaudio `_hz_to_mel`). */
function hzToMel(hz: number): number {
  const linear = hz / (200 / 3)
  if (hz < 1000) return linear
  return 1000 / (200 / 3) + Math.log(hz / 1000) / (Math.log(6.4) / 27)
}

function melToHz(mel: number): number {
  const minLogMel = 1000 / (200 / 3)
  if (mel < minLogMel) return (200 / 3) * mel
  return 1000 * Math.exp((Math.log(6.4) / 27) * (mel - minLogMel))
}

interface Band {
  from: number
  weights: Float64Array
}

/** Triangular filters over the 513 STFT bins (torchaudio `melscale_fbanks`, norm=None). */
function melBands(): Band[] {
  const bins = N_FFT / 2 + 1
  // torchaudio: linspace(0, sample_rate // 2, n_freqs).
  const freqs = Float64Array.from(
    { length: bins },
    (_, k) => (k * Math.floor(MEL_RATE / 2)) / (bins - 1),
  )
  const mMin = hzToMel(F_MIN)
  const mMax = hzToMel(F_MAX)
  const points = Float64Array.from({ length: MEL_BANDS + 2 }, (_, i) =>
    melToHz(mMin + ((mMax - mMin) * i) / (MEL_BANDS + 1)),
  )
  return Array.from({ length: MEL_BANDS }, (_, m) => {
    const [left, centre, right] = [points[m]!, points[m + 1]!, points[m + 2]!]
    const weights: number[] = []
    let from = -1
    for (let k = 0; k < bins; k++) {
      const down = (freqs[k]! - left) / (centre - left)
      const up = (right - freqs[k]!) / (right - centre)
      const w = Math.max(0, Math.min(down, up))
      if (w > 0 && from === -1) from = k
      if (from !== -1) weights.push(w)
    }
    while (weights.length && weights.at(-1) === 0) weights.pop()
    return { from: Math.max(0, from), weights: Float64Array.from(weights) }
  })
}

let bands: Band[] | null = null

/** Frames the spectrogram of `samples` samples has (centred STFT): 1 + ⌊samples / hop⌋. */
export const melFrames = (samples: number) => 1 + Math.floor(samples / HOP)

/**
 * The log-mel spectrogram of `signal` (22.05 kHz mono), frames × 128 bands, row-major.
 * Each frame's 1024 samples are centred on frame · 441, reflected at both ends.
 */
export function logMelSpectrogram(signal: Float32Array): Float32Array {
  bands ??= melBands()
  const frames = melFrames(signal.length)
  const out = new Float32Array(frames * MEL_BANDS)
  const fft = new PowerSpectrum(N_FFT)
  const frame = new Float32Array(N_FFT)
  const power = new Float64Array(N_FFT / 2 + 1)
  const n = signal.length
  const reflect = (i: number) => {
    // Reflect padding as numpy/torch: index −1 → 1, n → n − 2.
    let j = i
    while (j < 0 || j >= n) j = j < 0 ? -j : 2 * (n - 1) - j
    return j
  }
  const scale = 1 / Math.sqrt(N_FFT)
  for (let f = 0; f < frames; f++) {
    const start = f * HOP - N_FFT / 2
    const inside = start >= 0 && start + N_FFT <= n
    for (let i = 0; i < N_FFT; i++) frame[i] = signal[inside ? start + i : reflect(start + i)]!
    fft.compute(frame, 0, power)
    const row = f * MEL_BANDS
    for (let m = 0; m < MEL_BANDS; m++) {
      const { from, weights } = bands[m]!
      let sum = 0
      for (let j = 0; j < weights.length; j++) sum += weights[j]! * Math.sqrt(power[from + j]!)
      out[row + m] = Math.log1p(LOG_MULTIPLIER * sum * scale)
    }
  }
  return out
}

/** Centre frequency of mel band `m` (Hz). */
export function melBandCentreHz(m: number): number {
  const mMin = hzToMel(F_MIN)
  const mMax = hzToMel(F_MAX)
  return melToHz(mMin + ((mMax - mMin) * (m + 1)) / (MEL_BANDS + 1))
}

/**
 * Onset strength of a frequency range, per frame: the summed rise of the log-mel bands centred
 * in [lowHz, highHz] from the previous frame (spectral flux). Zero for the first frame.
 */
export function melFlux(spect: Float32Array, lowHz: number, highHz: number): Float32Array {
  const frames = spect.length / MEL_BANDS
  const inRange: number[] = []
  for (let m = 0; m < MEL_BANDS; m++) {
    const hz = melBandCentreHz(m)
    if (hz >= lowHz && hz <= highHz) inRange.push(m)
  }
  const out = new Float32Array(frames)
  for (let f = 1; f < frames; f++) {
    const row = f * MEL_BANDS
    let rise = 0
    for (const m of inRange) rise += Math.max(0, spect[row + m]! - spect[row - MEL_BANDS + m]!)
    out[f] = rise
  }
  return out
}
