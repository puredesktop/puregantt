import { describe, expect, it } from 'vitest'
import type { GanttTask } from '../types'
import {
  comparePlanToBaseline,
  compareTaskToBaseline,
  createBaseline,
  deleteBaseline,
  normalizeBaselines,
  renameBaseline,
} from './baselines'
import {
  createDefaultGanttDocument,
  parseGanttDocument,
  serializeGanttDocument,
} from './ganttDocument'
import { mergeGantts } from './ganttMerge'

const INITIAL_TASKS: GanttTask[] = [
  { id: 't1', name: 'Spec', start: '2026-05-01', end: '2026-05-05', progress: 100, phase: 'Discovery' },
  { id: 't2', name: 'Design', start: '2026-05-06', end: '2026-05-10', progress: 50, dependencies: 't1', phase: 'Design' },
  { id: 't3', name: 'Build', start: '2026-05-11', end: '2026-05-15', progress: 0, dependencies: 't2', phase: 'Build' },
  { id: 't4', name: 'Launch', start: '2026-05-16', end: '2026-05-16', progress: 0, dependencies: 't3', phase: 'Launch', milestone: true },
]

describe('named baselines', () => {
  it('creates named baseline snapshots with durations, milestones, and unique collision-free ids', () => {
    const b1 = createBaseline('Board Approved v1', INITIAL_TASKS, [], '2026-05-01T09:00:00.000Z')
    expect(b1.id.startsWith('baseline-board-approved-v1-')).toBe(true)
    expect(b1.name).toBe('Board Approved v1')
    expect(b1.createdAt).toBe('2026-05-01T09:00:00.000Z')
    expect(b1.projectFinishDate).toBe('2026-05-16')
    expect(b1.tasks.t1).toMatchObject({ start: '2026-05-01', end: '2026-05-05', durationDays: 5 })
    expect(b1.tasks.t4).toMatchObject({ durationDays: 1, milestone: true })

    // Even independent concurrent captures with the same name get distinct IDs
    const b2 = createBaseline('Board Approved v1', INITIAL_TASKS, [])
    expect(b2.id).not.toBe(b1.id)

    const b3 = createBaseline('   ', INITIAL_TASKS, [b1, b2])
    expect(b3.name).toBe('Baseline 3')
  })

  it('renames and deletes baselines cleanly', () => {
    const b1 = createBaseline('Q3 Kickoff', INITIAL_TASKS)
    const b2 = createBaseline('Mid-Quarter', INITIAL_TASKS, [b1])

    const renamed = renameBaseline([b1, b2], b1.id, 'Board Approved v1')
    expect(renamed[0]?.name).toBe('Board Approved v1')
    expect(renamed[1]?.name).toBe('Mid-Quarter')

    // Blank rename is a no-op
    expect(renameBaseline(renamed, b1.id, '   ')[0]?.name).toBe('Board Approved v1')

    const afterDelete = deleteBaseline(renamed, b1.id)
    expect(afterDelete).toHaveLength(1)
    expect(afterDelete[0]?.id).toBe(b2.id)
  })

  it('computes per-task and plan-level schedule variance accurately', () => {
    const baseline = createBaseline('Board Approved v1', INITIAL_TASKS)
    const updatedTasks: GanttTask[] = [
      // On baseline
      { ...INITIAL_TASKS[0]! },
      // Ahead by 2 days (ended May 8 instead of May 10)
      { ...INITIAL_TASKS[1]!, end: '2026-05-08' },
      // Slipped by 4 days (May 14..May 19 instead of May 11..May 15)
      { ...INITIAL_TASKS[2]!, start: '2026-05-14', end: '2026-05-19' },
      // Slipped by 3 days (May 19 instead of May 16)
      { ...INITIAL_TASKS[3]!, start: '2026-05-19', end: '2026-05-19' },
      // Added after baseline
      { id: 't5', name: 'Post-Launch Audit', start: '2026-05-20', end: '2026-05-21', progress: 0 },
    ]

    expect(compareTaskToBaseline(updatedTasks[0]!, baseline)).toMatchObject({
      status: 'on-baseline',
      endDeltaDays: 0,
      label: 'On baseline',
    })
    expect(compareTaskToBaseline(updatedTasks[1]!, baseline)).toMatchObject({
      status: 'ahead',
      endDeltaDays: -2,
      durationDeltaDays: -2,
      label: '-2d ahead',
    })
    expect(compareTaskToBaseline(updatedTasks[2]!, baseline)).toMatchObject({
      status: 'slipped',
      startDeltaDays: 3,
      endDeltaDays: 4,
      durationDeltaDays: 1,
      label: '+4d slip',
    })
    expect(compareTaskToBaseline(updatedTasks[4]!, baseline)).toMatchObject({
      status: 'added',
      snapshot: null,
      label: 'Added after baseline',
    })

    const summary = comparePlanToBaseline(updatedTasks, baseline)
    expect(summary.slippedCount).toBe(2)
    expect(summary.aheadCount).toBe(1)
    expect(summary.onBaselineCount).toBe(1)
    expect(summary.addedCount).toBe(1)
    expect(summary.removedCount).toBe(0)
    expect(summary.maxSlipDays).toBe(4)
    expect(summary.worstSlipTaskId).toBe('t3')
    expect(summary.worstSlipTaskName).toBe('Build')
    expect(summary.baselineFinishDate).toBe('2026-05-16')
    expect(summary.currentFinishDate).toBe('2026-05-21')
    expect(summary.projectFinishDeltaDays).toBe(5)
  })

  it('tracks removed tasks that existed in the baseline', () => {
    const baseline = createBaseline('Original', INITIAL_TASKS)
    const summary = comparePlanToBaseline(INITIAL_TASKS.slice(0, 2), baseline)
    expect(summary.removedCount).toBe(2)
    expect(summary.removedTasks.map(t => t.taskId)).toEqual(['t3', 't4'])
  })

  it('round-trips baselines cleanly through parseGanttDocument and preserves backward compatibility', () => {
    // Old document with no baselines field
    const legacyRaw = JSON.stringify({
      schemaVersion: 1,
      title: 'Legacy Plan',
      viewMode: 'Month',
      tasks: INITIAL_TASKS,
    })
    const legacy = parseGanttDocument(legacyRaw)
    expect(legacy.baselines).toBeUndefined()
    expect(legacy.activeBaselineId).toBeUndefined()

    // New document with baselines & activeBaselineId
    const b1 = createBaseline('Board Approved v1', INITIAL_TASKS)
    const doc = {
      ...createDefaultGanttDocument('Q3 Plan'),
      tasks: INITIAL_TASKS,
      baselines: [b1],
      activeBaselineId: b1.id,
    }
    const reloaded = parseGanttDocument(serializeGanttDocument(doc))
    expect(reloaded.baselines).toHaveLength(1)
    expect(reloaded.baselines?.[0]?.name).toBe('Board Approved v1')
    expect(reloaded.baselines?.[0]?.tasks.t2?.durationDays).toBe(5)
    expect(reloaded.activeBaselineId).toBe(b1.id)

    // Unknown activeBaselineId is cleared on hydrate
    const danglingActive = parseGanttDocument(
      JSON.stringify({ ...doc, activeBaselineId: 'does-not-exist' }),
    )
    expect(danglingActive.activeBaselineId).toBeUndefined()

    // Malformed entries are sanitized
    const sanitized = normalizeBaselines([
      null,
      {
        id: 'b-ok',
        name: 'Valid',
        createdAt: '2026-05-01T00:00:00.000Z',
        tasks: {
          bad: { start: 'not-a-date', end: '2026-05-05' },
          good: { name: 'Good', start: '2026-05-05', end: '2026-05-02' },
        },
      },
    ])
    expect(sanitized).toHaveLength(1)
    expect(Object.keys(sanitized![0]!.tasks)).toEqual(['good'])
    expect(sanitized![0]!.tasks.good).toMatchObject({
      start: '2026-05-05',
      end: '2026-05-05',
      durationDays: 1,
    })
  })

  it('merges baselines across two copies and preserves one-sided baseline activation', () => {
    const b1 = createBaseline('Baseline 1', INITIAL_TASKS)
    const b2 = createBaseline('Baseline 2', INITIAL_TASKS, [b1])
    const base = {
      ...createDefaultGanttDocument('Plan'),
      tasks: INITIAL_TASKS,
      baselines: [b1],
    }
    // Both sides changed activeBaselineId -> local wins
    const local = { ...base, activeBaselineId: b1.id }
    const remote = { ...base, baselines: [b1, b2], activeBaselineId: b2.id }

    const merged = mergeGantts(base, local, remote)
    expect(merged.baselines?.map(b => b.id)).toEqual([b1.id, b2.id])
    expect(merged.activeBaselineId).toBe(b1.id)

    // Remote saved & activated a baseline while local only edited a task -> activation survives
    const localTaskOnly = {
      ...base,
      tasks: base.tasks.map(t => (t.id === 't1' ? { ...t, progress: 80 } : t)),
    }
    const mergedOneSided = mergeGantts(base, localTaskOnly, remote)
    expect(mergedOneSided.activeBaselineId).toBe(b2.id)
    expect(mergedOneSided.tasks.find(t => t.id === 't1')?.progress).toBe(80)

    // Deleting the last baseline in one copy while another copy adds a new baseline
    // preserves the newly added baseline and removes the deleted one.
    const localDeleted = { ...base, baselines: undefined, activeBaselineId: undefined }
    const remoteAdded = { ...base, baselines: [b1, b2], activeBaselineId: b2.id }
    const mergedAfterDeleteVsAdd = mergeGantts(base, localDeleted, remoteAdded)
    expect(mergedAfterDeleteVsAdd.baselines?.map(b => b.id)).toEqual([b2.id])
  })

  it('handles prototype-named task IDs like "constructor" without crashing', () => {
    const baseline = createBaseline('Safe Baseline', INITIAL_TASKS)
    const protoTask: GanttTask = {
      id: 'constructor',
      name: 'Constructor Task',
      start: '2026-05-10',
      end: '2026-05-12',
      progress: 0,
    }
    const variance = compareTaskToBaseline(protoTask, baseline)
    expect(variance.status).toBe('added')
    expect(variance.snapshot).toBeNull()

    const summary = comparePlanToBaseline([...INITIAL_TASKS, protoTask], baseline)
    expect(summary.addedCount).toBe(1)
  })
})
