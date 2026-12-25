/**
 * Saves a song a moment after each change (SPEC FR-S1), and knows whether everything is saved: a
 * failed save is tried again until it succeeds, and `flush` tells whether it did, so nothing
 * closes a song whose edits exist only in memory.
 */
export class Autosave {
  /** Counts changes; everything up to `saved` is stored. */
  private revision = 0
  private saved = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  /** When the timer runs out. */
  private due = 0
  private running: { revision: number; done: Promise<boolean> } | null = null
  private stopped = false

  constructor(
    /** Writes the current state. Called synchronously, so that a save on page close gets out. */
    private readonly write: () => Promise<void>,
    /** After each attempt: null when everything is saved, else what went wrong. */
    private readonly report: (error: unknown) => void,
    private readonly delayMs = 250,
    private readonly retryMs = 5000,
  ) {}

  /** Something changed: save it soon, also when the changes keep coming. */
  changed(): void {
    this.revision++
    this.schedule(this.delayMs)
  }

  private schedule(ms: number) {
    if (this.stopped) return
    const due = Date.now() + ms
    if (this.timer !== null) {
      if (this.due <= due) return // a new change doesn't put off the save of the ones before
      clearTimeout(this.timer)
    }
    this.due = due
    this.timer = setTimeout(() => {
      this.timer = null
      void this.flush()
    }, ms)
  }

  /** Whether something isn't saved yet; a write on its way doesn't count as saved. */
  get pending(): boolean {
    return !this.stopped && this.saved !== this.revision
  }

  /** Saves now whatever isn't saved yet; resolves to whether everything is. */
  flush(): Promise<boolean> {
    if (this.stopped || this.saved === this.revision) return Promise.resolve(true)
    // Exactly this state is being written already.
    if (this.running?.revision === this.revision) return this.running.done
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
    const { revision } = this
    const settle = (error: unknown) => {
      if (this.running?.done === done) this.running = null
      if (error === null) this.saved = Math.max(this.saved, revision)
      const complete = this.saved === this.revision
      if (this.stopped) return complete
      if (error !== null && !complete) {
        this.report(error)
        // A newer change already has its own timer.
        if (this.timer === null) this.schedule(this.retryMs)
      } else if (complete) this.report(null)
      return complete
    }
    const done: Promise<boolean> = this.write().then(
      () => settle(null),
      (error: unknown) => settle(error ?? new Error('unknown error')),
    )
    this.running = { revision, done }
    return done
  }

  /** The song is closed: no more saves or reports. */
  stop(): void {
    this.stopped = true
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
  }
}
