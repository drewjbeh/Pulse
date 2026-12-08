import { AnalysisClient } from '../../app/analysis-client'
import { decodeForAnalysis } from '../../app/decode'
import {
  calibrated,
  measureAlignment,
  median,
  type AlignmentResult,
} from '../../core/audio/alignment'
import { renderDrumTrack } from '../../core/audio/synth'
import { isNativeApp } from '../../platform/runtime'
import { createStall, createStretchPlayer, type EngineId, type StretchPlayer } from './engines'
import type { MeterSnapshot, PrimingStats } from './protocol'

/**
 * Spike S2 runs (IMPLEMENTATION_PLAN M0): Signalsmith Stretch vs Rubber Band in an AudioWorklet.
 * - `renderOffline`: CPU cost and click alignment, deterministic (OfflineAudioContext).
 * - `playLive`: real playback through the speaker, for dropouts on the device.
 * - `listen`: A/B listening on your own songs, optionally with a click from Essentia's beats.
 */

const QUANTUM_FRAMES = 128
/**
 * Lead time before the first stretched sample: longer than any engine's latency, and long enough
 * to pace Rubber Band's priming. What catches an engine that ignores its start time is the track
 * (no off-beat hats), `preRollPeak` (beat 0 is a loud kick) and the matched count, not this
 * value: 0.37 s only avoids exact beat and half-beat multiples at 120 BPM. With the bpm option,
 * at output tempi of 143–199 BPM such an engine still matches all beats but one.
 */
const LEAD_SEC = 0.37
/** Output before `LEAD_SEC - PRE_ECHO_SEC` means the engine started early, not pre-echo. */
const PRE_ECHO_SEC = 0.15
/** Stats and meter snapshots update about once per second of audio. */
const REPORT_WAIT_MS = 1100

const round = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function stereoSynthetic(bpm: number, durationSec: number, sampleRate: number) {
  // No off-beat hats: a whole-pattern shift by half a beat would match them.
  const track = renderDrumTrack({ bpm, durationSec, sampleRate, offbeatHats: false })
  return { channels: [track.samples, track.samples.slice()], beats: track.beats, track }
}

/** Summary plus per-beat offsets; the synthetic track has kicks on even beats, snares on odd. */
function roundAlignment(result: AlignmentResult) {
  const group = (parity: number) =>
    round(
      median(
        result.beatOffsetsMs.filter(
          (offset, i): offset is number => offset !== null && i % 2 === parity,
        ),
      ),
      1,
    )
  return {
    matched: `${result.matched}/${result.expected}`,
    medianMs: round(result.medianMs, 1),
    kickMedianMs: group(0),
    snareMedianMs: group(1),
    p95AbsMs: round(result.p95AbsMs, 1),
    maxAbsMs: round(result.maxAbsMs, 1),
    beatOffsetsMs: result.beatOffsetsMs.map((offset) =>
      offset === null ? null : round(offset, 1),
    ),
  }
}

function peakOf(samples: Float32Array, from = 0, to = samples.length): number {
  let peak = 0
  for (let i = Math.max(0, from); i < Math.min(samples.length, to); i++) {
    peak = Math.max(peak, Math.abs(samples[i]!))
  }
  return peak
}

export interface OfflineOptions {
  engine: EngineId
  speed: number
  durationSec?: number
  sampleRate?: number
  bpm?: number
}

export interface OfflineRun {
  engine: EngineId
  speed: number
  sampleRate: number
  sourceSec: number
  /** Wall time to render the stretched output. */
  renderMs: number
  /** Seconds of output rendered per second of wall time. */
  realtimeX: number
  /** Average CPU per render quantum as a share of its real-time budget. */
  cpuLoadPercent: number
  /** Rubber Band's priming, paced across the lead-in (null: Signalsmith). */
  priming: PrimingStats | null
  /** Stretched onsets vs where the click plays them (source beat t at `at + t / speed`). */
  alignment: ReturnType<typeof roundAlignment>
  peak: number
  /** Peak well before the start time: should be silence; loud means the engine started early. */
  preRollPeak: number
  meter: MeterSnapshot | undefined
  errors: string[]
}

