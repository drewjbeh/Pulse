import type { EditHistory } from '../beatmap/history'
import type { BeatMap } from '../beatmap/types'
import { playedBeats, type PlayedBeat } from '../click/events'

/** The beats export (SPEC FR-X3), and the ground truth for gate B (§9.1). */
export interface BeatsExport {
  pulse: 1
  title: string
  /** The song's file: the title may have been changed. Absent in exports from before 2026-12-25. */
  fileName?: string
  /** Tells the song apart whatever its file is called (SongFile.fingerprint). */
  fingerprint?: string
  /** ISO 8601. */
  exportedAt: string
  beatMap: BeatMap
  /** The clicks as played, in the map's tempo mode and with the nudge: what the user heard. */
  clicks: PlayedBeat[]
  /**
   * What the analysis found, before any edit, and the labels of the edits made since (undone
   * ones left out). Gate B counts the songs that were right as found or after one global fix
   * (§9.2). Absent in exports from before 2026-12-24.
   */
  analysis?: { beatMap: BeatMap; clicks: PlayedBeat[] }
  edits?: string[]
}

/** Clicks to 0.1 ms: finer than anything heard or scored. */
const clicksOf = (map: BeatMap): PlayedBeat[] =>
  playedBeats(map).map(({ t, barPos }) => ({ t: Math.round(t * 1e4) / 1e4, barPos }))

export function beatsExport(
  { title, fileName, fingerprint }: { title: string; fileName: string; fingerprint?: string },
  history: EditHistory,
  exportedAt: Date,
): BeatsExport {
  const { current, original, steps } = history
  return {
    pulse: 1,
    title,
    fileName,
    ...(fingerprint && { fingerprint }),
    exportedAt: exportedAt.toISOString(),
    beatMap: current,
    clicks: clicksOf(current),
    analysis: { beatMap: original, clicks: clicksOf(original) },
    edits: steps,
  }
}
