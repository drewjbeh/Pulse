import rubberbandWasmUrl from 'rubberband-wasm/dist/rubberband.wasm?url'
import SignalsmithStretch, { type StretchNode } from 'signalsmith-stretch'
import signalsmithUrl from 'signalsmith-stretch?url'
import meterUrl from './meter.worklet.ts?worker&url'
import {
  METER_MESSAGE,
  STALL_PROCESSOR,
  type MeterSnapshot,
  type PrimingStats,
  type RubberBandEngine,
  type RubberBandReply,
  type RubberBandRequest,
} from './protocol'
import rubberbandUrl from './rubberband.worklet.ts?worker&url'

/**
 * Spike S2: the two time-stretch libraries behind one small player interface. Both keep the whole
 * song inside their AudioWorklet (no SharedArrayBuffer in the APK, spike S3) and both are timed by
 * the same meter wrapper (meter.worklet.ts).
 */

// The CSP blocks Signalsmith's default blob: worklet URL; point it at the same-origin module.
SignalsmithStretch.moduleUrl = signalsmithUrl

export const ENGINES = [
  'signalsmith',
  'signalsmith-cheaper',
  'signalsmith-split',
  'signalsmith-short',
  'rubberband-faster',
  'rubberband-finer',
] as const
export type EngineId = (typeof ENGINES)[number]

export interface PlayOptions {
  /** Context time at which `inputSec` is heard. Leave at least the engine's latency. */
  at: number
  inputSec: number
  speed: number
  loop?: { startSec: number; endSec: number }
}

export interface StretchPlayer {
  readonly engine: EngineId
  readonly node: AudioWorkletNode
  /** Song channels at the context's sample rate. Transferred: unusable afterwards. */
  load(channels: Float32Array[]): Promise<void>
  /** Resolves once the worklet has the schedule, so an offline render can start safely. */
  play(options: PlayOptions): Promise<void>
  stop(): void
  /** Latest meter snapshot from the worklet (about one per second of audio). */
  readonly meter: MeterSnapshot | undefined
  /**
   * Rubber Band's priming for the latest start, paced across the lead-in; null for Signalsmith,
   * or before priming has finished.
   */
  readonly priming: PrimingStats | null
  readonly errors: readonly string[]
}

const meterLoaded = new WeakMap<BaseAudioContext, Promise<void>>()
const rubberbandLoaded = new WeakMap<BaseAudioContext, Promise<void>>()
let rubberbandModule: Promise<WebAssembly.Module> | undefined

/** The meter must be registered before any engine module, once per context. */
function loadMeter(context: BaseAudioContext): Promise<void> {
  let loaded = meterLoaded.get(context)
  if (!loaded) {
    loaded = context.audioWorklet.addModule(meterUrl)
    meterLoaded.set(context, loaded)
  }
  return loaded
}

function compileRubberBand(): Promise<WebAssembly.Module> {
  // Not compileStreaming: that needs an application/wasm MIME type, which the APK's local
  // server may not send.
  rubberbandModule ??= fetch(rubberbandWasmUrl)
    .then((response) => response.arrayBuffer())
    .then((bytes) => WebAssembly.compile(bytes))
  return rubberbandModule
}

/** Common bookkeeping: meter snapshots and errors from the node. */
function observe(node: AudioWorkletNode) {
  const state = { meter: undefined as MeterSnapshot | undefined, errors: [] as string[] }
  node.addEventListener('processorerror', () => state.errors.push('processorerror'))
  node.port.addEventListener('message', (event: MessageEvent<unknown>) => {
    const data = event.data
    if (Array.isArray(data) && data[0] === METER_MESSAGE) state.meter = data[1] as MeterSnapshot
  })
  node.port.start()
  return state
}

