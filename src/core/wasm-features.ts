/**
 * WebAssembly feature detection, shared by the system check and later by engine selection.
 * Platform-neutral: works on the main thread, in workers and in Node.
 */

/** Smallest valid module using a SIMD instruction (same probe as the wasm-feature-detect library). */
const SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15,
  253, 98, 11,
])

export interface WasmFeatures {
  wasm: boolean
  simd: boolean
  /** Shared memory is usable: needs SharedArrayBuffer, which needs cross-origin isolation in browsers. */
  threads: boolean
}

export function detectWasmFeatures(): WasmFeatures {
  const wasm = typeof WebAssembly === 'object' && typeof WebAssembly.validate === 'function'
  return {
    wasm,
    simd: wasm && WebAssembly.validate(SIMD_PROBE),
    threads: wasm && typeof SharedArrayBuffer === 'function',
  }
}
