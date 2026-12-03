import { describe, expect, it } from 'vitest'
import type { GanttTask } from '../types'
import { analyzeCriticalPath } from './criticalPath'
import { removeDependency } from './ganttDependencies'

describe('analyzeCriticalPath (CPM forward/backward pass)', () => {
  it('handles an empty task list cleanly', () => {
    const result = analyzeCriticalPath([])
    expect(result.hasCycle).toBe(false)
    expect(result.cycle).toBeNull()
    expect(result.criticalTaskIds).toEqual([])
    expect(result.criticalEdgeIds).toEqual([])
    expect(result.projectStartDate).toBeNull()
    expect(result.projectFinishDate).toBeNull()
    expect(result.projectDurationDays).toBe(0)
  })

  it('computes exact forward/backward pass for a single linear chain', () => {
    const tasks: GanttTask[] = [
      { id: 'a', name: 'Kickoff', start: '2026-06-01', end: '2026-06-03', progress: 100 },
      { id: 'b', name: 'Build', start: '2026-06-04', end: '2026-06-08', progress: 50, dependencies: 'a' },
      { id: 'c', name: 'Launch', start: '2026-06-09', end: '2026-06-09', progress: 0, dependencies: 'b', milestone: true },
    ]

    const result = analyzeCriticalPath(tasks)
    expect(result.hasCycle).toBe(false)
    expect(result.projectStartDate).toBe('2026-06-01')
    expect(result.projectFinishDate).toBe('2026-06-09')
    expect(result.projectDurationDays).toBe(9)
    expect(result.criticalTaskIds).toEqual(['a', 'b', 'c'])
    expect(result.criticalEdgeIds).toEqual(['a->b', 'b->c'])

    expect(result.tasks.get('a')).toMatchObject({
      durationDays: 3,
      earlyStart: 0,
      earlyFinish: 3,
      lateStart: 0,
      lateFinish: 3,
      earlyStartDate: '2026-06-01',
      earlyFinishDate: '2026-06-03',
      totalSlack: 0,
      freeFloat: 0,
      isCritical: true,
    })
    expect(result.tasks.get('b')).toMatchObject({
      durationDays: 5,
      earlyStart: 3,
      earlyFinish: 8,
      lateStart: 3,
      lateFinish: 8,
      totalSlack: 0,
      isCritical: true,
    })
    expect(result.tasks.get('c')).toMatchObject({
      durationDays: 1,
      earlyStart: 8,
      earlyFinish: 9,
      lateStart: 8,
      lateFinish: 9,
      earlyStartDate: '2026-06-09',
      earlyFinishDate: '2026-06-09',
      totalSlack: 0,
      isCritical: true,
    })
  })

  it('computes exact slack and critical edges in a diamond graph with slack', () => {
    const tasks: GanttTask[] = [
      { id: 'spec', name: 'Spec', start: '2026-05-01', end: '2026-05-05', progress: 100 },
      { id: 'design', name: 'Design', start: '2026-05-06', end: '2026-05-10', progress: 60, dependencies: 'spec' },
      { id: 'docs', name: 'Docs', start: '2026-05-06', end: '2026-05-08', progress: 20, dependencies: 'spec' },
      { id: 'build', name: 'Build', start: '2026-05-11', end: '2026-05-15', progress: 0, dependencies: 'design' },
      { id: 'launch', name: 'Launch', start: '2026-05-16', end: '2026-05-16', progress: 0, dependencies: 'build, docs', milestone: true },
    ]

    const result = analyzeCriticalPath(tasks)
    expect(result.projectDurationDays).toBe(16)
    expect(result.projectFinishDate).toBe('2026-05-16')
    expect(result.criticalTaskIds).toEqual(['spec', 'design', 'build', 'launch'])
    expect(result.criticalEdgeIds).toEqual([
      'spec->design',
      'design->build',
      'build->launch',
    ])
    expect(result.criticalEdgeIdSet.has('spec->docs')).toBe(false)
    expect(result.criticalEdgeIdSet.has('docs->launch')).toBe(false)

    expect(result.tasks.get('docs')).toMatchObject({
      earlyStart: 5,
      earlyFinish: 8,
      lateStart: 12,
      lateFinish: 15,
      totalSlack: 7,
      freeFloat: 7,
      isCritical: false,
    })
  })

  it('marks all branches on parallel equal-length critical paths', () => {
    const tasks: GanttTask[] = [
      { id: 'start', name: 'Start', start: '2026-07-01', end: '2026-07-02', progress: 100 },
      { id: 'backend', name: 'Backend', start: '2026-07-03', end: '2026-07-07', progress: 0, dependencies: 'start' },
      { id: 'frontend', name: 'Frontend', start: '2026-07-03', end: '2026-07-07', progress: 0, dependencies: 'start' },
      { id: 'ship', name: 'Ship', start: '2026-07-08', end: '2026-07-09', progress: 0, dependencies: 'backend, frontend' },
    ]

    const result = analyzeCriticalPath(tasks)
    expect(result.criticalTaskIds).toEqual(['start', 'backend', 'frontend', 'ship'])
    expect(result.criticalEdgeIds.sort()).toEqual([
      'backend->ship',
      'frontend->ship',
      'start->backend',
      'start->frontend',
    ])
  })

  it('excludes transitive shortcut edges with positive free float from criticalEdgeIds', () => {
    const tasks: GanttTask[] = [
      { id: 'a', name: 'A', start: '2026-08-01', end: '2026-08-05', progress: 0 },
      { id: 'b', name: 'B', start: '2026-08-06', end: '2026-08-10', progress: 0, dependencies: 'a' },
      { id: 'c', name: 'C', start: '2026-08-11', end: '2026-08-12', progress: 0, dependencies: 'a, b' },
    ]

    const result = analyzeCriticalPath(tasks)
    expect(result.criticalTaskIds).toEqual(['a', 'b', 'c'])
    expect(result.criticalEdgeIds).toEqual(['a->b', 'b->c'])
    const shortcut = result.edges.find(e => e.key === 'a->c')
    expect(shortcut).toMatchObject({ isCritical: false, freeFloat: 5 })
  })

  it('handles disconnected tasks with accurate slack', () => {
    const tasks: GanttTask[] = [
      { id: 'main', name: 'Main Track', start: '2026-09-01', end: '2026-09-10', progress: 0 },
      { id: 'side', name: 'Side Track', start: '2026-09-01', end: '2026-09-04', progress: 0 },
      { id: 'late-side', name: 'Late Finish', start: '2026-09-06', end: '2026-09-10', progress: 0 },
    ]

    const result = analyzeCriticalPath(tasks)
    expect(result.projectDurationDays).toBe(10)
    expect(result.criticalTaskIds).toEqual(['main', 'late-side'])
    expect(result.tasks.get('side')).toMatchObject({
      totalSlack: 6,
      freeFloat: 6,
      isCritical: false,
    })
    expect(result.tasks.get('late-side')).toMatchObject({
      totalSlack: 0,
      isCritical: true,
    })
  })

  it('detects dependency cycles and returns exact removable cycleEdges', () => {
    const cyclicTasks: GanttTask[] = [
      { id: 'a', name: 'Alpha', start: '2026-05-01', end: '2026-05-03', progress: 0, dependencies: 'c' },
      { id: 'b', name: 'Beta', start: '2026-05-04', end: '2026-05-06', progress: 0, dependencies: 'a' },
      { id: 'c', name: 'Gamma', start: '2026-05-07', end: '2026-05-09', progress: 0, dependencies: 'b' },
    ]

    const result = analyzeCriticalPath(cyclicTasks)
    expect(result.hasCycle).toBe(true)
    expect(result.cycle).not.toBeNull()
    expect(result.cycleTaskIds.sort()).toEqual(['a', 'b', 'c'])
    expect(result.criticalTaskIds).toEqual([])
    expect(result.criticalEdgeIds).toEqual([])
    expect(result.cycleEdges.length).toBeGreaterThanOrEqual(1)

    // Breaking the first reported cycle edge must immediately resolve the cycle
    const firstEdge = result.cycleEdges[0]!
    const repaired = removeDependency(
      cyclicTasks,
      firstEdge.sourceId,
      firstEdge.targetId,
    )
    const afterFix = analyzeCriticalPath(repaired)
    expect(afterFix.hasCycle).toBe(false)
    expect(afterFix.criticalTaskIds.length).toBeGreaterThan(0)
  })

  it('deduplicates repeated dependency ids and reports dangling dependencies safely', () => {
    const tasks: GanttTask[] = [
      { id: 'a', name: 'A', start: '2026-05-01', end: '2026-05-03', progress: 0 },
      { id: 'b', name: 'B', start: '2026-05-04', end: '2026-05-06', progress: 0, dependencies: 'a, a, missing' },
    ]

    const result = analyzeCriticalPath(tasks)
    expect(result.hasCycle).toBe(false)
    expect(result.edges).toHaveLength(1)
    expect(result.criticalEdgeIds).toEqual(['a->b'])
    expect(result.danglingDependencies).toEqual([
      { taskId: 'b', taskName: 'B', missingDependencyId: 'missing' },
    ])
  })
})
