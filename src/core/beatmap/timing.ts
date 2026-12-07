/**
 * Practice-speed timing (SPEC FR-P2, FR-X5).
 *
 * The music is time-stretched, but the click is never stretched: it is placed fresh at the
 * scaled beat times, so its attack stays crisp at any speed.
 */

export const MIN_SPEED = 0.5
export const MAX_SPEED = 1.25
/** Speed changes in 5% steps (FR-P2). */
export const SPEED_STEP = 0.05

// Repeated ±0.05 steps accumulate floating-point error (e.g. 1.25 → 1.2500000000000002).
const EPSILON = 1e-9

export function assertValidSpeed(speed: number): void {
  if (!Number.isFinite(speed) || speed < MIN_SPEED - EPSILON || speed > MAX_SPEED + EPSILON) {
    throw new RangeError(`Speed must be between ${MIN_SPEED} and ${MAX_SPEED}, got ${speed}`)
  }
}

/** Moves the speed by whole 5% steps, snapped to the grid and clamped to the supported range. */
export function stepSpeed(speed: number, steps: number): number {
  const snapped = Math.round((speed + steps * SPEED_STEP) / SPEED_STEP) * SPEED_STEP
  // Rounding to 2 decimals removes the residue of the multiplication (0.7000000000000001).
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, Math.round(snapped * 100) / 100))
}

/** Maps a time in the source audio to the time it is heard at the given playback speed. */
export function toPlaybackTime(sourceTime: number, speed: number): number {
  assertValidSpeed(speed)
  return sourceTime / speed
}

/** Maps a time heard at the given playback speed back to the source audio. */
export function toSourceTime(playbackTime: number, speed: number): number {
  assertValidSpeed(speed)
  return playbackTime * speed
}

/** Tempo heard at the given speed, e.g. for the MIDI tempo map of a practice-speed export. */
export function bpmAtSpeed(bpm: number, speed: number): number {
  assertValidSpeed(speed)
  return bpm * speed
}
