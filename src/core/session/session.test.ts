import { describe, expect, it } from 'vitest'
import { nudge, setMeter } from '../beatmap/edit'
import { EditHistory } from '../beatmap/history'
import type { BeatMap } from '../beatmap/types'
import { sessionRecords, storageLow, type SessionSummary } from './session'

const map = {
  globalBpm: 120,
  offsetMs: 0,
  sections: [{ start: 0, meter: { num: 4, den: 4 } }],
  beats: [{ t: 1, barPos: 1 }],
} as unknown as BeatMap
const session = { id: 'a', title: 'Song', bpm: 0, meter: null } as unknown as SessionSummary
const settings = {
  click: {
    sound: 'beep',
    levels: { downbeat: 0, beat: -4, subdivision: -10 },
    subdivision: 1,
    accentDownbeat: true,
  },
  export: { mode: 'mix', splitClickSide: 'L', musicGainDb: 0, clickGainDb: -3 },
} as const

describe('sessionRecords', () => {
  it('holds the edited map, the original and the edits; the summary shows the edited tempo and meter', () => {
    const history = new EditHistory(map)
    history.apply('Meter 3/4', (m) => setMeter(m, { num: 3, den: 4 }))
    const { summary, body } = sessionRecords(session, history, settings)
    expect(summary).toMatchObject({ id: 'a', title: 'Song', bpm: 120, meter: { num: 3, den: 4 } })
    expect(body).toMatchObject({ id: 'a', original: map, edits: ['Meter 3/4'], ...settings })
    expect(body.beatMap).toBe(history.current)
  })

  it('survives being saved and reopened, more than once', () => {
    let history = new EditHistory(map)
    for (const label of ['a', 'b', 'c']) {
      history.apply(label, (m) => nudge(m, 1))
      const { body } = structuredClone(sessionRecords(session, history, settings))
      history = new EditHistory(body.beatMap, { original: body.original, steps: body.edits })
    }
    const { body } = sessionRecords(session, history, settings)
    expect(body.edits).toEqual(['a', 'b', 'c'])
    expect(body.beatMap.offsetMs).toBe(3)
    expect(body.original).toEqual(map)
  })
})

describe('storageLow', () => {
  it('warns by share and by what is left', () => {
    expect(storageLow({ usage: 1e9, quota: 60e9 })).toBe(false)
    expect(storageLow({ usage: 50e9, quota: 60e9 })).toBe(true)
    expect(storageLow({ usage: 0.1e9, quota: 0.25e9 })).toBe(true)
  })
})
