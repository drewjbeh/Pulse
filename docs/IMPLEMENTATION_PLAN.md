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
| S2 Time-stretch | Signalsmith Stretch vs Rubber Band (WASM): quality at 50–75% speed, CPU use on the Pixel inside an AudioWorklet | ✅ **Answered 2026-12-08: D6 = Rubber Band R2.** Both libraries run under the unchanged CSP: Signalsmith via `SignalsmithStretch.moduleUrl`; Rubber Band via rubberband-wasm's C API, with no `'unsafe-eval'`. On the Pixel with `'playback'` buffers, Rubber Band R2 and Signalsmith play 50% and 75% without dropouts, apart from an early hiccup that was mostly Rubber Band's one-block priming (now spread out). Rubber Band sounded distinctly better in the listening test. R3 is too heavy for the phone. See `docs/spikes/2026-12-08-s2-time-stretch.md` |
| S3 Threading model | Is `crossOriginIsolated` (needed for SharedArrayBuffer) available in the Capacitor WebView? | ✅ **Answered 2026-12-07: no.** The Pixel reports `crossOriginIsolated = false`, and Capacitor 9.1's local server has no setting for COOP/COEP headers. Stretching runs **in the worklet** (SPEC §6.5). See `docs/spikes/2026-12-07-pixel-6-pro-system-check.md` |
| S4 Codec matrix | WAV, MP3, M4A, OGG, Opus, FLAC and AIFF × Chrome desktop, Firefox, Safari and the Pixel WebView | ✅ **Answered 2026-12-08** (`docs/spikes/2026-12-08-s4-codecs.md`). 50 marker fixtures, 13 long files and the six seed songs, run in Chrome, Chromium, WebKit and the Pixel APK (Firefox from research only: Playwright's Firefox won't start on macOS 27). Everything decodes except **AIFF** (Chrome, WebView, Firefox) and **ALAC** (all but Safari); every failure is the same `EncodingError`. The seed songs decode identically to ffmpeg everywhere (0.00 ms). Offsets of up to ±26 ms for some MP3s, HE-AAC and raw ADTS. **On the Pixel, `decodeAudioData` of a 15-minute file peaks at +640 to +1 480 MB, failing NFR-6** → streaming decode for long files (D9, proposed). WebKit decodes long AAC in roughly quadratic time (about 73 s for 15 min) | Matrix recorded; plan for the gaps: WAV/AIFF parsed by Pulse, ALAC and other failures get errors that name the format (own sniffing), truncation and hang checks, streaming decode |
| S5 MP3 encoder | `wasm-media-encoders` 0.7 (LAME WASM) vs `@breezystack/lamejs` (pure JS): speed in a worker on the Pixel for 4- and 30-minute encodes at V2 VBR and 320 CBR. Decode the result back to measure the start offset, compared with the `lame` CLI. `wasm-media-encoders` probably writes no Xing/LAME gapless header, which shifts a click-only MP3 by about 25 ms: either write the header ourselves or recommend WAV for click-only exports. **Also decode the result in WebKit, short and long, mono and stereo:** S4 found WebKit places some ffmpeg-made MP3s one frame (26 ms) early and ignores the gapless header on mono MP3s, cause unknown | ✅ **Answered 2026-12-10** (`docs/spikes/2026-12-10-s5-mp3.md`). wasm-media-encoders, lamejs and Mediabunny's encoder, round-tripped in Chrome, WebKit and the Pixel WebView. No browser LAME build writes a correct gapless tag; **Pulse's own tag (`mp3-tag.ts`) makes every engine exact** (0.00 ms, exact length), matching the `lame` CLI's tag. **WebKit's one-frame shift is a WebKit bug** hitting about 1 in 170 MP3s from any encoder (padding over a frame, last frame alone in a ~2 s block); fixed by up to 12 ms of trailing silence (`webkitShiftTail`). Pixel: Mediabunny 43×, wasm-media-encoders 31× (V2 44×), lamejs 16× real time (a 4-minute song in 5.6 / 7.6 / 14.3 s); desktop about 2.5× faster. **Pick (D10, proposed): wasm-media-encoders**; switch to Mediabunny's encoder in M5 if D9 adopts Mediabunny |

