import type {
  GanttBaseline,
  GanttBaselineTaskSnapshot,
  GanttTask,
} from '../types'
import { inclusiveDurationDays } from './criticalPath'
import { diffDays, isIsoDate, parseDate } from './ganttDates'

export type BaselineVarianceStatus =
  | 'slipped'
  | 'ahead'
  | 'on-baseline'
  | 'added'

export interface TaskBaselineVariance {
  taskId: string
  status: BaselineVarianceStatus
  snapshot: GanttBaselineTaskSnapshot | null
  startDeltaDays: number
  endDeltaDays: number
  durationDeltaDays: number
  label: string
}

export interface BaselineComparisonSummary {
  baselineId: string
  baselineName: string
  createdAt: string
  byTaskId: Map<string, TaskBaselineVariance>
  slippedCount: number
  aheadCount: number
  onBaselineCount: number
  addedCount: number
  removedCount: number
  removedTasks: GanttBaselineTaskSnapshot[]
  maxSlipDays: number
  worstSlipTaskId: string | null
  worstSlipTaskName: string | null
  baselineFinishDate: string | null
  currentFinishDate: string | null
  projectFinishDeltaDays: number | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function slugifyBaselineId(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'baseline'
  )
}

let baselineIdCounter = 0

function randomBaselineToken(): string {
  baselineIdCounter += 1
  const uuid =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 8)
      : Math.random().toString(36).slice(2, 10)
  return `${Date.now().toString(36)}-${uuid}-${baselineIdCounter}`
}

function uniqueBaselineId(
  name: string,
  existing: readonly GanttBaseline[],
): string {
  const taken = new Set(existing.map(b => b.id))
  const slug = slugifyBaselineId(name)
  let candidate = `baseline-${slug}-${randomBaselineToken()}`
  while (taken.has(candidate)) {
    candidate = `baseline-${slug}-${randomBaselineToken()}`
  }
  return candidate
}

/** Prototype-safe lookup for a task snapshot inside a baseline. */
export function getBaselineTaskSnapshot(
  baseline: GanttBaseline | null | undefined,
  taskId: string,
): GanttBaselineTaskSnapshot | null {
  if (!baseline || !isRecord(baseline.tasks)) return null
  if (!Object.prototype.hasOwnProperty.call(baseline.tasks, taskId)) {
    return null
  }
  const snap = baseline.tasks[taskId]
  return isRecord(snap) && typeof snap.start === 'string' && typeof snap.end === 'string'
    ? (snap as GanttBaselineTaskSnapshot)
    : null
}

export function latestFinishDate(
  items: readonly { end: string }[],
): string | null {
  if (items.length === 0) return null
  let latest = items[0]!.end
  for (let i = 1; i < items.length; i += 1) {
    if (items[i]!.end > latest) latest = items[i]!.end
  }
  return latest
}

export function createBaseline(
  name: string,
  tasks: readonly GanttTask[],
  existingBaselines: readonly GanttBaseline[] = [],
  createdAt: string = new Date().toISOString(),
): GanttBaseline {
  const trimmedName =
    name.trim() || `Baseline ${existingBaselines.length + 1}`
  const id = uniqueBaselineId(trimmedName, existingBaselines)
  const snapshots: Record<string, GanttBaselineTaskSnapshot> = Object.create(
    null,
  ) as Record<string, GanttBaselineTaskSnapshot>

  for (const task of tasks) {
    snapshots[task.id] = {
      taskId: task.id,
      name: task.name,
      start: task.start,
      end: task.end,
      durationDays: inclusiveDurationDays(task.start, task.end),
      ...(task.milestone ? { milestone: true } : {}),
    }
  }

  return {
    id,
    name: trimmedName,
    createdAt,
    tasks: snapshots,
    projectFinishDate: latestFinishDate(tasks),
  }
}

export function renameBaseline(
  baselines: readonly GanttBaseline[],
  baselineId: string,
  nextName: string,
): GanttBaseline[] {
  const trimmed = nextName.trim()
  if (!trimmed) return [...baselines]
  return baselines.map(baseline =>
    baseline.id === baselineId ? { ...baseline, name: trimmed } : baseline,
  )
}

export function deleteBaseline(
  baselines: readonly GanttBaseline[],
  baselineId: string,
): GanttBaseline[] {
  return baselines.filter(baseline => baseline.id !== baselineId)
}

function normalizeTaskSnapshot(
  key: string,
  value: unknown,
): GanttBaselineTaskSnapshot | null {
  if (!isRecord(value)) return null
  const taskId =
    typeof value.taskId === 'string' && value.taskId.trim()
      ? value.taskId.trim()
      : key.trim()
  if (!taskId) return null

  const start =
    typeof value.start === 'string' && isIsoDate(value.start.trim())
      ? value.start.trim()
      : ''
  if (!start) return null

  const rawEnd =
    typeof value.end === 'string' && isIsoDate(value.end.trim())
      ? value.end.trim()
      : start
  const end = rawEnd < start ? start : rawEnd

  const name =
    typeof value.name === 'string' && value.name.trim()
      ? value.name.trim()
      : taskId

  return {
    taskId,
    name,
    start,
    end,
    durationDays: inclusiveDurationDays(start, end),
    ...(value.milestone === true ? { milestone: true } : {}),
  }
}

