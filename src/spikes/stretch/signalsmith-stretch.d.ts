// Types for signalsmith-stretch 1.3 (the package ships none), from its README and source.

declare module 'signalsmith-stretch' {
  /** A scheduled change; times in seconds. `output` is the context time the change is heard. */
  export interface StretchSchedule {
    output?: number
    active?: boolean
    input?: number
    rate?: number
    semitones?: number
    tonalityHz?: number
    formantSemitones?: number
    formantCompensation?: boolean
    formantBaseHz?: number
    /** Loop a section of the input; disabled when both are equal. */
    loopStart?: number
    loopEnd?: number
  }

  export interface StretchConfig {
    blockMs?: number | null
    intervalMs?: number
    splitComputation?: boolean
    preset?: 'default' | 'cheaper'
  }

  export interface StretchNode extends AudioWorkletNode {
    /** Current input time within the loaded buffers, updated about every 100 ms. */
    inputTime: number
    schedule(change: StretchSchedule): Promise<unknown>
    start(
      when?: number | StretchSchedule,
      offset?: number,
      duration?: number,
      rate?: number,
    ): Promise<unknown>
    stop(when?: number): Promise<unknown>
    /** Appends one buffer per channel; resolves to the new end time. Pass a transfer list last. */
    addBuffers(buffers: Float32Array[], transfer?: Transferable[]): Promise<number>
    dropBuffers(toSeconds?: number): Promise<{ start: number; end: number }>
    latency(): Promise<number>
    configure(config: StretchConfig): Promise<unknown>
    setUpdateInterval(seconds: number, callback?: (inputTime: number) => void): Promise<unknown>
  }

  interface SignalsmithStretchFactory {
    (context: BaseAudioContext, options?: AudioWorkletNodeOptions): Promise<StretchNode>
    /** Same-origin URL of this module for `audioWorklet.addModule()`; the default is a blob: URL. */
    moduleUrl?: string
  }

  const SignalsmithStretch: SignalsmithStretchFactory
  export default SignalsmithStretch
}