**Exit:** the APK runs on the Pixel and works offline; D6 decided (✅ Rubber Band R2); spike notes written.

---

### M1 — End-to-end prototype (vertical slice) · **M**

Goal: on desktop and the Pixel, *open a song → get a click → hear it → export a WAV*. The UI is basic.

- **Import** (S4, SPEC §6.3):
  - ✅ **streaming-decode prototype on the Pixel** (D9), done 2026-12-10 (`docs/spikes/2026-12-10-m1-streaming-decode.md`):
    - built: decode worker (Mediabunny + WebCodecs), `DecodeSink`, streaming resampler and gapless readers;
    - results: sample-exact against `decodeAudioData` in Chromium and the WebView, ffmpeg-exact on the seed songs everywhere; 15-minute files at +390 to +475 MB on the Pixel;
    - **D9 decided: hybrid**: stream Opus from 3 min, AAC/M4A from 4, other compressed formats from 5 (measured on the Pixel), and AAC on WebKit; `decodeAudioData` below that. The integrated import re-measures the thresholds;
  - ✅ WAV and AIFF/AIFF-C read by Pulse's own parser (`core/decode/pcm.ts`: integer, float, µ-law/A-law); `decodeAudioData` for short files and as the fallback; routing in `core/decode/route.ts`, the whole import in `app/import.ts` (2026-12-10);
  - ✅ format sniffing from the first bytes, so errors name the format (ALAC, unknown, damaged, not audio); a check of the length before decoding (header or `<audio>` metadata) and after (truncation); a decode timeout (30 s without progress). Desktop: Chrome and WebKit import every fixture exactly except the file-inherent cases; error fixtures from `scripts/decode-matrix/error-fixtures.mjs`. Pixel (2026-12-10, `MODE=import scripts/decode-matrix/pixel.mjs`): every fixture and error file behaves as in desktop Chrome; memory led to lower thresholds (Opus 3, AAC 4, others 5 min) and to NFR-6 being missed by up to 60 MB for 15-minute MP3/Opus (SPEC §11);
  - then transfer to the analysis worker.
- **Analysis worker:** `EssentiaEngine` implements `BeatEngine` (done in S1). The app terminates the worker after each analysis, because the WASM heap never shrinks (S1). ✅ Post-processing produces the BeatMap (`core/analysis/post/`, 2026-12-10; synthetic tests, and Essentia end to end on synthetic 4/4 and 3/4; weights and thresholds tuned in M2/M3):
  - tempo candidates from Essentia's estimates;
  - **pulse-level consistency** (FR-A9);
  - **Fixed-grid fit** (least squares) with **tempo change points**, and **mode suggestion**;
  - **downbeat heuristic v1**: beat-synchronous low-band energy (adaptive weight), **snare backbeat**, onset strength and chroma change; meters {2, 3, 4} × phase; meter confidence;
  - accent default and **beats-only** fallback.
- ✅ **Click renderer:** samples placed at exact sample offsets, accent on or off, subdivisions (`core/click/`: Fixed-grid and Follow beats, four synthesized sounds, chunked rendering).
- ✅ **Playback v0:** the music as one `AudioBufferSourceNode`, the click as short buffers started on the audio clock a second ahead (`app/player.ts`; no 159 MB pre-rendered click for long songs). 100% speed; temporary until M4.
- ✅ **Export v0:** click / mix / split → WAV 16-bit in the export worker (`core/export/`, peak-scaled so it never clips) → save dialog or download; the APK writes to its cache in pieces and opens the share sheet.
- ✅ **Minimal UI:** open (picker or drop), stage indicator, BPM and meter readout, Fixed/Follow toggle, accent switch, subdivision, sound, volumes, play/stop, export. e2e: `tests/e2e/song.spec.ts` (synthetic groove: open → 4/4 at its tempo → play → export).
- **Tests:**
  - synthetic fixtures (generated pulse trains at known BPM, with drift, accented 3/4 and 4/4) as unit tests for grid-fit, mode-suggest, the downbeat heuristic and click placement;
  - golden-file tests for the WAV encoder.

**Exit:** on the Pixel, a real song gives an audibly correct click mix, exported as WAV.

