import type { GanttTask } from '../types'
import { diffDays, parseDate, shiftDate } from './ganttDates'
import { dependencyIds, findDependencyCycle } from './ganttDependencies'

export interface CriticalPathTaskMetrics {
  taskId: string
  durationDays: number
  /** Offset in calendar days from `projectStartDate`. */
  earlyStart: number
  /** Exclusive finish offset in calendar days (`earlyStart + durationDays`). */
  earlyFinish: number
  /** Latest start offset in calendar days without delaying `projectFinishDate`. */
  lateStart: number
  /** Exclusive latest finish offset in calendar days (`lateStart + durationDays`). */
  lateFinish: number
  earlyStartDate: string
  earlyFinishDate: string
  lateStartDate: string
  lateFinishDate: string
  /** Total float (`lateStart - earlyStart`, clamped >= 0). */
  totalSlack: number
  /** Alias matching agent tool conventions. */
  slackDays: number
  /** Days this task can slip without delaying any immediate successor's `earlyStart`. */
  freeFloat: number
  isCritical: boolean
}

export interface CriticalPathEdge {
  key: string
  sourceId: string
  targetId: string
  isCritical: boolean
  freeFloat: number
}

export interface CriticalPathScheduleConflict {
  taskId: string
  taskName: string
  taskStart: string
  predecessorId: string
  predecessorName: string
  predecessorEnd: string
  overlapDays: number
}

export interface DanglingDependency {
  taskId: string
  taskName: string
  missingDependencyId: string
}

export interface CycleEdge {
  /** Predecessor task id (`sourceId`) that `targetId` depends on. */
  sourceId: string
  /** Dependent task id (`targetId`) holding `sourceId` in its `dependencies`. */
  targetId: string
}

export interface CriticalPathResult {
  byId: Map<string, GanttTask>
  preds: Map<string, string[]>
  succs: Map<string, string[]>
  topoOrder: string[]
  hasCycle: boolean
  cycle: string[] | null
  cycleTaskIds: string[]
  cycleEdges: CycleEdge[]
  danglingDependencies: DanglingDependency[]
  scheduleConflicts: CriticalPathScheduleConflict[]
  tasks: Map<string, CriticalPathTaskMetrics>
  slackDays: Map<string, number>
  /** All zero-slack critical tasks in deterministic topological order. */
  criticalTaskIds: string[]
  criticalTaskIdSet: Set<string>
  /** Single primary critical chain ending at `projectFinishDate`. */
  primaryCriticalChainIds: string[]
  criticalEdgeIds: string[]
  criticalEdgeIdSet: Set<string>
  edges: CriticalPathEdge[]
  projectStartDate: string | null
  projectFinishDate: string | null
  projectDurationDays: number
  /** Alias matching agent tool conventions. */
  criticalDurationDays: number
}

export function inclusiveDurationDays(start: string, end: string): number {
  return Math.max(1, diffDays(parseDate(start), parseDate(end)) + 1)
}

/** Collision-free key for a directed dependency edge (`sourceId` -> `targetId`). */
export function dependencyEdgeKey(sourceId: string, targetId: string): string {
  return JSON.stringify([sourceId, targetId])
}

/** Parse a key produced by `dependencyEdgeKey`. */
export function parseDependencyEdgeKey(
  key: string,
): [string, string] | null {
  try {
    const parsed = JSON.parse(key) as unknown
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      typeof parsed[1] === 'string'
    ) {
      return [parsed[0], parsed[1]]
    }
  } catch {
    // Fall through
  }
  return null
}

/**
 * Deterministic Critical Path Method (CPM) forward/backward pass.
 *
 * Uses inclusive calendar-day durations and treats each task's scheduled
 * `start` as a start-no-earlier-than floor (`ES = max(schedStart, max(EF(pred)))`).
 * When a dependency cycle is present, CPM dates/slack are withheld and the
 * exact cyclic tasks and removable edges are returned instead.
 */
