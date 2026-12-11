import * as ort from 'onnxruntime-web/all'

/**
 * M2b speed check: how long Beat This! takes per 30-second chunk (1500 frames) in this browser,
 * with ONNX Runtime's WebGPU backend and with single-threaded WASM. Driven over Playwright or
 * the DevTools protocol (`window.__pulseBeatThis`); the model comes from a URL (the bench's
 * git-ignored export, linked into dist/__fixtures).
 */

ort.env.wasm.numThreads = 1
// The runtime's own .mjs/.wasm files, linked into dist/__ort for this spike (the app bundles them in M2b's follow-up).
ort.env.wasm.wasmPaths = '/__ort/'

interface Timing {
  provider: string
  ok: boolean
  error?: string
  loadMs?: number
  firstMs?: number
  medianMs?: number
}

async function time(modelUrl: string, provider: 'webgpu' | 'wasm', runs = 3): Promise<Timing> {
  try {
    const started = performance.now()
    const model = new Uint8Array(await (await fetch(modelUrl)).arrayBuffer())
    const session = await ort.InferenceSession.create(model, { executionProviders: [provider] })
    const loadMs = performance.now() - started
    const input = new Float32Array(1500 * 128).map((_, i) => 3 + Math.sin(i / 7))
    const times: number[] = []
    for (let r = 0; r < runs + 1; r++) {
      const t = performance.now()
      await session.run({ spect: new ort.Tensor('float32', input, [1, 1500, 128]) })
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

const api = {
  time,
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
