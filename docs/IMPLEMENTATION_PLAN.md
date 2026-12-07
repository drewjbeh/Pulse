# Pulse — Implementation Plan

**Status:** v1 · 2026-12-07 · based on [SPEC.md](SPEC.md) v0.4

## 0. Principles

1. **Build a thin end-to-end slice first, then deepen it.** Get one file from import through click to export before polishing any single stage. The benchmark needs the end-to-end prototype.
2. **Reduce risk early.** Everything uncertain (Essentia in the Android WebView, time-stretching on the Pixel, codec coverage) is tested in M0, before features depend on it.
3. **Keep core logic pure.** Analysis, BeatMap operations, rendering and encoders are plain TypeScript with no DOM access. The same code then runs in Web Workers, in Node (the benchmark) and in Vitest.
4. **Test on the device continuously.** Every milestone ends with a check on the Pixel 6 Pro, not just on desktop.
5. **Record decisions in SPEC.md §12** as they are made.

## 1. Repository layout

```
Pulse/
├─ docs/                      SPEC.md, IMPLEMENTATION_PLAN.md, bench reports
├─ src/
│  ├─ app/                    Svelte 5 UI (screens, components, stores)
│  ├─ core/                   pure TS, no DOM; runs in worker, Node and Vitest
│  │  ├─ audio/               decode adapters, resample, downmix, WAV encoder
│  │  ├─ analysis/            BeatEngine interface, essentia-engine, post-processing:
│  │  │                       tempo-candidates, downbeat heuristic, grid-fit, mode-suggest
│  │  ├─ beatmap/             types, edit commands, undo stack, (de)serialization
│  │  ├─ click/               click synthesis and sample placement
│  │  └─ export/              mix renderer, limiter, MIDI, CSV, Audacity labels, naming
│  ├─ workers/                analysis.worker, export.worker, peaks.worker
│  ├─ playback/               AudioWorklet processor + controller (stretch, click, loop)
│  ├─ storage/                IndexedDB (sessions) + OPFS (audio)
│  └─ platform/               save/share/open-with: web vs Capacitor implementations
├─ public/clicks/             click samples (self-made or CC0)
├─ bench/                     dataset scripts, Node runner, Python mir_eval scoring
├─ tests/                     Playwright e2e; fixtures/ (synthetic audio generators)
├─ android/                   Capacitor-generated project
└─ capacitor.config.ts, vite.config.ts, package.json
```

**Tooling:** pnpm, Vite, Svelte 5, TypeScript (strict), ESLint and Prettier, Vitest, Playwright, vite-plugin-pwa, Capacitor. Git from M0.

## 2. Milestones

Sizes are relative: S = a few sessions, M = about a week of focused work, L = more than that.

---

### M0 — Foundations and risk-reduction spikes · **M**

**Setup**
- ✅ `git init`. Scaffold Vite + Svelte 5 + TS. Set up lint, format, Vitest and Playwright.
- Toolchain on this Mac: ✅ done with `scripts/setup-android.sh` (JDK 21, Android SDK platform 37.0 + build-tools 37.0.0, platform-tools, pnpm). Run `source scripts/env.sh` before Gradle or `adb` commands.
- ✅ Initialize Capacitor (Android). Build a debug APK and install it on the **Pixel 6 Pro** over USB. Confirm `chrome://inspect` debugging works.
- ✅ Add the PWA manifest and service worker. Confirm the app loads offline (e2e test, plus `scripts/check-precache.mjs` after every build).

**Spikes** (each answers one question and produces a short note in `docs/spikes/`)