export function analyzeCriticalPath(
  tasks: readonly GanttTask[],
): CriticalPathResult {
  const byId = new Map<string, GanttTask>()
  const preds = new Map<string, string[]>()
  const succs = new Map<string, string[]>()

  for (const task of tasks) {
    byId.set(task.id, task)
    preds.set(task.id, [])
    succs.set(task.id, [])
  }

  const danglingDependencies: DanglingDependency[] = []
  const scheduleConflicts: CriticalPathScheduleConflict[] = []
  const rawEdges: Array<{ sourceId: string; targetId: string }> = []

  for (const task of tasks) {
    const seenDeps = new Set<string>()
    for (const depId of dependencyIds(task)) {
      if (seenDeps.has(depId)) continue
      seenDeps.add(depId)

      const pred = byId.get(depId)
      if (!pred) {
        danglingDependencies.push({
          taskId: task.id,
          taskName: task.name,
          missingDependencyId: depId,
        })
        continue
      }

      preds.get(task.id)!.push(depId)
      succs.get(depId)!.push(task.id)
      rawEdges.push({ sourceId: depId, targetId: task.id })

      if (task.start <= pred.end) {
        scheduleConflicts.push({
          taskId: task.id,
          taskName: task.name,
          taskStart: task.start,
          predecessorId: pred.id,
          predecessorName: pred.name,
          predecessorEnd: pred.end,
          overlapDays: Math.max(
            1,
            diffDays(parseDate(task.start), parseDate(pred.end)),
          ),
        })
      }
    }
  }

  const cycle = findDependencyCycle(tasks)
  const hasCycle = cycle !== null
  const cycleTaskIds = cycle ? [...new Set(cycle)] : []
  const cycleEdges: CycleEdge[] = []
  if (cycle && cycle.length >= 2) {
    // In `findDependencyCycle`, each `cycle[i]` waits on `cycle[i + 1]`.
    for (let i = 0; i < cycle.length - 1; i += 1) {
      const targetId = cycle[i]!
      const sourceId = cycle[i + 1]!
      cycleEdges.push({ sourceId, targetId })
    }
  }

  // Kahn's topological sort with deterministic tie-breaking by start date then id.
  const inDegree = new Map<string, number>()
  for (const task of tasks) {
    inDegree.set(task.id, preds.get(task.id)!.length)
  }
  const ready = tasks
    .filter(task => (inDegree.get(task.id) ?? 0) === 0)
    .sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id))
    .map(task => task.id)

  const topoOrder: string[] = []
  while (ready.length > 0) {
    const id = ready.shift()!
    topoOrder.push(id)
    for (const succId of succs.get(id) ?? []) {
      const nextDeg = (inDegree.get(succId) ?? 1) - 1
      inDegree.set(succId, nextDeg)
      if (nextDeg === 0) {
        ready.push(succId)
        ready.sort((a, b) => {
          const ta = byId.get(a)!
          const tb = byId.get(b)!
          return ta.start.localeCompare(tb.start) || a.localeCompare(b)
        })
      }
    }
  }
  if (topoOrder.length < tasks.length) {
    const inTopo = new Set(topoOrder)
    for (const task of tasks) {
      if (!inTopo.has(task.id)) topoOrder.push(task.id)
    }
  }

  const metricsMap = new Map<string, CriticalPathTaskMetrics>()
  const slackDays = new Map<string, number>()
  let criticalTaskIds: string[] = []
  let primaryCriticalChainIds: string[] = []
  let projectStartDate: string | null = null
  let projectFinishDate: string | null = null
  let projectDurationDays = 0
  const edges: CriticalPathEdge[] = []

  if (tasks.length > 0 && !hasCycle) {
    projectStartDate = tasks.map(t => t.start).sort()[0]!
    const origin = parseDate(projectStartDate)

    const dur = new Map<string, number>()
    const es = new Map<string, number>()
    const ef = new Map<string, number>()

    // Forward pass
    for (const id of topoOrder) {
      const task = byId.get(id)!
      const d = inclusiveDurationDays(task.start, task.end)
      dur.set(id, d)
      const schedStart = diffDays(origin, parseDate(task.start))
      const taskPreds = preds.get(id)!
      const earlyStart =
        taskPreds.length === 0
          ? schedStart
          : Math.max(schedStart, ...taskPreds.map(p => ef.get(p) ?? 0))
      es.set(id, earlyStart)
      ef.set(id, earlyStart + d)
    }

    for (const finish of ef.values()) {
      if (finish > projectDurationDays) projectDurationDays = finish
    }
    projectFinishDate =
      projectDurationDays > 0
        ? shiftDate(projectStartDate, projectDurationDays - 1)
        : projectStartDate

    // Backward pass
    const ls = new Map<string, number>()
    const lf = new Map<string, number>()
    for (let i = topoOrder.length - 1; i >= 0; i -= 1) {
      const id = topoOrder[i]!
      const taskSuccs = succs.get(id)!
      const lateFinish =
        taskSuccs.length === 0
          ? projectDurationDays
          : Math.min(...taskSuccs.map(s => ls.get(s) ?? projectDurationDays))
      const d = dur.get(id)!
      const lateStart = lateFinish - d
      lf.set(id, lateFinish)
      ls.set(id, lateStart)
      const totalSlack = Math.max(0, lateStart - es.get(id)!)
      slackDays.set(id, totalSlack)
    }

    for (const id of topoOrder) {
      const d = dur.get(id)!
      const earlyStart = es.get(id)!
      const earlyFinish = ef.get(id)!
      const lateStart = ls.get(id)!
      const lateFinish = lf.get(id)!
      const totalSlack = slackDays.get(id)!
      const taskSuccs = succs.get(id)!
      const freeFloat =
        taskSuccs.length === 0
          ? Math.max(0, projectDurationDays - earlyFinish)
          : Math.max(
              0,
              Math.min(
                ...taskSuccs.map(
                  s => (es.get(s) ?? projectDurationDays) - earlyFinish,
                ),
              ),
            )

      metricsMap.set(id, {
        taskId: id,
        durationDays: d,
        earlyStart,
        earlyFinish,
        lateStart,
        lateFinish,
        earlyStartDate: shiftDate(projectStartDate, earlyStart),
        earlyFinishDate: shiftDate(projectStartDate, earlyFinish - 1),
        lateStartDate: shiftDate(projectStartDate, lateStart),
        lateFinishDate: shiftDate(projectStartDate, lateFinish - 1),
        totalSlack,
        slackDays: totalSlack,
        freeFloat,
        isCritical: totalSlack === 0,
      })
    }

    criticalTaskIds = topoOrder.filter(id => slackDays.get(id) === 0)

    // Reconstruct one primary critical chain ending at projectDurationDays
    const finishCandidates = topoOrder
      .filter(id => ef.get(id) === projectDurationDays && slackDays.get(id) === 0)
      .sort((a, b) => {
        const ta = byId.get(a)!
        const tb = byId.get(b)!
        return tb.end.localeCompare(ta.end) || a.localeCompare(b)
      })

    if (finishCandidates.length > 0) {
      const chain: string[] = []
      let cursor: string | null = finishCandidates[0]!
      const visited = new Set<string>()
      while (cursor && !visited.has(cursor)) {
        visited.add(cursor)
        chain.push(cursor)
        const curEs: number = es.get(cursor)!
        const critPreds: string[] = (preds.get(cursor) ?? [])
          .filter(p => slackDays.get(p) === 0 && ef.get(p) === curEs)
          .sort((a, b) => (ef.get(b) ?? 0) - (ef.get(a) ?? 0) || a.localeCompare(b))
        cursor = critPreds[0] ?? null
      }
      primaryCriticalChainIds = chain.reverse()
    }

    const criticalSet = new Set(criticalTaskIds)
    for (const { sourceId, targetId } of rawEdges) {
      const sourceEf = ef.get(sourceId) ?? 0
      const targetEs = es.get(targetId) ?? 0
      const edgeFreeFloat = Math.max(0, targetEs - sourceEf)
      const isCritical =
        criticalSet.has(sourceId) &&
        criticalSet.has(targetId) &&
        sourceEf === targetEs
      edges.push({
        key: dependencyEdgeKey(sourceId, targetId),
        sourceId,
        targetId,
        isCritical,
        freeFloat: edgeFreeFloat,
      })
    }
  } else {
    for (const { sourceId, targetId } of rawEdges) {
      edges.push({
        key: dependencyEdgeKey(sourceId, targetId),
        sourceId,
        targetId,
        isCritical: false,
        freeFloat: 0,
      })
    }
  }

  const criticalTaskIdSet = new Set(criticalTaskIds)
  const criticalEdgeIds = edges.filter(e => e.isCritical).map(e => e.key)
  const criticalEdgeIdSet = new Set(criticalEdgeIds)

  return {
    byId,
    preds,
    succs,
    topoOrder,
    hasCycle,
    cycle,
    cycleTaskIds,
    cycleEdges,
    danglingDependencies,
    scheduleConflicts,
    tasks: metricsMap,
    slackDays,
    criticalTaskIds,
    criticalTaskIdSet,
    primaryCriticalChainIds,
    criticalEdgeIds,
    criticalEdgeIdSet,
    edges,
    projectStartDate,
    projectFinishDate,
    projectDurationDays,
    criticalDurationDays: projectDurationDays,
  }
}
