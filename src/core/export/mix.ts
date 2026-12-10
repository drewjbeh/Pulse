import type { ClickEvent } from '../click/events'
import { renderClicks, type ClickLevels } from '../click/render'
import type { ClickSamples } from '../click/sounds'
import { encodePcm, wavHeader, type WavBits } from './wav'

/**
 * Export rendering (SPEC FR-X1, FR-X6, §6.5): the playback copy and the click mixed into stereo
 * Float32 chunks at the song's rate, without an OfflineAudioContext.
 * - click: the click on both sides;
 * - mix: music plus click;
 * - split: the click on one side, the music (mixed to mono) on the other.
 * Nothing clips: a first pass finds the peak, the second scales everything down if it is over
 * 0.98 (−0.2 dBFS). M5 replaces the scaling with a limiter, so quiet parts keep their level.
 */

export interface ExportSong {
  /** The playback copy: one or two channels, full scale ±32767. */
  playback: Int16Array[]
  rate: number
}

export interface MixOptions {
  mode: 'click' | 'mix' | 'split'
  /** Split mode: the side that gets the click. */
  splitClickSide: 'L' | 'R'
  musicGainDb: number
  clickGainDb: number
  levels: ClickLevels
  /** Click sounds at the song's rate. */
  samples: ClickSamples
  /** Click events in seconds, sorted. */
  events: readonly ClickEvent[]
}

export const CHUNK_SECONDS = 10
const CEILING = 0.98
const gain = (db: number) => 10 ** (db / 20)

/** Renders the export as stereo chunks of up to `CHUNK_SECONDS`, scaled by `scale`. */
export function* renderMix(
  song: ExportSong,
  options: MixOptions,
  scale = 1,
): Generator<[Float32Array, Float32Array]> {
  const { rate, playback } = song
  const frames = playback[0]?.length ?? 0
  const chunk = CHUNK_SECONDS * rate
  const music = gain(options.musicGainDb) / 32767
  const clickGain = gain(options.clickGainDb)
  const left = playback[0]!
  const right = playback[1] ?? left
  for (let start = 0; start < frames; start += chunk) {
    const length = Math.min(chunk, frames - start)
    const click = new Float32Array(length)
    renderClicks(click, start, rate, options.events, options.samples, options.levels)
    const outL = new Float32Array(length)
    const outR = new Float32Array(length)
    for (let i = 0; i < length; i++) {
      const c = click[i]! * clickGain
      const l = left[start + i]! * music
      const r = right[start + i]! * music
      if (options.mode === 'click') {
        outL[i] = c * scale
        outR[i] = c * scale
      } else if (options.mode === 'mix') {
        outL[i] = (l + c) * scale
        outR[i] = (r + c) * scale
      } else {
        const mono = (l + r) / 2
        outL[i] = (options.splitClickSide === 'L' ? c : mono) * scale
        outR[i] = (options.splitClickSide === 'L' ? mono : c) * scale
      }
    }
    yield [outL, outR]
  }
}

/** The scale that keeps the export's peak at or below −0.2 dBFS (1 if it already is). */
export function exportScale(song: ExportSong, options: MixOptions): number {
  let peak = 0
  for (const [l, r] of renderMix(song, options))
    for (let i = 0; i < l.length; i++) peak = Math.max(peak, Math.abs(l[i]!), Math.abs(r[i]!))
  return peak > CEILING ? CEILING / peak : 1
}

/** The whole export as a WAV file (FR-X2): header, then the chunks as they render. */
export function renderWav(song: ExportSong, options: MixOptions, bits: WavBits = 16): Uint8Array {
  const frames = song.playback[0]?.length ?? 0
  const header = wavHeader(frames, song.rate, 2, bits)
  const out = new Uint8Array(header.length + frames * 2 * (bits / 8))
  out.set(header)
  let at = header.length
  for (const planes of renderMix(song, options, exportScale(song, options))) {
    const bytes = encodePcm(planes, bits)
    out.set(bytes, at)
    at += bytes.length
  }
  return out
}
