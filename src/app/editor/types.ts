import type { AnalysisMethod } from '../../workers/protocol'

/** What the editor's Re-analyze asks for (FR-E3, FR-A6, FR-E6). */
export interface ReanalyzeOptions {
  method: AnalysisMethod
  /** Tap-tempo hint, BPM; null for none. */
  tempoHint: number | null
  /** Keep beats the user edited (FR-E6). */
  keepEdits: boolean
}

export type EditPart = 'tempo' | 'bars' | 'beats' | 'sections' | 'analysis'
