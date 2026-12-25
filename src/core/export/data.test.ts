import { parseMidi, type MidiEvent } from 'midi-file'
import { describe, expect, it } from 'vitest'
import type { Meter } from '../beatmap/types'
import type { ClickEvent } from '../click/events'
import { exportName, fileName, safeFileName } from './file-name'
import { audacityLabels, beatsCsv } from './markers'
import { encodeMidi, PPQ } from './midi'
import type { ExportBeat } from './plan'

const FOUR: Meter = { num: 4, den: 4 }
const LEVELS = { downbeat: 0, beat: -4, subdivision: -10 }

/** Beats at these times, counting on from `barPos`. */
const beats = (times: readonly number[], meter: Meter | null = FOUR, barPos = 1): ExportBeat[] => {
  let bar = 0
  return times.map((t, i) => {
    const position = meter && ((barPos - 1 + i) % meter.num) + 1
    if (position === 1) bar++
    return { t, meter, barPos: position, bar: meter && bar }
  })
}
const even = (from: number, count: number, period = 0.5) =>
  Array.from({ length: count }, (_, i) => from + i * period)
const clicksOf = (on: readonly ExportBeat[]): ClickEvent[] =>
  on.map(({ t, barPos }) => ({ t, kind: barPos === 1 ? 'downbeat' : 'beat' }))

type Timed = MidiEvent & { tick: number; t: number }

/** Reads the file back with a reference parser, and times its events as a DAW would. */
function read(
  on: readonly ExportBeat[],
  { clicks = clicksOf(on), durationSec = 60, closing = null as ExportBeat | null } = {},
) {
  const bytes = encodeMidi({
    title: 'Söng',
    beats: on,
    closing,
    clicks,
    durationSec,
    sound: 'woodblock',
    levels: LEVELS,
  })
  const { header, tracks } = parseMidi(bytes)
  expect(header).toMatchObject({ format: 1, numTracks: 2, ticksPerBeat: PPQ })
  const absolute = tracks.map((track) => {
    let tick = 0
    return track.map((event) => ({ ...event, tick: (tick += event.deltaTime) }))
  })
  const tempi = absolute[0]!.filter((event) => event.type === 'setTempo')
  const time = (tick: number) => {
    let t = 0
    tempi.forEach((event, i) => {
      const end = Math.min(tick, tempi[i + 1]?.tick ?? Infinity)
      if (end > event.tick) t += ((end - event.tick) / PPQ) * (event.microsecondsPerBeat / 1e6)
    })
    return t
  }
  const timed = absolute.map((track) =>
    track.map((event) => ({ ...event, t: time(event.tick) }) as Timed),
  )
  return {
    tempi,
    notes: timed[1]!.filter((event) => event.type === 'noteOn'),
    end: timed[0]!.at(-1)!,
    signatures: timed[0]!.flatMap((event) =>
      event.type === 'timeSignature'
        ? [[event.tick / PPQ, event.numerator, event.denominator]]
        : [],
    ),
  }
}
/** The largest distance between the notes and the clicks they stand for. */
const error = (notes: readonly Timed[], clicks: readonly { t: number }[]) => {
  expect(notes.length).toBe(clicks.length)
  return Math.max(...notes.map((note, i) => Math.abs(note.t - clicks[i]!.t)))
}

/** Counting bars by the time signatures from 0 on, every change and every downbeat starts one. */
function expectOnBarLines(
  on: readonly ExportBeat[],
  notes: readonly Timed[],
  signatures: readonly number[][],
) {
  expect(signatures[0]![0]).toBe(0)
  const starts = new Set<number>()
  signatures.forEach(([at, num, den], i) => {
    const until = signatures[i + 1]?.[0] ?? 2000
    const length = (num! * 4) / den!
    if (signatures[i + 1]) expect((until - at!) % length).toBe(0)
    for (let bar = at!; bar < until; bar += length) starts.add(bar)
  })
  on.forEach((beat, i) => {
    // The first one may sound a moment after the grid starts.
    if (beat.barPos === 1 && notes[i]!.tick >= 30) expect(starts).toContain(notes[i]!.tick / PPQ)
  })
}

