/** The parts of an AudioContext the playhead reads (no DOM types, so tests compile without it). */
export interface OutputClock {
  readonly currentTime: number
  readonly baseLatency?: number
  readonly outputLatency?: number
  getOutputTimestamp?: () => { contextTime?: number; performanceTime?: number }
}

/**
 * The audio-clock time reaching the speakers now. `currentTime` is the audio being rendered,
 * which is heard later by the output latency: about 260 ms in Chrome on the development Mac and
 * 190 ms on the Pixel with the `'playback'` hint (spike S2), more with Bluetooth. The output
 * timestamp, extrapolated to now, accounts for it; without one, the reported latencies do.
 */
export function heardTime(context: OutputClock): number {
  const { currentTime } = context
  const stamp = context.getOutputTimestamp?.()
  if (stamp?.contextTime && stamp.performanceTime) {
    const heard = stamp.contextTime + (performance.now() - stamp.performanceTime) / 1000
    return Math.min(currentTime, heard)
  }
  return currentTime - (context.baseLatency || 0) - (context.outputLatency || 0)
}
