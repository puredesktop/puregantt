import { addDays, formatDate, parseDate, todayDate } from './ganttDates'
import type { GanttDocument } from '../types'

/**
 * Original 9-task Studio Product Launch showcase roadmap across 4 phases
 * (Research → Design → Engineering → Release), complete with dependencies,
 * milestones, owners, progress bars, a 1-day outside-labeled task, and an
 * active "Initial Plan" baseline.
 *
 * Shown only on a fresh untitled interactive launch — never overwrites a
 * saved file, and New / ⌘N still starts blank.
 */
export function createShowcaseGanttDocument(): GanttDocument {
  const base = parseDate(todayDate())
  const d = (offset: number): string => formatDate(addDays(base, offset))
  const nowIso = new Date().toISOString()

  return {
    schemaVersion: 1,
    title: 'Studio Product Launch',
    viewMode: 'Day',
    phases: ['Discovery', 'Planning', 'Build', 'Launch'],
    tasks: [
      {
        id: 'task-1',
        name: 'Field research & interviews',
        start: d(0),
        end: d(4),
        progress: 100,
        phase: 'Discovery',
        owner: 'Maya',
      },
      {
        id: 'task-2',
        name: 'Product scope & architecture',
        start: d(3),
        end: d(7),
        progress: 100,
        dependencies: 'task-1',
        phase: 'Discovery',
        owner: 'Sora',
      },
      {
        id: 'task-3',
        name: 'Design system & typography',
        start: d(7),
        end: d(12),
        progress: 85,
        dependencies: 'task-2',
        phase: 'Planning',
        owner: 'Sora',
      },
      {
        id: 'task-4',
        name: 'Interactive prototype & review',
        start: d(11),
        end: d(15),
        progress: 70,
        dependencies: 'task-3',
        phase: 'Planning',
        owner: 'Elena',
      },
      {
        id: 'task-5',
        name: 'Design freeze',
        start: d(15),
        end: d(15),
        progress: 100,
        dependencies: 'task-4',
        phase: 'Planning',
        owner: 'Maya',
        milestone: true,
      },
      {
        id: 'task-6',
        name: 'Core engine & live canvas build',
        start: d(14),
        end: d(22),
        progress: 55,
        dependencies: 'task-4',
        phase: 'Build',
        owner: 'Devon',
      },
      {
        id: 'task-7',
        name: 'Accessibility & contrast QA',
        start: d(21),
        end: d(24),
        progress: 25,
        dependencies: 'task-6',
        phase: 'Build',
        owner: 'Elena',
      },
      {
        id: 'task-8',
        name: 'Release sign-off',
        start: d(25),
        end: d(25),
        progress: 0,
        dependencies: 'task-7',
        phase: 'Launch',
        owner: 'Maya',
      },
      {
        id: 'task-9',
        name: 'Public launch',
        start: d(26),
        end: d(26),
        progress: 0,
        dependencies: 'task-8',
        phase: 'Launch',
        owner: 'Lin',
        milestone: true,
      },
    ],
    baselines: [
      {
        id: 'baseline-initial',
        name: 'Initial Plan',
        createdAt: nowIso,
        projectFinishDate: d(25),
        tasks: {
          'task-1': { taskId: 'task-1', name: 'Field research & interviews', start: d(0), end: d(4), durationDays: 5 },
          'task-2': { taskId: 'task-2', name: 'Product scope & architecture', start: d(3), end: d(7), durationDays: 5 },
          'task-3': { taskId: 'task-3', name: 'Design system & typography', start: d(7), end: d(12), durationDays: 6 },
          'task-4': { taskId: 'task-4', name: 'Interactive prototype & review', start: d(11), end: d(15), durationDays: 5 },
          'task-5': { taskId: 'task-5', name: 'Design freeze', start: d(15), end: d(15), durationDays: 1, milestone: true },
          'task-6': { taskId: 'task-6', name: 'Core engine & live canvas build', start: d(14), end: d(21), durationDays: 8 },
          'task-7': { taskId: 'task-7', name: 'Accessibility & contrast QA', start: d(20), end: d(23), durationDays: 4 },
          'task-8': { taskId: 'task-8', name: 'Release sign-off', start: d(24), end: d(24), durationDays: 1 },
          'task-9': { taskId: 'task-9', name: 'Public launch', start: d(25), end: d(25), durationDays: 1, milestone: true },
        },
      },
    ],
    activeBaselineId: 'baseline-initial',
    updatedAt: nowIso,
  }
}
