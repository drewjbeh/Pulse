import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { RubberBandInterface } from 'rubberband-wasm'
import { createMp3Encoder } from 'wasm-media-encoders'
import { beforeAll, describe, expect, it } from 'vitest'
import { readGaplessTag, webkitShiftTail } from '../audio/mp3-tag'
import { renderDrumTrack } from '../audio/synth'
import type { BeatMap } from '../beatmap/types'
import { clickEvents, type PlayedBeat } from '../click/events'
import { clickSamples } from '../click/sounds'
import { packClicks } from '../practice/clicks'
import { PracticeEngine, type EngineEvent } from '../practice/engine'
import { startPlan } from '../practice/loop'
import { Stretcher } from '../practice/stretcher'
import { CEILING, type Stereo } from './limiter'
import { encodeMp3, predictTail } from './mp3'
import {
  exportBytes,
  exportRate,
  exportSpeed,
  forRepeat,
  planExport,
  type ExportPlan,
  type PlanInput,
} from './plan'
import {
  limited,
  renderExport,
  renderMix,
  resampled,
  stretchInOne,
  type MixOptions,
} from './render'

const RATE = 44_100
const LEVELS = { downbeat: 0, beat: -4, subdivision: -10 }

let rubberband: WebAssembly.Module
beforeAll(async () => {
  const path = createRequire(import.meta.url).resolve('rubberband-wasm/dist/rubberband.wasm')
  rubberband = await WebAssembly.compile(readFileSync(path))
})
const stretcher = async (channels = 1) =>
  new Stretcher(await RubberBandInterface.initialize(rubberband), RATE, channels)

/** 120 BPM in 4/4 from `first` on. */
const beatsFrom = (first: number, count: number): PlayedBeat[] =>
  Array.from({ length: count }, (_, i) => ({ t: first + i / 2, barPos: (i % 4) + 1 }))
const map = (num: number | null = 4) =>
  ({
    offsetMs: 0,
    sections: [{ start: 0, meter: num && { num, den: 4 } }],
  }) as unknown as BeatMap

const plan = (overrides: Partial<PlanInput> & { played: PlayedBeat[] }): ExportPlan =>
  planExport({
    map: map(),
    clicks: clickEvents(overrides.played, { subdivision: 1, accentDownbeat: true }),
    accentDownbeat: true,
    rate: RATE,
    songFrames: 12 * RATE,
    loop: null,
    speed: 1,
    countInBars: 0,
    ...overrides,
  })

const options = (overrides: Partial<MixOptions> = {}): MixOptions => ({
  mode: 'mix',
  splitClickSide: 'L',
  musicGainDb: 0,
  clickGainDb: 0,
  levels: LEVELS,
  samples: clickSamples('woodblock', RATE),
  ...overrides,
})

const join = async (
  chunks: Iterable<Stereo> | AsyncIterable<Stereo>,
): Promise<[Float32Array, Float32Array]> => {
  const all: Stereo[] = []
  for await (const chunk of chunks) all.push(chunk)
  return [0, 1].map((side) => {
    const out = new Float32Array(all.reduce((sum, chunk) => sum + chunk[side]!.length, 0))
    let at = 0
    for (const chunk of all) {
      out.set(chunk[side]!, at)
      at += chunk[side]!.length
    }
    return out
  }) as [Float32Array, Float32Array]
}
async function* stream(chunks: Stereo[]): AsyncGenerator<Stereo> {
  yield* chunks
}
const peak = (samples: Float32Array) => samples.reduce((max, v) => Math.max(max, Math.abs(v)), 0)
const largestDifference = (a: Float32Array, b: Float32Array) =>
  a.reduce((max, v, i) => Math.max(max, Math.abs(v - b[i]!)), 0)

function groove() {
  const { samples, beats } = renderDrumTrack({ bpm: 120, durationSec: 12, sampleRate: RATE })
  const song = Int16Array.from(samples, (v) => Math.round(Math.max(-1, Math.min(1, v)) * 32767))
  return { song, played: beats.map((t, i) => ({ t, barPos: (i % 4) + 1 })) }
}

