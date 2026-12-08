import { RubberBandInterface, RubberBandOption } from 'rubberband-wasm'
import type { RubberBandReply, RubberBandRequest } from './protocol'

/**
 * Rubber Band (rubberband-wasm 3.3, its plain C API: no embind, so no `new Function` and no CSP
 * change) as a streaming AudioWorklet processor for spike S2.
 *
 * The whole song lives in the processor, like Signalsmith's node. Rubber Band runs in real-time
 * mode and is fed input on demand each render quantum. Timing is exact: before `at` it is primed,
 * fed `preferredStartPad` frames of silence with the first `startDelay` output frames dropped, so
 * source time `inputSec` comes out at context time `at`.
 *
 * Priming is the pad plus a few feeds: R2 needs 2–5 feeds at 50–150% speed, R3 7–11, both up to
 * 16 at 4×. Done in one block it took 28–121 ms of audio-thread time on the Pixel 6 Pro (in
 * the play message handler, which runs on the audio thread), long enough for the device to run
 * dry. So the costly steps (the pad and each feed) are paced across the silent lead-in, one every
 * `#primeEvery` render quanta; the start-delay output each one releases is dropped in the same
 * quantum (that is cheap). Only what is left at `at` is finished at once (reported as `late`).
 * The C API calls and their order are the same as priming in one block, so the output is too.
 *
 * The WebAssembly.Module is compiled on the main thread and posted here.
 */

const CHANNELS = 2
const QUANTUM_FRAMES = 128
/** Largest block fed to Rubber Band at once; buffers are allocated once, never in process(). */
const MAX_BLOCK = 8192
/** Feeds per render quantum before giving up (outputting silence) rather than stalling. */
const MAX_FEEDS_PER_QUANTUM = 64
/**
 * Slots the lead-in is divided into, one paced priming step each: more than a start needs (up to
 * 17 steps, at 4× speed), so priming finishes before `at`.
 */
const PRIMING_SLOTS = 20
/** Steps allowed for priming before giving up; a start needs at most 17. */
const MAX_PRIMING_STEPS = 1024

interface Loop {
  start: number
  end: number
}

class RubberBandProcessor extends AudioWorkletProcessor {
  #rb: RubberBandInterface | undefined
  #state = 0
  #options = 0
  /** WASM pointers: per-channel buffers, and the arrays of channel pointers passed to the C API. */
  #inBuffers: number[] = []
  #outBuffers: number[] = []
  #inArray = 0
  #outArray = 0
  readonly #scratch = Array.from({ length: CHANNELS }, () => new Float32Array(MAX_BLOCK))

  #song: Float32Array[] = []
  #playing = false
  #startFrame = 0
  #readFrame = 0
  #loop: Loop | undefined
  /** Priming left: silence still to feed, then output frames still to drop. */
  #priming = false
  #pad = 0
  #discard = 0
  /** A priming step every this many render quanta, and the quanta primed so far. */
  #primeEvery = 1
  #primingQuanta = 0
  #primingSteps = 0
  #primingMs = 0
  #maxStepMs = 0
  /** Quanta where Rubber Band could not produce output in time (should stay 0). */
  #starved = 0

