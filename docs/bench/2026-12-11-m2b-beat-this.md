# M2b: Beat This! spike (2026-12-11)

**Question (plan M2 branch "accuracy fails"):** does the neural *Beat This!* model (Foscarin, Schlüter and Widmer, ISMIR 2024; CPJKU, MIT-licensed code), run through ONNX in the browser, pass gate A where Essentia failed, and is it fast enough on the Pixel?

**Short answer:**
- **Accuracy: much better.** On GTZAN, which its checkpoints never trained on, beat F is 0.885 (`small0`) and 0.891 (`final0`) against Essentia's 0.80–0.81: **it passes gate A's beat F (≥ 0.85).** Downbeat F nearly doubles (0.77–0.79 against 0.42–0.44). Acc2 still misses by about a point (93.5–94.1% against ≥ 95%).
- **Pulse's TypeScript port matches the reference:** its own log-mel spectrogram (within 0.002 of torchaudio), chunking and peak picking give beats that agree with the Python implementation at F 0.998 (100 GTZAN tracks).
- **Speed needs WebGPU.** Per 30 s chunk:

  | | `small0` (2.1 M parameters, 10.6 MB) | `final0` (20.3 M, 83 MB) |
  |---|---|---|
  | Pixel 6 Pro WebView, WebGPU | 1.35 s | 1.76 s |
  | Pixel, WASM (one thread) | 4.5 s | 9.3 s |
  | Desktop Chrome, WebGPU | 0.28 s | 0.39 s |
  | Desktop Chrome, WASM | 2.1 s | 4.3 s |

  The Pixel's WebView exposes WebGPU. A 4-minute song is 8 chunks: about 11 s with `small0` on the Pixel, plus the spectrogram and 2–4 s to load the model, so at NFR-3's limit (15 s). Multithreaded WASM would need cross-origin isolation, which the APK lacks (S3).
- **`small0` is the candidate:** nearly `final0`'s accuracy at an eighth of the size and faster.

## Method

- `bench/beatthis/export.py`: the checkpoints exported to ONNX (opset 17, dynamic frame count); ONNX Runtime matches PyTorch within 2e-5 logits.
- `bench/beatthis/run.py`: the reference (PyTorch, "minimal" postprocessing) over GTZAN, in the benchmark's result format; scored by `bench/score.py` like Essentia.
- `src/core/analysis/beatthis/`: Pulse's port. `melspec.ts` (log-mel, parity-tested against a fixture from Beat This!'s own `LogMelSpect`), `frames.ts` (1500-frame chunks with 6-frame borders, stitching, peak picking), `engine.ts` (`BeatThisEngine`, the ONNX call injected). `buildBeatMap` uses an engine's own downbeats when it has them.
- `beatthis.html`: per-chunk timing with WebGPU and WASM, on desktop and in the APK.

## GTZAN (998 tracks)

| | beat F | CMLt | AMLt | Acc1 | Acc2 | downbeat F |
|---|---|---|---|---|---|---|
| Essentia multifeature | 0.803 | 0.675 | 0.882 | 73.8% | 92.7% | 0.421 |
| Essentia degara | 0.813 | 0.679 | 0.865 | 71.8% | 90.7% | 0.438 |
| Beat This! small0 | 0.885 | 0.789 | 0.892 | 81.1% | 93.5% | 0.772 |
| Beat This! final0 | 0.891 | 0.797 | 0.901 | 82.1% | 94.1% | 0.787 |

Ballroom is not a fair test for Beat This! (it is in the checkpoints' training data) and was not run.

## Adopted, and integrated (same day)

The user adopted `small0` (D5). It now runs in the analysis worker (`src/workers/beatthis-runtime.ts`): Beat This! where the worker has a WebGPU adapter, Essentia `degara` otherwise. The model and ONNX Runtime's files are bundled and precached.

**Correction: the timings in the table above came from a faulty backend.** ONNX Runtime 1.31's `all` build uses an older JS-based WebGPU backend (`jsep`). Its logits for this model are off by up to 3.2: on *Nomad*, only 377 of its 590 beats were within 20 ms of the CPU's. The `webgpu` build's native WebGPU backend (`asyncify` WASM) matches the CPU (largest logit difference 2e-5 on the Pixel, 0 on desktop), and the app uses it:

| Per 30 s chunk, `small0` | native WebGPU (correct) | `jsep` (wrong) | WASM |
|---|---|---|---|
| Pixel 6 Pro | **1.23 s** | 1.35 s | 4.5 s |
| Desktop Chrome | 0.78 s | 0.36 s | 1.8 s |

Changes found on the way, with tests:
- **Sub-frame beat times:** peaks are refined with a parabola through the neighbouring logits. On the 20 ms frame grid the click would otherwise sit up to 10 ms off the beat.
- **The Fixed grid is fitted on steady beats only** (`stableBeats`): erratic intros (*Nomad*'s noise intro) had split songs into nonsense tempo sections and pushed every song to Follow.
- **The global tempo** is the median tempo over 8-beat spans, instead of the longest section's slope.
- **The model's downbeats are trusted**, except for one-beat bars (*Laid to Rest*), where Pulse's heuristic decides.
- The Fixed grid-error threshold is now 0.12 beats.

**End to end on the Pixel** (`scripts/beat-matrix-pixel.mjs`: the seed songs through `importAudio` and the analysis worker, engine loading during the decode):

| Song | Length | Decode | Waiting for the engine | Analysis | Total | Renderer memory |
|---|---|---|---|---|---|---|
| *Still Take You Home* | 2:54 | 0.9 s | 3.3 s | 8.9 s | 13.1 s | +634 MB |
| *Nomad* | 4:10 | 1.2 s | 3.2 s | 13.0 s | 17.5 s | +572 MB |
| *Laid to Rest* | 3:51 | 1.9 s | 2.8 s | 11.8 s | 16.8 s | +677 MB |
| *Master of Puppets* | 8:37 | 6.7 s | 0 | 24.6 s | 31.4 s | +596 MB |
| *Bloodmeat* | 3:54 | 1.1 s | 4.0 s | 12.1 s | 17.2 s | +597 MB |
| *Ruin* | 3:54 | 2.3 s | 3.4 s | 12.0 s | 17.8 s | +665 MB |

- **NFR-3** (analysis of a 4-minute song ≤ 15 s): the analysis takes 12–13 s. From opening the file it is 17–18 s, because loading the engine (4–5.6 s) only partly overlaps the decode.
- **NFR-6 fails:** the renderer peaks 570–680 MB above its 180–330 MB baseline, roughly 850–930 MB in all against 600. Essentia `degara` needed about 238 MB for 15 minutes (S1). Where the memory goes (ONNX Runtime's WASM heap, WebGPU buffers, the copies) is not yet measured.

## Open

- Memory (NFR-6): find and cut Beat This!'s share.
- Loading the engine earlier (when the app opens), so it doesn't add 3–4 s.
- Acc2: about a point short of 95%.
- Re-run GTZAN through Pulse's own pipeline with the native backend (the 100-track parity check used WASM).
