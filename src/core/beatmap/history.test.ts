import { describe, expect, it } from 'vitest'
import { nudge } from './edit'
import { EditHistory } from './history'
import type { BeatMap } from './types'

const start = { offsetMs: 0 } as BeatMap

describe('EditHistory', () => {
  it('undoes and redoes, with labels', () => {
    const history = new EditHistory(start)
    history.apply('Nudge', (m) => nudge(m, 5))
    history.apply('Nudge more', (m) => nudge(m, 5))
    expect(history.current.offsetMs).toBe(10)
    expect(history.undoLabel).toBe('Nudge more')
    expect(history.undo().offsetMs).toBe(5)
    expect(history.redoLabel).toBe('Nudge more')
    expect(history.undo().offsetMs).toBe(0)
    expect(history.canUndo).toBe(false)
    expect(history.undo()).toBe(start)
    expect(history.redo().offsetMs).toBe(5)
    expect(history.redo().offsetMs).toBe(10)
    expect(history.canRedo).toBe(false)
  })

  it('keeps the original map and lists the steps made since, without undone ones', () => {
    const history = new EditHistory(start)
    history.apply('a', (m) => nudge(m, 1))
    history.apply('b', (m) => nudge(m, 1))
    expect(history.steps).toEqual(['a', 'b'])
    history.undo()
    expect(history.steps).toEqual(['a'])
    history.redo()
    expect(history.steps).toEqual(['a', 'b'])
    expect(history.original).toBe(start)
  })

  it('a new edit drops the redo steps', () => {
    const history = new EditHistory(start)
    history.apply('a', (m) => nudge(m, 1))
    history.undo()
    history.apply('b', (m) => nudge(m, 2))
    expect(history.canRedo).toBe(false)
    expect(history.current.offsetMs).toBe(2)
  })

  it('a command that changes nothing leaves no step', () => {
    const history = new EditHistory(start)
    history.apply('nothing', (m) => m)
    expect(history.canUndo).toBe(false)
  })

  it('keeps at least 100 steps (FR-E7), dropping the oldest past its limit', () => {
    const history = new EditHistory(start, undefined, 150)
    for (let i = 0; i < 160; i++) history.apply('step', (m) => nudge(m, 1))
    let undone = 0
    while (history.canUndo) {
      history.undo()
      undone++
    }
    expect(undone).toBe(150)
    expect(history.current.offsetMs).toBe(10)
    expect(history.steps).toHaveLength(10) // dropped steps can't be undone, but still count
    expect(new EditHistory(start).limit).toBeGreaterThanOrEqual(100)
  })
})
