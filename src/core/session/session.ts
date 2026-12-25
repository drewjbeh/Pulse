import type { RawBeats } from '../analysis/engine'
import type { EditHistory } from '../beatmap/history'
import type {
  BeatMap,
  ClickSettings,
  ExportSettings,
  Meter,
  PracticeSettings,
} from '../beatmap/types'
import type { Peaks } from '../waveform/peaks'

/**
 * A saved song (SPEC FR-S1, §7), in three records so the list stays quick to read and an edit
 * rewrites only what it changes: the summary (the list's row), the body (beat map, edits and
 * settings) and the analysis (the engine's output and the waveform, about 2 KB per second of
 * audio). The audio itself is a copy of the original file, kept apart (app/sessions/store.ts).
 */

export interface SongFile {
  name: string
  type: string
  size: number
  /** Tells whether an opened file is this song (app/sessions/store.ts `describeFile`). */
  fingerprint: string
}

export interface SessionSummary {
  id: string
  title: string
  file: SongFile
  /** "MP3, 44.1 kHz, stereo". */
  format: string
  durationSec: number
  /** Whether Pulse keeps a copy of the audio; without it the user opens the file again. */
  audio: boolean
  /** Milliseconds since 1970. */
  createdAt: number
  openedAt: number
  bpm: number
  meter: Meter | null
}

/** Songs saved before the full export (M5) have only these. */
type MixSettings = 'mode' | 'splitClickSide' | 'musicGainDb' | 'clickGainDb'

export interface SessionBody {
  id: string
  beatMap: BeatMap
  /** What the analysis found, and the labels of the edits since (EditHistory). */
  original: BeatMap
  edits: string[]
  click: ClickSettings
  export: Pick<ExportSettings, MixSettings> & Partial<ExportSettings>
  /** Missing in songs saved before practice playback (M4). */
  practice?: PracticeSettings
}

/** What an edit doesn't touch: the settings around the beat map. */
export type SongSettings = Pick<SessionBody, 'click' | 'export' | 'practice'>

export interface SessionAnalysis {
  id: string
  engine: string
  raw: RawBeats
  peaks: Peaks
}

/** The two records an edit or a changed setting rewrites. */
export function sessionRecords(
  session: SessionSummary,
  history: EditHistory,
  settings: SongSettings,
): { summary: SessionSummary; body: SessionBody } {
  const { current, original, steps } = history
  return {
    summary: { ...session, bpm: current.globalBpm, meter: current.sections[0]?.meter ?? null },
    body: { id: session.id, beatMap: current, original, edits: steps, ...settings },
  }
}

export interface StorageUse {
  usage: number
  quota: number
  /** The browser promised not to clear it when the device runs low. */
  persisted: boolean
}

/** What `navigator.storage.estimate()` gives; only Chromium has the details. */
interface Estimate {
  usage?: number
  quota?: number
  usageDetails?: { fileSystem?: number }
}

/**
 * What Pulse uses and may use, from the browser's estimate, the size of the audio copies and the
 * device's free space (null in a browser, whose quota considers it). Android's WebView leaves the
 * copies out of its usage, and its quota is a fixed 10 GB more than that.
 */
export function storageTotals(
  { usage = 0, quota = 0, usageDetails }: Estimate,
  audio: number,
  free: number | null,
): Omit<StorageUse, 'persisted'> {
  const used = usageDetails
    ? usage - (usageDetails.fileSystem ?? 0) + audio
    : Math.max(usage, audio)
  const left = Math.max(0, Math.min(quota - usage, free ?? Infinity))
  return { usage: used, quota: used + left }
}

const LOW_BYTES = 200e6

/** FR-S3: little room is left, by share or in absolute terms. */
export const storageLow = ({ usage, quota }: Omit<StorageUse, 'persisted'>): boolean =>
  usage > 0.8 * quota || quota - usage < LOW_BYTES
