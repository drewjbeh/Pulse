import { RubberBandInterface, RubberBandOption } from 'rubberband-wasm'

/** Fills `count` frames per channel, from index 0. */
export type Feed = (into: Float32Array[], count: number) => void

/** Largest block fed at once; buffers are allocated once, never while playing. */
const MAX_BLOCK = 8192
/** Feeds without any output before giving up. */
const MAX_FEEDS = 64

/**
 * Rubber Band R2 in real-time mode (SPEC §6.2, spike S2) through its plain C API, fed on demand.
 *
 * After `reset` it is primed: its start pad goes in as silence and its start delay is dropped, so
 * the first frame read is the first one fed. That is a few costly steps (up to 5 at 50–125%
 * speed), so the caller can spread them over time.
 */
export class Stretcher {
  private readonly rb: RubberBandInterface
  private readonly channels: number
  private readonly state: number
  /** WASM pointers: per-channel buffers, and the arrays of channel pointers for the C API. */
  private readonly inBuffers: number[] = []
  private readonly outBuffers: number[] = []
  private readonly inArray: number
  private readonly outArray: number
  private readonly scratch: Float32Array[]
  /** Priming left: silence still to feed, then output still to drop. */
  private pad = 0
  private discard = 0

  constructor(rb: RubberBandInterface, rate: number, channels: number) {
    this.rb = rb
    this.channels = channels
    this.state = rb.rubberband_new(
      rate,
      channels,
      RubberBandOption.RubberBandOptionProcessRealTime |
        RubberBandOption.RubberBandOptionEngineFaster,
      1,
      1,
    )
    rb.rubberband_set_max_process_size(this.state, MAX_BLOCK)
    this.inArray = rb.malloc(channels * 4)
    this.outArray = rb.malloc(channels * 4)
    this.scratch = Array.from({ length: channels }, () => new Float32Array(MAX_BLOCK))
    for (let c = 0; c < channels; c++) {
      this.inBuffers.push(rb.malloc(MAX_BLOCK * 4))
      this.outBuffers.push(rb.malloc(MAX_BLOCK * 4))
      rb.memWritePtr(this.inArray + c * 4, this.inBuffers[c]!)
      rb.memWritePtr(this.outArray + c * 4, this.outBuffers[c]!)
    }
  }

  get primed() {
    return this.pad <= 0 && this.discard <= 0
  }

  reset(speed: number) {
    const { rb, state } = this
    rb.rubberband_reset(state)
    rb.rubberband_set_time_ratio(state, 1 / speed)
    // Read after setting the ratio, in case they depend on it.
    this.pad = rb.rubberband_get_preferred_start_pad(state)
    this.discard = rb.rubberband_get_start_delay(state)
  }

  /** One priming step: a block of the silent pad or of the song, then dropping what comes out. */
  primeStep(feed: Feed) {
    const { rb, state } = this
    if (this.pad > 0) {
      const frames = Math.min(this.pad, MAX_BLOCK)
      for (const channel of this.scratch) channel.fill(0, 0, frames)
      this.process(frames)
      this.pad -= frames
    } else this.feed(feed)
    while (this.pad <= 0 && this.discard > 0) {
      const available = rb.rubberband_available(state)
      if (available <= 0) break
      const got = rb.rubberband_retrieve(
        state,
        this.outArray,
        Math.min(available, this.discard, MAX_BLOCK),
      )
      if (got <= 0) break
      this.discard -= got
    }
  }

  /** Writes `count` stretched frames from `offset`. False if Rubber Band gave too few. */
  read(out: readonly Float32Array[], offset: number, count: number, feed: Feed): boolean {
    const { rb, state } = this
    let feeds = 0
    for (let done = 0; done < count;) {
      const available = rb.rubberband_available(state)
      if (available <= 0) {
        if (++feeds > MAX_FEEDS) return false
        this.feed(feed)
        continue
      }
      const got = rb.rubberband_retrieve(
        state,
        this.outArray,
        Math.min(available, count - done, MAX_BLOCK),
      )
      for (let c = 0; c < this.channels; c++)
        out[c]!.set(rb.memReadF32(this.outBuffers[c]!, got), offset + done)
      done += got
      feeds = 0
    }
    return true
  }

  private feed(feed: Feed) {
    const wanted = this.rb.rubberband_get_samples_required(this.state)
    const frames = Math.min(wanted > 0 ? wanted : 128, MAX_BLOCK)
    feed(this.scratch, frames)
    this.process(frames)
  }

  private process(frames: number) {
    for (let c = 0; c < this.channels; c++)
      this.rb.memWrite(this.inBuffers[c]!, this.scratch[c]!.subarray(0, frames))
    this.rb.rubberband_process(this.state, this.inArray, frames, 0)
  }
}
