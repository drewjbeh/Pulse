import {
  applyTempo,
  mergeReanalysis,
  nudge,
  setBpm,
  setMeter,
  setMode,
  shiftDownbeat,
} from '../../src/core/beatmap/edit'
import { mainMeter } from '../../src/core/beatmap/bars'
import type { BeatMap, Meter, TempoMode } from '../../src/core/beatmap/types'

/**
 * Gate B's usability criterion (SPEC §9.2): a song counts if it is right as found, or after one
 * global fix (FR-E3). Two ways to tell: from the edits the user made (`netFixes`), and by trying
 * each global fix with the editor's own commands (`globalFixes`), for exports without edit lists
 * and for songs where the user took a longer way round.
 */

export interface NetFixes {
  /** Whole-song fixes left once edits that cancel out are gone: at most one of each kind. */
  global: string[]
  /** Edits of a range, a section or single beats. */
  local: string[]
}

/**
 * The edits (EditPanel's and App's step labels) as fixes. Repeated presses of one control are one
 * fix (four nudges, a downbeat moved by two), and edits that cancel out are none (×2 then ×½,
 * Follow and back).
 */
export function netFixes(
  edits: readonly string[],
  found: { mode: TempoMode; meter: Meter | null },
  corrected: { mode: TempoMode; meter: Meter | null },
): NetFixes {
  const local: string[] = []
  let scale = 1
  let tempo: string | null = null
  let reanalysis: string | null = null
  let meter = false
  let mode = false
  let downbeat = 0
  let nudged = 0
  for (const label of edits) {
    const nudgeMs = /^Nudge (-?[\d.]+) ms$/.exec(label)
    if (label === '×2') scale *= 2
    else if (label === '×½') scale /= 2
    else if (/^Tempo [\d.]+$/.test(label)) tempo = label
    else if (label.startsWith('Re-analyze (')) reanalysis = label
    else if (label.startsWith('Meter ')) meter = true
    else if (label === 'Downbeat later') downbeat++
    else if (label === 'Downbeat earlier') downbeat--
    else if (nudgeMs) nudged += Number(nudgeMs[1])
    else if (label === 'Follow' || label === 'Fixed grid') mode = true
    else local.push(label)
  }
  const global: string[] = []
  if (reanalysis) global.push(reanalysis)
  if (tempo) global.push(tempo)
  else if (scale !== 1) global.push(`×${scale}`)
  if (meter && corrected.meter?.num !== found.meter?.num)
    global.push(
      `Meter ${corrected.meter ? `${corrected.meter.num}/${corrected.meter.den}` : 'none'}`,
    )
  const turn = corrected.meter ? downbeat % corrected.meter.num : 0
  if (turn) global.push(`Downbeat ${turn > 0 ? '+' : ''}${turn}`)
  if (Math.abs(nudged) > 0.05) global.push(`Nudge ${nudged} ms`)
  if (mode && corrected.mode !== found.mode)
    global.push(corrected.mode === 'fixed' ? 'Fixed grid' : 'Follow')
  return { global, local }
}

export interface Fix {
  label: string
  map: BeatMap
}

/**
 * The map after each single global fix. `target` is the corrected map, which gives the values a
 * user would enter (tempo, meter, nudge); `retrack` re-tracks at a tempo as the ×2/3 and ×3/2
 * chips and the tap-tempo hint do, where the analysis allows it.
 */
export function globalFixes(
  found: BeatMap,
  target: { map: BeatMap; bpm: number },
  retrack?: (map: BeatMap, bpm: number) => BeatMap | null,
): Fix[] {
  const fixes: Fix[] = []
  const add = (label: string, apply: () => BeatMap | null) => {
    const map = apply()
    if (map && map !== found) fixes.push({ label, map })
  }
  add(found.mode === 'fixed' ? 'Follow' : 'Fixed grid', () =>
    setMode(found, found.mode === 'fixed' ? 'follow' : 'fixed'),
  )
  const again = (map: BeatMap, bpm: number) => {
    const fresh = retrack?.(map, bpm)
    return fresh ? mergeReanalysis(map, fresh) : null
  }
  for (const factor of [2, 0.5]) {
    const bpm = found.globalBpm * factor
    add(factor === 2 ? '×2' : '×½', () => applyTempo(found, bpm))
  }
  for (const { bpm } of found.bpmCandidates) {
    const ratio = bpm / found.globalBpm
    if (Math.abs(ratio - 1) < 0.01) continue
    add(`Chip ${bpm.toFixed(1)}`, () => applyTempo(found, bpm, again))
  }
  const bpm = Math.round(target.bpm * 10) / 10
  if (bpm >= 20 && bpm <= 400) {
    add(`Tempo ${bpm}`, () => setBpm(found, bpm))
    add(`Hint ${bpm}`, () => again(found, bpm))
  }
  const meter = found.sections[0]?.meter?.num ?? 0
  // Both ways: with uneven bars, 3 later isn't 1 earlier.
  for (const delta of [1, -1] as const)
    for (let shift = 1; shift < meter; shift++)
      add(`Downbeat ${delta < 0 ? '-' : '+'}${shift}`, () => {
        let map = found
        for (let i = 0; i < shift; i++) map = shiftDownbeat(map, delta)
        return map
      })
  const wanted = mainMeter(target.map)
  if (wanted?.num !== mainMeter(found)?.num)
    add(`Meter ${wanted ? `${wanted.num}/${wanted.den}` : 'none'}`, () => setMeter(found, wanted))
  const ms = target.map.offsetMs - found.offsetMs
  if (ms) add(`Nudge ${ms} ms`, () => nudge(found, ms))
  return fixes
}
