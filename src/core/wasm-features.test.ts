import { describe, expect, it } from 'vitest'
import { detectWasmFeatures } from './wasm-features'

describe('detectWasmFeatures', () => {
  it('detects WebAssembly and SIMD in Node (which supports both)', () => {
    const features = detectWasmFeatures()
    expect(features.wasm).toBe(true)
    expect(features.simd).toBe(true)
  })
})