describe('planExport', () => {
  const played = beatsFrom(0.5, 20)

  it('is the whole song by default, clicks and beats at their times', () => {
    const whole = plan({ played })
    expect(whole.frames).toBe(12 * RATE)
    expect(whole.beats.map(({ t, bar, barPos }) => [t, bar, barPos]).slice(0, 5)).toEqual([
      [0.5, 1, 1],
      [1, 1, 2],
      [1.5, 1, 3],
      [2, 1, 4],
      [2.5, 2, 1],
    ])
    expect(whole.clicks.map((click) => click.t)).toEqual(whole.beats.map((beat) => beat.t))
  })

  it('scales times with the speed', () => {
    const slow = plan({ played, speed: 0.5 })
    expect(slow.frames).toBe(24 * RATE)
    expect(slow.beats.slice(0, 3).map((beat) => beat.t)).toEqual([1, 2, 3])
    expect(slow.clicks[2]!.t).toBeCloseTo(3, 4)
  })

  it('exports the loop alone, with the bar numbers of the song', () => {
    const loop = plan({ played, loop: { start: 2.5, end: 6.5 }, speed: 0.8 })
    expect(loop.frames).toBe(5 * RATE)
    expect(loop.beats.length).toBe(8)
    expect(loop.clicks.length).toBe(8) // not the first of the next pass
    expect(loop.beats[0]).toMatchObject({ t: 0, bar: 2, barPos: 1 })
    expect(loop.beats[5]!.t).toBeCloseTo(3.125, 6)
  })

  it('holds one pass of a loop at any tempo and speed', () => {
    for (const bpm of [60, 81, 97, 133.3, 174])
      for (let steps = 10; steps <= 25; steps++) {
        const beats = Array.from({ length: 24 }, (_, i) => ({
          t: 0.37 + (i * 60) / bpm,
          barPos: (i % 4) + 1,
        }))
        const loop = { start: beats[4]!.t, end: beats[20]!.t }
        const looped = plan({ played: beats, loop, speed: steps / 20, songFrames: 30 * RATE })
        expect(looped.beats.length).toBe(16)
        expect(looped.clicks.length).toBe(16)
        expect(looped.closing).toMatchObject({ t: looped.frames / RATE, barPos: 1 })
      }
    expect(plan({ played }).closing).toBeNull()
    // The song's last bar: no beat follows, but the grid still ends on a bar line.
    const last = plan({ played, loop: { start: 8.5, end: 10.5 } })
    expect(last.closing).toMatchObject({ t: 2, barPos: 1, meter: { num: 4, den: 4 } })
  })

  it('puts the count-in first and moves everything after it', () => {
    const counted = plan({ played, loop: { start: 2.5, end: 4.5 }, countInBars: 1, speed: 0.5 })
    expect(counted.frames).toBe((4 + 4) * RATE)
    expect(counted.countIn.map(({ t, barPos }) => [t, barPos])).toEqual([
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
    ])
    expect(counted.beats[0]!.t).toBe(4)
    expect(counted.clicks.map((click) => click.kind)).toEqual(
      Array.from({ length: 8 }, (_, i) => (i % 4 ? 'beat' : 'downbeat')),
    )
  })

  it('counts into the whole song from before it, or over a long intro', () => {
    // The first beat is at 0.5 s: two of four counts fall before the song (at −1.5 and −1 s, …).
    const short = plan({ played, countInBars: 1 })
    expect(short.timeline).toMatchObject({ start: 1.5 * RATE, from: 0 })
    expect(short.beats[0]!.t).toBe(2)
    const long = plan({ played: beatsFrom(5, 10), countInBars: 1 })
    expect(long.timeline.start).toBe(0)
    expect(long.countIn[0]!.t).toBe(3)
    expect(long.frames).toBe(12 * RATE)
    // A first bar right after the start doesn't cut the song's first moments off.
    expect(plan({ played: beatsFrom(0.05, 20), countInBars: 1 }).timeline.from).toBe(0)
  })

  it('keeps a downbeat that was nudged to before the song in a loop or a count-in', () => {
    const nudged = beatsFrom(-0.01, 20)
    const loop = plan({ played: nudged, loop: { start: -0.01, end: 1.99 } })
    expect(loop.beats.length).toBe(4)
    expect(loop.clicks[0]).toEqual({ t: 0, kind: 'downbeat' })
    const counted = plan({ played: nudged, countInBars: 1 })
    expect(counted.beats[0]!.t).toBeCloseTo(2, 4)
    const whole = plan({ played: nudged })
    expect(whole.beats[0]!.barPos).toBe(2)
    expect(whole.clicks[0]!.kind).toBe('beat')
  })
})

