import { describe, expect, it } from 'vitest'
import { playedBeats } from '../../src/core/click/events'
import type { BeatMap } from '../../src/core/beatmap/types'
import { globalFixes, netFixes } from './fixes'

const four = { num: 4, den: 4 }
const follow = { mode: 'follow', meter: four } as const
const net = (...edits: string[]) => netFixes(edits, follow, follow)

describe('netFixes', () => {
  it('counts repeated presses of one control as one fix', () => {
    expect(net('Nudge 10 ms', 'Nudge 1 ms', 'Nudge -1 ms')).toEqual({
      global: ['Nudge 10 ms'],
      local: [],
    })
    expect(net('Downbeat later', 'Downbeat later').global).toEqual(['Downbeat +2'])
  })

  it('drops edits that cancel out', () => {
    expect(net('×2', '×½', 'Fixed grid', 'Follow', 'Nudge 1 ms', 'Nudge -1 ms').global).toEqual([])
    expect(net(...Array<string>(4).fill('Downbeat earlier')).global).toEqual([])
  })

  it('counts different kinds separately', () => {
    const corrected = { mode: 'fixed', meter: { num: 3, den: 4 } } as const
    const edits = ['Meter 3/4', 'Fixed grid', '×2']
    expect(netFixes(edits, follow, corrected).global).toEqual(['×2', 'Meter 3/4', 'Fixed grid'])
  })

  it('a typed tempo switches to Fixed itself: one fix', () => {
    const corrected = { mode: 'fixed', meter: four } as const
    expect(netFixes(['Tempo 140'], follow, corrected).global).toEqual(['Tempo 140'])
  })

  it('range, section and single-beat edits are local', () => {
    const edits = ['×2 (0:10–0:20)', 'Section 2 ×2', 'Split at 2:19.0', 'Move beat', 'Restore 1:02']
    expect(net(...edits)).toEqual({ global: [], local: edits })
  })
})

describe('globalFixes', () => {
  const found: BeatMap = {
    version: 1,
    sourceSampleRate: 44_100,
    duration: 9,
    mode: 'follow',
    suggestedMode: 'follow',
    engine: 'beatthis-small0',
    globalBpm: 60,
    bpmCandidates: [
      { bpm: 60, score: 1 },
      { bpm: 90, score: 0.5 },
    ],
    sections: [{ start: 0, meter: four, bpm: 60, offset: 1 }],
    beats: [1, 2, 3, 4, 5, 6, 7, 8].map((t, i) => ({ t, barPos: (i % 4) + 1 })),
    offsetMs: 0,
    confidence: 1,
    meterConfidence: 1,
    phaseConfidence: 1,
  }
  const target = { map: { ...found, offsetMs: 12 }, bpm: 120.04 }
  const labels = (retrack?: () => BeatMap | null) =>
    globalFixes(found, target, retrack).map((fix) => fix.label)

  it('tries every global fix once', () => {
    expect(labels()).toEqual([
      'Fixed grid',
      '×2',
      '×½',
      'Chip 90.0',
      'Tempo 120',
      'Downbeat +1',
      'Downbeat +2',
      'Downbeat +3',
      'Downbeat -1',
      'Downbeat -2',
      'Downbeat -3',
      'Nudge 12 ms',
    ])
    expect(labels(() => found)).toContain('Hint 120')
  })

  it('applies them with the editor commands', () => {
    const fixes = new Map(globalFixes(found, target).map((fix) => [fix.label, fix.map]))
    expect(playedBeats(fixes.get('×2')!)).toHaveLength(15)
    const bars = playedBeats(fixes.get('Downbeat +2')!).map((beat) => beat.barPos)
    expect(bars).toEqual([3, 4, 1, 2, 3, 4, 1, 2])
  })
})
