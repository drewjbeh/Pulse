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

## Open (the integration, if adopted)

- Run it in the analysis worker with WebGPU, and WASM as the fallback; bundle ONNX Runtime's files and the model (about 40 MB with the WebGPU runtime, precached).
- Trust the model's downbeats: Pulse's beats-only fallback currently drops them when bar lengths vary (downbeat F 0.58 against the reference's 0.63 on 100 tracks).
- Measure a real 4-minute song end to end on the Pixel (NFR-3) and the memory of a 15-minute one (NFR-6).
- Acc2: about a point short of 95%.
