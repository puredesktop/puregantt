import { act, createRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBaseline } from '../lib/baselines'
import { createDefaultGanttDocument } from '../lib/ganttDocument'
import type { GanttDocument, GanttTask, GanttViewControls } from '../types'
import { GanttWorkspace } from './GanttWorkspace'

vi.mock('../bridge/platformBridge', async importOriginal => ({
  ...(await importOriginal<object>()),
  openAgentDrawer: vi.fn(),
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true

const DIAMOND_TASKS: GanttTask[] = [
  { id: 'spec', name: 'Write Spec', start: '2026-05-01', end: '2026-05-05', progress: 100, phase: 'Discovery', owner: 'Ada' },
  { id: 'design', name: 'UI Design', start: '2026-05-06', end: '2026-05-10', progress: 60, dependencies: 'spec', phase: 'Design', owner: 'Bob' },
  { id: 'docs', name: 'Draft Docs', start: '2026-05-06', end: '2026-05-08', progress: 20, dependencies: 'spec', phase: 'Design', owner: 'Ada' },
  { id: 'build', name: 'Implement Core', start: '2026-05-11', end: '2026-05-15', progress: 0, dependencies: 'design', phase: 'Build', owner: 'Cara' },
  { id: 'launch', name: 'Release Launch', start: '2026-05-16', end: '2026-05-16', progress: 0, dependencies: 'build, docs', phase: 'Launch', owner: 'Ada', milestone: true },
]

function StatefulWorkspace({ initial }: { initial: GanttDocument }) {
  const [doc, setDoc] = useState(initial)
  const viewRef = createRef<GanttViewControls>()
  return (
    <GanttWorkspace
      document={doc}
      documentPath="/Documents/launch.gantt"
      status="Saved."
      error={null}
      onChange={setDoc}
      onCommitTitle={vi.fn()}
      onNew={vi.fn()}
      onLoadSample={vi.fn()}
      viewRef={viewRef}
    />
  )
}

function setNativeInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function setNativeSelectValue(select: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLSelectElement.prototype,
    'value',
  )?.set
  setter?.call(select, value)
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('GanttWorkspace Phase 11 First Cut UI', () => {
  let root: Root
  let container: HTMLDivElement

  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it('toggles Critical Path highlighting for slack=0 tasks, critical edges, and slack badges', async () => {
    const initial: GanttDocument = {
      ...createDefaultGanttDocument('Q2 Launch'),
      tasks: DIAMOND_TASKS,
    }
    await act(async () => root.render(<StatefulWorkspace initial={initial} />))

    const toggle = container.querySelector<HTMLButtonElement>('.gantt-cp-toggle')!
    expect(toggle).toBeTruthy()
    expect(toggle.textContent).toContain('Critical Path')
    expect(toggle.textContent).toContain('(4)')
    expect(toggle.getAttribute('aria-pressed')).toBe('false')

    await act(async () => toggle.click())
    expect(toggle.getAttribute('aria-pressed')).toBe('true')

    const criticalBars = [
      ...container.querySelectorAll<HTMLElement>('.gantt-task-bar.is-critical'),
    ].map(el => el.dataset.taskId)
    expect(criticalBars).toEqual(['spec', 'design', 'build', 'launch'])

    const nonCriticalBars = [
      ...container.querySelectorAll<HTMLElement>(
        '.gantt-task-bar.is-non-critical',
      ),
    ].map(el => el.dataset.taskId)
    expect(nonCriticalBars).toEqual(['docs'])

    const criticalEdges = [
      ...container.querySelectorAll<SVGPolylineElement>(
        '.gantt-dependency-line.is-critical',
      ),
    ]
    expect(criticalEdges).toHaveLength(3)

    expect(container.textContent).toContain('0d slack')
    expect(container.textContent).toContain('+7d slack')
  })

  it('renders an actionable cycle banner and resolves the cycle in 1 click', async () => {
    const cyclicDoc: GanttDocument = {
      ...createDefaultGanttDocument('Cyclic Plan'),
      tasks: [
        { id: 'a', name: 'Task A', start: '2026-05-01', end: '2026-05-03', progress: 0, dependencies: 'b' },
        { id: 'b', name: 'Task B', start: '2026-05-04', end: '2026-05-06', progress: 0, dependencies: 'a' },
      ],
    }
    await act(async () => root.render(<StatefulWorkspace initial={cyclicDoc} />))

    const banner = container.querySelector('.gantt-cycle-banner')
    expect(banner).toBeTruthy()
    expect(banner?.textContent).toContain('Dependency cycle blocks Critical Path')

    const fixBtn = container.querySelector<HTMLButtonElement>(
      '.gantt-banner-btn-fix',
    )!
    expect(fixBtn).toBeTruthy()
    await act(async () => fixBtn.click())

    // Cycle is resolved and CPM count updates immediately
    expect(container.querySelector('.gantt-cycle-banner')).toBeNull()
    const toggle = container.querySelector<HTMLButtonElement>('.gantt-cp-toggle')!
    expect(toggle.textContent).toContain('(2)')
  })

  it('saves, selects, renames, and deletes named baselines and renders ghost bars + variance summary', async () => {
    const initial: GanttDocument = {
      ...createDefaultGanttDocument('Q3 Plan'),
      tasks: DIAMOND_TASKS,
    }
    await act(async () => root.render(<StatefulWorkspace initial={initial} />))

    // Save a named baseline via toolbar UI
    const saveBtn = [...container.querySelectorAll('button')].find(
      b => b.textContent?.trim() === 'Save Baseline',
    )!
    await act(async () => saveBtn.click())

    const nameInput = container.querySelector<HTMLInputElement>(
      '.gantt-baseline-input',
    )!
    expect(nameInput).toBeTruthy()
    await act(async () => {
      setNativeInputValue(nameInput, 'Board Approved v1')
    })

    const submitBtn = container.querySelector<HTMLButtonElement>(
      '.gantt-baseline-form button[type="submit"]',
    )!
    await act(async () => submitBtn.click())

    // Ghost bars render for all 5 tasks
    const ghosts = container.querySelectorAll('.gantt-baseline-ghost')
    expect(ghosts).toHaveLength(5)
    expect(container.querySelector('.gantt-baseline-summary')?.textContent).toContain(
      'Board Approved v1',
    )
    expect(container.querySelector('.gantt-baseline-summary')?.textContent).toContain(
      '0 slipped',
    )

    // Rename baseline
    const renameBtn = [...container.querySelectorAll('button')].find(
      b => b.textContent?.trim() === 'Rename',
    )!
    await act(async () => renameBtn.click())
    const renameInput = container.querySelector<HTMLInputElement>(
      '.gantt-baseline-input',
    )!
    await act(async () => {
      setNativeInputValue(renameInput, 'Q3 Kickoff')
    })
    const updateBtn = container.querySelector<HTMLButtonElement>(
      '.gantt-baseline-form button[type="submit"]',
    )!
    await act(async () => updateBtn.click())
    expect(container.querySelector('.gantt-baseline-summary')?.textContent).toContain(
      'Q3 Kickoff',
    )

    // Toggle baseline Off via selector
    const select = container.querySelector<HTMLSelectElement>(
      '.gantt-baseline-select',
    )!
    await act(async () => {
      setNativeSelectValue(select, '')
    })
    expect(container.querySelectorAll('.gantt-baseline-ghost')).toHaveLength(0)

    // Re-select and delete
    const firstOptionVal = select.options[1]!.value
    await act(async () => {
      setNativeSelectValue(select, firstOptionVal)
    })
    expect(container.querySelectorAll('.gantt-baseline-ghost')).toHaveLength(5)

    const deleteBtn = [
      ...container.querySelectorAll<HTMLButtonElement>(
        '.gantt-analysis-toolbar button',
      ),
    ].find(b => b.textContent?.trim() === 'Delete')!
    await act(async () => deleteBtn.click())
    expect(select.options).toHaveLength(1)
    expect(container.querySelectorAll('.gantt-baseline-ghost')).toHaveLength(0)
  })

  it('displays slippage variance tags and 1-click Jump to worst slip', async () => {
    const baseline = createBaseline('Board Approved v1', DIAMOND_TASKS)
    const slippedDoc: GanttDocument = {
      ...createDefaultGanttDocument('Q3 Plan'),
      baselines: [baseline],
      activeBaselineId: baseline.id,
      tasks: [
        DIAMOND_TASKS[0]!,
        { ...DIAMOND_TASKS[1]!, start: '2026-05-06', end: '2026-05-08' }, // -2d ahead
        DIAMOND_TASKS[2]!,
        { ...DIAMOND_TASKS[3]!, start: '2026-05-13', end: '2026-05-19' }, // +4d slip (worst)
        { ...DIAMOND_TASKS[4]!, start: '2026-05-20', end: '2026-05-20' }, // +4d slip (later end -> wins tie)
        { id: 'audit', name: 'Security Audit', start: '2026-05-12', end: '2026-05-14', progress: 0, phase: 'Review' },
      ],
    }

    await act(async () => root.render(<StatefulWorkspace initial={slippedDoc} />))

    const summary = container.querySelector('.gantt-baseline-summary')!
    expect(summary.textContent).toContain('2 slipped')
    expect(summary.textContent).toContain('Max slip: +4d')
    expect(summary.textContent).toContain('1 ahead')
    expect(summary.textContent).toContain('1 added')
    expect(summary.textContent).toContain('Finish: +4d vs baseline')

    const jumpBtn = container.querySelector<HTMLButtonElement>(
      '.gantt-jump-slip-btn',
    )!
    expect(jumpBtn).toBeTruthy()
    await act(async () => jumpBtn.click())

    // Worst slip task is now selected
    const selectedBar = container.querySelector<HTMLElement>(
      '.gantt-task-bar.is-selected',
    )
    expect(selectedBar?.dataset.taskId).toBe('launch')
  })

  it('does not reuse a deleted baselined task ID when adding a replacement task', async () => {
    const task1: GanttTask = {
      id: 'task-1',
      name: 'Original Task',
      start: '2026-05-01',
      end: '2026-05-05',
      progress: 0,
      phase: 'Planning',
    }
    const baseline = createBaseline('v1', [task1])
    const doc: GanttDocument = {
      ...createDefaultGanttDocument('ID Safety'),
      tasks: [task1],
      baselines: [baseline],
      activeBaselineId: baseline.id,
    }

    await act(async () => root.render(<StatefulWorkspace initial={doc} />))

    // Select and delete task-1
    const label = container.querySelector<HTMLElement>('.gantt-task-label')!
    await act(async () => label.click())
    const deleteTaskBtn = container.querySelector<HTMLButtonElement>(
      '.gantt-button-danger',
    )!
    await act(async () => deleteTaskBtn.click())
    expect(container.querySelectorAll('.gantt-task-bar')).toHaveLength(0)

    // Add a replacement task — must NOT inherit task-1's baseline ghost bar
    const addBtn = container.querySelector<HTMLButtonElement>(
      '.gantt-button-primary',
    )!
    await act(async () => addBtn.click())

    const newBar = container.querySelector<HTMLElement>('.gantt-task-bar')!
    expect(newBar.dataset.taskId).not.toBe('task-1')
    expect(newBar.dataset.varianceStatus).toBe('added')
    expect(container.querySelectorAll('.gantt-baseline-ghost')).toHaveLength(0)
  })
})