| Spike | Question | Pass criterion |
|---|---|---|
| S1 Essentia.js | Does `essentia.js` load in a Vite-bundled module worker, in the browser and in the APK WebView? Does it expose `RhythmExtractor2013` (multifeature and degara)? How long does a 4-minute song take on the Pixel? What is the highest `maxTempo` it accepts (FR-A8)? | ✅ **Answered 2026-12-07:** works in Chromium, WebKit and the APK. Offline analysis is verified by e2e in Chromium; the APK serves its files locally; WebKit offline is not tested. A 4-minute song takes 10.9 s on the Pixel (multifeature) or 1.8 s (degara). `maxTempo` accepts up to 250, but Essentia can't track a pulse above about 200 BPM, and with the default range it counts drums at half tempo from about 165 BPM. Pulse doubles them (FR-A8). **Open for M2:** multifeature needs 1.08 GB for a 15-minute song, against a 600 MB limit. See `docs/spikes/2026-12-07-s1-essentia.md` |
| S2 Time-stretch | Signalsmith Stretch vs Rubber Band (WASM): quality at 50–75% speed, CPU use on the Pixel inside an AudioWorklet. CSP traps (from the scaffold review): Signalsmith loads its worklet from a blob: URL by default, so set `SignalsmithStretch.moduleUrl` to a same-origin `?url` import. Rubber Band's embind code calls `new Function`, which only shows up later as a `processorerror` and then silence. Run the comparison from a separate spike page with its own CSP and listen for `processorerror`. Shipping Rubber Band would mean adding `'unsafe-eval'` | No dropouts at 50% on the Pixel. **Decides D6** |
| S3 Threading model | Is `crossOriginIsolated` (needed for SharedArrayBuffer) available in the Capacitor WebView? | ✅ **Answered 2026-12-07: no.** The Pixel reports `crossOriginIsolated = false`, and Capacitor 9.1's local server has no setting for COOP/COEP headers. Stretching runs **in the worklet** (SPEC §6.5). See `docs/spikes/2026-12-07-pixel-6-pro-system-check.md` |
| S4 Codec matrix | WAV, MP3, M4A, OGG, Opus, FLAC and AIFF × Chrome desktop, Firefox, Safari and the Pixel WebView | Matrix recorded. Error messages planned for the gaps |
| S5 MP3 encoder | `wasm-media-encoders` (LAME) vs `lamejs`: speed in a worker on the Pixel | Pick one |

**Exit:** the APK runs on the Pixel and works offline; D6 decided; spike notes written.

---

### M1 — End-to-end prototype (vertical slice) · **M**

Goal: on desktop and the Pixel, *open a song → get a click → hear it → export a WAV*. The UI is basic.

- **Import:** file picker → `decodeAudioData` in the main thread, with a WebCodecs fallback → transfer to a worker → downmix and **resample to 44.1 kHz mono** for analysis.
- **Analysis worker:** `EssentiaEngine` implements `BeatEngine` (done in S1). The app terminates the worker after each analysis, because the WASM heap never shrinks (S1). Post-processing produces the BeatMap:
  - tempo candidates from Essentia's estimates;
  - **pulse-level consistency** (FR-A9);
  - **Fixed-grid fit** (least squares) with **tempo change points**, and **mode suggestion**;
  - **downbeat heuristic v1**: beat-synchronous low-band energy (adaptive weight), **snare backbeat**, onset strength and chroma change; meters {2, 3, 4} × phase; meter confidence;
  - accent default and **beats-only** fallback.
- **Click renderer:** samples placed at exact sample offsets, accent on or off, subdivisions.
- **Playback v0:** two `AudioBufferSourceNode`s (music and a pre-rendered click) started together at 100% speed. This is temporary until M4.
- **Export v0:** click / mix / split → WAV 16-bit in the export worker → download.
- **Minimal UI:** open, stage indicator, BPM and meter readout, Fixed/Follow toggle, accent switch, play/stop, export.
- **Tests:**
  - synthetic fixtures (generated pulse trains at known BPM, with drift, accented 3/4 and 4/4) as unit tests for grid-fit, mode-suggest, the downbeat heuristic and click placement;
  - golden-file tests for the WAV encoder.

**Exit:** on the Pixel, a real song gives an audibly correct click mix, exported as WAV.

---

### M2 — Benchmark, gate A (public data and speed) · **S–M**

