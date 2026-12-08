# Spike note: S2 time-stretch (M0)

**Date:** 2026-12-08 · **Libraries:**
- Signalsmith Stretch 1.3.2 (MIT): one `.mjs` file with the WASM embedded.
- rubberband-wasm 3.3.0 (GPLv2): Rubber Band 3's plain C API.

**Devices:**
- Desktop: Apple M3 Mac, Playwright Chromium and WebKit, production build (`vite preview`).
- Phone: Google Pixel 6 Pro, Android 17, WebView 158, debug APK.

**Method:**
- `stretch.html` is a third page in the production build (`src/spikes/stretch/`). It runs each engine in an AudioWorklet under the app's CSP.
- **Six variants:**
  - Signalsmith's default preset (120 ms block, 30 ms interval);
  - Signalsmith `cheaper` (100 / 40 ms);
  - Signalsmith `split`: the default preset with `splitComputation: true`, which spreads each block's work over the interval;
  - Signalsmith `short` (60 / 15 ms);
  - Rubber Band R2 (`faster`) and R3 (`finer`), both in real-time mode.
- **Rubber Band's worklet:**
  - Rubber Band runs in our own worklet (`rubberband.worklet.ts`).
  - Before playing it is primed: start pad in, start delay out. Source time `inputSec` therefore comes out exactly at context time `at`.
  - Priming is the start pad plus a few feeds: R2 needs 2–5 feeds at 50–150% speed, R3 7–11. The final version paces these steps across the silent lead-in (see "Start-up hiccup").
- **Meter:** `meter.worklet.ts` times every `process()` call of every engine, Signalsmith's included. It does this by wrapping `registerProcessor`.
  - AudioWorkletGlobalScope has no `performance.now()`. `Date.now()` has 1 ms steps, so readings of 2–3 ms can't be placed either side of the 2.67 ms quantum budget at 48 kHz.
  - Only readings of 4 ms or more count as "over".
- **Offline render** (OfflineAudioContext): measures CPU and alignment.
  - The input is a synthetic drum track at 120 BPM, kick on 1 and 3, snare on 2 and 4, no off-beat hats.
  - Each stretched onset is compared with where the click plays that beat (`at + t / speed`).
  - It is calibrated beat by beat against the unstretched source.
- **Live playback** through the speaker measures dropouts.
  - Dropouts are the underrun counters of Chrome's `AudioContext.playbackStats`, read before and after each run, with a timeline of when they rose.
  - A deliberate stall processor confirmed that the counters respond on the Pixel.
- **Automation:** Playwright drives the page on desktop. The WebView DevTools protocol (`adb forward`) drives it on the Pixel.

**Caveat:** all numbers come from synthetic drums. Sound quality on real music is judged by ear (see "Listening").

## Answers

