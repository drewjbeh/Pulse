/// <reference lib="webworker" />
import rubberbandWasmUrl from 'rubberband-wasm/dist/rubberband.wasm?url'
import { RubberBandInterface } from 'rubberband-wasm'
import { clickSamples } from '../core/click/sounds'
import type { Stereo } from '../core/export/limiter'
import { encodeMp3 } from '../core/export/mp3'
import { forRepeat, type ExportPlan } from '../core/export/plan'
import { renderExport, stretchInOne, type StretchedMusic } from '../core/export/render'
import { canSegment, stretchInSegments } from '../core/export/segments'
import { encodeWav } from '../core/export/wav'
import { Stretcher } from '../core/practice/stretcher'
import type { ExportRequest, ExportResponse } from './protocol'
import { createStretchPool } from './stretch-pool'

/**
 * Export worker (SPEC §6.5): renders click, mix or split stereo in 10 s chunks into a WAV or MP3
 * file, off the main thread. One export per worker; the page ends it to cancel.
 */
const scope = self as unknown as DedicatedWorkerGlobalScope
const post = (reply: ExportResponse) => scope.postMessage(reply)

/** Where the workers' segments met, and how many of those places had to be crossfaded. */
const seams = { count: 0, faded: 0 }

/** Stretches the music, in several workers where that works and pays off. */
async function stretch(plan: ExportPlan, playback: Int16Array[]): Promise<() => StretchedMusic> {
  const response = await fetch(rubberbandWasmUrl)
  const module = await WebAssembly.compile(await response.arrayBuffer())
  const setup = { module, rate: plan.rate, channels: playback.length }
  // Safari has workers inside workers since 15.5.
  if (typeof Worker === 'undefined' || !canSegment(plan)) {
    const rb = await RubberBandInterface.initialize(module)
    const stretcher = new Stretcher(rb, setup.rate, setup.channels)
    return () => stretchInOne(plan, playback, stretcher)
  }
  const pool = createStretchPool(setup)
  return () =>
    stretchInSegments(plan, playback, pool, (exact) => {
      seams.count++
      if (!exact) seams.faded++
    })
}

async function run(request: ExportRequest): Promise<Blob> {
  const { playback, format, rate } = request
  const plan = forRepeat(request.plan, rate)
  const options = { ...request.mix, samples: clickSamples(request.sound, plan.rate) }
  const stretched = plan.timeline.speed !== 1 && options.mode !== 'click'
  const music = stretched ? await stretch(plan, playback) : null
  const frames = Math.round((request.plan.frames * rate) / plan.rate)
  async function* render(): AsyncGenerator<Stereo> {
    let done = 0
    for await (const chunk of renderExport(plan, playback, options, rate, music?.())) {
      yield chunk
      done += chunk[0].length
      post({ type: 'progress', done: done / frames })
    }
  }
  if (format === 'mp3') {
    const { createMp3Encoder } = await import('wasm-media-encoders')
    const mp3 = await encodeMp3(render, rate, request.mp3Kbps, frames, await createMp3Encoder())
    return new Blob([mp3 as Uint8Array<ArrayBuffer>], { type: 'audio/mpeg' })
  }
  // Each piece goes to the browser's blob store, which can move it to disk: 15 minutes at half
  // speed are 476 MB as 24-bit WAV.
  const pieces: Blob[] = []
  for await (const bytes of encodeWav(render(), frames, rate, format === 'wav24' ? 24 : 16))
    pieces.push(new Blob([bytes as Uint8Array<ArrayBuffer>]))
  return new Blob(pieces, { type: 'audio/wav' })
}

scope.onmessage = async (event: MessageEvent<ExportRequest>) => {
  try {
    const started = performance.now()
    const file = await run(event.data)
    post({ type: 'exported', file, renderMs: Math.round(performance.now() - started), seams })
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}