export async function renderOffline(options: OfflineOptions): Promise<OfflineRun> {
  const { engine, speed, durationSec = 20, sampleRate = 48_000, bpm = 120 } = options
  const { channels, beats, track } = stereoSynthetic(bpm, durationSec, sampleRate)
  const source = measureAlignment(track.samples, sampleRate, beats)

  // End on a meter report boundary, so its last snapshot covers every quantum rendered.
  const reportFrames = QUANTUM_FRAMES * Math.max(1, Math.round(sampleRate / QUANTUM_FRAMES))
  const needed = Math.ceil((LEAD_SEC + durationSec / speed + 0.5) * sampleRate)
  const frames = Math.ceil(needed / reportFrames) * reportFrames
  const context = new OfflineAudioContext(2, frames, sampleRate)
  const player = await createStretchPlayer(context, engine)
  player.node.connect(context.destination)
  await player.load(channels)
  await player.play({ at: LEAD_SEC, inputSec: 0, speed })

  const start = performance.now()
  const rendered = await context.startRendering()
  const renderMs = performance.now() - start

  const mono = new Float32Array(rendered.length)
  for (let c = 0; c < rendered.numberOfChannels; c++) {
    const data = rendered.getChannelData(c)
    for (let i = 0; i < data.length; i++) mono[i]! += data[i]! / rendered.numberOfChannels
  }

  const expected = beats.map((beat) => LEAD_SEC + beat / speed)
  const alignment = calibrated(measureAlignment(mono, sampleRate, expected), source)
  const quantumUs = (renderMs * 1000) / (frames / QUANTUM_FRAMES)
  const budgetUs = (QUANTUM_FRAMES / sampleRate) * 1e6

  // Let the last meter snapshot arrive from the worklet thread.
  await sleep(50)
  return {
    engine,
    speed,
    sampleRate,
    sourceSec: durationSec,
    renderMs: Math.round(renderMs),
    realtimeX: round(frames / sampleRate / (renderMs / 1000), 1),
    cpuLoadPercent: round((quantumUs / budgetUs) * 100, 1),
    priming: player.priming,
    alignment: roundAlignment(alignment),
    peak: round(peakOf(mono), 3),
    preRollPeak: round(peakOf(mono, 0, Math.round((LEAD_SEC - PRE_ECHO_SEC) * sampleRate)), 4),
    meter: player.meter,
    errors: [...player.errors],
  }
}

// ── Live playback ─────────────────────────────────────────────────────────────────────────────

export interface LiveOptions {
  engine: EngineId
  speed: number
  seconds?: number
  /** e.g. 44100 to test running the context at the analysis rate; default: the device's. */
  contextRate?: number
  latencyHint?: AudioContextLatencyCategory
  /** Overlay a click on the synthetic beats, to hear the alignment. */
  click?: boolean
  volume?: number
  /**
   * Positive control: stall the audio thread this long once per second, to check that the
   * dropout measures respond on this device before trusting a zero from them.
   */
  stallMs?: number
  /** Play this long silently first, then stop and start again: does a warm engine start clean? */
  warmUpSec?: number
}

