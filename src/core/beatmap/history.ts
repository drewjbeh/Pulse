import type { BeatMap } from './types'

/**
 * Undo and redo (SPEC FR-E7): snapshots of the BeatMap after each edit command. A BeatMap is
 * small (a few thousand beats), so whole snapshots are simpler and safer than inverse commands.
 */
export class EditHistory {
  private past: { map: BeatMap; label: string }[] = []
  private future: { map: BeatMap; label: string }[] = []
  /** Labels of the steps past the limit: still part of the map, but no longer undoable. */
  private readonly dropped: string[] = []
  /** The map before any edit: what the analysis found. */
  readonly original: BeatMap

  constructor(
    private present: BeatMap,
    /** FR-E7 asks for at least 100 steps. */
    readonly limit = 200,
  ) {
    this.original = present
  }

  get current(): BeatMap {
    return this.present
  }

  /** Applies a command; a command that changes nothing leaves no step. */
  apply(label: string, command: (map: BeatMap) => BeatMap): BeatMap {
    const next = command(this.present)
    if (next === this.present) return next
    this.past.push({ map: this.present, label })
    if (this.past.length > this.limit) this.dropped.push(this.past.shift()!.label)
    this.future = []
    this.present = next
    return next
  }

  /** The labels of all steps from `original` to `current`, oldest first; undone steps are out. */
  get steps(): string[] {
    return [...this.dropped, ...this.past.map((step) => step.label)]
  }

  get canUndo(): boolean {
    return this.past.length > 0
  }

  get canRedo(): boolean {
    return this.future.length > 0
  }

  /** The label of the step undo would revert, for the button's tooltip. */
  get undoLabel(): string | null {
    return this.past.at(-1)?.label ?? null
  }

  get redoLabel(): string | null {
    return this.future.at(-1)?.label ?? null
  }

  undo(): BeatMap {
    const step = this.past.pop()
    if (!step) return this.present
    this.future.push({ map: this.present, label: step.label })
    this.present = step.map
    return this.present
  }

  redo(): BeatMap {
    const step = this.future.pop()
    if (!step) return this.present
    this.past.push({ map: this.present, label: step.label })
    this.present = step.map
    return this.present
  }
}
