/** Messages between the S5 spike page and its encoder worker (mp3.worker.ts). */

export type Mp3Engine = 'wme' | 'lamejs' | 'mediabunny'

export interface EncodeRequest {
  id: number
  engine: Mp3Engine
  channels: 1 | 2
  sampleRate: number
  durationSec: number
  /** CBR kbps; or a LAME VBR quality 0–9 (wme only). */
  bitrate?: number
  vbrQuality?: number
  /** 'noise' adds noise at −30 dBFS RMS under the markers; 'silence' leaves only the markers. */
  content: 'noise' | 'silence'
  /** Silence appended after the source, in samples (the short-file WebKit mitigation). */
  tailSamples?: number
}

export interface EncodeResult {
  id: number
  ok: true
  bytes: ArrayBuffer
  /** Samples per channel fed to the encoder, tail included. */
  sourceSamples: number
  /** Time inside encoder calls, and from start to finished bytes (synthesis included). */
  encodeMs: number
  totalMs: number
}

export interface EncodeFailure {
  id: number
  ok: false
  error: string
}
