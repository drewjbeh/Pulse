import { RubberBandInterface } from 'rubberband-wasm'
import { PracticeEngine } from '../core/practice/engine'
import { Stretcher } from '../core/practice/stretcher'
import { PRACTICE_PROCESSOR, type PracticeMessage, type PracticeReply } from './protocol'

/**
 * The AudioWorklet around `PracticeEngine` (SPEC §6.5): it holds the whole song, since the Android
 * app has no SharedArrayBuffer, and renders music (output 0) and click (output 1, mono), so their
 * volumes are plain GainNodes. The WebAssembly.Module is compiled on the page and posted here.
 */
class PracticeProcessor extends AudioWorkletProcessor {
  #engine: PracticeEngine | null = null
  #song: Int16Array[] = []

  constructor() {
    super()
    this.port.onmessage = (event: MessageEvent<PracticeMessage>) => {
      this.#handle(event.data).catch((error: unknown) => this.#fail(error))
    }
  }

  #reply(message: PracticeReply) {
    this.port.postMessage(message)
  }

  #fail(error: unknown) {
    this.#engine?.reset()
    this.#reply({ type: 'error', message: String(error) })
  }

  async #handle(message: PracticeMessage) {
    if (message.type === 'init') {
      const rb = await RubberBandInterface.initialize(message.module)
      const stretcher = () => new Stretcher(rb, sampleRate, message.channels)
      this.#engine = new PracticeEngine(
        sampleRate,
        message.channels,
        [stretcher(), stretcher()],
        (event) => this.#reply(event),
      )
      this.#reply({ type: 'ready' })
      return
    }
    const engine = this.#engine
    if (!engine) throw new Error('playback is not ready')
    switch (message.type) {
      case 'song':
        this.#song = message.channels
        engine.setSong(message.channels)
        break
      case 'unload':
        engine.setSong([])
        for (const { buffer } of this.#song)
          (buffer as ArrayBuffer & { transfer?: (length: number) => unknown }).transfer?.(0)
        this.#song = []
        break
      case 'clicks':
        engine.setClicks(message.clicks)
        break
      case 'sound':
        engine.setSound(message.samples, message.levels)
        break
      case 'play':
        engine.play(message)
        break
      case 'change':
        engine.change(message)
        break
      case 'stop':
        engine.stop(currentFrame)
        break
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const engine = this.#engine
    const music = outputs[0]
    const click = outputs[1]?.[0]
    if (!engine?.active || !music || !click) return true
    try {
      engine.render(music, click, currentFrame)
    } catch (error) {
      this.#fail(error)
    }
    return true
  }
}

registerProcessor(PRACTICE_PROCESSOR, PracticeProcessor)
