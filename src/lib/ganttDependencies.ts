import type { GanttTask } from '../types'

/**
 * Dependency rules shared by the UI and the agent tools — both edit the
 * same task list through these functions, so a link the chart refuses is
 * a link the drawer refuses too.
 *
 * A task's `dependencies` is a comma-joined list of task ids it waits on.
 */

export function dependencyIds(task: Pick<GanttTask, 'dependencies'>): string[] {
  return (task.dependencies ?? '')
    .split(',')
    .map(part => part.trim())
    .filter(Boolean)
}

/** Back to the stored form; `undefined` when the list is empty. */
export function joinDependencies(ids: string[]): string | undefined {
  const unique = [...new Set(ids.map(id => id.trim()).filter(Boolean))]
  return unique.length ? unique.join(', ') : undefined
}

/**
 * The first dependency cycle in the task list, as the chain of ids that
 * closes on itself (`['a', 'b', 'a']`), or `null` when the graph is a DAG.
 * Ids that name no task are skipped — they cannot close a cycle.
 */
export function findDependencyCycle(
  tasks: readonly Pick<GanttTask, 'id' | 'dependencies'>[],
): string[] | null {
  const byId = new Map(tasks.map(task => [task.id, task]))
  const state = new Map<string, 'visiting' | 'done'>()
  const pathIndex = new Map<string, number>()

  for (const root of tasks) {
    if (state.has(root.id)) continue

    const path: string[] = []
    const stack: Array<{ id: string; deps: string[]; nextIdx: number }> = []

    const pushNode = (id: string): void => {
      const task = byId.get(id)
      if (!task) return
      state.set(id, 'visiting')
      pathIndex.set(id, path.length)
      path.push(id)
      stack.push({ id, deps: dependencyIds(task), nextIdx: 0 })
    }

    pushNode(root.id)

    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!
      if (frame.nextIdx >= frame.deps.length) {
        stack.pop()
        path.pop()
        pathIndex.delete(frame.id)
        state.set(frame.id, 'done')
        continue
      }

      const dep = frame.deps[frame.nextIdx]!
      frame.nextIdx += 1
      if (!byId.has(dep)) continue

      const mark = state.get(dep)
      if (mark === 'done') continue
      if (mark === 'visiting') {
        const startIdx = pathIndex.get(dep) ?? 0
        return [...path.slice(startIdx), dep]
      }
      pushNode(dep)
    }
  }
  return null
}

/** Would making `taskId` wait on `dependencyId` close a cycle? */
export function wouldCreateCycle(
  tasks: readonly Pick<GanttTask, 'id' | 'dependencies'>[],
  taskId: string,
  dependencyId: string,
): boolean {
  if (taskId === dependencyId) return true
  const trial = tasks.map(task =>
    task.id === taskId
      ? {
          id: task.id,
          dependencies: joinDependencies([...dependencyIds(task), dependencyId]),
        }
      : task,
  )
  return findDependencyCycle(trial) !== null
}

/**
 * Make `targetId` wait on `sourceId`. Returns the same array when the link
 * already exists, the ids are unknown, or the link would close a cycle —
 * callers compare identity to learn whether anything changed.
 */
export function addDependency(
  tasks: GanttTask[],
  sourceId: string,
  targetId: string,
): GanttTask[] {
  if (sourceId === targetId) return tasks
  const target = tasks.find(task => task.id === targetId)
  if (!target || !tasks.some(task => task.id === sourceId)) return tasks
  const existing = dependencyIds(target)
  if (existing.includes(sourceId)) return tasks
  if (wouldCreateCycle(tasks, targetId, sourceId)) return tasks
  return tasks.map(task =>
    task.id === targetId
      ? { ...task, dependencies: joinDependencies([...existing, sourceId]) }
      : task,
  )
}

/** Stop `targetId` waiting on `sourceId`. */
export function removeDependency(
  tasks: GanttTask[],
  sourceId: string,
  targetId: string,
): GanttTask[] {
  return tasks.map(task => {
    if (task.id !== targetId) return task
    const next = joinDependencies(
      dependencyIds(task).filter(id => id !== sourceId),
    )
    return next === task.dependencies ? task : { ...task, dependencies: next }
  })
}

/** Drop a task and every reference other tasks hold to it. */
export function removeTask(tasks: GanttTask[], taskId: string): GanttTask[] {
  return tasks
    .filter(task => task.id !== taskId)
    .map(task => {
      const next = joinDependencies(
        dependencyIds(task).filter(id => id !== taskId),
      )
      return next === task.dependencies ? task : { ...task, dependencies: next }
    })
}
