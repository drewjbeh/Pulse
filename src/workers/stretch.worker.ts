/// <reference lib="webworker" />
import { RubberBandInterface } from 'rubberband-wasm'
import { stretchSegment, type StretchJob } from '../core/export/segments'
import { Stretcher } from '../core/practice/stretcher'

/**
 * Stretches segments of a song for the export worker, which starts a few of these
 * (core/export/segments.ts). The first message sets it up, each further one is a segment.
 */
export interface StretchSetup {
  module: WebAssembly.Module
  rate: number
  channels: number
}
export type StretchReply = { out: Float32Array<ArrayBuffer>[] } | { error: string }

const scope = self as unknown as DedicatedWorkerGlobalScope
let stretcher: Promise<Stretcher> | null = null

const create = async ({ module, rate, channels }: StretchSetup) =>
  new Stretcher(await RubberBandInterface.initialize(module), rate, channels)

scope.onmessage = async (event: MessageEvent<StretchSetup | StretchJob>) => {
  const { data } = event
  if ('module' in data) {
    stretcher = create(data)
    stretcher.catch(() => {}) // reported with the first segment
    return
  }
  try {
    const out = stretchSegment(await stretcher!, data)
    const reply: StretchReply = { out }
    scope.postMessage(
      reply,
      out.map((channel) => channel.buffer),
    )
  } catch (error) {
    const reply: StretchReply = { error: error instanceof Error ? error.message : String(error) }
    scope.postMessage(reply)
  }
}
