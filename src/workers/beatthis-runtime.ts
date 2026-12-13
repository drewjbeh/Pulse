import * as ort from 'onnxruntime-web/webgpu'
import mjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url'
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url'
import { BeatThisEngine } from '../core/analysis/beatthis/engine'
import { MEL_BANDS } from '../core/analysis/beatthis/melspec'
import type { BeatEngine } from '../core/analysis/engine'
import modelUrl from '../models/beatthis-small0.onnx?url'
import type { BeatThisOptions } from './protocol'

/**
 * Beat This! `small0` (MIT-licensed weights, exported by bench/beatthis/export.py) in the
 * analysis worker through ONNX Runtime's WebGPU backend (M2b, D5): the `webgpu` build's native
 * WebGPU execution provider with the `asyncify` WASM. Not the `all` build's older JS backend
 * (`jsep`): its logits for this model are off by up to 3 (beats on *Nomad*: 377 of 590 within
 * 20 ms of the CPU's), where the native one matches the CPU exactly. The runtime's .mjs/.wasm and
 * the model are bundled assets, precached for offline use. One thread: the APK can't be
 * cross-origin isolated (S3), so WASM threads aren't available anyway.
 */

ort.env.wasm.numThreads = 1
ort.env.wasm.wasmPaths = { mjs: mjsUrl, wasm: wasmUrl }

export const BEAT_THIS_ID = 'beatthis-small0'

/**
 * Memory defaults, measured on the Pixel with a 4-minute song (M2b memory work): 1000-frame
 * chunks (20 s) and exact-size buffer reuse take the app process's GPU peak from 2.1 GB (1500
 * frames, 'bucket' cache) to about 1.0 GB, for 0.002 of beat F on GTZAN (0.883 against 0.885).
 * 500 frames would save another 300 MB but costs 3 points of Acc2; 'disabled' crashes the runtime.
 */
const DEFAULT_CHUNK_FRAMES = 1000
const DEFAULT_CACHE_MODE = 'simple'

interface GpuNavigator {
  gpu?: { requestAdapter(): Promise<unknown> }
}

/** Whether this worker can run WebGPU (an adapter, not just the API). */
export async function webGpuAvailable(): Promise<boolean> {
  const gpu = (navigator as GpuNavigator).gpu
  if (!gpu) return false
  try {
    return (await gpu.requestAdapter()) !== null
  } catch {
    return false
  }
}

/** Loads the model and returns the engine; the session lives as long as the worker. */
export async function createBeatThis(options: BeatThisOptions = {}): Promise<BeatEngine> {
  const model = new Uint8Array(await (await fetch(modelUrl)).arrayBuffer())
  const session = await ort.InferenceSession.create(model, {
    executionProviders: [
      {
        name: 'webgpu',
        storageBufferCacheMode: options.storageBufferCacheMode ?? DEFAULT_CACHE_MODE,
      },
    ],
    // 'basic' instead of 'all': about 60 MB less in the renderer for a few % of speed (M2b memory).
    graphOptimizationLevel: 'basic',
  })
  return new BeatThisEngine(
    BEAT_THIS_ID,
    async (spect, frames) => {
      const out = await session.run({
        spect: new ort.Tensor('float32', spect, [1, frames, MEL_BANDS]),
      })
      return {
        beat: (await out.beat!.getData()) as Float32Array,
        downbeat: (await out.downbeat!.getData()) as Float32Array,
      }
    },
    options.chunkFrames ?? DEFAULT_CHUNK_FRAMES,
  )
}
