import * as ort from 'onnxruntime-web/webgpu'
import { BeatThisEngine } from '../../core/analysis/beatthis/engine'
import { MEL_BANDS } from '../../core/analysis/beatthis/melspec'

/**
 * M2b speed check: how long Beat This! takes per 30-second chunk (1500 frames) in this browser,
 * with ONNX Runtime's WebGPU backend and with single-threaded WASM. Driven over Playwright or
 * the DevTools protocol (`window.__pulseBeatThis`); the model comes from a URL (the bench's
 * git-ignored export, linked into dist/__fixtures).
 */

ort.env.wasm.numThreads = 1
// The runtime's own .mjs/.wasm files (the native WebGPU build's asyncify ones), linked into dist/__ort
// for this spike; the app bundles them.
ort.env.wasm.wasmPaths = '/__ort/'

interface Timing {
  provider: string
  ok: boolean
  error?: string
  loadMs?: number
  firstMs?: number
  medianMs?: number
}

async function time(
  modelUrl: string,
  provider: 'webgpu' | 'wasm',
  runs = 3,
  frames = 1500,
  options: Record<string, unknown> = {},
): Promise<Timing> {
  try {
    const started = performance.now()
    const model = new Uint8Array(await (await fetch(modelUrl)).arrayBuffer())
    const session = await ort.InferenceSession.create(model, {
      executionProviders: [provider],
      ...options,
    })
    const loadMs = performance.now() - started
    const input = new Float32Array(frames * 128).map((_, i) => 3 + Math.sin(i / 7))
    const times: number[] = []
    for (let r = 0; r < runs + 1; r++) {
      const t = performance.now()
      await session.run({ spect: new ort.Tensor('float32', input, [1, frames, 128]) })
      times.push(performance.now() - t)
    }
    await session.release()
    const rest = times.slice(1).sort((a, b) => a - b)
    return {
      provider,
      ok: true,
      loadMs: Math.round(loadMs),
      firstMs: Math.round(times[0]!),
      medianMs: Math.round(rest[rest.length >> 1]!),
    }
  } catch (error) {
    return { provider, ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** Beats of a song with one provider: decodeAudioData at 44.1 kHz mono, then Pulse's engine. */
async function beats(audioUrl: string, modelUrl: string, provider: 'webgpu' | 'wasm') {
  const data = await (await fetch(audioUrl)).arrayBuffer()
  const buffer = await new OfflineAudioContext(1, 1, 44_100).decodeAudioData(data)
  const mono = new Float32Array(buffer.length)
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const channel = buffer.getChannelData(c)
    for (let i = 0; i < mono.length; i++) mono[i]! += channel[i]! / buffer.numberOfChannels
  }
  const model = new Uint8Array(await (await fetch(modelUrl)).arrayBuffer())
  const session = await ort.InferenceSession.create(model, { executionProviders: [provider] })
  let worst = 0
  const engine = new BeatThisEngine(provider, async (spect, frames) => {
    const out = await session.run({
      spect: new ort.Tensor('float32', spect, [1, frames, MEL_BANDS]),
    })
    const beat = (await out.beat!.getData()) as Float32Array
    worst = Math.max(worst, ...Array.from(beat.subarray(0, 50), Math.abs))
    return { beat, downbeat: (await out.downbeat!.getData()) as Float32Array }
  })
  const started = performance.now()
  const raw = await engine.analyze(mono, { signal: new AbortController().signal })
  await session.release()
  return {
    provider,
    ms: Math.round(performance.now() - started),
    beats: raw.beats.map((t) => Math.round(t * 1000) / 1000),
    downbeats: raw.downbeats?.length,
  }
}

/** Largest |logit difference| between WebGPU and WASM on the same 30 s chunk (correctness). */
async function diff(modelUrl: string) {
  const model = new Uint8Array(await (await fetch(modelUrl)).arrayBuffer())
  const input = new Float32Array(1500 * 128)
  let state = 7
  for (let i = 0; i < input.length; i++) {
    state = (state * 48_271) % 2_147_483_647
    input[i] = 2 + 3 * (state / 2_147_483_647)
  }
  const outputs: Float32Array[] = []
  for (const provider of ['wasm', 'webgpu'] as const) {
    const session = await ort.InferenceSession.create(model, { executionProviders: [provider] })
    const out = await session.run({ spect: new ort.Tensor('float32', input, [1, 1500, 128]) })
    outputs.push((await out.beat!.getData()) as Float32Array)
    await session.release()
  }
  const [cpu, gpu] = outputs as [Float32Array, Float32Array]
  return { maxDiff: Math.max(...Array.from(cpu, (v, i) => Math.abs(v - gpu[i]!))) }
}

const api = {
  time,
  diff,
  beats,
  /** Where the runtime's .mjs/.wasm files are (the APK reads them from its own storage). */
  setWasmPaths: (url: string) => {
    ort.env.wasm.wasmPaths = url
  },
  environment: () => ({
    userAgent: navigator.userAgent,
    webgpu: 'gpu' in navigator,
    crossOriginIsolated: globalThis.crossOriginIsolated,
    cores: navigator.hardwareConcurrency,
  }),
}
;(window as Window & { __pulseBeatThis?: typeof api }).__pulseBeatThis = api
document.getElementById('app')!.textContent = 'Beat This! speed check: use window.__pulseBeatThis.'
