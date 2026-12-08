/**
 * Marker chirps for codec and encoder tests (spikes S4 and S5): short broadband sweeps at known
 * times. A sweep's autocorrelation has one narrow peak, so its position survives lossy coding
 * and can be found to a fraction of a sample (see `findLag`), where a click or a tone burst would
 * be smeared or ambiguous by a whole cycle.
 */

export const MARKER_SEC = 0.01
const LOW_HZ = 500
const HIGH_HZ = 8000
const AMPLITUDE = 0.8

/** A 10 ms linear sweep from 500 Hz to 8 kHz under a Hann window, at `sampleRate`. */
export function markerChirp(sampleRate: number): Float32Array {
  const n = Math.round(MARKER_SEC * sampleRate)
  const chirp = new Float32Array(n)
  const rate = (HIGH_HZ - LOW_HZ) / MARKER_SEC
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate
    const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1))
    chirp[i] = AMPLITUDE * window * Math.sin(2 * Math.PI * (LOW_HZ * t + 0.5 * rate * t * t))
  }
  return chirp
}

export type MarkerChannel = 'both' | 'left' | 'right'

export interface Marker {
  /** Start of the chirp, seconds. */
  timeSec: number
  /** In stereo, which channel carries it; in mono, it is always there. */
  channel: MarkerChannel
}

/**
 * The fixture layout: both channels, left only, right only, both. A swapped or downmixed stereo
 * pair shows in the left- and right-only markers; the first and last measure offset and drift.
 */
export function markerLayout(durationSec: number): Marker[] {
  return [
    { timeSec: 0.5, channel: 'both' },
    { timeSec: 1.5, channel: 'left' },
    { timeSec: 2.5, channel: 'right' },
    { timeSec: durationSec - 0.5, channel: 'both' },
  ]
}

/** Silence with the markers of `markerLayout`, one Float32Array per channel. */
export function renderMarkerTrack(options: {
  sampleRate: number
  channels: 1 | 2
  durationSec: number
}): { channels: Float32Array[]; markers: Marker[] } {
  const { sampleRate, channels, durationSec } = options
  const length = Math.round(durationSec * sampleRate)
  const out = Array.from({ length: channels }, () => new Float32Array(length))
  const chirp = markerChirp(sampleRate)
  const markers = markerLayout(durationSec)
  for (const marker of markers) {
    const start = Math.round(marker.timeSec * sampleRate)
    out.forEach((channel, index) => {
      const carries =
        channels === 1 || marker.channel === 'both' || (marker.channel === 'left') === (index === 0)
      if (carries) channel.set(chirp, start)
    })
  }
  return { channels: out, markers }
}
