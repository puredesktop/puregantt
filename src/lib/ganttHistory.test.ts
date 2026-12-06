import { describe, expect, it } from 'vitest'
import { createDefaultGanttDocument } from './ganttDocument'
import {
  HISTORY_LIMIT,
  HISTORY_RUN_MS,
  emptyHistory,
  recordEdit,
  redoEdit,
  undoEdit,
} from './ganttHistory'

const doc = (title: string) => ({ ...createDefaultGanttDocument(title) })

describe('ganttHistory', () => {
  it('undoes and redoes one step at a time', () => {
    const a = doc('A')
    const b = doc('B')
    let history = recordEdit(emptyHistory(), a, 1_000)
    const undone = undoEdit(history, b)!
    expect(undone.document).toBe(a)
    history = undone.history
    expect(history.past).toHaveLength(0)
    const redone = redoEdit(history, a)!
    expect(redone.document).toBe(b)
    expect(redone.history.past).toEqual([a])
    expect(redone.history.future).toHaveLength(0)
  })

  it('collapses a quick run of edits into one step, and an undo ends the run', () => {
    const a = doc('A')
    let history = recordEdit(emptyHistory(), a, 1_000)
    history = recordEdit(history, doc('A1'), 1_000 + HISTORY_RUN_MS / 2)
    history = recordEdit(history, doc('A2'), 1_000 + HISTORY_RUN_MS)
    expect(history.past).toEqual([a])
    history = recordEdit(history, doc('A3'), 10_000)
    expect(history.past).toHaveLength(2)
    const undone = undoEdit(history, doc('A4'))!
    expect(undone.history.lastAt).toBe(0)
    expect(recordEdit(undone.history, doc('A5'), 10_001).past).toHaveLength(2)
  })

  it('drops redo on a new edit, keeps at most HISTORY_LIMIT steps, and answers null when empty', () => {
    let history = emptyHistory()
    for (let index = 0; index < HISTORY_LIMIT + 5; index += 1) {
      history = recordEdit(history, doc(`D${index}`), index * 10_000 + 1)
    }
    expect(history.past).toHaveLength(HISTORY_LIMIT)
    expect(history.past[0]!.title).toBe('D5')
    const undone = undoEdit(history, doc('now'))!
    expect(undone.history.future).toHaveLength(1)
    expect(recordEdit(undone.history, doc('x'), 1).future).toHaveLength(0)
    expect(undoEdit(emptyHistory(), doc('x'))).toBeNull()
    expect(redoEdit(emptyHistory(), doc('x'))).toBeNull()
  })
})