export function normalizeBaselines(
  value: unknown,
): GanttBaseline[] | undefined {
  if (!Array.isArray(value)) return undefined
  const seenIds = new Set<string>()
  const normalized: GanttBaseline[] = []

  for (let i = 0; i < value.length; i += 1) {
    const item = value[i]
    if (!isRecord(item)) continue
    const id =
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim()
        : `baseline-${i + 1}`
    if (seenIds.has(id)) continue
    seenIds.add(id)

    const name =
      typeof item.name === 'string' && item.name.trim()
        ? item.name.trim()
        : `Baseline ${normalized.length + 1}`
    const createdAt =
      typeof item.createdAt === 'string' && item.createdAt.trim()
        ? item.createdAt.trim()
        : new Date().toISOString()

    const tasks: Record<string, GanttBaselineTaskSnapshot> = Object.create(
      null,
    ) as Record<string, GanttBaselineTaskSnapshot>
    if (isRecord(item.tasks)) {
      for (const [key, rawSnap] of Object.entries(item.tasks)) {
        const snap = normalizeTaskSnapshot(key, rawSnap)
        if (snap) tasks[snap.taskId] = snap
      }
    }

    const computedFinish = latestFinishDate(Object.values(tasks))
    const projectFinishDate =
      typeof item.projectFinishDate === 'string' &&
      isIsoDate(item.projectFinishDate.trim())
        ? item.projectFinishDate.trim()
        : computedFinish

    normalized.push({
      id,
      name,
      createdAt,
      tasks,
      projectFinishDate,
    })
  }

  return normalized.length ? normalized : undefined
}

export function formatVarianceLabel(
  status: BaselineVarianceStatus,
  endDeltaDays: number,
): string {
  if (status === 'added') return 'Added after baseline'
  if (endDeltaDays > 0) return `+${endDeltaDays}d slip`
  if (endDeltaDays < 0) return `${endDeltaDays}d ahead`
  return 'On baseline'
}

export function compareTaskToBaseline(
  task: GanttTask,
  baseline: GanttBaseline,
): TaskBaselineVariance {
  const snapshot = getBaselineTaskSnapshot(baseline, task.id)
  if (!snapshot) {
    return {
      taskId: task.id,
      status: 'added',
      snapshot: null,
      startDeltaDays: 0,
      endDeltaDays: 0,
      durationDeltaDays: 0,
      label: formatVarianceLabel('added', 0),
    }
  }

  const startDeltaDays = diffDays(parseDate(snapshot.start), parseDate(task.start))
  const endDeltaDays = diffDays(parseDate(snapshot.end), parseDate(task.end))
  const currentDuration = inclusiveDurationDays(task.start, task.end)
  const durationDeltaDays = currentDuration - snapshot.durationDays

  const status: BaselineVarianceStatus =
    endDeltaDays > 0 ? 'slipped' : endDeltaDays < 0 ? 'ahead' : 'on-baseline'

  return {
    taskId: task.id,
    status,
    snapshot,
    startDeltaDays,
    endDeltaDays,
    durationDeltaDays,
    label: formatVarianceLabel(status, endDeltaDays),
  }
}

export function comparePlanToBaseline(
  tasks: readonly GanttTask[],
  baseline: GanttBaseline,
): BaselineComparisonSummary {
  const byTaskId = new Map<string, TaskBaselineVariance>()
  let slippedCount = 0
  let aheadCount = 0
  let onBaselineCount = 0
  let addedCount = 0
  let maxSlipDays = 0
  let worstSlipTaskId: string | null = null
  let worstSlipTaskName: string | null = null
  let worstSlipEnd = ''

  const currentIds = new Set<string>()
  for (const task of tasks) {
    currentIds.add(task.id)
    const variance = compareTaskToBaseline(task, baseline)
    byTaskId.set(task.id, variance)

    if (variance.status === 'slipped') {
      slippedCount += 1
      if (
        variance.endDeltaDays > maxSlipDays ||
        (variance.endDeltaDays === maxSlipDays &&
          variance.endDeltaDays > 0 &&
          (task.end > worstSlipEnd ||
            (task.end === worstSlipEnd &&
              (worstSlipTaskId === null || task.id < worstSlipTaskId))))
      ) {
        maxSlipDays = variance.endDeltaDays
        worstSlipTaskId = task.id
        worstSlipTaskName = task.name
        worstSlipEnd = task.end
      }
    } else if (variance.status === 'ahead') {
      aheadCount += 1
    } else if (variance.status === 'on-baseline') {
      onBaselineCount += 1
    } else {
      addedCount += 1
    }
  }

  const removedTasks = Object.values(baseline.tasks)
    .filter(snap => !currentIds.has(snap.taskId))
    .sort((a, b) => a.start.localeCompare(b.start) || a.taskId.localeCompare(b.taskId))

  const baselineFinishDate =
    baseline.projectFinishDate ?? latestFinishDate(Object.values(baseline.tasks))
  const currentFinishDate = latestFinishDate(tasks)
  const projectFinishDeltaDays =
    baselineFinishDate && currentFinishDate
      ? diffDays(parseDate(baselineFinishDate), parseDate(currentFinishDate))
      : null

  return {
    baselineId: baseline.id,
    baselineName: baseline.name,
    createdAt: baseline.createdAt,
    byTaskId,
    slippedCount,
    aheadCount,
    onBaselineCount,
    addedCount,
    removedCount: removedTasks.length,
    removedTasks,
    maxSlipDays,
    worstSlipTaskId,
    worstSlipTaskName,
    baselineFinishDate,
    currentFinishDate,
    projectFinishDeltaDays,
  }
}