async function createSignalsmith(context: BaseAudioContext, engine: EngineId) {
  const node: StretchNode = await SignalsmithStretch(context)
  const state = observe(node)
  if (engine === 'signalsmith-cheaper') await node.configure({ preset: 'cheaper' })
  // The default preset's block and interval (120 ms / 30 ms), with the work spread evenly.
  if (engine === 'signalsmith-split') {
    await node.configure({ blockMs: 120, intervalMs: 30, splitComputation: true })
  }
  // Half the default block: sharper transients, at some cost in tonal quality.
  if (engine === 'signalsmith-short') await node.configure({ blockMs: 60, intervalMs: 15 })
  const player: StretchPlayer = {
    engine,
    node,
    get meter() {
      return state.meter
    },
    priming: null,
    errors: state.errors,
    async load(channels) {
      await node.addBuffers(
        channels,
        channels.map((channel) => channel.buffer),
      )
    },
    async play({ at, inputSec, speed, loop }) {
      await node.schedule({
        active: true,
        output: at,
        input: inputSec,
        rate: speed,
        loopStart: loop?.startSec ?? 0,
        loopEnd: loop?.endSec ?? 0,
      })
    },
    stop() {
      void node.stop()
    },
  }
  return player
}

async function createRubberBand(context: BaseAudioContext, engine: EngineId) {
  let loaded = rubberbandLoaded.get(context)
  if (!loaded) {
    loaded = context.audioWorklet.addModule(rubberbandUrl)
    rubberbandLoaded.set(context, loaded)
  }
  const [module] = await Promise.all([compileRubberBand(), loaded])
  const node = new AudioWorkletNode(context, 'pulse-rubberband', {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [2],
  })
  const state = observe(node)

  const waiters = new Map<RubberBandReply['type'], (reply: RubberBandReply) => void>()
  let priming: PrimingStats | null = null
  node.port.addEventListener('message', (event: MessageEvent<unknown>) => {
    const reply = event.data as RubberBandReply
    if (Array.isArray(event.data) || typeof reply.type !== 'string') return
    if (reply.type === 'error') state.errors.push(reply.message)
    if (reply.type === 'starved') state.errors.push(`starved ×${reply.count}`)
    if (reply.type === 'primed') {
      priming = { steps: reply.steps, workMs: reply.workMs, maxStepMs: reply.maxStepMs }
      // The lead-in was too short to pace priming: the rest ran in one quantum.
      if (reply.late) state.errors.push(`primed late (${reply.steps} steps)`)
    }
    waiters.get(reply.type)?.(reply)
    waiters.delete(reply.type)
  })
  const request = (
    message: RubberBandRequest,
    expect: RubberBandReply['type'],
    transfer: Transferable[] = [],
  ) =>
    new Promise<RubberBandReply>((resolve, reject) => {
      waiters.set(expect, resolve)
      waiters.set('error', (reply) =>
        reject(new Error(reply.type === 'error' ? reply.message : 'Rubber Band error')),
      )
      node.port.postMessage(message, transfer)
    })

  const rubberBandEngine: RubberBandEngine = engine === 'rubberband-finer' ? 'finer' : 'faster'
  await request({ type: 'init', module, engine: rubberBandEngine }, 'ready')

  const player: StretchPlayer = {
    engine,
    node,
    get meter() {
      return state.meter
    },
    get priming() {
      return priming
    },
    errors: state.errors,
    async load(channels) {
      await request(
        { type: 'load', channels },
        'loaded',
        channels.map((channel) => channel.buffer),
      )
    },
    async play({ at, inputSec, speed, loop }) {
      priming = null
      await request({ type: 'play', at, inputSec, speed, ...(loop && { loop }) }, 'playing')
    },
    stop() {
      node.port.postMessage({ type: 'stop' } satisfies RubberBandRequest)
    },
  }
  return player
}

/**
 * A node that busy-waits `stallMs` on the audio thread once per second: a positive control, to
 * check that a dropout measure responds before trusting a zero from it.
 */
export async function createStall(context: BaseAudioContext, stallMs: number) {
  await loadMeter(context)
  return new AudioWorkletNode(context, STALL_PROCESSOR, {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    processorOptions: { stallMs, everySec: 1 },
  })
}

export async function createStretchPlayer(
  context: BaseAudioContext,
  engine: EngineId,
): Promise<StretchPlayer> {
  await loadMeter(context)
  return engine.startsWith('signalsmith')
    ? createSignalsmith(context, engine)
    : createRubberBand(context, engine)
}
