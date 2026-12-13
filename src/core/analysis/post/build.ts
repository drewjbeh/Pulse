import type { Beat, BeatMap, BpmCandidate, Section } from '../../beatmap/types'
import { ANALYSIS_SAMPLE_RATE, type RawBeats } from '../engine'
import { trackBars, type BarResult } from './bars'
import { beatFeatures, detectMeter, type MeterResult } from './downbeat'
import { beatJitter, fitSections, stableBeats, suggestMode } from './grid'
import { normalizePulse, type PulseResult } from './pulse'
import { retrack, type LevelChoice } from './retrack'

/**
 * Pulse's post-processing (SPEC §6.4): raw engine beats → BeatMap.
 * 1. pulse-level consistency (FR-A9);
 * 2. downbeats and meter from the audio (FR-A3), beats only below the confidence threshold (FR-A7);
 * 3. tempo sections for Fixed mode and the Fixed/Follow suggestion (FR-A2);
 * 4. tempo candidates (FR-A4) and the confidence.
 */

/**
 * FR-A7: below this meter confidence the song is shown as beats only; FR-C5: below it (meter or
 * phase) the accent starts off. Tuned in M2/M3.
 */
export const METER_CONFIDENCE_MIN = 0.5

/** FR-C5: the accent starts on only when both the meter and the downbeat are clear. */
export function defaultAccent(map: Pick<BeatMap, 'meterConfidence' | 'phaseConfidence'>): boolean {
  return map.meterConfidence >= METER_CONFIDENCE_MIN && map.phaseConfidence >= METER_CONFIDENCE_MIN
}

/** FR-A4: the one-tap tempo fixes, as factors of the detected tempo. */
const CANDIDATE_FACTORS = [2, 0.5, 1.5, 2 / 3] as const
const TEMPO_RANGE = { min: 40, max: 260 } as const // FR-A8

export interface BuildOptions {
  engine: string
  /** The song's own rate (the analysis copy is always 44.1 kHz). */
  sourceSampleRate: number
  durationSec: number
  /** The tap-tempo hint (FR-A6): with frame activations, it picks the pulse level. */
  tempoHint?: number
  /** Re-track on frame activations when the engine gives them (default); off for the bench's baseline. */
  retrack?: boolean
}

export interface BuildResult {
  beatMap: BeatMap
  meter: MeterResult | null
  /** The pulse level re-tracking chose, when the engine gave frame activations. */
  level: LevelChoice | null
  /** Milliseconds per stage, for the benchmark (§9.2). */
  timings: { pulseMs: number; meterMs: number; gridMs: number }
}

/**
 * Tempo candidates: the detected tempo first, then ×2, ×½, ×3/2 and ×2/3 within the tempo range,
 * each scored by how much of the engine's own tempo estimates support it (FR-A4). ×2 always
 * stays: a half-tempo result looks like an ordinary song (FR-A8).
 */
export function tempoCandidates(bpm: number, estimates: readonly BpmCandidate[]): BpmCandidate[] {
  if (!(bpm > 0)) return []
  const total = estimates.reduce((sum, e) => sum + Math.max(0, e.score), 0) || 1
  const support = (target: number) =>
    estimates
      .filter((e) => Math.abs(e.bpm / target - 1) <= 0.04)
      .reduce((sum, e) => sum + Math.max(0, e.score), 0) / total
  const candidates: BpmCandidate[] = [{ bpm, score: 1 }]
  for (const factor of CANDIDATE_FACTORS) {
    const target = bpm * factor
    if (target < TEMPO_RANGE.min || target > TEMPO_RANGE.max) continue
    candidates.push({ bpm: target, score: Math.min(0.99, support(target)) })
  }
  // Stable sort: on equal support, ×2 (listed first) stays ahead.
  return candidates.sort((a, b) => b.score - a.score)
}

/** For engines without a confidence (degara): beat regularity, 1 for a perfect grid. */
export function regularityConfidence(beats: readonly number[], interval: number): number {
  if (beats.length < 8 || !(interval > 0)) return 0
  return Math.exp(-beatJitter(beats) / interval / 0.03)
}

/**
 * The song's tempo: the median of the tempo over 8-beat spans. Spans average out the engines'
 * frame grids (11.6 ms for Essentia, 20 ms for Beat This!); the median keeps it the tempo most of
 * the song plays. Not a Fixed section's fitted slope: on irregular music (prog, Beat This!
 * following odd groupings) a straight line through a stretch can imply a tempo nobody plays.
 */