| Question | Answer |
|---|---|
| Both libraries under the app's CSP? | **Yes, unchanged.**<br>• Signalsmith needs `SignalsmithStretch.moduleUrl` set to a same-origin `?url` import, because its default worklet URL is `blob:`.<br>• rubberband-wasm has no embind and no `new Function`. Its `WebAssembly.Module` is compiled on the main thread and posted into the worklet.<br>• The plan's earlier warning that Rubber Band needs `'unsafe-eval'` applied to the older embind package, not this one. |
| CPU on the Pixel? | **Offline render, 50% / 75%:**<br>• Signalsmith 3.0–3.8% of real time (all presets);<br>• Rubber Band R2 5.7%;<br>• Rubber Band R3 16% / 20%.<br>Desktop is 2–3× lower. **The live audio thread is far slower than the offline figures suggest** (see "Live playback"). |
| No dropouts at 50% on the Pixel (the S2 gate)? | **Yes with the `'playback'` latency setting** (1024-frame, 21 ms device buffer), for Rubber Band R2 and Signalsmith. Two exceptions:<br>• one 20–40 ms hiccup early in playback in some runs (see "Start-up hiccup"). For Rubber Band most of it was our own priming, done in one block; priming is now spread out;<br>• one mid-run underrun in three runs for Signalsmith's default preset.<br>**With `'interactive'` (2.7 ms buffer)** only Signalsmith `split` and `cheaper` stay clean. The default preset and R3 drop out repeatedly. |
| Beats stay with the click? | **Yes, every engine.** At 50–100% speed, median offsets are within ±7 ms of the click, and kick and snare medians within ±13 ms. At 100%, every engine is within 0.6 ms. |
| Sound quality | **Rubber Band sounds distinctly better, especially at 50%** (the user's A/B test on their own songs). |

## Alignment (offline, desktop; the Pixel gives identical numbers)

Calibrated offsets of the stretched onsets from the click, ms (positive: the music is late). 20 s source at 48 kHz, 40 beats; every engine matched 40/40.

| Engine | 50%: median | kicks | snares | p95 | 75%: median | kicks | snares | p95 |
|---|---|---|---|---|---|---|---|---|
| Signalsmith default | +3.9 | +6.7 | +1.4 | 7.8 | +1.5 | +1.9 | +1.0 | 3.9 |
| Signalsmith `split` | +4.1 | +5.7 | +1.5 | 7.6 | +2.0 | +2.4 | +1.4 | 3.8 |
| Signalsmith `short` | +3.3 | +4.3 | +2.1 | 5.8 | +1.8 | +2.0 | +1.4 | 3.8 |
| Signalsmith `cheaper` | +6.2 | +12.1 | 0 | 14.8 | +1.0 | +2.2 | +0.8 | 3.3 |
| Rubber Band R2 | −6.7 | −7.7 | −6.7 | 11.0 | −1.7 | −1.7 | −1.8 | 10.3 |
| Rubber Band R3 | −3.8 | −2.6 | −4.6 | 6.3 | −0.8 | 0 | −1.4 | 1.4 |

- **Signalsmith softens the kick's attack** a little at half speed (+4 to +7 ms), less with shorter blocks; `cheaper` is the softest (+12 ms).
- **Rubber Band comes out slightly early.** Its latency compensation is exact at 100%; the early onsets come from pre-echo before each transient.
- **Correction to an earlier read:** a first version of the detector used a 2 ms envelope. That envelope follows the kick's individual waveform cycles, so a softened attack jumped to a later cycle. It reported Signalsmith's kicks as 23–32 ms late. The detector now uses a 10 ms envelope; a unit test with smeared attacks locks that in.

## Live playback on the Pixel

20 s runs at 50% speed. Cells are underrun events (total ms) per run; separate runs are separated by `;`. Clicks were on unless noted. All Rubber Band runs in this table primed in one block (see "Start-up hiccup").
- The baseline is Rubber Band R2 at 100%: almost no stretching work (0.02 ms per quantum on desktop), but the same one-block priming as the other Rubber Band runs.
- "Start" means the counter rose 0.2–2.7 s after playback began. The stats update about once a second, so these times are approximate.

| Engine | `'playback'` (21 ms buffer, ~190 ms output latency) | `'interactive'` (2.7 ms buffer, 16–24 ms) | Worst live quantum |
|---|---|---|---|
| Baseline (R2, 100%) | 0; 1 start; 1 start (no click); 0 (no click) | 10 start; 12 start; 10 start | 8–21 ms |
| Signalsmith default | 1; 0 | 10 start; 16 incl. 5 mid-run | 18–48 ms |
| Signalsmith `split` | 1; 1 start | 0; 0; 1 start | 5–10 ms |
| Signalsmith `short` | 0; 0 | 2; 4 incl. 2 mid-run | 11–17 ms |
| Signalsmith `cheaper` | 1; 1 start | 2; 0 | 5–11 ms |
| Rubber Band R2 | 0; 0 | 4; 16 start; 12 start | 4–20 ms |
| Rubber Band R3 | 4 (85 ms); 2 start | 44; 40 start (107 ms) | 6–53 ms |

Each underrun with `'playback'` is exactly one buffer (21.3 ms). The first `'interactive'` pass took its baseline too soon after setup; it is included above only where a second pass agrees.

At 75% with `'playback'`:
- Signalsmith default: 1 underrun mid-run (about 18.6 s).
- `split`, `cheaper`: 0.
- `short`, R2: 1 each, at start.
- R3: 2 at start.

**At 44.1 kHz** (`new AudioContext({ sampleRate: 44100 })`), the WebView accepts the rate, with a 23 ms buffer. `split` and R2 behave the same as at 48 kHz (1 and 2 underruns, both at start). One decode can therefore serve analysis and playback.

**Why the default preset glitches:**
- On the live audio thread it spends 4–18 ms on one quantum every 30 ms of output, the one in which it processes a whole block. Its histogram peaks at 8–9 ms.
- A 2.7 ms buffer can't absorb that. A 21 ms buffer usually can.
- `split` does the same work spread across the interval, so its worst quantum is 5–10 ms.

**The live thread is about 10× slower per quantum than the offline render.**

| Work | Offline render | Live |
|---|---|---|
| Near-idle baseline | ~0.05 ms per quantum | 0.57 ms |
| Signalsmith | 0.09 ms | 0.8 ms |

The likely cause: an offline render keeps a core busy, so the phone boosts it, while live audio is a light, periodic load that the phone schedules on slow cores at low clock. **Offline CPU figures understate the live cost on the phone.** Judge engines by live underruns, never by offline headroom.

**Positive control.** Signalsmith at 75%, 10 s, `'interactive'`, with a stall processor busy-waiting once per second:
- no stall: 7 underruns (19 ms);
- 30 ms stalls: 15 (40 ms);
- 100 ms stalls: 32 (85 ms).

So the counter responds, but it counts less silence than the stalls cause. Treat it as "any dropout: yes or no", not as a measure of how long. **The wall-clock vs audio-clock lag never moved (≤ 1 ms in every run, stalls included)**, so it can't detect dropouts here.

### Start-up hiccup

In many runs one dropout burst came shortly after playback started, and nothing after it:
- with `'playback'`, one 21 ms buffer;
- with `'interactive'`, a burst of 10–44 small ones.

Removing the click didn't prevent it.

**For Rubber Band, most of it was our own priming.** In the measured runs, priming ran in one block in the play message handler, and a worklet's message handler runs on the audio thread. On the Pixel the burst's length tracked the priming time:

| Engine (`'interactive'`) | Priming in one block | Underruns |
|---|---|---|
| Baseline (R2, 100%) | 28–49 ms | 27–48 ms |
| R3, 50% | 110 and 121 ms | 107 and 117 ms |

On desktop, the independent fix check confirmed the cause. A 60 ms busy-wait in an idle worklet's message handler gave 9 underruns; the same busy-wait on the main thread gave none. A first version had done the priming in the first audible quantum instead, which put the stall on beat 1.

Priming is now paced across the silent lead-in. The lead-in is divided into 20 slots, and each costly step (the pad, or one feed) gets one: at 0.37 s that is one step every 6th render quantum. The start-delay output a step releases is dropped in the same quantum, which is cheap. A start needs 3–17 steps (R2 and R3, 0.25–4× speed, 44.1–96 kHz) and always finishes before its start time. The C API calls are the same as in one block, so the output is bit-identical (checked in Node at 0 differing samples across all those cases).

The desktop mechanism test injected a busy-wait into each priming feed (R2, 50%, headless Chromium, 5.3 ms buffers):

| Cost per feed | In one block | One step per quantum (first fix) | Paced |
|---|---|---|---|
| 6 ms | 5 underruns every run | 0–1 | 0 in 5 of 5 runs |
| 12 ms | 10–11 | 10–11 | 5 (one per feed) |

Pacing can't help a single step that takes longer than the device's headroom, so each start now also reports its longest step (`maxStepMs`). Repeating the Pixel comparison failed: the phone's screen had turned off, and Android throttles the app while it dozes. **The playback milestone repeats it** with the screen kept on.

**What priming doesn't explain:**
- Signalsmith, which needs no priming, showed the same single early dropout in a few runs.
- R3 still dropped out mid-run with small buffers after the change (32 underruns, single quanta up to 56 ms).
- A 2 s silent warm-up didn't reliably help:

  | Run | Cold | After warm-up |
  |---|---|---|
  | Baseline | 12 | 1 |
  | R2 | 12 | 6 |
  | `split` | 1 | 7 |

If an early dropout remains after the retest, the playback milestone can start the audio graph at the beginning of the count-in, so the gap falls before the music.

## Listening

The user A/B-tested their own songs at 50% and 75% on the Pixel, comparing:
- Signalsmith `split` (the default preset, with its work spread out);
- Signalsmith `short`;
- Rubber Band R2;
- Rubber Band R3 (for reference only).

**Verdict: Rubber Band sounds distinctly better, especially at 50%.**

## Decisions and changes

- **D6 decided: Rubber Band R2** (`RubberBandOptionEngineFaster`, real-time mode) via rubberband-wasm, in our own AudioWorklet processor.
  - The listening test settled it. On the numbers alone Signalsmith `split` had been ahead, as the only variant clean with small buffers too.
  - R2 plays 50% and 75% without dropouts with `'playback'` buffers. It costs 5.7% of real time on the Pixel (offline render). Its beats land 7 ms early at 50% and 2 ms early at 75%. The GPL is acceptable for personal use.
  - **Owning the processor** means the click can be synthesized in the same `process()` call from the BeatMap, on the same frame count. Loops wrap inside the feed, so the stretcher never restarts at a loop boundary.
  - **Rubber Band R3 is not used for now.** It costs 16–20% offline on the Pixel and single quanta take up to 56 ms live; it drops out mid-run with small buffers. With `'playback'` buffers it had 2–4 dropouts per run; every one that was timed came at the start, when its one-block priming took 90–130 ms. Spread priming might make it viable as a higher-quality option; the playback milestone can re-measure it if R2's quality ever falls short.
  - **Signalsmith stays the fallback** (`split`, MIT) if Rubber Band ever has to go. Its default (unsplit) preset drops out mid-run on the phone.
- **Rubber Band's 7 ms lead at 50%** is pre-echo: some energy arrives before each transient. The click lands 7 ms after the music's onset, short enough that it should still sound like one attack, not a flam. The playback milestone can offset it by speed (−7 ms at 50%, −2 ms at 75%, 0 at 100%), after checking it on real music.
- **Practice-speed export (FR-X5, NFR-4) needs work in the export milestone.** R2 renders at 17.5× real time on the Pixel, so a 4-minute song takes about 27 s at 50% and 18 s at 75%, against NFR-4's 15 s. Options: stretch two halves of the song in two workers, overlapping at the seam; measure Rubber Band directly in a worker rather than through an OfflineAudioContext; or relax NFR-4 for practice speed.
- **Practice playback uses `latencyHint: 'playback'`.**
  - The click is scheduled on the same audio clock as the stretched music, so the ~190 ms output latency doesn't affect their alignment. It only delays the response to Play, Stop and seeking.
  - With `'interactive'`, every engine is closer to the edge on this phone.
- **Proposed: playback runs the AudioContext at 44.1 kHz,** the analysis rate, so one decode serves both. The device resamples, at no measurable cost. The playback milestone confirms this by ear.
- **Memory carry-forward for NFR-6:**
  - The whole song lives in the worklet: 15 min of stereo at 48 kHz is 346 MB (decimal), or 318 MB at 44.1 kHz.
  - `decodeAudioData` returns an AudioBuffer whose channels can't be transferred, so copying them out briefly doubles that.
  - The playback milestone has to keep the peak under NFR-6's 600 MB. Options: copy and transfer one channel at a time, release the AudioBuffer early, or keep the song as 16-bit samples in our worklet (159 MB for 15 min at 44.1 kHz), converting each block as it is fed to Rubber Band.
- **Alignment is guarded in e2e** (`tests/e2e/stretch.spec.ts`). The test fails if:
  - any engine's median moves past 10 ms;
  - its kick or snare median moves past 18 ms;
  - its p95 moves past 20 ms;
  - it plays anything before its start time;
  - it misses a beat.

  The test now also catches the two regressions that the old ±40 ms check missed: a 30 ms compensation error, and an engine ignoring its start time. The detector matches a beat only if the steepest rise within 200 ms of it (never reaching the next beat) lies inside its ±60 ms window. So an onset outside the window is unmatched, not clamped to the window's edge or replaced by a smaller rise inside it, such as a pre-echo: a render one Signalsmith block (120 ms) late used to pass that way. On the saved renders, shifted by −100 to +80 ms, no matched beat reads more than 1 ms from its true offset. Before the change, 761 did on the 120 BPM subset alone. A hit the render cuts off is unmatched too.

## Build notes

- `SignalsmithStretch.mjs` (114 KB, WASM embedded) ships twice in the spike: bundled into the page for the main-thread factory, and as the worklet module URL. This matters only if Signalsmith is ever used: import the factory from the same URL.
- `rubberband.wasm` is 265 KB. It is compiled with `fetch` + `WebAssembly.compile`, not `compileStreaming`, because the APK's local server may not send `application/wasm`.
- No SharedArrayBuffer is needed. The APK is not cross-origin isolated (spike S3), and the song is transferred into the worklet.
- Precache: 30 files, 3084 KiB (3.16 MB), including the spike page.
