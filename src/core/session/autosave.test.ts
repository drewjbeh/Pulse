import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Autosave } from './autosave'

describe('Autosave', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  /** A store that takes 10 ms per write and can be made to fail. */
  function setup() {
    const store = { value: 0, stored: 0, failing: false, writes: 0 }
    const reports: unknown[] = []
    const autosave = new Autosave(
      () => {
        store.writes++
        const { value, failing } = store
        return new Promise((resolve, reject) =>
          setTimeout(() => {
            if (failing) return reject(new Error('full'))
            store.stored = value
            resolve()
          }, 10),
        )
      },
      (error) => reports.push(error),
    )
    const change = () => {
      store.value++
      autosave.changed()
    }
    return { store, reports, autosave, change }
  }

  it('saves changes made together once, a moment after the first', async () => {
    const { store, reports, change } = setup()
    for (let i = 0; i < 5; i++) change()
    await vi.advanceTimersByTimeAsync(240)
    expect(store.writes).toBe(0)
    await vi.advanceTimersByTimeAsync(60)
    expect([store.writes, store.stored]).toEqual([1, 5])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(store.writes).toBe(1)
    expect(reports).toEqual([null])
  })

  it('saves while the changes keep coming', async () => {
    const { store, change } = setup()
    for (let i = 0; i < 30; i++) {
      change()
      await vi.advanceTimersByTimeAsync(100)
      // Never more than a delay and a write behind.
      expect(store.value - store.stored).toBeLessThanOrEqual(3)
    }
    await vi.advanceTimersByTimeAsync(300)
    expect(store.stored).toBe(30)
  })

  it('a change after a flush, or after a failed save, is saved after the usual delay', async () => {
    const { store, autosave, change } = setup()
    change()
    void autosave.flush()
    await vi.advanceTimersByTimeAsync(1000)
    store.failing = true
    change()
    await vi.advanceTimersByTimeAsync(300) // failed: the next try is 5 s away
    store.failing = false
    change()
    await vi.advanceTimersByTimeAsync(300)
    expect(store.stored).toBe(3)
  })

  it('flush writes at once, and not again when nothing changed', async () => {
    const { store, autosave, change } = setup()
    change()
    const done = autosave.flush()
    expect(store.writes).toBe(1) // synchronously: the page may be closing
    await vi.advanceTimersByTimeAsync(10)
    expect(await done).toBe(true)
    expect(await autosave.flush()).toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(store.writes).toBe(1)
  })

  it('flush waits for a write already on its way, and tells that it failed', async () => {
    const { store, autosave, change } = setup()
    store.failing = true
    change()
    await vi.advanceTimersByTimeAsync(255) // the write has started, not ended
    const done = autosave.flush()
    expect(store.writes).toBe(1)
    await vi.advanceTimersByTimeAsync(10)
    expect(await done).toBe(false)
  })

  it('keeps trying after a failure until it is saved', async () => {
    const { store, reports, change } = setup()
    store.failing = true
    change()
    await vi.advanceTimersByTimeAsync(300)
    expect(reports.map(String)).toEqual(['Error: full'])
    store.failing = false
    await vi.advanceTimersByTimeAsync(6000)
    expect(store.stored).toBe(1)
    expect(reports.at(-1)).toBeNull()
  })

  it('flush tries again after a failure', async () => {
    const { store, autosave, change } = setup()
    store.failing = true
    change()
    await vi.advanceTimersByTimeAsync(300)
    store.failing = false
    const done = autosave.flush()
    await vi.advanceTimersByTimeAsync(10)
    expect(await done).toBe(true)
    expect(store.stored).toBe(1)
  })

  it('a change during a write is saved too', async () => {
    const { store, autosave, change } = setup()
    change()
    const first = autosave.flush()
    change()
    const second = autosave.flush()
    await vi.advanceTimersByTimeAsync(10)
    expect([await first, await second]).toEqual([false, true]) // the first missed the change
    expect(store.stored).toBe(2)
  })

  it('is pending until a write has finished', async () => {
    const { autosave, change } = setup()
    expect(autosave.pending).toBe(false)
    change()
    expect(autosave.pending).toBe(true)
    const done = autosave.flush()
    expect(autosave.pending).toBe(true)
    await vi.advanceTimersByTimeAsync(10)
    await done
    expect(autosave.pending).toBe(false)
  })

  it('reports and saves nothing once stopped', async () => {
    const { store, reports, autosave, change } = setup()
    store.failing = true
    change()
    void autosave.flush()
    autosave.stop()
    await vi.advanceTimersByTimeAsync(20_000)
    expect([store.writes, reports.length]).toEqual([1, 0])
  })
})
