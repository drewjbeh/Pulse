import { describe, expect, it } from 'vitest'
import { findLag } from '../audio/correlate'
import { markerChirp } from '../audio/marker'
import { resampledLength } from '../audio/resample'
import { DecodeSink } from './sink'

/** A deterministic source: channel c, frame i. */
const value = (c: number, i: number) => Math.sin(i * 0.01 * (c + 1)) * 0.5

/** Feeds frames [first, first + total) of the source in chunks of `size`, as a decoder would. */
function feed(sink: DecodeSink, channels: number, first: number, total: number, size = 1152) {
  for (let at = first; at < first + total; at += size) {
    const length = Math.min(size, first + total - at)
    const planes = Array.from({ length: channels }, (_, c) =>
      Float32Array.from({ length }, (_, i) => value(c, at + i)),
    )
    sink.write(at, planes)
  }
}

describe('DecodeSink', () => {
  it('analysisOnly builds the same analysis copy and no playback copy', () => {
    const options = { sourceRate: 48_000, channels: 2, expectedFrames: 96_000, endFrame: 96_000 }
    const full = new DecodeSink(options)
    const only = new DecodeSink({ ...options, analysisOnly: true })
    feed(full, 2, 0, 96_000)
    feed(only, 2, 0, 96_000)
    const a = full.finish()
    const b = only.finish()
    expect(b.playback).toEqual([])
    expect(b.frames).toBe(a.frames)
    expect(Array.from(b.analysis)).toEqual(Array.from(a.analysis))
  })

  it('drops priming and padding and keeps frames 0 to end exactly', () => {
    const end = 44_100 * 2 + 17
    const sink = new DecodeSink({
      sourceRate: 44_100,
      channels: 2,
      expectedFrames: end,
      endFrame: end,
    })
    feed(sink, 2, -1105, end + 1105 + 1500) // priming before, padding after
    const song = sink.finish()
    expect(song.frames).toBe(end)
    expect(song.playback).toHaveLength(2)
    expect(song.analysis.length).toBe(end)
    for (const i of [0, 1, 1151, 50_000, end - 1]) {
      expect(song.playback[0]![i]).toBe(Math.round(value(0, i) * 32767))
      expect(song.playback[1]![i]).toBe(Math.round(value(1, i) * 32767))
      expect(song.analysis[i]).toBeCloseTo((value(0, i) + value(1, i)) / 2, 6)
    }
    expect(song.gapFrames).toBe(0)
    expect(song.overlapFrames).toBe(0)
  })

  it('resamples the analysis copy without moving anything', () => {
    const rate = 48_000
    const end = rate * 3
    const chirp = markerChirp(rate)
    const sink = new DecodeSink({
      sourceRate: rate,
      channels: 1,
      expectedFrames: end,
      endFrame: end,
    })
    for (let at = -1105; at < end + 500; at += 1152) {
      const plane = new Float32Array(1152)
      for (let i = 0; i < 1152; i++) {
        const k = at + i - rate // the chirp starts at 1.0 s
        plane[i] = k >= 0 && k < chirp.length ? chirp[k]! : 0
      }
      sink.write(at, [plane])
    }
    const song = sink.finish()
    expect(song.analysis.length).toBe(resampledLength(end, rate, 44_100))
    expect(song.playback).toHaveLength(1)
    const found = findLag(song.analysis, markerChirp(44_100), 44_100, 100)!
    expect(Math.abs(found.lag)).toBeLessThan(0.02)
  })

  it('fills a jump in the timestamps with silence and drops repeated frames', () => {
    const sink = new DecodeSink({ sourceRate: 44_100, channels: 1 })
    feed(sink, 1, 0, 1000, 500)
    feed(sink, 1, 1300, 200) // 300 frames missing
    feed(sink, 1, 1400, 300) // 100 frames repeated
    const song = sink.finish()
    expect(song.frames).toBe(1700)
    expect(song.gapFrames).toBe(300)
    expect(song.overlapFrames).toBe(100)
    expect(Array.from(song.playback[0]!.subarray(1000, 1300)).every((s) => s === 0)).toBe(true)
    expect(song.playback[0]![1500]).toBe(Math.round(value(0, 1500) * 32767))
  })

  it('treats a one-frame timestamp wobble as contiguous', () => {
    const sink = new DecodeSink({ sourceRate: 44_100, channels: 1 })
    sink.write(0, [new Float32Array(100).fill(0.5)])
    sink.write(101, [new Float32Array(100).fill(0.25)]) // rounding put it one late
    sink.write(199, [new Float32Array(100).fill(0.125)]) // and one early
    const song = sink.finish()
    expect(song.frames).toBe(300)
    expect(song.gapFrames + song.overlapFrames).toBe(0)
    expect(song.playback[0]![100]).toBe(Math.round(0.25 * 32767))
  })

  it('grows past a wrong length estimate, mixes every channel and plays the first two', () => {
    const sink = new DecodeSink({ sourceRate: 44_100, channels: 6, expectedFrames: 1000 })
    feed(sink, 6, 0, 5000)
    const song = sink.finish()
    expect(song.frames).toBe(5000)
    expect(song.playback).toHaveLength(2)
    const mix = [0, 1, 2, 3, 4, 5].reduce((sum, c) => sum + value(c, 4321), 0) / 6
    expect(song.analysis[4321]).toBeCloseTo(mix, 6)
    expect(song.playback[1]![4999]).toBe(Math.round(value(1, 4999) * 32767))
  })

  it('clips to 16-bit full scale and rejects a wrong channel count', () => {
    const sink = new DecodeSink({ sourceRate: 44_100, channels: 1 })
    sink.write(0, [Float32Array.of(1.5, -1.5, 1, -1)])
    expect(Array.from(sink.finish().playback[0]!)).toEqual([32767, -32767, 32767, -32767])
    expect(() =>
      new DecodeSink({ sourceRate: 44_100, channels: 2 }).write(0, [new Float32Array(4)]),
    ).toThrow(/expected 2 channels/)
  })
})