describe('settings', () => {
  it('knows the size of a file before it is made', () => {
    expect(exportBytes({ format: 'wav16', mp3Kbps: 320 }, 10, 44_100)).toBe(44 + 441_000 * 4)
    expect(exportBytes({ format: 'wav24', mp3Kbps: 320 }, 10, 48_000)).toBe(44 + 480_000 * 6)
    expect(exportBytes({ format: 'mp3', mp3Kbps: 192 }, 10, 44_100)).toBe(240_000)
    expect(exportBytes({ format: 'csv', mp3Kbps: 192 }, 10, 44_100)).toBeNull()
  })

  it('picks a rate that MP3 has', () => {
    const rate = (format: 'mp3' | 'wav16', song: number, sampleRate: 'source' | 48000 = 'source') =>
      exportRate({ format, sampleRate }, song)
    expect(rate('wav16', 96_000)).toBe(96_000)
    expect([44_100, 48_000, 88_200, 96_000, 22_050, 8_000].map((r) => rate('mp3', r))).toEqual([
      44_100, 48_000, 44_100, 48_000, 44_100, 48_000,
    ])
    expect(rate('wav16', 44_100, 48_000)).toBe(48_000)
  })

  it('slows the export down by itself only below 100%', () => {
    expect([0.75, 1, 1.1].map((speed) => exportSpeed(null, speed))).toEqual([0.75, 1, 1])
    expect(exportSpeed(true, 1.1)).toBe(1.1)
    expect(exportSpeed(false, 0.75)).toBe(1)
  })
})

describe('renderMix', () => {
  const played = [{ t: 1 / RATE, barPos: null }]
  const song = [Int16Array.from([16384, 16384, 0]), Int16Array.from([-16384, 0, 0])]
  const samples = { accent: Float32Array.of(0.5), normal: Float32Array.of(0.5) }
  const render = async (
    music: Int16Array[],
    overrides: Partial<MixOptions> = {},
    clicks = played,
  ) => {
    // Padded, so that the fade at the end is out of the way.
    const padded = music.map((channel) =>
      Int16Array.from({ length: 2000 }, (_, i) => channel[i] ?? 0),
    )
    const small = plan({ played: clicks, map: map(null), songFrames: 2000 })
    const out = await join(
      renderMix(small, padded, options({ samples, levels: { ...LEVELS, beat: 0 }, ...overrides })),
    )
    return out.map((side) =>
      Array.from(side.subarray(0, 3), (v) => Math.round(v * 1000) / 1000 + 0),
    )
  }

  it('mixes, plays the click alone, or splits it to one side', async () => {
    expect(await render(song)).toEqual([
      [0.5, 1, 0],
      [-0.5, 0.5, 0],
    ])
    expect(await render(song, { mode: 'click' })).toEqual([
      [0, 0.5, 0],
      [0, 0.5, 0],
    ])
    expect(await render(song, { mode: 'split', splitClickSide: 'R' })).toEqual([
      [0, 0.25, 0],
      [0, 0.5, 0],
    ])
  })

  it('plays mono music on both sides, once', async () => {
    expect(await render([song[0]!], { clickGainDb: -6.0206 })).toEqual([
      [0.5, 0.75, 0],
      [0.5, 0.75, 0],
    ])
  })
})

