import type { ClickLevels } from '../core/click/render'
import type { ClickSamples } from '../core/click/sounds'
import type { PackedClicks } from '../core/practice/clicks'
import type { ChangeRequest, EngineEvent, PlayRequest } from '../core/practice/engine'

/**
 * Messages between the player (page) and the practice worklet. Types only and lib-neutral, so
 * both tsconfigs can import it. The worklet handles messages on the audio thread: keep them small.
 */

export const PRACTICE_PROCESSOR = 'pulse-practice'

export type PracticeMessage =
  | { type: 'init'; module: WebAssembly.Module; channels: number }
  /** The song's 16-bit channels at the context's rate. Transferred. */
  | { type: 'song'; channels: Int16Array[] }
  /** Frees the song's memory at once, without waiting for a garbage collection. */
  | { type: 'unload' }
  | { type: 'clicks'; clicks: PackedClicks }
  | { type: 'sound'; samples: ClickSamples; levels: ClickLevels }
  | ({ type: 'play' } & PlayRequest)
  | ({ type: 'change' } & ChangeRequest)
  | { type: 'stop' }

export type PracticeReply = { type: 'ready' } | { type: 'error'; message: string } | EngineEvent
