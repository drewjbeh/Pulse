/**
 * Pulse data model: see docs/SPEC.md §7.
 * Times are seconds from the start of the source audio unless noted otherwise.
 */

export type TempoMode = 'fixed' | 'follow'

export interface Meter {
  num: number
  den: number
}

export interface BpmCandidate {
  bpm: number
  score: number
}

export interface Section {
  /** Section start, seconds. */
  start: number
  /** `null` = beats only, no bar structure (FR-A7). */
  meter: Meter | null
  /** Fixed mode: constant tempo of this section. */
  bpm?: number
  /** Fixed mode: phase of the grid, seconds. */
  offset?: number
}

export interface Beat {
  /** Beat time, seconds. */
  t: number
  /** Position in the bar, 1 = downbeat. `null` when the section is beats only. */
  barPos: number | null
  confidence?: number
  /** Set by manual edits; kept through re-analysis of other regions (FR-E6). */
  userEdited?: boolean
  /** Set or removed as beat 1 by hand: `barPos` is the user's word, not the analysis's (FR-E8). */
  barEdited?: boolean
}

export interface BeatMap {
  version: 1
  sourceSampleRate: number
  /** Seconds. */
  duration: number
  mode: TempoMode
  suggestedMode: TempoMode
  /** BeatEngine id, e.g. "essentia-multifeature". */
  engine: string
  globalBpm: number
  bpmCandidates: BpmCandidate[]
  sections: Section[]
  beats: Beat[]
  /** Global user nudge, milliseconds. */
  offsetMs: number
  /** 0..1, beat tracking. */
  confidence: number
  /** 0..1: how clearly the meter (beats per bar) was found (FR-A3). Below 0.5: beats only (FR-A7). */
  meterConfidence: number
  /**
   * 0..1: how clearly the downbeat was placed within that meter (beat 1 against, say, beat 3).
   * Below 0.5 the bars stay but the accent starts off (FR-C5).
   */
  phaseConfidence: number
  /**
   * Ranges the tracker counted at another pulse level, re-expressed at the dominant one (FR-A9).
   * Each can be restored in one tap (FR-E3).
   */
  alternatives?: PulseAlternative[]
}

export interface PulseAlternative {
  /** First and last tracked beat of the range, seconds. */
  start: number
  end: number
  /** Tracked interval ÷ dominant interval: 2 (half time), 0.5 (double time), 1.5 or 2/3. */
  factor: number
  /** The tracked beats, ends included: restoring them undoes the normalization. */
  tracked: number[]
}

export type ClickSound = 'woodblock' | 'beep' | 'sidestick' | 'cowbell'

export interface ClickSettings {
  sound: ClickSound
  /** Levels in dB. */
  levels: { downbeat: number; beat: number; subdivision: number }
  subdivision: 1 | 2 | 3 | 4
  /** FR-C5. Default: `defaultAccent(beatMap)` (meter and downbeat both clear). */
  accentDownbeat: boolean
}

export interface PracticeSettings {
  /** The region the user chose, seconds; what plays is snapped to bars (practice/loop.ts). */
  loop?: { start: number; end: number }
  /** Off keeps the region for the next time. */
  loopOn: boolean
  /** Playback speed, MIN_SPEED – MAX_SPEED (see timing.ts). */
  speed: number
  /** Without bars: 4 beats each. */
  countInBars: 0 | 1 | 2
}

export interface ExportSettings {
  mode: 'click' | 'mix' | 'split'
  /** Split mode: the side that gets the click. */
  splitClickSide: 'L' | 'R'
  musicGainDb: number
  clickGainDb: number
  /** One file per export: audio, or the beats as data (FR-X2, FR-X3). */
  format: 'wav16' | 'wav24' | 'mp3' | 'midi' | 'csv' | 'audacity'
  mp3Kbps: 128 | 192 | 256 | 320
  /** 'loop' is the whole song while there is no loop. */
  range: 'full' | 'loop'
  /** At practice speed (FR-X5). Null: not chosen, so only when it is below 100%. */
  applySpeed: boolean | null
  sampleRate: 'source' | 44100 | 48000
  /** As PracticeSettings.countInBars. */
  countInBars: 0 | 1 | 2
}