export interface LiveRun {
  engine: EngineId
  speed: number
  seconds: number
  stallMs: number
  warmUpSec: number
  sampleRate: number
  latencyHint: AudioContextLatencyCategory
  baseLatencyMs: number
  outputLatencyMs: number
  state: AudioContextState
  /**
   * Wall time to create and load the engine (not synthesizing the test signal). Rubber Band's
   * WASM compile is counted only on a page's first Rubber Band run; Signalsmith compiles its
   * inline WASM inside every new node.
   */
  setupMs: number
  /** Rubber Band's priming, paced across the lead-in (null: Signalsmith). */
  priming: PrimingStats | null
  /**
   * Underruns during the run, from Chrome's AudioContext.playbackStats (null where missing).
   * This is the dropout measure.
   */
  dropouts: { events: number; durationMs: number } | null
  /**
   * When the underrun count was seen to rise, seconds from the start of playback: up to about
   * 1.25 s after the underruns themselves (stats update about once a second, polled every 250 ms).
   */
  underrunsAtSec: number[]
  /** playbackStats at the end of the run, all fields, for the record. */
  playbackStats: Record<string, number> | null
  /**
   * Wall clock minus audio clock over the run. Only catches a stalled clock: Chromium renders
   * the backlog after an underrun, so its clock keeps pace even while audio drops out.
   */
  clockLagMs: { max: number; final: number; samples: number }
  /**
   * The engine's meter over the measured run only (from just before its start to 1.1 s after its
   * stop; snapshots are about 1 s apart, so up to a second of the idle wait before it is in).
   * `maxMs` is the highest histogram bucket that grew; 20 means 20 ms or more.
   */
  meter: MeterSnapshot | undefined
  errors: string[]
}

/** The meter's counts between two snapshots of the same processor. */
function meterSince(
  before: MeterSnapshot | undefined,
  after: MeterSnapshot | undefined,
): MeterSnapshot | undefined {
  if (!before || !after) return after
  const histogram = after.histogram.map((count, ms) => count - (before.histogram[ms] ?? 0))
  let maxMs = 0
  histogram.forEach((count, ms) => {
    if (count > 0) maxMs = ms
  })
  return {
    ...after,
    quanta: after.quanta - before.quanta,
    busyMs: after.busyMs - before.busyMs,
    maxMs,
    overBudget: after.overBudget - before.overBudget,
    ambiguous: after.ambiguous - before.ambiguous,
    histogram,
  }
}

/** Chrome's AudioPlaybackStats as plain numbers; its values update about once a second. */
function readPlaybackStats(context: AudioContext): Record<string, number> | null {
  const stats = (context as unknown as { playbackStats?: { toJSON?: () => object } }).playbackStats
  if (!stats) return null
  const fields = (typeof stats.toJSON === 'function' ? stats.toJSON() : stats) as Record<
    string,
    unknown
  >
  const out: Record<string, number> = {}
  for (const key in fields) {
    const value = fields[key]
    if (typeof value === 'number') out[key] = round(value, 4)
  }
  return out
}

function underrunsBetween(
  start: Record<string, number> | null,
  end: Record<string, number> | null,
): LiveRun['dropouts'] {
  if (!start || !end || end.underrunEvents === undefined) return null
  return {
    events: end.underrunEvents - (start.underrunEvents ?? 0),
    durationMs: round(((end.underrunDuration ?? 0) - (start.underrunDuration ?? 0)) * 1000, 1),
  }
}

/**
 * One short decaying 1.5 kHz blip per beat. Sources are started about a second ahead of their
 * time, not all at once: every pending source costs the audio thread on every render quantum, so
 * a song's worth up front would load it more than the stretcher being measured.
 */
function scheduleClicks(context: AudioContext, times: readonly number[], volume: number) {
  const LOOKAHEAD_SEC = 1
  const TICK_MS = 200
  const length = Math.round(0.03 * context.sampleRate)
  const blip = context.createBuffer(1, length, context.sampleRate)
  const data = blip.getChannelData(0)
  for (let i = 0; i < length; i++) {
    const t = i / context.sampleRate
    data[i] = Math.sin(2 * Math.PI * 1500 * t) * Math.exp(-t / 0.006) * volume
  }

  const pending = new Set<AudioBufferSourceNode>()
  let next = 0
  const pump = () => {
    const horizon = context.currentTime + LOOKAHEAD_SEC
    while (next < times.length && times[next]! < horizon) {
      const time = times[next++]!
      // A click already due (timers throttled) is skipped rather than played late.
      if (time < context.currentTime) continue
      const source = new AudioBufferSourceNode(context, { buffer: blip })
      source.connect(context.destination)
      source.addEventListener('ended', () => pending.delete(source))
      source.start(time)
      pending.add(source)
    }
    if (next >= times.length) clearInterval(timer)
  }
  const timer = setInterval(pump, TICK_MS)
  pump()
  return () => {
    clearInterval(timer)
    for (const source of pending) source.stop()
    pending.clear()
  }
}

