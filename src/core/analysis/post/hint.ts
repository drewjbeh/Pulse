import { scaleTempo } from '../../beatmap/edit'
import type { BeatMap } from '../../beatmap/types'
import type { RawBeats } from '../engine'
import { buildBeatMap } from './build'

/**
 * The tap-tempo hint for re-analysis (SPEC FR-A6).
 *
 * Essentia takes a tempo range: ±15% of the hint. It can't track above 200 BPM (FR-A8), so a
 * faster hint asks for half of it, and `applyTempoHint` doubles the result.
 *
 * Beat This! takes no range: re-tracking first picks ×1, ×2/3 or ×3/2 of its level by the hint
 * (post/retrack.ts), then its beats are moved to the octave nearest the hint by the same ×2 and
 * ×½ as the editor's (interpolated or dropped beats, never invented ones).
 */

export const HINT_TOLERANCE = 0.15
const ESSENTIA_MAX_HINT = 200

export function hintRange(hintBpm: number): { minBpm: number; maxBpm: number } {
  const target = hintBpm > ESSENTIA_MAX_HINT ? hintBpm / 2 : hintBpm
  return { minBpm: target * (1 - HINT_TOLERANCE), maxBpm: target * (1 + HINT_TOLERANCE) }
}

/** ×2 or ×½ until the tempo is within a factor √2 of the hint (at most twice each way). */
export function applyTempoHint(map: BeatMap, hintBpm: number): BeatMap {
  let out = map
  for (let step = 0; step < 2 && out.globalBpm > 0 && out.beats.length > 1; step++) {
    const ratio = hintBpm / out.globalBpm
    if (ratio > Math.SQRT2) out = scaleTempo(out, 2)
    else if (ratio < Math.SQRT1_2) out = scaleTempo(out, 0.5)
    else break
  }
  return out
}

/** Audio is read only by the meter heuristic, which frame activations replace. */
const NO_AUDIO = new Float32Array(0)

/**
 * A tempo chip at another pulse level (FR-E3), without running the model again: the song's
 * analysis post-processed afresh with the chip's tempo as the hint. Only Beat This! keeps what
 * that needs (its frame activations); null for other engines, which then set a Fixed grid.
 */
export function retrackAtTempo(raw: RawBeats, map: BeatMap, bpm: number): BeatMap | null {
  if (!raw.activation || raw.beats.length < 4) return null
  const { beatMap } = buildBeatMap(raw, NO_AUDIO, {
    engine: map.engine,
    sourceSampleRate: map.sourceSampleRate,
    durationSec: map.duration,
    tempoHint: bpm,
  })
  return beatMap.beats.length ? applyTempoHint(beatMap, bpm) : null
}
