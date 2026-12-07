# Spike note: Pixel 6 Pro system check (M0)

**Date:** 2026-12-07 · **Device:** Google Pixel 6 Pro (raven), Android 17, Android System WebView 158.0.8127.92
**Build:** Pulse debug APK (Capacitor 9.1.0), app served from `https://localhost/`
**Method:** the in-app system check (`src/app/diagnostics.ts`), read through the WebView DevTools protocol (`adb forward` + `chrome://inspect` socket)

## Results

| Area | Check | Result |
|---|---|---|
| Platform | Runtime | Android app (Capacitor) |
| Compute | Module worker | yes |
| | WASM SIMD (main thread / worker) | yes / yes |
| | OffscreenCanvas in worker | yes |
| | CPU threads (`hardwareConcurrency`) | 8 |
| | `crossOriginIsolated` (page / worker) | **no / no** |
| | SharedArrayBuffer | **no** |
| Audio | AudioWorklet | yes |
| | WebCodecs `AudioDecoder` | yes |
| | Output sample rate | 48 000 Hz |
| | Base latency | 2.7 ms |
| Storage | Quota / used | 10 GB / 0 B |
| | Persistent storage granted | no (not requested yet) |
| | OPFS | yes |
| | `showSaveFilePicker` present | yes (whether it opens a usable dialog in the WebView is unverified) |
| Codecs (`canPlayType`, hint only) | MP3, AAC/M4A, OGG Vorbis, Opus, FLAC | probably |
| | WAV | maybe |
| | AIFF | **no** |

## Conclusions

- **S3 (threading model): answered.** The WebView is not cross-origin isolated, so there is no SharedArrayBuffer. Capacitor 9.1's local server (`WebViewLocalServer`) sends no COOP/COEP headers and has no setting for them. Getting them would need a native `WebViewClient` override, which we're not pursuing. Decision: time-stretching runs inside the AudioWorklet (SPEC §6.5). Dev, preview and e2e are now non-isolated by default (`PULSE_COI=1` to opt in), so they match the APK.
- **S1 prerequisites met:** module workers and WASM SIMD work in workers. Essentia's embind glue needs runtime code generation, so it must load as a URL-loaded worker (SPEC §6.4).
- **S4 (codecs), preliminary:** everything except AIFF is likely decodable by the platform. AIFF needs its own decoder; it is simple PCM, so a small parser is enough. `canPlayType` is only a hint: S4 still has to run `decodeAudioData` on real files.
- **Output runs at 48 kHz**, while analysis runs at 44.1 kHz. Playback and export have to handle the sample-rate conversion explicitly (M4/M5).
- **M5 saving:** `showSaveFilePicker` exists in the WebView, but the plan keeps Capacitor Filesystem plus the Share sheet on Android until a save dialog is shown to work there.
