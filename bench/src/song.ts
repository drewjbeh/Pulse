import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as ort from 'onnxruntime-web'
import { beatsFromLogits, drumsFromMel } from '../../src/core/analysis/beatthis/engine'
import { framesToBeats, predictFrames } from '../../src/core/analysis/beatthis/frames'
import {
  logMelSpectrogram,
  MEL_BANDS,
  MEL_FPS,
  MEL_RATE,
} from '../../src/core/analysis/beatthis/melspec'
import { ANALYSIS_SAMPLE_RATE } from '../../src/core/analysis/engine'
import { buildBeatMap } from '../../src/core/analysis/post/build'
import { resample } from '../../src/core/audio/resample'
import { playedBeats } from '../../src/core/click/events'
import { parsePcm, pcmToPlanes } from '../../src/core/decode/pcm'
import { DecodeSink } from '../../src/core/decode/sink'

/**
 * One song through Beat This! and Pulse's post-processing, for looking into a song that tracks
 * badly: writes the frame logits, the raw beats and downbeats, and the beat map as JSON.
 *   node bench/dist/song.js <file.wav> <out.json> [checkpoint=small0] [--logits <earlier out.json>] [--no-retrack] [--hint <bpm>]
 * --logits reuses the frame logits of an earlier run, to iterate on the post-processing alone.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const args = process.argv.slice(2)
const cachedAt = args.indexOf('--logits')
const cached = cachedAt === -1 ? undefined : args.splice(cachedAt, 2)[1]
const baselineAt = args.indexOf('--no-retrack')
if (baselineAt !== -1) args.splice(baselineAt, 1)
const hintAt = args.indexOf('--hint')
const tempoHint = hintAt === -1 ? undefined : Number(args.splice(hintAt, 2)[1])
const [audio, outFile, checkpoint = 'small0'] = args
if (!audio || !outFile) throw new Error('usage: song.js <file.wav> <out.json> [checkpoint]')

const bytes = new Uint8Array(readFileSync(audio))
const format = await parsePcm(async (from, to) => bytes.subarray(from, to), bytes.length)
const sink = new DecodeSink({
  sourceRate: format.sampleRate,
  channels: format.channels,
  expectedFrames: format.frames,
  endFrame: format.frames,
})
sink.write(
  0,
  pcmToPlanes(bytes.subarray(format.dataOffset, format.dataOffset + format.dataBytes), format),
)
const song = sink.finish()

const spect = logMelSpectrogram(resample(song.analysis, ANALYSIS_SAMPLE_RATE, MEL_RATE))
async function runModel() {
  ort.env.wasm.numThreads = 1
  const session = await ort.InferenceSession.create(
    new Uint8Array(readFileSync(join(root, 'bench/beatthis/models', `${checkpoint}.onnx`))),
  )
  return predictFrames(spect, MEL_BANDS, async (input, frames) => {
    const out = await session.run({
      spect: new ort.Tensor('float32', input, [1, frames, MEL_BANDS]),
    })
    return { beat: out.beat!.data as Float32Array, downbeat: out.downbeat!.data as Float32Array }
  })
}
const logits = cached
  ? (() => {
      const saved = JSON.parse(readFileSync(cached, 'utf8')) as {
        logits: { beat: number[]; downbeat: number[] }
      }
      return {
        beat: Float32Array.from(saved.logits.beat),
        downbeat: Float32Array.from(saved.logits.downbeat),
      }
    })()
  : await runModel()
const { beats, downbeats } = framesToBeats(logits, MEL_FPS)
const durationSec = song.frames / song.sourceRate
const { beatMap, level, timings } = buildBeatMap(
  beatsFromLogits(logits, drumsFromMel(spect)),
  song.analysis,
  {
    engine: `beatthis-${checkpoint}`,
    sourceSampleRate: song.sourceRate,
    durationSec,
    retrack: baselineAt === -1,
    tempoHint,
  },
)
const r = (v: number) => Math.round(v * 1e4) / 1e4
writeFileSync(
  outFile,
  JSON.stringify({
    durationSec,
    fps: MEL_FPS,
    level,
    logits: { beat: Array.from(logits.beat, r), downbeat: Array.from(logits.downbeat, r) },
    raw: { beats: beats.map(r), downbeats: downbeats.map(r) },
    beatMap: { ...beatMap, beats: undefined },
    follow: playedBeats(beatMap, 'follow').map((b) => ({ t: r(b.t), barPos: b.barPos })),
    fixed: playedBeats(beatMap, 'fixed').map((b) => ({ t: r(b.t), barPos: b.barPos })),
  }),
)
console.log(
  `${audio}: ${beats.length} raw beats, ${downbeats.length} downbeats → ${beatMap.globalBpm} BPM, ${beatMap.suggestedMode}, post ${Math.round(timings.pulseMs)}+${Math.round(timings.meterMs)}+${Math.round(timings.gridMs)} ms, level ×${level?.factor.toFixed(3)}`,
)
