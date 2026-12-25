// Bundles the bench runner for Node with Vite (core modules use extensionless imports, which
// plain Node can't resolve). Output: bench/dist/{run,worker,song,personal}.js. Run `node bench/build.mjs` first.
import { build } from 'vite'

await build({
  configFile: false,
  publicDir: false,
  logLevel: 'warn',
  root: new URL('..', import.meta.url).pathname,
  build: {
    ssr: true,
    outDir: 'bench/dist',
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    rolldownOptions: {
      input: {
        run: 'bench/src/run.ts',
        worker: 'bench/src/worker.ts',
        song: 'bench/src/song.ts',
        personal: 'bench/src/personal.ts',
      },
      external: ['essentia.js', 'onnxruntime-web'],
      // Shared chunks next to the entries: modules find the repo root from their own location.
      output: { format: 'es', entryFileNames: '[name].js', chunkFileNames: '[name].js' },
    },
  },
})