describe('the export', () => {
  /** What practice playback plays for the same settings, from the export's first frame on. */
  async function playback(input: PlanInput, song: Int16Array, exported: ExportPlan) {
    const rb = await RubberBandInterface.initialize(rubberband)
    const reports: EngineEvent[] = []
    const engine = new PracticeEngine(
      RATE,
      1,
      [new Stretcher(rb, RATE, 1), new Stretcher(rb, RATE, 1)],
      (event) => reports.push(event),
    )
    engine.setSong([song])
    engine.setClicks(packClicks(input.clicks, RATE))
    engine.setSound(clickSamples('woodblock', RATE), LEVELS)
    const start = startPlan(
      input.loop?.start ?? 0,
      input,
      input.loop,
      input.map,
      input.played,
      input.accentDownbeat,
    )
    const loop = exported.timeline.loop
    engine.play({
      id: 1,
      from: Math.round(start.from * RATE),
      speed: input.speed,
      loop,
      countIn: packClicks(start.countIn, RATE),
    })
    const length = exported.frames + 6 * RATE
    const music = new Float32Array(length)
    const click = new Float32Array(length)
    for (let at = 0; at + 128 <= length; at += 128)
      engine.render([music.subarray(at, at + 128)], click.subarray(at, at + 128), at)
    const run = reports.find((event) => event.type === 'run')!
    const first = run.timeline.start - exported.timeline.start
    return [music, click].map((bus) => bus.subarray(first, first + exported.frames))
  }

  it.each([
    { name: 'at 100%, whole', speed: 1, loop: null, countInBars: 0 as const },
    { name: 'at 75%, whole, counted in', speed: 0.75, loop: null, countInBars: 1 as const },
    { name: 'at 50%, looped', speed: 0.5, loop: { start: 2, end: 6 }, countInBars: 0 as const },
    { name: 'at 125%, looped', speed: 1.25, loop: { start: 2, end: 4 }, countInBars: 2 as const },
  ])('is what playback plays: $name', async ({ speed, loop, countInBars }) => {
    const { song, played } = groove()
    const input: PlanInput = {
      map: map(),
      played,
      clicks: clickEvents(played, { subdivision: 2, accentDownbeat: true }),
      accentDownbeat: true,
      rate: RATE,
      songFrames: song.length,
      loop,
      speed,
      countInBars,
    }
    const exported = planExport(input)
    const [music, click] = await playback(input, song, exported)
    const [clickSide, musicSide] = await join(
      renderMix(
        exported,
        [song],
        options({ mode: 'split' }),
        stretchInOne(exported, [song], await stretcher()),
      ),
    )
    // Playback fades a start in over 4 ms, the export its last clicks out.
    const fade = Math.round(0.004 * RATE)
    const from = exported.timeline.start + fade
    expect(peak(musicSide)).toBeGreaterThan(0.3)
    expect(largestDifference(musicSide.subarray(from), music!.subarray(from))).toBeLessThan(1e-6)
    const end = exported.frames - fade
    expect(peak(clickSide)).toBeGreaterThan(0.7)
    expect(largestDifference(clickSide.subarray(0, end), click!.subarray(0, end))).toBeLessThan(
      1e-6,
    )
  })

  it('never clips, keeps quiet parts at their level and the length exact at another rate', async () => {
    const { song, played } = groove()
    const loud = song.map((v) => Math.max(-32767, Math.min(32767, v * 4)))
    const input = plan({ played })
    const [left] = await join(renderExport(input, [loud], options(), 48_000))
    expect(left.length).toBe(12 * 48_000)
    expect(peak(left)).toBeLessThanOrEqual(CEILING + 1e-6)
    expect(peak(left)).toBeGreaterThan(CEILING - 0.01)
    const quiet = song.map((v) => v / 4)
    const [same] = await join(renderExport(input, [quiet], options({ clickGainDb: -20 }), RATE))
    const [plain] = await join(renderMix(input, [quiet], options({ clickGainDb: -20 })))
    expect(same).toEqual(plain)
  })

  it.each([
    { speed: 1, rate: RATE },
    { speed: 1, rate: 48_000 },
    { speed: 0.5, rate: RATE },
    { speed: 0.75, rate: 48_000 },
    { speed: 0.95, rate: RATE },
    { speed: 1.2, rate: RATE },
  ])('repeats a loop without a seam at $speed and $rate Hz', async ({ speed, rate }) => {
    // Sustained tones and a ringing click: the steps between samples show any jump.
    const chord = Int16Array.from({ length: 12 * RATE }, (_, i) =>
      Math.round(
        3500 * [110, 165, 220].reduce((v, hz) => v + Math.sin((6.2832 * hz * i) / RATE), 0),
      ),
    )
    for (const loop of [
      { start: 2, end: 10.17 },
      { start: 3.5012, end: 9.5 },
    ]) {
      const played = [{ t: loop.end - 0.1, barPos: null }]
      const once = plan({ played, map: map(null), loop, speed })
      const repeated = forRepeat(once, rate)
      const samples = {
        accent: new Float32Array(1),
        normal: Float32Array.from({ length: 9000 }, (_, i) => 0.2 * (1 - i / 9000)),
      }
      const [left] = await join(
        renderExport(
          repeated,
          [chord],
          options({ samples }),
          rate,
          speed === 1 ? null : stretchInOne(repeated, [chord], await stretcher()),
        ),
      )
      expect(left.length).toBe(Math.round((once.frames * rate) / RATE))
      const bend = (i: number) => {
        const at = (k: number) => left[(k + left.length) % left.length]!
        return Math.abs(at(i + 1) - 2 * at(i) + at(i - 1))
      }
      let inside = 0
      // Away from the click, whose own edges are steps.
      for (let i = RATE; i < 3 * RATE; i++) inside = Math.max(inside, bend(i))
      for (let i = -600; i < 600; i++) expect(bend(i)).toBeLessThan(Math.max(0.004, 4 * inside))
    }
  })

  it('leaves a loop with a count-in, and a whole song, as they are', () => {
    const played = beatsFrom(0.5, 20)
    const whole = plan({ played })
    expect(forRepeat(whole, RATE)).toBe(whole)
    const counted = plan({ played, loop: { start: 2.5, end: 4.5 }, countInBars: 1 })
    expect(forRepeat(counted, RATE)).toBe(counted)
  })

  it('does not duck the music for the click in a split export', async () => {
    const music = new Float32Array(RATE).fill(0.4)
    const click = new Float32Array(RATE)
    click[RATE / 2] = 3
    const [left, right] = await join(limited(stream([[click, music]]), RATE, 'split'))
    expect(right).toEqual(music)
    expect(peak(left)).toBeCloseTo(CEILING, 5)
  })

  it('converts the rate without moving anything', async () => {
    const at = 20_000
    const impulse = new Float32Array(48_000)
    impulse[at] = 1
    const [out] = await join(
      resampled(
        stream([
          [impulse.subarray(0, 30_001), impulse.subarray(0, 30_001)],
          [impulse.subarray(30_001), impulse.subarray(30_001)],
        ]),
        48_000,
        96_000,
      ),
    )
    expect(out.length).toBe(96_000)
    expect(out.indexOf(Math.max(...out))).toBe(2 * at)
  })
})