describe('encodeMidi', () => {
  it('writes a steady song at one tempo, from bar 1', () => {
    const on = beats(even(0, 400, 0.4687))
    const { tempi, notes, signatures, end } = read(on, { durationSec: 200 })
    expect(tempi.length).toBe(1)
    expect(signatures).toEqual([[0, 4, 4]])
    expect(notes.map((note) => note.tick / PPQ)).toEqual(on.map((_, i) => i))
    expect(error(notes, on)).toBeLessThan(0.0005)
    expect(end.t).toBeCloseTo(200, 2)
  })

  it('follows a tempo that drifts, with subdivisions between the beats', () => {
    const times = [0]
    for (let i = 0; i < 300; i++) times.push(times[i]! + 0.5 + 0.05 * Math.sin(i / 11))
    const on = beats(times)
    const clicks = clicksOf(on).flatMap((click, i): ClickEvent[] => {
      const next = times[i + 1]
      return next === undefined
        ? [click]
        : [click, { t: (click.t + next) / 2, kind: 'subdivision' }]
    })
    const { notes } = read(on, { clicks, durationSec: 160 })
    expect(error(notes, clicks)).toBeLessThan(0.0006)
    expect(notes.every((note, i) => note.tick === (i * PPQ) / 2)).toBe(true)
  })

  it('plays accents higher and louder, on the drum channel', () => {
    const { notes } = read(beats(even(0, 5)))
    expect(
      notes.map((note) => note.type === 'noteOn' && [note.channel, note.noteNumber, note.velocity]),
    ).toEqual([
      [9, 76, 127],
      [9, 77, 101],
      [9, 77, 101],
      [9, 77, 101],
      [9, 76, 127],
    ])
  })

  it.each([
    { first: 4.1, barPos: 1, bars: 'two bars' },
    { first: 0.03, barPos: 1, bars: 'a moment' },
    { first: 0.27, barPos: 4, bars: 'half a beat before a pickup' },
    { first: 1.02, barPos: 3, bars: 'part of a bar' },
    { first: 1.02, barPos: 1, bars: 'two beats' },
    { first: 0.6, barPos: 1, bars: 'a beat' },
  ])('starts a bar with the first downbeat, $bars into the song', ({ first, barPos }) => {
    const on = beats(even(first, 40), FOUR, barPos)
    const { notes, signatures } = read(on)
    expect(error(notes, on)).toBeLessThan(0.0005)
    expectOnBarLines(on, notes, signatures)
  })

  it('writes eighth-note beats in 6/8, and other meters as they come', () => {
    const six = read(beats(even(0, 13, 0.25), { num: 6, den: 8 }))
    expect(six.signatures).toEqual([[0, 6, 8]])
    expect(six.notes[6]!.tick).toBe(3 * PPQ)

    const mixed = [
      ...beats(even(0, 8)),
      ...beats(even(4, 6), { num: 3, den: 4 }),
      ...beats(even(7, 5)),
    ]
    expect(read(mixed).signatures).toEqual([
      [0, 4, 4],
      [8, 3, 4],
      [14, 4, 4],
    ])
  })

  it('writes a short bar where one is cut short', () => {
    const on = [...beats(even(0, 6)), ...beats(even(3, 5))]
    expect(read(on).signatures).toEqual([
      [0, 4, 4],
      [4, 2, 4],
      [6, 4, 4],
    ])
  })

  it('counts on through a break without beats', () => {
    // 8.1 beats of silence after beat 4: the next downbeat is 9 beats on.
    const on = [...beats(even(0, 4)), ...beats(even(6.05, 8))]
    const { notes, signatures } = read(on)
    expect(notes[4]!.tick / PPQ).toBe(12)
    expect(signatures).toEqual([[0, 4, 4]])
    expect(error(notes, on)).toBeLessThan(0.0005)
  })

  it('keeps a steady song at one tempo', () => {
    for (let bpm = 60; bpm < 200; bpm += 0.73) {
      const on = beats(even(0.2, Math.floor((15 * 60 * bpm) / 60), 60 / bpm))
      const { tempi, notes } = read(on, { durationSec: 900 })
      const values = tempi.slice(1).map((event) => 6e7 / event.microsecondsPerBeat)
      // The last few beats may make up a quarter of a millisecond: 0.02 BPM.
      expect(Math.max(...values) - Math.min(...values)).toBeLessThan(0.05)
      expect(tempi.length).toBeLessThan(8)
      expect(error(notes, on)).toBeLessThan(0.0008) // half a tick, and the tolerance
    }
  })

  it('stays near the song’s tempo however soon the first beat comes', () => {
    for (let ms = 0; ms <= 400; ms += 3) {
      const on = beats(even(ms / 1000, 12))
      const { tempi, notes, signatures } = read(on)
      for (const event of tempi) expect(6e7 / event.microsecondsPerBeat).toBeLessThan(250)
      expect(error(notes, on)).toBeLessThan(0.0008)
      expectOnBarLines(on, notes, signatures)
    }
  })

  it('ends a loop once where the next section’s first beat almost doubles the last one', () => {
    // The first section's grid runs 15 ms early into a loop that ends on the next section's bar.
    for (const barPos of [1, 3]) {
      const on = beats(even(0, 17, 0.499))
      const closing = { t: 8, barPos, meter: FOUR, bar: null }
      const { end, notes, tempi, signatures } = read(on, { closing, durationSec: 8 })
      expect(end.tick).toBe(16 * PPQ)
      expect(end.t).toBeCloseTo(8, 3)
      expect(notes.length).toBe(17)
      for (const event of tempi) expect(6e7 / event.microsecondsPerBeat).toBeLessThan(125)
      if (barPos === 1) expect(signatures).toEqual([[0, 4, 4]])
    }
  })

  it('ends a loop on the bar line where it starts over', () => {
    // The last beat comes late, the loop ends on time.
    const on = beats([0, 0.51, 0.99, 1.5, 2, 2.5, 3.01, 3.53])
    const closing = { t: 4.02, barPos: 1, meter: FOUR, bar: null }
    const { end, notes, signatures } = read(on, { closing, durationSec: 4.02 })
    expect(end.tick).toBe(8 * PPQ)
    expect(end.t).toBeCloseTo(4.02, 3)
    expect(notes.length).toBe(8)
    expect(signatures).toEqual([[0, 4, 4]])
  })

  it('fills up a bar that another beat length cuts short', () => {
    const six = { num: 6, den: 8 }
    // 4/4 up to beat 3 of a bar, half a beat, then 6/8.
    const on = [...beats(even(0, 7)), ...beats(even(3.25, 12, 0.25), six)]
    on[7] = { ...on[7]!, t: 3.25 }
    const { notes, signatures } = read(on)
    expect(signatures).toEqual([
      [0, 4, 4],
      [4, 3, 4],
      [7, 6, 8],
    ])
    expectOnBarLines(on, notes, signatures)
    // Eighths first, then quarters: 3.5 quarters before the downbeat.
    const mixed = [
      ...beats([0, 0.25], six, 6).slice(0, 1),
      ...beats(even(0.25, 3), FOUR, 2),
      ...beats(even(1.75, 8)),
    ]
    const opened = read(mixed)
    expect(opened.signatures).toEqual([
      [0, 7, 8],
      [3.5, 4, 4],
    ])
    expectOnBarLines(mixed, opened.notes, opened.signatures)
  })

  it('writes a longer bar that is counted through as one bar', () => {
    const three = { num: 3, den: 4 }
    const longer = beats(even(3, 8)).map((beat) => ({ ...beat, meter: three }))
    const on = [...beats(even(0, 6), three), ...longer, ...beats(even(7, 7), three)]
    expect(read(on).signatures).toEqual([
      [0, 3, 4],
      [6, 4, 4],
      [14, 3, 4],
    ])
  })

  it('has no time signature without bars', () => {
    const on = beats(even(0.8, 10), null)
    const { notes, signatures } = read(on)
    expect(signatures).toEqual([])
    expect(error(notes, on)).toBeLessThan(0.0005)
  })

  it('copes with doubled beats, one beat and none', () => {
    const doubled = [...beats(even(0, 4)), ...beats(even(1.51, 4))]
    const { tempi, notes } = read(doubled)
    expect(error(notes, doubled)).toBeLessThan(0.002)
    for (const event of tempi) expect(event.microsecondsPerBeat).toBeGreaterThan(200_000)
    expect(read(beats([1])).notes[0]!.t).toBeCloseTo(1, 3)
    expect(read([]).notes).toEqual([])
  })
})