**✅ Exit met 2026-12-11:** on the Pixel, the user played a few of their songs with the click and exported a mix; the click sounds right and the export works.

Carried into M2/M3:
- **Intros before the drums** (heard in *Laid to Rest*): the click is a bit off there. In Fixed mode the section grid could be extended back from where the tracking becomes steady. In Follow mode the click could start at the first confidently tracked beat, or show the intro as low confidence.
- **Downbeat phase** (beat 1 vs 3) is often unclear on dense mixes. ✅ Q15 decided and built 2026-12-11: separate meter and phase confidences, so a clear 4/4 keeps its bars with the accent off (bars on 4 of 6 seed songs, was 2). Still to tune: the phase itself (3 of those 4 have an unclear downbeat) and the 0.5 threshold (2 songs sit at 0.44 and 0.47).
- **Fixed/Follow:** 5 of 6 seed songs are suggested Follow; check the thresholds against ground truth.
- **NFR-6** is missed by up to 60 MB for 15-minute MP3/Opus (SPEC §11).

---

### M2 — Benchmark, gate A (public data and speed) · **S–M**

**Status 2026-12-11** (`docs/bench/2026-12-11-m2-gate-a.md`): datasets, runner and scoring built; Ballroom + GTZAN (1 683 tracks) run with both methods. **Gate A accuracy fails** (beat F 0.79–0.80, Acc2 92–94%), mostly from tempo octaves (perfect octave choice: 0.88). `degara` is as accurate as `multifeature` and 5× faster. Open: the speed and memory half on the Pixel, and the branch decision (M2b ONNX spike or an octave cue first).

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
  - **2026-12-11: taken and adopted** (the user chose it, then `small0` as the engine; `docs/bench/2026-12-11-m2b-beat-this.md`). GTZAN beat F 0.885, downbeat F 0.77; integrated with ONNX Runtime's native WebGPU backend (the older `jsep` backend computes wrong logits for this model). Pixel: 12–13 s analysis for 4 minutes, 17–18 s from opening. Memory work done: 1000-frame chunks and the `simple` buffer cache; **NFR-6 restated (Q16)** as < 1.2 GB renderer and < 1.1 GB app process for 15 minutes (measured 1 100 / 1 041 MB). ✅ The engine warms up when the app opens and when the user reaches for a file (`app/engine-warmup.ts`): waiting for it after the decode went from 2.4–4.7 s to under 0.2 s on the Pixel (a 4-minute song: open → result about 15–17 s). ✅ Acc2 96.2% since M3's re-tracking (2026-12-13), so gate A passes.

---

### M3 — Editor, then gate B (personal set) · **L**

