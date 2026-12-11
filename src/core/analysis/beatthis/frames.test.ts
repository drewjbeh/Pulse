import { describe, expect, it } from 'vitest'
import { chunkStarts, framesToBeats, pickPeaks, predictFrames, refinePeak } from './frames'

describe('chunkStarts', () => {
  it('overlaps chunks by the border and ends the last one at the end (split_piece)', () => {
    expect(chunkStarts(1000)).toEqual([-6])
    expect(chunkStarts(1488)).toEqual([-6])
    expect(chunkStarts(3000)).toEqual([-6, 1482, 1506])
  })
})

describe('predictFrames', () => {
  it('stitches chunks back, earlier ones winning, borders dropped', async () => {
    const frames = 3000
    const spect = Float32Array.from({ length: frames * 2 }, (_, i) => Math.floor(i / 2)) // frame index
    const calls: number[] = []
    const logits = await predictFrames(spect, 2, async (chunk, length) => {
      calls.push(length)
      // Echo each frame's index (zero padding gives 0); mark the chunk by its first real frame.
      const beat = Float32Array.from({ length }, (_, i) => chunk[i * 2]!)
      return { beat, downbeat: beat }
    })
    expect(calls).toEqual([1500, 1500, 1500])
    // Every frame got its own index back: no gaps, no shifts at the seams.
    expect(Array.from(logits.beat)).toEqual(Array.from({ length: frames }, (_, i) => i))
  })

  it('handles a piece shorter than a chunk', async () => {
    const logits = await predictFrames(new Float32Array(100 * 4).fill(1), 4, async (_, length) => ({
      beat: new Float32Array(length).fill(2),
      downbeat: new Float32Array(length).fill(3),
    }))
    expect(logits.beat).toHaveLength(100)
    expect(logits.beat.every((v) => v === 2)).toBe(true)
  })
})

describe('pickPeaks', () => {
  it('keeps maxima within ±3 frames above logit 0 and merges adjacent ones (deduplicate_peaks)', () => {
    const logits = Float32Array.from([-5, 2, -1, -1, -1, -1, 1, 1, -3, -3, -3, -3, -3, 4, -2])
    expect(pickPeaks(logits)).toEqual([1, 6.5, 13])
    expect(pickPeaks(Float32Array.from([-1, -2, -1]))).toEqual([])
  })
})

describe('refinePeak and framesToBeats', () => {
  it('moves a peak to the parabola vertex, at most half a frame', () => {
    // Logits sampled from −(x − 10.3)²: the vertex is 10.3.
    const logits = Float32Array.from({ length: 20 }, (_, x) => 5 - (x - 10.3) ** 2)
    expect(refinePeak(logits, 10)).toBeCloseTo(10.3, 6)
    expect(refinePeak(logits, 6.5)).toBe(6.5)
    expect(refinePeak(Float32Array.from([1, 1, 1]), 1)).toBe(1) // flat: no vertex
  })

  it('returns refined beats in seconds and snaps downbeats to them', () => {
    const beat = Float32Array.from({ length: 200 }, (_, x) => 3 - ((x % 25) - 12.2) ** 2)
    const downbeat = Float32Array.from({ length: 200 }, (_, x) => (x === 62 ? 1 : -5))
    const { beats, downbeats } = framesToBeats({ beat, downbeat }, 50)
    expect(beats[0]).toBeCloseTo(12.2 / 50, 6)
    expect(downbeats).toEqual([beats[2]])
  })
})