describe('beatsCsv and audacityLabels', () => {
  const on = beats(even(0.25, 6), FOUR, 4)

  it('number bars as the ruler does', () => {
    expect(beatsCsv(on)).toBe(
      'time,bar,beat\n0.2500,0,4\n0.7500,1,1\n1.2500,1,2\n1.7500,1,3\n2.2500,1,4\n2.7500,2,1\n',
    )
    expect(audacityLabels(on.slice(0, 3))).toBe(
      '0.250000\t0.250000\t0.4\n0.750000\t0.750000\t1\n1.250000\t1.250000\t1.2\n',
    )
  })

  it('leave the bar out without bars', () => {
    const loose = beats([1, 2], null)
    expect(beatsCsv(loose)).toBe('time,bar,beat\n1.0000,,1\n2.0000,,2\n')
    expect(audacityLabels(loose)).toBe('1.000000\t1.000000\t1\n2.000000\t2.000000\t2\n')
  })
})

describe('file names', () => {
  it('keep a title readable and out of other folders', () => {
    expect(safeFileName('AC/DC – Thunderstruck? – beats.json')).toBe(
      'AC_DC – Thunderstruck_ – beats.json',
    )
    expect(safeFileName('Déjà vu (320 kbps) [live].wav')).toBe('Déjà vu (320 kbps) [live].wav')
  })

  it('fit a file system’s 255 bytes', () => {
    const name = fileName('長'.repeat(90), ' – click mix.wav')
    expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(255)
    expect(name).toMatch(/^長{70,} – click mix\.wav$/)
    expect(fileName('A/B', '.mid')).toBe('A_B.mid')
  })

  it('say what is in the file', () => {
    const name = (
      format: 'mp3' | 'wav24' | 'midi' | 'csv' | 'audacity',
      mode: 'mix' | 'split' = 'mix',
      extent = { loop: false, speed: 1 },
    ) => exportName('Song', { format, mode, splitClickSide: 'R' }, extent)
    expect(name('mp3', 'mix', { loop: false, speed: 0.75 })).toBe('Song – click mix – 75%.mp3')
    expect(name('wav24', 'split')).toBe('Song – click R split.wav')
    expect(name('midi', 'mix', { loop: true, speed: 1 })).toBe('Song – click – loop.mid')
    expect(name('csv')).toBe('Song – beats.csv')
    expect(name('audacity')).toBe('Song – labels.txt')
  })
})
