import type { GanttTask } from '../types'
import type { CriticalPathResult } from './criticalPath'
import { dependencyIds } from './ganttDependencies'

/**
 * The schedule at a glance, for Direct → Schedule health: what is done, what
 * is late, what is next, and what in the links needs fixing. Dates are
 * `YYYY-MM-DD`, which sort as strings.
 */
export interface ScheduleTaskRef {
  id: string
  name: string
  end: string
}

export interface ScheduleHealth {
  taskCount: number
  milestoneCount: number
  linkCount: number
  doneCount: number
  /** Mean progress across tasks, 0–100. */
  averageProgress: number
  startDate: string | null
  finishDate: string | null
  /** Unfinished tasks whose end is before `today`, earliest first. */
  overdue: ScheduleTaskRef[]
  /** Unfinished milestones due today or later, soonest first (at most 5). */
  upcomingMilestones: ScheduleTaskRef[]
  /** Tasks that start before a predecessor ends. */
  conflictCount: number
  /** Links that name a task that no longer exists. */
  danglingCount: number
  hasCycle: boolean
  criticalCount: number
  criticalDurationDays: number
}

export function scheduleHealth(
  tasks: readonly GanttTask[],
  criticalPath: CriticalPathResult,
  today: string,
): ScheduleHealth {
  const ref = (task: GanttTask): ScheduleTaskRef => ({
    id: task.id,
    name: task.name,
    end: task.end,
  })
  const byEnd = (a: ScheduleTaskRef, b: ScheduleTaskRef) =>
    a.end.localeCompare(b.end)
  const starts = tasks.map(task => task.start).filter(Boolean).sort()
  const ends = tasks.map(task => task.end).filter(Boolean).sort()
  const unfinished = tasks.filter(task => task.progress < 100)
  return {
    taskCount: tasks.length,
    milestoneCount: tasks.filter(task => task.milestone).length,
    linkCount: tasks.reduce((sum, task) => sum + dependencyIds(task).length, 0),
    doneCount: tasks.length - unfinished.length,
    averageProgress: tasks.length
      ? Math.round(
          tasks.reduce((sum, task) => sum + task.progress, 0) / tasks.length,
        )
      : 0,
    startDate: starts[0] ?? null,
    finishDate: ends[ends.length - 1] ?? null,
    overdue: unfinished
      .filter(task => task.end < today)
      .map(ref)
      .sort(byEnd),
    upcomingMilestones: unfinished
      .filter(task => task.milestone && task.end >= today)
      .map(ref)
      .sort(byEnd)
      .slice(0, 5),
    conflictCount: criticalPath.scheduleConflicts.length,
    danglingCount: criticalPath.danglingDependencies.length,
    hasCycle: criticalPath.hasCycle,
    criticalCount: criticalPath.hasCycle
      ? 0
      : criticalPath.criticalTaskIds.length,
    criticalDurationDays: criticalPath.hasCycle
      ? 0
      : criticalPath.criticalDurationDays,
  }
}