/** Wall clock minus audio clock, from a base taken once the output timestamp is valid. */
function trackClockLag(context: AudioContext) {
  const lag = { max: 0, final: 0, samples: 0 }
  let base: AudioTimestamp | undefined
  const valid = (stamp: AudioTimestamp) =>
    (stamp.contextTime ?? 0) > 0 && (stamp.performanceTime ?? 0) > 0
  const timer = setInterval(() => {
    const now = context.getOutputTimestamp()
    if (!valid(now)) return
    if (!base) {
      base = now
      return
    }
    const wallMs = now.performanceTime! - base.performanceTime!
    const audioMs = (now.contextTime! - base.contextTime!) * 1000
    lag.final = round(wallMs - audioMs, 1)
    lag.max = Math.max(lag.max, lag.final)
    lag.samples++
  }, 250)
  return () => {
    clearInterval(timer)
    return lag
  }
}

/**
 * When the underrun count was seen to rise, in seconds from `at` (negative: before playback,
 * beyond the run: after stop). Up to about 1.25 s after the underruns themselves.
 */
function trackUnderruns(context: AudioContext, at: number) {
  const times: number[] = []
  let last = readPlaybackStats(context)?.underrunEvents
  const poll = () => {
    const events = readPlaybackStats(context)?.underrunEvents
    if (events === undefined || last === undefined) return
    for (let i = last; i < events; i++) times.push(round(context.currentTime - at, 1))
    last = events
  }
  const timer = setInterval(poll, 250)
  return () => {
    // A last poll, so the timeline agrees with a stats read made right after this.
    poll()
    clearInterval(timer)
    return times
  }
}

export async function playLive(options: LiveOptions): Promise<LiveRun> {
  const {
    engine,
    speed,
    seconds = 20,
    contextRate,
    latencyHint = 'interactive',
    click = true,
    volume = 0.5,
    stallMs = 0,
    warmUpSec = 0,
  } = options
  const context = new AudioContext({
    latencyHint,
    ...(contextRate !== undefined && { sampleRate: contextRate }),
  })
  // Polling timers, stopped in `finally` too, in case the run throws.
  let stopTimers = () => {}
  try {
    await context.resume()
    const sourceSec = seconds * speed + 1
    const { channels, beats } = stereoSynthetic(120, sourceSec, context.sampleRate)
    const setupStart = performance.now()
    const player = await createStretchPlayer(context, engine)
    const gain = new GainNode(context, { gain: volume })
    player.node.connect(gain).connect(context.destination)
    await player.load(channels)
    if (stallMs > 0) (await createStall(context, stallMs)).connect(context.destination)
    const setupMs = Math.round(performance.now() - setupStart)
    if (warmUpSec > 0) {
      gain.gain.value = 0
      await player.play({ at: context.currentTime + LEAD_SEC, inputSec: 0, speed })
      await sleep((LEAD_SEC + warmUpSec) * 1000)
      player.stop()
    }

    // Baseline only once the stats have reported everything up to the end of setup (loading an
    // engine can stall the audio thread), so set-up glitches are not charged to the run. After a
    // warm-up this also lets Signalsmith's buffered tail play out before the volume comes back.
    await sleep(REPORT_WAIT_MS)
    gain.gain.value = volume
    const statsBefore = readPlaybackStats(context)
    const meterBefore = player.meter
    const stopLag = trackClockLag(context)

    const at = context.currentTime + LEAD_SEC
    const stopUnderruns = trackUnderruns(context, at)
    stopTimers = () => {
      stopLag()
      stopUnderruns()
    }
    await player.play({ at, inputSec: 0, speed })
    const stopClicks = click
      ? scheduleClicks(
          context,
          beats.map((beat) => at + beat / speed),
          volume,
        )
      : () => {}

    await sleep((LEAD_SEC + seconds) * 1000)
    const lag = stopLag()
    player.stop()
    stopClicks()
    // Let the meter and the stats report the end of the run.
    await sleep(REPORT_WAIT_MS)
    const underrunsAtSec = stopUnderruns()
    const statsAfter = readPlaybackStats(context)

    return {
      engine,
      speed,
      seconds,
      stallMs,
      warmUpSec,
      sampleRate: context.sampleRate,
      latencyHint,
      baseLatencyMs: round(context.baseLatency * 1000, 1),
      outputLatencyMs: round(context.outputLatency * 1000, 1),
      state: context.state,
      setupMs,
      priming: player.priming,
      dropouts: underrunsBetween(statsBefore, statsAfter),
      underrunsAtSec,
      playbackStats: statsAfter,
      clockLagMs: lag,
      meter: meterSince(meterBefore, player.meter),
      errors: [...player.errors],
    }
  } finally {
    stopTimers()
    await context.close()
  }
}