export function globalTempo(beats: readonly number[], span = 8): number {
  const width = Math.min(span, beats.length - 1)
  if (width < 1) return 0
  const tempos: number[] = []
  for (let i = 0; i + width < beats.length; i++)
    tempos.push((60 * width) / (beats[i + width]! - beats[i]!))
  tempos.sort((a, b) => a - b)
  return tempos[Math.floor(tempos.length / 2)]!
}

/** A beat within this of an engine's downbeat is that downbeat (the ±70 ms of the metrics). */
const DOWNBEAT_MATCH_SEC = 0.07

/**
 * Meter from an engine's own downbeats (Beat This!): bar positions count from the latest
 * downbeat, so a changed or odd bar is followed as the engine heard it, and the meter shown is
 * the most common bar length. The engine's downbeats are trusted (GTZAN downbeat F 0.77, against
 * 0.42 for Pulse's heuristic, M2b): with two or more, both confidences are 1, so the bars show
 * and the accent starts on; `score` keeps the share of bars of the most common length.
 */
export function meterFromDownbeats(
  beats: readonly number[],
  downbeats: readonly number[],
): MeterResult & { barPositions: number[] } {
  const isDown = beats.map((t) => downbeats.some((d) => Math.abs(d - t) <= DOWNBEAT_MATCH_SEC))
  const indices = isDown.flatMap((down, i) => (down ? [i] : []))
  const lengths = indices.slice(1).map((index, k) => index - indices[k]!)
  const counts = new Map<number, number>()
  for (const length of lengths) counts.set(length, (counts.get(length) ?? 0) + 1)
  const [beatsPerBar = 4, count = 0] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? []
  const share = lengths.length ? count / lengths.length : 0
  const first = indices[0] ?? 0
  const barPositions = beats.map((_, i) => {
    let last = -1
    for (const index of indices) if (index <= i) last = index
    if (last === -1) return ((((i - first) % beatsPerBar) + beatsPerBar) % beatsPerBar) + 1
    return i - last + 1
  })
  return {
    beatsPerBar,
    phase: ((first % beatsPerBar) + beatsPerBar) % beatsPerBar,
    score: share,
    meterConfidence: indices.length >= 2 ? 1 : 0,
    phaseConfidence: indices.length >= 2 ? 1 : 0,
    candidates: [],
    barPositions,
  }
}

/**
 * Engine bars of two beats as 4/4: the two phases consistent with the engine's downbeats, scored
 * by Pulse's heuristic. The meter is the engine's (confident); the phase confidence is the
 * heuristic's clarity between the two.
 */
export function twoBeatBarsAsFourFour(
  engine: MeterResult,
  heuristic: MeterResult,
  beatCount: number,
): MeterResult {
  const candidates = heuristic.candidates.filter(
    (c) => c.beatsPerBar === 4 && c.phase % 2 === engine.phase % 2,
  )
  const [best, other] = [...candidates].sort((a, b) => b.score - a.score)
  if (!best) return { ...engine, beatsPerBar: 4 }
  const gap = other ? best.score - other.score : 0
  return {
    beatsPerBar: 4,
    phase: best.phase,
    score: best.score,
    meterConfidence: engine.meterConfidence,
    phaseConfidence: beatCount < 8 ? 0 : 1 - Math.exp(-Math.max(0, gap) / 0.5),
    candidates,
  }
}

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits

export function buildBeatMap(
  raw: RawBeats,
  audio: Float32Array,
  options: BuildOptions,
): BuildResult {
  const empty: BeatMap = {
    version: 1,
    sourceSampleRate: options.sourceSampleRate,
    duration: options.durationSec,
    mode: 'follow',
    suggestedMode: 'follow',
    engine: options.engine,
    globalBpm: 0,
    bpmCandidates: [],
    sections: [],
    beats: [],
    offsetMs: 0,
    confidence: 0,
    meterConfidence: 0,
    phaseConfidence: 0,
  }
  if (raw.beats.length < 4)
    return {
      beatMap: empty,
      meter: null,
      level: null,
      timings: { pulseMs: 0, meterMs: 0, gridMs: 0 },
    }

  let started = performance.now()
  let pulse: PulseResult = normalizePulse(raw.beats)
  // With frame activations (Beat This!), re-track at the pulse level the drums support.
  let level: LevelChoice | null = null
  const retracked =
    raw.activation && options.retrack !== false
      ? retrack(raw.activation, pulse.beats, options.tempoHint)
      : null
  if (retracked && retracked.beats.length >= 4) {
    level = retracked.level
    const model = pulse
    // At a hinted level, the model's own level (re-tracked, without its double clicks) is the
    // one alternative (FR-E3).
    const own =
      level.factor === 1 ? null : (retrack(raw.activation!, model.beats)?.beats ?? model.beats)
    pulse = {
      beats: retracked.beats,
      interval: model.interval / level.factor,
      alternatives: own
        ? [{ start: own[0]!, end: own[own.length - 1]!, factor: level.factor, tracked: own }]
        : model.alternatives,
    }
  }
  const pulseMs = performance.now() - started

  started = performance.now()
  // An engine that tracks downbeats (Beat This!) is used as it is; otherwise Pulse's heuristic.
  let fromEngine: (MeterResult & { barPositions: number[] }) | null = null
  let meter: MeterResult
  // Frame activations (Beat This!): bars tracked on the downbeat activation at the beats.
  const bars: BarResult | null =
    raw.activation && options.retrack !== false ? trackBars(pulse.beats, raw.activation) : null
  // Otherwise an engine's own downbeats, as it gave them.
  const engineMeter =
    !bars && raw.downbeats?.length ? meterFromDownbeats(pulse.beats, raw.downbeats) : null
  if (bars) {
    fromEngine = {
      beatsPerBar: bars.beatsPerBar,
      phase: 0,
      score: bars.share,
      meterConfidence: bars.share,
      phaseConfidence: bars.clarity,
      candidates: [],
      barPositions: bars.barPositions,
    }
    meter = fromEngine
  } else if (engineMeter && engineMeter.beatsPerBar >= 3) {
    meter = fromEngine = engineMeter
  } else if (engineMeter && engineMeter.beatsPerBar === 2) {
    // Two-beat bars read as 4/4 (FR-A3): the engine's downbeats are beats 1 and 3, and Pulse's
    // heuristic picks which is 1, with its own phase confidence (Q15: bars stay, accent may not).
    meter = twoBeatBarsAsFourFour(
      engineMeter,
      detectMeter(beatFeatures(audio, ANALYSIS_SAMPLE_RATE, pulse.beats)),
      pulse.beats.length,
    )
  } else {
    // No engine downbeats, or bars of one beat (a downbeat on nearly every beat, seen on *Laid to
    // Rest*): Pulse's heuristic decides.
    meter = detectMeter(beatFeatures(audio, ANALYSIS_SAMPLE_RATE, pulse.beats))
  }
  const beatsPerBar = meter.meterConfidence >= METER_CONFIDENCE_MIN ? meter.beatsPerBar : null
  const meterMs = performance.now() - started

  started = performance.now()
  // Fit the Fixed grid on the steady beats; erratic stretches (intros, noise) would split it.
  const steady = stableBeats(pulse.beats)
  const fitted = steady.length >= 8 ? steady.map((i) => pulse.beats[i]!) : pulse.beats
  const grid = fitSections(fitted, beatsPerBar)
  const suggestion = suggestMode(fitted, grid)
  const gridMs = performance.now() - started

  const beats: Beat[] = pulse.beats.map((t, i) => ({
    t,
    barPos:
      beatsPerBar === null
        ? null
        : fromEngine
          ? fromEngine.barPositions[i]!
          : ((((i - meter.phase) % beatsPerBar) + beatsPerBar) % beatsPerBar) + 1,
  }))
  const meterValue = beatsPerBar === null ? null : { num: beatsPerBar, den: 4 }
  const sections: Section[] = grid.map((s, k) => ({
    // The first section starts with the song; later ones at their first (steady) beat.
    start: k === 0 ? 0 : fitted[s.from]!,
    meter: meterValue,
    bpm: round(s.bpm, 3),
    offset: s.offset,
  }))
  const globalBpm = round(globalTempo(pulse.beats), 2)
  return {
    beatMap: {
      ...empty,
      mode: suggestion.mode,
      suggestedMode: suggestion.mode,
      globalBpm,
      bpmCandidates: tempoCandidates(globalBpm, raw.bpmCandidates),
      sections,
      beats,
      confidence: raw.confidence ?? regularityConfidence(pulse.beats, pulse.interval),
      meterConfidence: meter.meterConfidence,
      phaseConfidence: meter.phaseConfidence,
      alternatives: pulse.alternatives,
    },
    meter,
    level,
    timings: { pulseMs, meterMs, gridMs },
  }
}