**Status 2026-12-13:** editor v1 built. ✅ Edit commands in `core/beatmap/edit.ts` (pure, unit-tested) and `EditHistory` (snapshot undo/redo, 200 steps). ✅ Waveform: peaks computed in the analysis worker from the mono copy (`core/waveform/peaks.ts`, 4× levels, 8-bit), Canvas drawing with beat markers, bar ruler, sections, selection and playhead; drag to scroll, pinch or Ctrl + wheel to zoom (`app/editor/Waveform.svelte`). ✅ Tools (`app/editor/EditPanel.svelte`): BPM entry, ×½/×2 on the song or a selection, tempo chips, tap tempo, meter (incl. none), downbeat ±1, nudge (now applied to playback and export), Follow-mode beat drag/add/delete, even out a selection, split sections with their own meter and BPM, FR-A9 restore. ✅ JSON export (BeatMap plus the clicks as played) for gate B. e2e: `tests/e2e/song.spec.ts`. ✅ Pixel check (2026-12-13, driven over the WebView debugger with synthetic touch): pinch, scroll and beat drag work; frames stay at 8.3 ms (120 Hz) while zooming and scrolling a 4-minute song; open → editor 12–14 s. Whole-song view thins bar lines and numbers by zoom (the first build drew every downbeat, a solid wall). ✅ **Re-analyze** (2026-12-13): decodes the file again for the analysis copy only (`analysisOnly`, no second playback copy), with a choice of engine (best available, Beat This!, Essentia) and an optional tap-tempo hint (FR-A6, `core/analysis/post/hint.ts`: Essentia's range ±15%, half the hint over 200 BPM then doubled; Beat This! re-tracked at the level nearest the hint, ×1, ×2/3 or ×3/2 of its own and then ×2/×½). The result is one undo step; edited beats, the nudge and the tempo mode are kept (FR-E6). Re-analysis memory on the Pixel, 15-minute MP3: 1 394 MB in the renderer with the player's float buffer kept (over NFR-6); the player now drops it while re-analysis runs and rebuilds it on the next play (`Player.releaseAudio`; playback pauses meanwhile): renderer 1 045 MB, app 1 023 MB (open: 972 / 1 009 MB). ✅ **Re-tracking for Beat This!** (2026-12-13, after your listening on *Laid to Rest* and *Nomad*; `docs/bench/2026-12-13-m3-retrack.md`):
  - What changed: dynamic programming over the model's activation and a drum envelope from its mel spectrogram, plus a bar tracker over its downbeat activation (`core/analysis/post/retrack.ts`, `bars.ts`).
  - Result: no more double or triple clicks, and steady bars. GTZAN Acc2 96.2%, **so gate A now passes** (beat F 0.890, downbeat F 0.771).
  - The tap-tempo hint also picks ×2/3 or ×3/2 of the model's level (for triplet feel: *Laid to Rest* with a tapped 140 gives 138.7 BPM). Choosing that level automatically from the drums was rejected on the benchmarks.
  - The bench caches the model's logits (`bench/results/cache/`) and has `--no-retrack` for the old pipeline and `bench/src/song.ts` for one song.
  - The ×2/3 and ×3/2 tempo chips re-track too, without running the model again: the page keeps the analysis (about 0.6 KB per second of audio) and post-processes it with the chip as the hint, 14–16 ms on desktop (`retrackAtTempo` in `core/analysis/post/hint.ts`). Edited beats, the nudge and the mode stay. Other engines' chips still set a Fixed grid.
  - Pixel check (2026-12-13): the chip takes 45–81 ms on the phone. *Nomad*'s hi-hat intro came out at 112 BPM on the phone (a 5-beat run at 4/3 of the beat set the period); short steady runs more than 20% from the song's period no longer count. GTZAN Acc2 96.1%, beat F 0.890.
  - From the first hands-on pass (2026-12-14): a touch on the waveform now moves the playhead unless *Edit beats* is chosen (Touch: Playhead, Edit beats, Select range), since on the phone beats lay too close together to tap between. Each section has its own downbeat ◀ ▶ and ×½ ×2, so a shift after a break (*Laid to Rest*, ~2:19) is a split at the playhead and a shift of the new section.
  - The JSON export (2026-12-24, `core/export/beats-json.ts`) also holds the analysis before any edit and the labels of the edits, so gate B can count songs right as found or after one global fix. For exports from before that, re-run the analysis to compare.
  - Gate B scoring (2026-12-24): put the exports, and their songs under the file names they had in Pulse, in `bench/personal/`, then `pnpm bench:personal`. `bench/src/personal.ts` takes what Pulse found from the export (or analyzes the song again: old exports, or `--rerun` to score the current code) and tries each single global fix with the editor's own commands; `bench/score_personal.py` prints beat F, downbeat F, usability and a line per song. A song is usable if the edits show at most one global fix, or if the clicks as found or after one fix match yours (beat and downbeat F ≥ 0.95 over the whole song). Repeated presses of one control count as one fix. Tested on made-up corrections of the six seed songs.

Open: your own hands-on pass, then gate B.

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

**Status 2026-12-25:** built. ✅ `core/practice/` is the whole engine without Web Audio (timeline, clicks, 16-bit song reader with the loop's seam, Rubber Band, loop snapping, count-in), so its unit tests run it with the real Rubber Band; `playback/practice.worklet.ts` is a thin shell, `app/player.ts` the page's side. ✅ Speed, loop, count-in, shortcuts, saved with the song. ✅ Sync test: clicks to the sample at 50, 75, 85, 100 and 125%; music at −7 / −2 / −1 / 0 / +1 ms on synthetic drums, without drift over minutes; the shipped worklet is rendered offline in Chromium and WebKit (`tests/e2e/practice.spec.ts`). ✅ Onset offset checked on six real songs, the 80 strongest onsets of 30 s each: median +0.3 to +2.4 ms at 50%, −1.2 to +0.1 ms at 75%, so no correction. ✅ **Exit, Pixel 6 Pro:** no underruns (`playbackStats`) while playing: 50% steady, repeated starts, a loop with 16ths and a count-in, ten speed changes, a slider drag, 125%. Longest priming step 1–20 ms, never late. The early hiccup is the WebView's own, when any worklet first runs; it now mostly falls into the silence right after opening a song (SPEC §11). Memory: SPEC §6.5.

- Replace playback v0 with the **AudioWorklet engine** (its architecture follows S2 and S3; SPEC §6.5):
  - one processor of our own, grown from the S2 spike's `rubberband.worklet.ts`. It stretches the music with **Rubber Band R2** at 50–125% speed, scheduled in context time;
  - the **click is synthesized in the same processor** from the BeatMap scaled by `1/speed`, on the same frame count, never stretched;
  - start and seek **prime Rubber Band in paced steps** (one feed every few render quanta) during a short lead-in. Loops wrap inside the input feed;
  - the AudioContext uses `latencyHint: 'playback'` (S2: small buffers drop out on the Pixel);
  - peak memory while moving a 15-minute song into the worklet stays under NFR-6. The song alone is 318–346 MB as floats; keep it as 16-bit, or copy and transfer one channel at a time;
  - optionally offset Rubber Band's early onsets by speed (−7 ms at 50%), after checking it on real music.
- **Start-up hiccup (S2):** retest the early dropout on the Pixel, screen kept on, with paced priming and the real pipeline. Log each start's longest priming step: pacing can't help a step longer than the device's headroom. If it persists, start the graph at the beginning of the count-in.
- **Loop:** bar-snapped (beat-snapped when beats only), with seamless wraparound for both music and click.
- **Count-in:** bars, or beats when beats only, at the current speed.
- **Transport UI and shortcuts:** play/pause, loop, speed ±5%.
- **Sync test:** render through the worklet offline and assert the click onsets within ≤ 5 ms of their expected times at 50%, 75% and 100%. Hold the stretched music to the S2 bounds against the click (`src/core/audio/alignment.ts`, as in `tests/e2e/stretch.spec.ts`).

**Exit:** no dropouts at 50% speed on the Pixel (NFR-5), measured with `AudioContext.playbackStats` underrun counters as in S2.

---

### M5 — Full export · **M**

- **Chunked renderer** (10 s blocks) with mix gains, split-stereo routing and a peak limiter.
- **Practice-speed export:** offline stretching in the export worker with the same library and settings as playback; click at `t / speed`; speed in the file name. S2 measured Rubber Band R2 at about 17.5× real time on the Pixel: a 4-minute song at 50% takes ~27 s, against NFR-4's 15 s. Measure Rubber Band directly in a worker first; if still too slow, stretch the song in two workers that overlap at the seam, or agree a relaxed NFR-4.
- **Range:** full song or loop. Optional count-in pre-roll. Sample rate: source, 44.1 or 48 kHz.
- **Formats:** WAV 16/24-bit, **MP3** (128–320 kbps): wasm-media-encoders in the export worker, Pulse's gapless tag (`addGaplessTag`), and the WebKit tail check (`webkitShiftTail`) from S5. Export ≡ WAV check: the MP3 decodes sample-aligned with the WAV export in Chromium and WebKit.
- **Data exports:**
  - MIDI Type 1: tempo map, time signature (omitted when beats only), click on channel 10 with accent velocity;
  - CSV, Audacity labels, JSON.
- **Saving:** File System Access API with a download fallback on desktop; Capacitor Filesystem plus the Share sheet on Android.
- **Tests:**
  - MIDI round-trip parsed with a reference parser;
  - export ≡ playback check (the offline render of a section matches the worklet output within tolerance);
  - NFR-4 timings on the Pixel.

**Status 2026-12-25:** built (SPEC v0.21); the Pixel check is open. ✅ `core/export/`: `plan.ts` (range, count-in, speed: one timeline for audio and data), `render.ts`, `limiter.ts`, `segments.ts` (stretching in several workers, joined bit for bit), `mp3.ts`, `midi.ts`, `markers.ts`. ✅ Panel with progress and Cancel (`app/ExportPanel.svelte`), save dialog before rendering. ✅ Tests: export ≡ playback to 1e-6 at 50, 75, 100 and 125%; MP3 ≡ WAV aligned to the sample in Chromium and WebKit; MIDI read back with `midi-file`. ✅ Reviewed; 17 findings fixed (loop seam at other speeds and rates, hop pattern at other sample rates, MIDI loop end and tempo map, Cancel and song changes during an export). ✅ Desktop, 4-minute stereo song: WAV 0.4 s (NFR-4: 3 s), MP3 320 kbps 2.6 s, WAV at 50% 3.6 s. ✅ **Pixel check 2026-12-25**, times until the share sheet: 4-minute WAV 1.7 s (NFR-4: 8 s), at 50% 12.7 s (NFR-4: 15 s), 16.8 s if the song plays meanwhile; MP3 320 kbps 6.9 s, at 50% 23 s. Saving had been slower than rendering (8.8 and 26.5 s in all), because Capacitor's bridge takes only base64: `ExportFilePlugin.java` now takes the bytes as binary messages. A 15-minute song peaks at 957 MB in the renderer and 659 MB in the app process while exporting (NFR-6: 1 200 and 1 100). No underruns while playing during an export. The share sheet opens with MIDI, CSV, labels, MP3 and WAV. All seams joined bit for bit. Not settled: how many workers help (runs with a lower reported core count took 13.5–14.0 s, but it isn't known whether the export worker saw that count).

---

### M6 — Sessions and storage · **S–M**

**Status 2026-12-25:** built ahead of M4, so corrections for gate B can't be lost (`core/session/session.ts`, `app/sessions/`, `workers/audio-store.worker.ts`). ✅ Autosave, session list (rename, delete, last opened, BPM, meter), storage use and warning, songs without an audio copy, reopening without a new analysis. Saving is `core/session/autosave.ts`: it retries a failed save and knows whether everything is stored, so the app never drops unsaved edits without asking. The database version and `upgrade` in `store.ts` are the migration hook. OPFS is written in a worker through sync access handles, because Safari 17 has no other way. e2e: `tests/e2e/sessions.spec.ts` (WebKit in a real profile: its ephemeral ones have no OPFS). ✅ Pixel check 2026-12-25 (real file picker, a 14:50 WAV of 157 MB): opening it anew takes 42 s (was 89), picking it again 6.4 s (was 54), opening it from the list 2.9 s; the renderer peaks at 1 150 MB while reopening (was 1 302, NFR-6 allows 1 200). Edits survive Home, Back, a swipe from Recents and a killed app; a half-written audio copy is never used; an APK update keeps all songs. WebView refuses persistent storage, so the hint to export the beats stays.

- IndexedDB (sessions, BeatMaps, settings) and OPFS (audio copy). Autosave, debounced, after each edit.
- Home screen session list: rename, delete, last opened, BPM and meter.
- Storage-usage display and quota warning. Save without audio and relink the file on open.
- Schema `version` and a migration hook.

---

### M6b — Interface · **M**

Every milestone so far added its controls to one long page. This one designs the app as a whole, before the last hardening.

- **Mockups first:** the user picks a direction for the practice screen before any code changes. **Chosen: A with B as a full-screen view** (SPEC §8). Drafts from 2026-12-25: A *Console* (waveform and all practice controls, tabs for Edit and Export), B *Stage* (a huge beat number and buttons, readable from the drum stool), C *Bar chart* (the song as rows of bars; drag over bars to loop them).
- **Screens:** songs, practice, edit, export; settings with the system check. On the desktop, song list, practice and a side panel next to each other.
- **One visual style:** colors, type (bundled fonts, no network), spacing and components in one place; own selects, sliders and switches instead of the browser's.
- **Usable at the kit:** the practice controls at least 56 px, everything else at least 44 px; readable from 1.5 m.
- **Accessibility:** keyboard operation, focus order, ARIA labels, contrast 4.5:1, reduced motion.
- **States:** empty, decoding, analyzing, errors (unsupported codec, file too long, quota).
- **Tests:** the e2e tests move to the new structure without losing a check; the drawing stays at 120 Hz on the Pixel.

**Status (2026-12-25):** built, reviewed twice, tested in Chromium and WebKit at desktop, phone, landscape and split-screen sizes. ✅ **Pixel check 2026-12-25:** nothing under the system bars; 120 fps in practice, edit, export and stage view while playing (one run of the edit view was at an even 60, not seen again); a saved song opens in 1.2 s; the screen stays on only while a song plays; Back in the right order. Found and fixed: a loop end near the screen's side couldn't be dragged, because Android took it as Back and closed the song (`EdgeTouchPlugin.java`). Open: the stage view at the kit and the user's own pass.

**Exit:** the user practices, corrects and exports a song on the phone and the desktop without needing an explanation.

---

### M7 — Android integration, offline hardening, release · **M**

- **Android intents:** "Open with Pulse" and the share target. This needs an intent filter plus a small Capacitor plugin, either a community one or our own.
- **Offline:**
  - full precache, including the Essentia WASM, stretch WASM, encoder and click samples;
  - CSP `connect-src 'self'`;
  - a **Playwright test that fails on any external request**;
  - a test in airplane mode on the Pixel.
- **Performance pass** against every NFR on the Pixel. The bench report is updated.
- **Release:** signed release APK (sideloaded), installable PWA build, README with build and install steps.

**Exit = v1 done:** every FR and NFR in the spec is checked off on desktop and the Pixel.

---

### M8 — Drum removal (after v1) · **L**

Play along without the song's drums, separated on the device. Requirements, candidate models, design and the steps are in [DRUM_REMOVAL.md](DRUM_REMOVAL.md).

1. **Test on the Pixel, go or no-go** · M: two models, time, memory, heat, sound.
2. **A song with versions** · M: switch, storage, export, attaching a version made elsewhere. Useful even if step 1 fails.
3. **Separation in the app** · M.
4. **Hardening** · S.

**Exit:** a song on the Pixel plays without its drums, offline, and the user practices with it.

## 3. Order and dependencies

```
M0 ─► M1 ─► M2 ─┬─► M3 ─► M4 ─► M5 ─► M6b ─► M7 ─► M8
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
| Device | Manual checklist, plus `bench.html` and `stretch.html` on the Pixel (`https://localhost/…` in the APK) | Per milestone exit |

## 5. What I need from you

| When | What |
|---|---|
| M0 | Enable USB debugging on the Pixel 6 Pro and connect it (the toolchain is installed) |
| M0 | OK to `git init` this folder (and optionally a private GitHub remote) |
| M1 | ✅ Audio files for the six seed songs (*Laid to Rest*, *Ruin*, *Bloodmeat*, *Still Take You Home*, *Nomad*, *Master of Puppets*) in `bench/personal/` (delivered 2026-12-08, used in S4) |
| M3 | About 34 more songs to complete the ~40-song personal set (spec §9.1 mix), for gate B. You'll correct them in the editor, which takes about 2–3 min per song |
| Any | Click sounds: are self-made or synthesized clicks OK, or do you have samples you like? |

## 6. Risks to the plan

| Risk | Effect on the plan |
|---|---|
| essentia.js is old (last release 2021) and may not bundle cleanly with Vite or run in module workers | ✅ Resolved by S1: it works as a URL-loaded module worker in the browser and the APK. Its memory use on long songs is the remaining risk (M2) |
| Time-stretch WASM quality or CPU use is not good enough on the Pixel | ✅ Resolved by S2: Rubber Band R2 sounds best and plays without dropouts with `'playback'` buffers. The early start-up hiccup (M4) and the practice-speed export time (M5) are settled |
| SharedArrayBuffer is unavailable in the WebView | S3. Stretching in the worklet avoids the need for it |
| Gate A fails on accuracy | Adds M2b (~1 M) before M3 |
| Android "Open with" needs custom native code | Contained to M7. The file picker works regardless |