- `bench/datasets/`: scripts that fetch and arrange Ballroom, GTZAN-Rhythm, Hainsworth and SMC (audio plus annotations), local only and gitignored.
- `bench/run.ts`: Node runner that uses the **same `core/analysis` code** as the worker → `results/<engine>/<track>.json`. It runs both `multifeature` and `degara`.
- `bench/score.py` (venv, `mir_eval`): beat F, CMLt/AMLt, Acc1/Acc2, downbeat F → a Markdown report broken down by dataset and genre, saved to `docs/bench/`.
- `bench.html` in the app (started in S1): analyzes synthetic 1-, 4-, 8- and 15-minute tracks and chosen files. It logs per-stage timings and peak heap. Run it in the APK on the Pixel. Extend it with the post-processing stages and real files.
- **Comparisons:** `multifeature` vs `degara` on real music, and `maxTempo` 208 vs 250 (S1 found no benefit from 250 on synthetic drums). Also check the ×2 midpoint doubling on fast songs from about 165 BPM, and whether a cue such as onset density can tell when to suggest it (FR-A8).
- **Gate A:** beat F ≥ 0.85 (Ballroom + GTZAN), Acc2 ≥ 95%, 4-minute analysis ≤ 15 s, 15-minute song completes in < 600 MB.

**Branches**
- **Pass:** continue to M3.
- **Speed or memory fails:** optimization loop (windowed analysis, degara for long songs, a SIMD build of Essentia), then re-run. S1 already shows the memory check failing for multifeature: 1.08 GB for 15 minutes. Windowed analysis comes first; measure how much accuracy it loses at the window seams.
- **Accuracy fails:** **M2b ONNX spike** (export *Beat This!*, add an `OnnxEngine`, re-benchmark). This adds roughly an M-size milestone.

---

### M3 — Editor, then gate B (personal set) · **L**

- **Waveform:** peaks computed in a worker at several zoom levels; Canvas rendering; zoom and scroll (pinch and wheel); playhead; bar or beat ruler; beat markers with downbeats emphasized.
- **Global fixes:** ×½, ×2 (whole song **or selected range**), tempo-candidate chips, direct BPM entry, offset nudge, downbeat shift ±1, meter picker (including *none*), Fixed/Follow toggle, tap tempo and re-analyze.
- **Per-beat editing:** drag, add, delete; re-fit a range as a grid; split into sections with their own meter and BPM; `userEdited` beats are kept through re-analysis.
- **Undo/redo:** a command stack (≥ 100 steps). Every edit is a pure `core/beatmap` command with unit tests.
- **Click panel:** sound, accent switch, levels, subdivision.
- **Gate B:**
  - you collect **~40 songs** following the mix in spec §9.1 (metal, rock/indie, punk, prog) and correct them in the editor → export JSON ground truth;
  - run the benchmark on the personal set: beat F ≥ 0.85, downbeat F ≥ 0.60, ≥ 90% usable with ≤ 1 global fix;
  - tune the meter-confidence threshold;
  - downbeat failure → improve the heuristic once, otherwise rely on the accent switch and the beats-only fallback (spec §9.2).

---

### M4 — Practice playback engine · **M–L**

- Replace playback v0 with the **AudioWorklet engine** (its architecture follows S3):
  - the music is time-stretched with the D6 library at 50–125% speed;
  - the **click is synthesized inside the worklet** from the BeatMap scaled by `1/speed`, never stretched;
  - stretch latency is compensated in the playhead and the click scheduling.
- **Loop:** bar-snapped (beat-snapped when beats only), with seamless wraparound for both music and click.
- **Count-in:** bars, or beats when beats only, at the current speed.
- **Transport UI and shortcuts:** play/pause, loop, speed ±5%.
- **Sync test:** render through the worklet offline, cross-correlate the click onsets against expected times; assert an error ≤ 5 ms at 50%, 75% and 100%.

**Exit:** no dropouts at 50% speed on the Pixel (NFR-5).

---

### M5 — Full export · **M**

- **Chunked renderer** (10 s blocks) with mix gains, split-stereo routing and a peak limiter.
- **Practice-speed export:** offline stretching in the export worker with the same library and settings as playback; click at `t / speed`; speed in the file name.
- **Range:** full song or loop. Optional count-in pre-roll. Sample rate: source, 44.1 or 48 kHz.
- **Formats:** WAV 16/24-bit, **MP3** (S5 choice; 128–320 kbps).
- **Data exports:**
  - MIDI Type 1: tempo map, time signature (omitted when beats only), click on channel 10 with accent velocity;
  - CSV, Audacity labels, JSON.
