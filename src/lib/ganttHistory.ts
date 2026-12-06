import type { GanttDocument } from '../types'

/**
 * Undo and redo for hand edits to the open timeline.
 *
 * The history holds whole documents (a timeline is small). Edits that arrive
 * in a quick run — a bar dragged across days, a name typed letter by letter —
 * collapse into one step, so one Undo puts the bar back where it started.
 * An undo or redo always ends the run, so the next edit is a step of its own.
 */
export interface GanttHistory {
  past: GanttDocument[]
  future: GanttDocument[]
  /** When the last edit was recorded; 0 once a run has ended. */
  lastAt: number
}

/** Steps kept; the oldest fall away first. */
export const HISTORY_LIMIT = 100
/** Edits closer together than this are one step. */
export const HISTORY_RUN_MS = 600

export function emptyHistory(): GanttHistory {
  return { past: [], future: [], lastAt: 0 }
}

/** Record that the document is about to change from `before`. */
export function recordEdit(
  history: GanttHistory,
  before: GanttDocument,
  at: number,
): GanttHistory {
  const continuesRun =
    history.lastAt > 0 &&
    at - history.lastAt < HISTORY_RUN_MS &&
    history.past.length > 0
  if (continuesRun) return { past: history.past, future: [], lastAt: at }
  const past = [...history.past, before]
  if (past.length > HISTORY_LIMIT) past.splice(0, past.length - HISTORY_LIMIT)
  return { past, future: [], lastAt: at }
}

export interface HistoryMove {
  history: GanttHistory
  document: GanttDocument
}

/** Step back from `current`, or null when there is nothing to undo. */
export function undoEdit(
  history: GanttHistory,
  current: GanttDocument,
): HistoryMove | null {
  const previous = history.past[history.past.length - 1]
  if (!previous) return null
  return {
    document: previous,
    history: {
      past: history.past.slice(0, -1),
      future: [current, ...history.future],
      lastAt: 0,
    },
  }
}

/** Step forward from `current`, or null when there is nothing to redo. */
export function redoEdit(
  history: GanttHistory,
  current: GanttDocument,
): HistoryMove | null {
  const next = history.future[0]
  if (!next) return null
  return {
    document: next,
    history: {
      past: [...history.past, current],
      future: history.future.slice(1),
      lastAt: 0,
    },
  }
}
