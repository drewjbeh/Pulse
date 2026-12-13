import type { Activation } from '../engine'

/**
 * Bars from a beat model's downbeat activation (Beat This!), read at the tracked beats: the
 * Viterbi path over (meter, position in the bar). The model's own downbeat peaks come and go
 * (on *Nomad*, bars of 1, 2, 3 and 4 beats in turn), and starting a bar at each of them made
 * the accent jump around. Here a bar runs its course unless the evidence for another downbeat
 * outweighs the cost of breaking it: a stray peak is ignored, a real change of meter (prog) is
 * followed after a bar or two.
 *
 * Meters 3 and 4 are compared, and bars of two beats read as 4/4 (FR-A3), as before. Odd meters
 * are left to the user: offered 5 and 7, the tracker read 10 GTZAN 4/4 songs as 7.
 */

/**
 * Meters considered, and the log cost per bar of each: 3 costs a little, so a 4/4 song whose
 * downbeat activation is noisy doesn't slip into 3 (GTZAN: 4/4 read as 3 on 17 tracks, not 27).
 */
const METERS: readonly { beats: number; cost: number }[] = [
  { beats: 3, cost: 0.5 },
  { beats: 4, cost: 0 },
]
/** Log cost of breaking a bar (starting a new one early, or switching meter). */
export const BAR_BREAK_COST = 9
const EPSILON = 1e-4

export interface BarResult {
  /** 1-based position in its bar, per beat. */
  barPositions: number[]
  /** The meter most beats are in. */
  beatsPerBar: number
  /**
   * How clearly beat 1 stands out from the likeliest other position in the bar (beat 3 in a
   * song the model hears in two-beat bars): (down − rival) / (down + rival) of their mean
   * activations, 0..1.
   */
  clarity: number
  /** Share of beats in bars of the most common meter. */
  share: number
  /** Mean downbeat probability at the chosen downbeats. */
  downbeatLevel: number
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x))

/** Downbeat probability at each beat: the activation's peak within a frame of it. */
export function downbeatProbabilities(beats: readonly number[], activation: Activation): number[] {
  const { fps, downbeat } = activation
  return beats.map((t) => {
    const f = Math.round(t * fps)
    let max = -Infinity
    for (let k = f - 1; k <= f + 1; k++)
      if (k >= 0 && k < downbeat.length) max = Math.max(max, downbeat[k]!)
    return max === -Infinity ? 0 : sigmoid(max)
  })
}

export function trackBars(beats: readonly number[], activation: Activation): BarResult | null {
  const n = beats.length
  if (n < 2) return null
  const p = downbeatProbabilities(beats, activation)
  // States: (meter m, position k), flattened.
  const states = METERS.flatMap((meter, m) =>
    Array.from({ length: meter.beats }, (_, k) => ({ m, k })),
  )
  const S = states.length
  const firstOf = METERS.map((_, m) => states.findIndex((s) => s.m === m && s.k === 0))
  const emit = (i: number, s: number) =>
    states[s]!.k === 0 ? Math.log(p[i]! + EPSILON) : Math.log(1 - p[i]! + EPSILON)
  let score = Float64Array.from({ length: S }, (_, s) => emit(0, s))
  const back: Int32Array[] = []
  for (let i = 1; i < n; i++) {
    const next = new Float64Array(S).fill(-Infinity)
    const from = new Int32Array(S)
    // Best state to break from (any position, any meter).
    let breakFrom = 0
    for (let s = 1; s < S; s++) if (score[s]! > score[breakFrom]!) breakFrom = s
    for (let s = 0; s < S; s++) {
      const { m, k } = states[s]!
      if (k > 0) {
        // Continue the bar: from position k − 1 of the same meter.
        next[s] = score[s - 1]!
        from[s] = s - 1
      } else {
        // A new bar: after the last position of the same meter, or by breaking from anywhere.
        const last = firstOf[m]! + METERS[m]!.beats - 1
        const regular = score[last]!
        const broken = score[breakFrom]! - BAR_BREAK_COST
        if (regular >= broken) {
          next[s] = regular
          from[s] = last
        } else {
          next[s] = broken
          from[s] = breakFrom
        }
        next[s]! -= METERS[m]!.cost
      }
      next[s]! += emit(i, s)
    }
    back.push(from)
    score = next
  }
  let s = 0
  for (let t = 1; t < S; t++) if (score[t]! > score[s]!) s = t
  const path = new Int32Array(n)
  path[n - 1] = s
  for (let i = n - 1; i > 0; i--) path[i - 1] = back[i - 1]![path[i]!]!
  const barPositions = Array.from(path, (state) => states[state]!.k + 1)
  const meterOf = Array.from(path, (state) => METERS[states[state]!.m]!.beats)

  const counts = new Map<number, number>()
  for (const m of meterOf) counts.set(m, (counts.get(m) ?? 0) + 1)
  const [beatsPerBar, count] = [...counts].sort((a, b) => b[1] - a[1])[0]!
  // Mean probability per position, over the beats in bars of the main meter.
  const sums = new Float64Array(beatsPerBar)
  const counted = new Float64Array(beatsPerBar)
  barPositions.forEach((pos, i) => {
    if (meterOf[i] !== beatsPerBar) return
    sums[pos - 1]! += p[i]!
    counted[pos - 1]!++
  })
  const level = Array.from(sums, (sum, k) => (counted[k] ? sum / counted[k]! : 0))
  const downbeatLevel = level[0]!
  const rival = Math.max(0, ...level.slice(1))
  const clarity =
    downbeatLevel + rival > 0 ? Math.max(0, (downbeatLevel - rival) / (downbeatLevel + rival)) : 0
  return { barPositions, beatsPerBar, clarity, share: count / n, downbeatLevel }
}
