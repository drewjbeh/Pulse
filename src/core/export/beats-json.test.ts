import { describe, expect, it } from 'vitest'
import { nudge, scaleTempo } from '../beatmap/edit'
import { EditHistory } from '../beatmap/history'
import type { BeatMap } from '../beatmap/types'
import { beatsExport } from './beats-json'

const found: BeatMap = {
  version: 1,
  sourceSampleRate: 44_100,
  duration: 3,
  mode: 'follow',
  suggestedMode: 'follow',
  engine: 'test',
  globalBpm: 120,
  bpmCandidates: [],
  sections: [{ start: 0, meter: null }],
  beats: [0.5, 1, 1.5, 2].map((t) => ({ t, barPos: null })),
  offsetMs: 0,
  confidence: 1,
  meterConfidence: 0,
  phaseConfidence: 0,
}
const song = { title: 'Song', fileName: 'song.mp3', fingerprint: '12-ab' }
const at = new Date('2026-12-24T10:00:00Z')

describe('beatsExport', () => {
  it('holds the edited map, what the analysis found, and the edits between them', () => {
    const history = new EditHistory(found)
    history.apply('×2', (m) => scaleTempo(m, 2))
    history.apply('Nudge 10 ms', (m) => nudge(m, 10))
    const data = beatsExport(song, history, at)
    expect(data.exportedAt).toBe('2026-12-24T10:00:00.000Z')
    expect(data).toMatchObject(song)
    expect(data.edits).toEqual(['×2', 'Nudge 10 ms'])
    expect(data.beatMap).toBe(history.current)
    expect(data.clicks.map((c) => c.t)).toEqual([0.51, 0.76, 1.01, 1.26, 1.51, 1.76, 2.01])
    expect(data.analysis!.beatMap).toBe(found)
    expect(data.analysis!.clicks.map((c) => c.t)).toEqual([0.5, 1, 1.5, 2])
  })

  it('leaves out undone edits', () => {
    const history = new EditHistory(found)
    history.apply('×2', (m) => scaleTempo(m, 2))
    history.undo()
    const data = beatsExport(song, history, at)
    expect(data.edits).toEqual([])
    expect(data.clicks).toEqual(data.analysis!.clicks)
  })
})