  constructor() {
    super()
    this.port.onmessage = (event: MessageEvent<RubberBandRequest>) => {
      this.#handle(event.data).catch((error: unknown) => {
        this.#reply({ type: 'error', message: String(error) })
      })
    }
  }

  #reply(message: RubberBandReply): void {
    this.port.postMessage(message)
  }

  async #handle(message: RubberBandRequest): Promise<void> {
    switch (message.type) {
      case 'init': {
        const rb = await RubberBandInterface.initialize(message.module)
        this.#rb = rb
        this.#options =
          RubberBandOption.RubberBandOptionProcessRealTime |
          (message.engine === 'finer'
            ? RubberBandOption.RubberBandOptionEngineFiner
            : RubberBandOption.RubberBandOptionEngineFaster)
        this.#state = rb.rubberband_new(sampleRate, CHANNELS, this.#options, 1, 1)
        rb.rubberband_set_max_process_size(this.#state, MAX_BLOCK)
        this.#inArray = rb.malloc(CHANNELS * 4)
        this.#outArray = rb.malloc(CHANNELS * 4)
        for (let c = 0; c < CHANNELS; c++) {
          const input = rb.malloc(MAX_BLOCK * 4)
          const output = rb.malloc(MAX_BLOCK * 4)
          this.#inBuffers.push(input)
          this.#outBuffers.push(output)
          rb.memWritePtr(this.#inArray + c * 4, input)
          rb.memWritePtr(this.#outArray + c * 4, output)
        }
        this.#reply({
          type: 'ready',
          startPad: rb.rubberband_get_preferred_start_pad(this.#state),
          startDelay: rb.rubberband_get_start_delay(this.#state),
        })
        return
      }
      case 'load':
        this.#song = message.channels
        this.#reply({
          type: 'loaded',
          durationSec: (message.channels[0]?.length ?? 0) / sampleRate,
        })
        return
      case 'play':
        this.#start(message.at, message.inputSec, message.speed, message.loop)
        this.#reply({ type: 'playing' })
        return
      case 'stop':
        this.#playing = false
        return
    }
  }

  #start(at: number, inputSec: number, speed: number, loop?: { startSec: number; endSec: number }) {
    const rb = this.#rb
    if (!rb) throw new Error('Rubber Band is not initialised')
    rb.rubberband_reset(this.#state)
    rb.rubberband_set_time_ratio(this.#state, 1 / speed)
    // Start pad and start delay are read after setting the ratio, in case they depend on it.
    this.#pad = rb.rubberband_get_preferred_start_pad(this.#state)
    this.#discard = rb.rubberband_get_start_delay(this.#state)
    this.#priming = this.#pad > 0 || this.#discard > 0
    this.#primingQuanta = 0
    this.#primingSteps = 0
    this.#primingMs = 0
    this.#maxStepMs = 0
    this.#loop =
      loop && loop.endSec > loop.startSec
        ? {
            start: Math.round(loop.startSec * sampleRate),
            end: Math.round(loop.endSec * sampleRate),
          }
        : undefined
    this.#readFrame = Math.round(inputSec * sampleRate)
    this.#startFrame = Math.round(at * sampleRate)
    const quantaToStart = (this.#startFrame - currentFrame) / QUANTUM_FRAMES
    this.#primeEvery = Math.max(1, Math.floor(quantaToStart / PRIMING_SLOTS))
    this.#playing = true
  }

  /**
   * One priming step: a block of the silent pad or a feed, then dropping whatever start-delay
   * output it released.
   */
  #primeStep(rb: RubberBandInterface): void {
    if (++this.#primingSteps > MAX_PRIMING_STEPS) throw new Error('Rubber Band produced no output')
    if (this.#pad > 0) {
      const frames = Math.min(this.#pad, MAX_BLOCK)
      for (let c = 0; c < CHANNELS; c++) {
        this.#scratch[c]!.fill(0, 0, frames)
        rb.memWrite(this.#inBuffers[c]!, this.#scratch[c]!.subarray(0, frames))
      }
      rb.rubberband_process(this.#state, this.#inArray, frames, 0)
      this.#pad -= frames
    } else {
      this.#feed(rb)
    }
    // Between pad blocks nothing is retrieved, as when priming in one block.
    while (this.#pad <= 0 && this.#discard > 0) {
      const available = rb.rubberband_available(this.#state)
      if (available <= 0) break
      const got = rb.rubberband_retrieve(
        this.#state,
        this.#outArray,
        Math.min(available, this.#discard, MAX_BLOCK),
      )
      if (got <= 0) break
      this.#discard -= got
    }
    if (this.#pad <= 0 && this.#discard <= 0) this.#priming = false
  }

  /**
   * Takes a priming step every `#primeEvery` render quanta before the start; whatever is left at
   * the start, all at once.
   */
  #prime(rb: RubberBandInterface, frames: number): void {
    const late = currentFrame + frames > this.#startFrame
    if (!late && this.#primingQuanta++ % this.#primeEvery !== 0) return
    const started = Date.now()
    do {
      const stepStarted = Date.now()
      this.#primeStep(rb)
      this.#maxStepMs = Math.max(this.#maxStepMs, Date.now() - stepStarted)
    } while (this.#priming && late)
    this.#primingMs += Date.now() - started
    if (!this.#priming) {
      this.#reply({
        type: 'primed',
        steps: this.#primingSteps,
        workMs: this.#primingMs,
        maxStepMs: this.#maxStepMs,
        late,
      })
    }
  }

  /** Feeds Rubber Band the next block of the song (silence past its end). */
  #feed(rb: RubberBandInterface): void {
    let frames = rb.rubberband_get_samples_required(this.#state)
    if (frames <= 0) frames = 128
    frames = Math.min(frames, MAX_BLOCK)
    const songLength = this.#song[0]?.length ?? 0
    for (let i = 0; i < frames; i++) {
      if (this.#loop && this.#readFrame >= this.#loop.end) {
        this.#readFrame = this.#loop.start + (this.#readFrame - this.#loop.end)
      }
      for (let c = 0; c < CHANNELS; c++) {
        const channel = this.#song[c % Math.max(1, this.#song.length)]
        this.#scratch[c]![i] =
          channel && this.#readFrame < songLength ? channel[this.#readFrame]! : 0
      }
      this.#readFrame++
    }
    for (let c = 0; c < CHANNELS; c++) {
      rb.memWrite(this.#inBuffers[c]!, this.#scratch[c]!.subarray(0, frames))
    }
    rb.rubberband_process(this.#state, this.#inArray, frames, 0)
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const output = outputs[0]
    const rb = this.#rb
    if (!output || !rb || !this.#playing) return true
    const frames = output[0]?.length ?? 128
    if (this.#priming) {
      try {
        this.#prime(rb, frames)
      } catch (error) {
        this.#playing = false
        this.#reply({ type: 'error', message: String(error) })
        return true
      }
      if (this.#priming) return true
    }
    if (currentFrame + frames <= this.#startFrame) return true

    let offset = Math.max(0, this.#startFrame - currentFrame)
    let feeds = 0
    while (offset < frames) {
      const available = rb.rubberband_available(this.#state)
      if (available <= 0) {
        if (++feeds > MAX_FEEDS_PER_QUANTUM) {
          this.#starved++
          if (this.#starved === 1 || this.#starved % 100 === 0) {
            this.#reply({ type: 'starved', count: this.#starved })
          }
          break
        }
        this.#feed(rb)
        continue
      }
      const got = rb.rubberband_retrieve(
        this.#state,
        this.#outArray,
        Math.min(available, frames - offset),
      )
      for (let c = 0; c < output.length; c++) {
        output[c]!.set(rb.memReadF32(this.#outBuffers[c % CHANNELS]!, got), offset)
      }
      offset += got
    }
    return true
  }
}

registerProcessor('pulse-rubberband', RubberBandProcessor)