describe('encodeMp3', () => {
  const sound = (samples: number) => {
    const wave = Float32Array.from({ length: samples }, (_, i) => 0.3 * Math.sin(i / 9))
    return async function* (): AsyncGenerator<Stereo> {
      for (let at = 0; at < samples; at += 50_000)
        yield [wave.subarray(at, at + 50_000), wave.subarray(at, at + 50_000)]
    }
  }

  it('tags the file with its exact length', async () => {
    const samples = 100_000
    const mp3 = await encodeMp3(sound(samples), RATE, 192, samples, await createMp3Encoder())
    const tag = readGaplessTag(mp3)!
    expect(tag.crcValid).toBe(true)
    expect(tag.frames * 1152 - tag.delay - tag.padding).toBe(samples)
  })

  it('appends silence where WebKit would play the file a frame early', async () => {
    // 78 frames (one more than its 2 s block) with more than a frame of padding.
    const samples = 78 * 1152 - 576 - 1500
    expect(predictTail(samples, RATE)).toBe(1500 - 1152)
    const tag = readGaplessTag(
      await encodeMp3(sound(samples), RATE, 128, samples, await createMp3Encoder()),
    )!
    expect(tag.frames).toBe(78)
    expect(tag.padding).toBe(1152)
    expect(webkitShiftTail(tag, RATE)).toBe(0)
  })
})