// ── Listening ─────────────────────────────────────────────────────────────────────────────────

export interface ListenOptions {
  engine: EngineId
  speed: number
  startSec?: number
  loop?: { startSec: number; endSec: number }
  /** Analyse the file with Essentia and overlay a click on its beats (not with a loop). */
  click?: boolean
  volume?: number
}

export interface ListenSession {
  player: StretchPlayer
  stop(): Promise<void>
}

/** Beats per file, so switching engines or speeds doesn't re-run the analysis. */
const beatCache = new WeakMap<File, Promise<number[]>>()

function beatsOf(file: File): Promise<number[]> {
  let beats = beatCache.get(file)
  if (!beats) {
    beats = (async () => {
      const decoded = await decodeForAnalysis(file)
      const client = new AnalysisClient()
      try {
        return (await client.analyze(decoded.mono)).raw.beats
      } finally {
        client.dispose()
      }
    })()
    // A failed analysis is not cached, so the next Play tries again.
    beats.catch(() => beatCache.delete(file))
    beatCache.set(file, beats)
  }
  return beats
}

export async function listen(file: File, options: ListenOptions): Promise<ListenSession> {
  const { engine, speed, startSec = 0, loop, click = false, volume = 0.8 } = options
  const beats = click && !loop ? await beatsOf(file) : []
  const context = new AudioContext({ latencyHint: 'playback' })
  try {
    await context.resume()
    const decoded = await context.decodeAudioData(await file.arrayBuffer())
    const channels = Array.from({ length: decoded.numberOfChannels }, (_, c) =>
      decoded.getChannelData(c).slice(),
    )
    const player = await createStretchPlayer(context, engine)
    const gain = new GainNode(context, { gain: volume })
    player.node.connect(gain).connect(context.destination)
    await player.load(channels)

    const at = context.currentTime + LEAD_SEC
    await player.play({ at, inputSec: loop?.startSec ?? startSec, speed, ...(loop && { loop }) })
    const stopClicks = scheduleClicks(
      context,
      beats.filter((beat) => beat >= startSec).map((beat) => at + (beat - startSec) / speed),
      volume,
    )
    return {
      player,
      async stop() {
        player.stop()
        stopClicks()
        await context.close()
      },
    }
  } catch (error) {
    // Nothing else holds the context: close it, or each failed Play leaves one running.
    void context.close()
    throw error
  }
}

export function environment() {
  return {
    runtime: isNativeApp() ? 'android-app' : 'browser',
    userAgent: navigator.userAgent,
    crossOriginIsolated: globalThis.crossOriginIsolated,
  }
}

/** Automation hook: Playwright and the DevTools protocol (Pixel) call these. */
export const stretchApi = { renderOffline, playLive, environment }

declare global {
  interface Window {
    __pulseStretch?: typeof stretchApi
  }
}
