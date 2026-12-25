/**
 * The editor's waveform view (SPEC FR-E1): which stretch of the song is on screen, and the
 * geometry the Canvas drawing and the pointer handling share. Pure, so it is unit-tested.
 */

export interface View {
  /** Song time at the left edge, seconds. */
  start: number
  /** Zoom: seconds per CSS pixel. */
  secPerPx: number
}

/** Closest zoom: 0.5 ms per pixel, enough to place a beat to the millisecond. */
export const MIN_SEC_PER_PX = 0.0005

export const xAt = (view: View, t: number) => (t - view.start) / view.secPerPx
export const timeAt = (view: View, x: number) => view.start + x * view.secPerPx

/** Widest zoom shows the whole song. */
export function maxSecPerPx(duration: number, width: number): number {
  return Math.max(MIN_SEC_PER_PX, duration / Math.max(1, width))
}

export function fitView(duration: number, width: number): View {
  return { start: 0, secPerPx: maxSecPerPx(duration, width) }
}

/** Keeps the zoom in range and the view within the song. */
export function clampView(view: View, duration: number, width: number): View {
  const secPerPx = Math.min(maxSecPerPx(duration, width), Math.max(MIN_SEC_PER_PX, view.secPerPx))
  const maxStart = Math.max(0, duration - width * secPerPx)
  return { secPerPx, start: Math.min(maxStart, Math.max(0, view.start)) }
}

/** Zooms by `factor` (> 1 zooms in) keeping the time under `x` where it is. */
export function zoomAt(view: View, factor: number, x: number, duration: number, width: number) {
  const anchor = timeAt(view, x)
  const secPerPx = view.secPerPx / factor
  return clampView({ secPerPx, start: anchor - x * secPerPx }, duration, width)
}

/**
 * Scrolls so `t` stays on screen while it plays: once it passes 90% of the width, it moves to
 * 10% (a page turn is easier to follow than a constant scroll).
 */
export function follow(view: View, t: number, duration: number, width: number): View {
  const x = xAt(view, t)
  if (x >= 0 && x <= width * 0.9) return view
  return clampView({ ...view, start: t - width * 0.1 * view.secPerPx }, duration, width)
}

/** Index of the first time ≥ `t` in a sorted list (`times.length` if none). */
export function lowerBound(times: ArrayLike<number>, t: number): number {
  let low = 0
  let high = times.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (times[mid]! < t) low = mid + 1
    else high = mid
  }
  return low
}

/** The beat nearest `t` within `maxDist` seconds, or -1. */
export function nearestBeat(times: ArrayLike<number>, t: number, maxDist: number): number {
  const i = lowerBound(times, t)
  let best = -1
  let bestDist = maxDist
  for (const j of [i - 1, i]) {
    if (j < 0 || j >= times.length) continue
    const dist = Math.abs(times[j]! - t)
    if (dist <= bestDist) {
      best = j
      bestDist = dist
    }
  }
  return best
}

/** Bar numbers for the ruler: each downbeat counts one bar, from 1 (a pickup is bar 0). */
export function barNumbers(beats: readonly { t: number; barPos: number | null }[]): number[] {
  let bar = 0
  return beats.map((beat) => {
    if (beat.barPos === 1) bar++
    return bar
  })
}

/**
 * Every how many bars to draw a bar line (or label) so they sit at least `minPx` apart: 1, 2, 4,
 * 8, … bars.
 */
export function barStep(pxPerBar: number, minPx: number): number {
  let step = 1
  while (step * pxPerBar < minPx && step < 1 << 12) step *= 2
  return step
}

/** Spacing of time labels (seconds) so they sit at least `minPx` apart. */
export function tickStep(secPerPx: number, minPx = 70): number {
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300]
  return steps.find((step) => step / secPerPx >= minPx) ?? 600
}

export function formatTime(t: number, step = 1): string {
  const sign = t < 0 ? '−' : ''
  const digits = step < 1 ? (step < 0.5 ? 2 : 1) : 0
  // Rounded before it is split up: 59.7 s are 1:00, not 0:60.
  const abs = Number(Math.abs(t).toFixed(digits))
  const minutes = Math.floor(abs / 60)
  const seconds = abs - minutes * 60
  const text = seconds.toFixed(digits).padStart(digits ? digits + 3 : 2, '0')
  return `${sign}${minutes}:${text}`
}