- **Saving:** File System Access API with a download fallback on desktop; Capacitor Filesystem plus the Share sheet on Android.
- **Tests:**
  - MIDI round-trip parsed with a reference parser;
  - export ≡ playback check (the offline render of a section matches the worklet output within tolerance);
  - NFR-4 timings on the Pixel.

---

### M6 — Sessions and storage · **S–M**

- IndexedDB (sessions, BeatMaps, settings) and OPFS (audio copy). Autosave, debounced, after each edit.
- Home screen session list: rename, delete, last opened, BPM and meter.
- Storage-usage display and quota warning. Save without audio and relink the file on open.
- Schema `version` and a migration hook.

---

### M7 — Android integration, offline hardening, polish · **M**

- **Android intents:** "Open with Pulse" and the share target. This needs an intent filter plus a small Capacitor plugin, either a community one or our own.
- **Offline:**
  - full precache, including the Essentia WASM, stretch WASM, encoder and click samples;
  - CSP `connect-src 'self'`;
  - a **Playwright test that fails on any external request**;
  - a test in airplane mode on the Pixel.
- **Performance pass** against every NFR on the Pixel. The bench report is updated.
- **UX polish:** dark theme, large touch targets, keyboard operation, ARIA labels, error states (unsupported codec, file too long, quota).
- **Release:** signed release APK (sideloaded), installable PWA build, README with build and install steps.

**Exit = v1 done:** every FR and NFR in the spec is checked off on desktop and the Pixel.

## 3. Order and dependencies

```
M0 ─► M1 ─► M2 ─┬─► M3 ─► M4 ─► M5 ─► M7
                └─(fail)─► M2b ONNX ─┘        M6 can run alongside M4/M5 (only needs M3's data model)
```

The critical path is M0 → M1 → M2. They answer the two big unknowns (Essentia's quality and speed, time-stretch on the Pixel) before most of the UI work begins.

## 4. Testing strategy

| Layer | Tool | What |
|---|---|---|
| Core logic | Vitest | grid-fit, mode-suggest, downbeat heuristic, tempo candidates, edit commands and undo, click placement, encoders, MIDI. **Synthetic audio fixtures** with known ground truth |
| Accuracy | bench (Node + mir_eval) | Gates A and B, then a regression check (fails if accuracy drops by more than 1 pp) |
| Audio sync | Offline worklet render + onset cross-correlation | Click-to-music error ≤ 5 ms at every speed |
| E2E | Playwright (Chromium, Firefox, WebKit) | Import → analyze → edit → export flows; offline (no external requests) |
| Device | Manual checklist + `bench.html` on the Pixel (`https://localhost/bench.html` in the APK) | Per milestone exit |

## 5. What I need from you

| When | What |
|---|---|
| M0 | Enable USB debugging on the Pixel 6 Pro and connect it (the toolchain is installed) |
| M0 | OK to `git init` this folder (and optionally a private GitHub remote) |
| M1 | Audio files for the six seed songs (*Laid to Rest*, *Ruin*, *Bloodmeat*, *Still Take You Home*, *Nomad*, *Master of Puppets*) in `bench/personal/`, for first listening tests |
| M3 | About 34 more songs to complete the ~40-song personal set (spec §9.1 mix), for gate B. You'll correct them in the editor, which takes about 2–3 min per song |
| Any | Click sounds: are self-made or synthesized clicks OK, or do you have samples you like? |

## 6. Risks to the plan

| Risk | Effect on the plan |
|---|---|
| essentia.js is old (last release 2021) and may not bundle cleanly with Vite or run in module workers | ✅ Resolved by S1: it works as a URL-loaded module worker in the browser and the APK. Its memory use on long songs is the remaining risk (M2) |
| Time-stretch WASM quality or CPU use is not good enough on the Pixel | S2 compares two libraries. Last resort: a lower-quality mobile preset |
| SharedArrayBuffer is unavailable in the WebView | S3. Stretching in the worklet avoids the need for it |
| Gate A fails on accuracy | Adds M2b (~1 M) before M3 |
| Android "Open with" needs custom native code | Contained to M7. The file picker works regardless |
