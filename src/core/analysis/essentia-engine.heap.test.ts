import { createRequire } from 'node:module'
import { expect, it } from 'vitest'
import { renderDrumTrack } from '../audio/synth'
import { EssentiaEngine, type EssentiaLike } from './essentia-engine'

// An integration check that delete() really frees the embind vectors on the real WASM; the
// fake-Essentia tests in essentia-engine.test.ts check each delete() on every path.
// It has its own file so it starts from a fresh heap, and it runs enough analyses that the leaked
// input vectors alone would exceed the whole heap, so a leak can't hide in free space.

interface EssentiaUmd {
  EssentiaWASM: { HEAPU8: Uint8Array }
  Essentia: new (wasm: unknown) => EssentiaLike
}
const { EssentiaWASM, Essentia } = createRequire(import.meta.url)('essentia.js') as EssentiaUmd

it('does not grow the WASM heap over repeated analyses', { timeout: 60_000 }, async () => {
  const track = renderDrumTrack({ bpm: 120, durationSec: 30 })
  const engine = new EssentiaEngine(new Essentia(EssentiaWASM), 'degara')
  const signal = new AbortController().signal

  await engine.analyze(track.samples, { signal }) // the first run may grow the heap once
  const before = EssentiaWASM.HEAPU8.byteLength
  const runs = Math.ceil(before / track.samples.byteLength) + 1
  for (let i = 0; i < runs; i++) await engine.analyze(track.samples, { signal })
  expect(EssentiaWASM.HEAPU8.byteLength).toBe(before)
})
