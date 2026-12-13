import { resample } from '../../audio/resample'
import {
  ANALYSIS_SAMPLE_RATE,
  type AnalyzeOptions,
  type BeatEngine,
  type RawBeats,
} from '../engine'
import { CHUNK_FRAMES, framesToBeats, predictFrames, type ChunkRunner } from './frames'
import { logMelSpectrogram, MEL_BANDS, MEL_FPS, MEL_RATE } from './melspec'

/**
 * Beat This! (Foscarin, Schlüter, Widmer, ISMIR 2024) as a `BeatEngine` (M2b, SPEC §6.4 fallback
 * path): the mono 44.1 kHz analysis copy → 22.05 kHz → log-mel spectrogram → the model, chunk by
 * chunk, through `run` (ONNX Runtime in the app's worker or the bench) → beats and downbeats.
 * The model tracks downbeats itself, so Pulse's downbeat heuristic is not needed.
 */
export class BeatThisEngine implements BeatEngine {
  constructor(
    readonly id: string,
    private readonly run: ChunkRunner,
    /** Frames per model call (the model was trained on 1500, 30 s; shorter needs less memory). */
    private readonly chunkFrames = CHUNK_FRAMES,
  ) {}

  async analyze(mono44k: Float32Array, options: AnalyzeOptions): Promise<RawBeats> {
    const signal = resample(mono44k, ANALYSIS_SAMPLE_RATE, MEL_RATE)
    const spect = logMelSpectrogram(signal)
    if (options.signal.aborted) throw new DOMException('Analysis cancelled', 'AbortError')
    const logits = await predictFrames(spect, MEL_BANDS, this.run, this.chunkFrames)
    const { beats, downbeats } = framesToBeats(logits, MEL_FPS)
    if (beats.length < 2)
      return { beats: [], bpm: 0, bpmCandidates: [], confidence: 0, downbeats: [] }
    const intervals = beats
      .slice(1)
      .map((t, i) => t - beats[i]!)
      .sort((a, b) => a - b)
    const bpm = 60 / intervals[Math.floor(intervals.length / 2)]!
    return {
      beats,
      bpm,
      bpmCandidates: [{ bpm, score: 1 }],
      // The model gives frame probabilities, not one confidence; Pulse derives it from regularity.
      confidence: null,
      downbeats,
    }
  }
}
