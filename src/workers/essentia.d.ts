// Type declarations for the essentia.js ES builds (the package ships no types for these paths).

declare module 'essentia.js/dist/essentia-wasm.es.js' {
  /** Emscripten module object; instantiated synchronously when the module is imported. */
  export const EssentiaWASM: { HEAPU8: Uint8Array }
}

declare module 'essentia.js/dist/essentia.js-core.es.js' {
  type EssentiaLike = import('../core/analysis/essentia-engine').EssentiaLike
  const Essentia: new (
    wasm: unknown,
    isDebug?: boolean,
  ) => EssentiaLike & {
    delete(): void
    shutdown(): void
  }
  export default Essentia
}
