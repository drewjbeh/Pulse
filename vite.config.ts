/// <reference types="vitest/config" />
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

/**
 * Cross-origin isolation (COOP/COEP) enables SharedArrayBuffer. It is OFF by default because the
 * Android app can't have it: Capacitor's local server sends no COOP/COEP and has no setting for
 * them (measured on the Pixel 6 Pro: crossOriginIsolated = false). Keeping dev, preview and e2e
 * non-isolated means code that silently depends on SharedArrayBuffer fails locally first.
 * Opt in for experiments with PULSE_COI=1.
 */
const crossOriginIsolation = process.env['PULSE_COI']
  ? { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }
  : {}

export default defineConfig({
  plugins: [
    svelte(),
    VitePWA({
      // 'prompt', not 'autoUpdate': a new version must never reload the page mid-practice.
      registerType: 'prompt',
      // Registered from src/platform/service-worker.ts, which skips it inside the Android app.
      injectRegister: false,
      pwaAssets: { config: true, overrideManifestIcons: true },
      manifest: {
        name: 'Pulse — smart metronome',
        short_name: 'Pulse',
        description: 'Offline smart metronome: finds the beat in a song and builds a click track.',
        theme_color: '#0b0d12',
        background_color: '#0b0d12',
        display: 'standalone',
        orientation: 'any',
        start_url: '/',
        scope: '/',
        categories: ['music', 'utilities'],
      },
      workbox: {
        // Everything the app needs offline: code (incl. .mjs worklet modules), WASM, click samples,
        // models and data. scripts/check-precache.mjs fails the build if any file is left out.
        // Not *.webmanifest: the plugin precaches its generated manifest itself, and a second
        // entry with a different revision makes Workbox throw while the service worker starts.
        globPatterns: [
          '**/*.{js,mjs,css,html,svg,png,ico,woff2,wasm,onnx,bin,json,wav,mp3,ogg,flac}',
        ],
        // Essentia.js and later WASM/model files exceed Workbox's 2 MiB default.
        maximumFileSizeToCacheInBytes: 32 * 1024 * 1024,
        navigateFallback: 'index.html',
        // The page of the very first visit too: what it loads later (the stretcher) would
        // otherwise need the network until it is reloaded.
        clientsClaim: true,
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  server: { headers: crossOriginIsolation },
  preview: { headers: crossOriginIsolation },
  build: {
    rolldownOptions: {
      // bench.html: benchmark page for spike S1 and the M2 gate. stretch.html: time-stretch
      // comparison for spike S2. codecs.html: codec matrix for spike S4. mp3.html: MP3 encoders for
      // spike S5. beatthis.html: Beat This! speed (M2b). Shipped (also in the APK) so they run on the Pixel, but not linked from the app.
      input: {
        main: 'index.html',
        bench: 'bench.html',
        stretch: 'stretch.html',
        codecs: 'codecs.html',
        mp3: 'mp3.html',
        beatthis: 'beatthis.html',
      },
      onLog(level, log, handler) {
        // Essentia's Emscripten build has Node-only branches (require('fs'), `module`) that never
        // run in a worker; their bundler warnings are expected (spike S1). Others still show.
        if (`${log.id ?? ''} ${log.message}`.includes('essentia-wasm.es.js')) return
        handler(level, log)
      },
    },
  },
  worker: { format: 'es' },
  test: {
    include: ['src/**/*.test.ts', 'bench/src/**/*.test.ts'],
    environment: 'node',
  },
})
