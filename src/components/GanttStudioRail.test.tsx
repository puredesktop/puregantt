import { act, createElement, createRef, useState, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultGanttDocument } from '../lib/ganttDocument'
import type { GanttDocument, GanttViewControls } from '../types'
import {
  DEFAULT_STUDIO_SECTION,
  GANTT_STUDIO_SECTION_IDS,
  GANTT_STUDIO_TABS,
  GanttStudioRail,
  resolveStudioSection,
  type GanttStudioSections,
} from './GanttStudioRail'
import {
  CLEAN_HINT_TEXT,
  CleanHint,
  GanttSelectionPill,
  GanttStagePill,
  GanttStudioBar,
  StageNote,
  ganttStageMenuEntries,
  saveState,
  stageKeyAction,
  studioBarMenuEntries,
  useNarrow,
  useStageKeys,
  type GanttStudioBarProps,
} from './GanttStageChrome'
import type { ToolbarMenuEntry } from './ToolbarMenu'
import { GanttWorkspace } from './GanttWorkspace'

vi.mock('../bridge/platformBridge', async importOriginal => ({
  ...(await importOriginal<object>()),
  openAgentDrawer: vi.fn(),
  writeTextFile: vi.fn(async () => {}),
  writeBinaryFile: vi.fn(async () => {}),
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root, host: HTMLDivElement
const press = async (el: Element | null | undefined) => {
  expect(el, 'element to press').toBeTruthy()
  await act(async () => (el as HTMLElement).click())
}
const key = async (init: KeyboardEventInit, target: EventTarget = document.body) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
  })
const byLabel = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
const render = async (element: ReactElement) => act(async () => root.render(element))
const iconOnly = (buttons: Iterable<HTMLButtonElement>) =>
  [...buttons].filter(item => !(item.textContent ?? '').trim())
const labels = (entries: ToolbarMenuEntry[]) =>
  entries.map(entry => ('label' in entry && typeof entry.label === 'string' ? entry.label : '—'))

/** A matchMedia that answers every max-width query of at least `width` px as matching: a window that wide. */
function windowWidth(width: number) {
  return ((query: string) => {
    const max = /max-width:\s*(\d+)px/.exec(query)
    return {
      matches: Boolean(max && width <= Number(max[1])),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }
  }) as unknown as typeof window.matchMedia
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

const sections: GanttStudioSections = {
  plan: [
    { id: 'task', label: 'Task', content: createElement('p', null, 'task body') },
    { id: 'phases', label: 'Find & phases', content: createElement('input', { 'aria-label': 'find', defaultValue: '' }) },
    { id: 'baseline', label: 'Baseline', content: createElement('p', null, 'baseline body') },
  ],
  display: [
    { id: 'scale', label: 'Time scale', content: createElement('p', null, 'scale body') },
    { id: 'overlays', label: 'Critical path & columns', content: createElement('p', null, 'overlays body') },
  ],
  direct: [
    { id: 'health', label: 'Schedule health', badge: 2, content: createElement('p', null, 'health body') },
    { id: 'export', label: 'Export', content: createElement('p', null, 'export body') },
  ],
}

describe('GanttStudioRail', () => {
  it('has three primary tabs titled for what they hold, compact sub-tabs outside the header, a badge and a close ×', async () => {
    const onTab = vi.fn(), onSection = vi.fn(), onClose = vi.fn()
    await render(createElement(GanttStudioRail, { tab: 'direct', section: 'health', sections, onTab, onSection, onClose }))
    const rail = host.querySelector('aside[data-studio-rail]')!
    expect(rail.id).toBe('puregantt-studio-rail')
    expect(rail.getAttribute('data-side')).toBe('right')
    const tabs = [...host.querySelectorAll<HTMLButtonElement>('aside > header [role="tab"]')]
    expect(tabs.map(tab => tab.textContent)).toEqual(['Plan', 'Display', 'Direct'])
    expect(tabs.map(tab => tab.title)).toEqual([
      'Plan: Tasks, Milestones, Dependencies & Baseline',
      'Display: Time Scale, Critical Path & Columns',
      'Direct: Schedule Health, Summary & Export',
    ])
    expect(tabs.map(tab => tab.title)).toEqual(GANTT_STUDIO_TABS.map(tab => tab.title))
    expect(tabs[2]!.getAttribute('aria-selected')).toBe('true')
    // Sub-tabs live in their own nav, outside the header, so the header's flex: 1 tablist rule can never stretch them.
    const pills = [...host.querySelectorAll<HTMLButtonElement>('aside > nav [role="tab"]')]
    expect(pills.map(pill => pill.dataset.section)).toEqual(['health', 'export'])
    expect(host.querySelector('aside > header nav')).toBeNull()
    expect(host.querySelector('aside > header > [role="tablist"]')).not.toBeNull()
    expect(host.querySelector('nav .gantt-rail-badge')?.textContent).toBe('2')
    const body = host.querySelector('[data-rail-body]')!
    expect(body.getAttribute('data-active-section')).toBe('health')
    const visible = [...body.querySelectorAll<HTMLElement>('[data-rail-section]')].filter(item => !item.hidden)
    expect(visible.map(item => item.textContent)).toEqual(['health body'])
    await press(tabs[1])
    expect(onTab).toHaveBeenCalledWith('display')
    await press(pills[1])
    expect(onSection).toHaveBeenCalledWith('export')
    const close = byLabel('Close studio rail')!
    expect(close.title).toBe('Close studio rail')
    await press(close)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('opens each tab on its default section, falls back to the first, and keeps every section mounted', async () => {
    expect(DEFAULT_STUDIO_SECTION).toEqual({ plan: 'task', display: 'scale', direct: 'health' })
    expect(GANTT_STUDIO_SECTION_IDS).toEqual({
      plan: ['task', 'phases', 'baseline'],
      display: ['scale', 'overlays'],
      direct: ['health', 'export'],
    })
    expect(resolveStudioSection(sections.display, 'nope')?.id).toBe('scale')
    expect(resolveStudioSection(sections.display)?.id).toBe('scale')
    await render(createElement(GanttStudioRail, { tab: 'plan', sections, onTab: vi.fn(), onSection: vi.fn(), onClose: vi.fn() }))
    expect(host.querySelector('[data-rail-body]')?.getAttribute('data-active-section')).toBe('task')
    expect([...host.querySelectorAll('aside > nav [role="tab"]')].map(pill => pill.textContent)).toEqual([
      'Task',
      'Find & phases',
      'Baseline',
    ])
    // A draft in a hidden section survives: all seven sections are in the DOM.
    expect(host.querySelectorAll('[data-rail-section]')).toHaveLength(7)
    await render(createElement(GanttStudioRail, { tab: 'plan', sections, hidden: true, onTab: vi.fn(), onSection: vi.fn(), onClose: vi.fn() }))
    expect(host.querySelector<HTMLElement>('aside[data-studio-rail]')!.hidden).toBe(true)
  })
})

function barProps(overrides: Partial<GanttStudioBarProps> = {}): GanttStudioBarProps {
  return {
    tiny: false,
    canUndo: true,
    canRedo: false,
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    status: 'Saved',
    rail: null,
    onToggleRail: vi.fn(),
    onOpenStudio: vi.fn(),
    moreEntries: [{ kind: 'action', id: 'clean-preview', label: 'Clean preview', shortcut: 'W', onSelect: vi.fn() }],
    onExport: vi.fn(),
    ...overrides,
  }
}
const Bar = (props: GanttStudioBarProps) =>
  createElement('div', { className: 'gantt-appbar is-studio', 'data-testbar': '' }, createElement(GanttStudioBar, props))
const trailControls = () => [...host.querySelectorAll('.gantt-studio-trail button, .gantt-studio-trail input')]

describe('the one 44px Studio header', () => {
  it('leads with Undo and Redo, then Saved, three rail toggles, ⋯ and ONE filled Export', async () => {
    const props = barProps({ rail: 'display' })
    await render(createElement(Bar, props))
    const undo = byLabel('Undo')!, redo = byLabel('Redo')!
    expect(undo.closest('.gantt-studio-lead')).not.toBeNull()
    expect(undo.title).toContain('Undo')
    expect(redo.title).toContain('Redo')
    expect(redo.disabled).toBe(true)
    await press(undo)
    expect(props.onUndo).toHaveBeenCalled()
    expect(host.querySelector('.gantt-studio-save')?.textContent).toBe('Saved')
    const toggles = [...host.querySelectorAll<HTMLButtonElement>('[data-rail-toggle]')]
    expect(toggles.map(item => item.getAttribute('aria-label'))).toEqual([
      'Plan: Tasks, Milestones, Dependencies & Baseline',
      'Display: Time Scale, Critical Path & Columns',
      'Direct: Schedule Health, Summary & Export',
    ])
    expect(toggles.map(item => item.getAttribute('title'))).toEqual(toggles.map(item => item.getAttribute('aria-label')))
    expect(toggles.map(item => item.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false'])
    expect(toggles.every(item => item.getAttribute('aria-controls') === 'puregantt-studio-rail')).toBe(true)
    await press(toggles[2])
    expect(props.onToggleRail).toHaveBeenCalledWith('direct')
    expect(host.querySelectorAll('button.gantt-studio-primary')).toHaveLength(1)
    expect(host.querySelector('button.gantt-studio-primary')!.textContent).toBe('Export')
    await press(host.querySelector('button.gantt-studio-primary'))
    expect(props.onExport).toHaveBeenCalledTimes(1)
    expect(byLabel('More actions')).not.toBeNull()
    // Saved is a span, not a control: three toggles, ⋯ and Export.
    expect(trailControls()).toHaveLength(5)
    expect(trailControls().length).toBeLessThanOrEqual(7)
  })

  it('reads the save state quietly: saving, saved, or a problem', () => {
    expect(saveState('Saving changes')).toBe('saving')
    expect(saveState('Saved')).toBe('saved')
    expect(saveState('Could not save')).toBe('problem')
    expect(saveState('Saved', true)).toBe('problem')
  })

  it('at ≤ 560px folds Undo, Redo and Saved into ⋯ and the three rail toggles into one Open Studio', async () => {
    const original = window.matchMedia
    window.matchMedia = windowWidth(390)
    const props = barProps()
    function NarrowBar() {
      return createElement(Bar, { ...props, tiny: useNarrow(560) })
    }
    try {
      await render(createElement(NarrowBar))
      expect(byLabel('Undo')).toBeNull()
      expect(byLabel('Redo')).toBeNull()
      expect(host.querySelector('.gantt-studio-save')).toBeNull()
      expect(host.querySelector('[data-rail-toggle]')).toBeNull()
      const studio = byLabel('Open Studio')!
      expect(studio.title).toBe('Open Studio')
      expect(studio.getAttribute('aria-pressed')).toBe('false')
      await press(studio)
      expect(props.onOpenStudio).toHaveBeenCalledTimes(1)
      // Only [Open Studio] [⋯] [Export] remain.
      expect(trailControls()).toHaveLength(3)
      expect(host.querySelectorAll('button.gantt-studio-primary')).toHaveLength(1)
    } finally {
      window.matchMedia = original
    }
    const folded = studioBarMenuEntries({
      tiny: true, canUndo: true, canRedo: false, status: 'Saved', onUndo: vi.fn(), onRedo: vi.fn(), moreEntries: props.moreEntries,
    })
    expect(labels(folded).slice(0, 3)).toEqual(['Undo', 'Redo', 'Saved'])
    expect(labels(folded)).toContain('Clean preview')
    expect(folded.find(entry => entry.id === 'bar-redo')).toMatchObject({ disabled: true })
    expect(
      studioBarMenuEntries({ tiny: false, canUndo: true, canRedo: true, status: 'Saved', onUndo: vi.fn(), onRedo: vi.fn(), moreEntries: props.moreEntries }),
    ).toBe(props.moreEntries)
  })

  it('the ⋯ menu leads with Clean preview (W), Fit timeline, Jump to Today and the three exports', () => {
    const handlers = { onToggleClean: vi.fn(), onFit: vi.fn(), onToday: vi.fn(), onExport: vi.fn() }
    const entries = ganttStageMenuEntries({ clean: false, hasTasks: true, ...handlers })
    expect(labels(entries)).toEqual([
      'Clean preview', 'Fit timeline', 'Jump to Today', '—', 'Export PNG…', 'Export SVG…', 'Export CSV…',
    ])
    expect(entries[0]).toMatchObject({ id: 'clean-preview', shortcut: 'W' })
    const exportCsv = entries.find(entry => entry.id === 'export-csv')
    if (exportCsv && 'onSelect' in exportCsv) exportCsv.onSelect()
    expect(handlers.onExport).toHaveBeenCalledWith('csv')
    const leaving = ganttStageMenuEntries({ clean: true, hasTasks: false, ...handlers })
    expect(labels(leaving)[0]).toBe('Leave clean preview')
    expect(leaving.find(entry => entry.id === 'export-png')).toMatchObject({ disabled: true })
  })
})

describe('the floating stage and selection pills', () => {
  it('the bottom Stage Pill switches the time scale, jumps to today, fits, and adds a task', async () => {
    const handlers = { onViewMode: vi.fn(), onToday: vi.fn(), onFit: vi.fn(), onAddTask: vi.fn() }
    await render(createElement(GanttStagePill, { viewMode: 'Week', ...handlers }))
    const pill = host.querySelector<HTMLElement>('[data-stage-pill]')!
    expect(pill.getAttribute('role')).toBe('toolbar')
    expect(pill.getAttribute('data-stage-chrome')).toBe('')
    const scales = [...pill.querySelectorAll<HTMLButtonElement>('[data-scale]')]
    expect(scales.map(item => item.dataset.scale)).toEqual(['Day', 'Week', 'Month', 'Year'])
    expect(scales.map(item => item.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false', 'false'])
    await press(scales[2])
    expect(handlers.onViewMode).toHaveBeenCalledWith('Month')
    await press(byLabel('Jump to Today'))
    expect(handlers.onToday).toHaveBeenCalledTimes(1)
    await press(byLabel('Fit timeline'))
    expect(handlers.onFit).toHaveBeenCalledTimes(1)
    const add = byLabel('Add task')!
    expect(add.classList.contains('gantt-new-task')).toBe(true)
    await press(add)
    expect(handlers.onAddTask).toHaveBeenCalledTimes(1)
  })

  it('the top Selection Pill names the task and offers Edit · Focus · Delete · ×', async () => {
    const handlers = { onEdit: vi.fn(), onFocus: vi.fn(), onDelete: vi.fn(), onClear: vi.fn() }
    await render(createElement(GanttSelectionPill, { label: 'Write spec', ...handlers }))
    const pill = host.querySelector<HTMLElement>('[data-selection-pill]')!
    expect(pill.querySelector('.gantt-pill-label')?.textContent).toBe('Write spec')
    await press([...pill.querySelectorAll('button')].find(item => item.textContent === 'Edit'))
    expect(handlers.onEdit).toHaveBeenCalledTimes(1)
    await press([...pill.querySelectorAll('button')].find(item => item.textContent === 'Focus'))
    expect(handlers.onFocus).toHaveBeenCalledTimes(1)
    await press(byLabel('Delete task'))
    expect(handlers.onDelete).toHaveBeenCalledTimes(1)
    await press(byLabel('Clear selection'))
    expect(handlers.onClear).toHaveBeenCalledTimes(1)
  })
})

/** The stage keys as GanttWorkspace wires them: the pills and rail hide while clean, and the hint says how to come back. */
function StageHarness() {
  const [clean, setClean] = useState(false)
  useStageKeys({ enabled: true, clean, setClean })
  return createElement(
    'div',
    { 'data-desk': '', 'data-clean': clean ? '' : undefined },
    !clean ? createElement('div', { 'data-stage-pill': '' }) : null,
    !clean ? createElement('aside', { 'data-studio-rail': '' }) : null,
    clean ? createElement(CleanHint, { onExit: () => setClean(false) }) : null,
  )
}

describe('W clean preview', () => {
  it('W hides the pill and rail and shows the exit hint; W or Escape brings the chrome back', async () => {
    await render(createElement(StageHarness))
    await key({ key: 'w' })
    expect(host.querySelector('[data-desk]')!.hasAttribute('data-clean')).toBe(true)
    expect(host.querySelector('[data-clean-hint]')?.textContent).toBe('Clean preview · Press W or Esc to edit')
    expect(host.querySelector('[data-stage-pill]')).toBeNull()
    expect(host.querySelector('[data-studio-rail]')).toBeNull()
    await key({ key: 'W' })
    expect(host.querySelector('[data-clean-hint]')).toBeNull()
    expect(host.querySelector('[data-stage-pill]')).not.toBeNull()
    await key({ key: 'w' })
    await key({ key: 'Escape' })
    expect(host.querySelector('[data-clean-hint]')).toBeNull()
    expect(host.querySelector('[data-studio-rail]')).not.toBeNull()
  })

  it('W typed into an input, textarea, select or editable text, or with a modifier, does nothing', async () => {
    await render(createElement(StageHarness))
    for (const tag of ['input', 'textarea', 'select']) {
      const field = document.createElement(tag)
      host.append(field)
      await key({ key: 'w' }, field)
      expect(host.querySelector('[data-clean-hint]'), tag).toBeNull()
      field.remove()
    }
    const editable = document.createElement('div')
    editable.setAttribute('contenteditable', 'true')
    host.append(editable)
    await key({ key: 'w' }, editable)
    expect(host.querySelector('[data-clean-hint]')).toBeNull()
    editable.remove()
    await key({ key: 'w', metaKey: true })
    await key({ key: 'w', ctrlKey: true })
    await key({ key: 'w', altKey: true })
    expect(host.querySelector('[data-clean-hint]')).toBeNull()
  })

  it('stageKeyAction is a pure reading of the key and the stage', () => {
    const plain = { metaKey: false, ctrlKey: false, altKey: false, target: null }
    expect(stageKeyAction({ ...plain, key: 'w' }, { clean: false })).toBe('toggle-clean')
    expect(stageKeyAction({ ...plain, key: 'W' }, { clean: true })).toBe('toggle-clean')
    expect(stageKeyAction({ ...plain, key: 'w', ctrlKey: true }, { clean: false })).toBeNull()
    expect(stageKeyAction({ ...plain, key: 'Escape' }, { clean: true })).toBe('exit-clean')
    expect(stageKeyAction({ ...plain, key: 'Escape' }, { clean: false })).toBeNull()
  })
})

/* ── The live workspace, as the whole app draws it ─────────────────────────── */

const PLAN: GanttDocument = {
  ...createDefaultGanttDocument('Launch'),
  viewMode: 'Week',
  tasks: [
    { id: 'spec', name: 'Write Spec', start: '2026-05-01', end: '2026-05-05', progress: 100, phase: 'Discovery' },
    { id: 'build', name: 'Build', start: '2026-05-06', end: '2026-05-12', progress: 0, dependencies: 'spec', phase: 'Build' },
  ],
}

function LiveWorkspace({ compact = false }: { compact?: boolean }) {
  const [doc, setDoc] = useState(PLAN)
  return createElement(GanttWorkspace, {
    document: doc,
    documentPath: '/Documents/launch.gantt',
    status: 'Saved.',
    error: null,
    onChange: setDoc,
    onCommitTitle: vi.fn(),
    onNew: vi.fn(),
    onLoadSample: vi.fn(),
    viewRef: createRef<GanttViewControls>(),
    compact,
  })
}
const renderWorkspace = (compact = false) => render(createElement(LiveWorkspace, { compact }))
const rail = () => host.querySelector<HTMLElement>('[data-studio-rail]')
const railShown = () => Boolean(rail() && !rail()!.hidden)
const railPills = () =>
  [...host.querySelectorAll('[data-studio-rail] > nav [role="tab"]')].map(pill => pill.textContent?.replace(/\d+$/, ''))
const activeSection = () => host.querySelector('[data-rail-body]')?.getAttribute('data-active-section')

describe('the PureGantt stage, wired', () => {
  it('seats the timeline on the studio desk with the pill below it and the rail closed; each toggle opens its tab', async () => {
    await renderWorkspace()
    expect(host.querySelector('main.gantt-shell')?.getAttribute('data-stage')).toBe('studio')
    expect(host.querySelector('.gantt-stage[data-desk] > .gantt-board .gantt-project-timeline')).not.toBeNull()
    expect(host.querySelector('[data-stage-pill]')).not.toBeNull()
    expect(host.querySelector('[data-selection-pill]')).toBeNull()
    expect(railShown()).toBe(false)

    await press(host.querySelector('[data-rail-toggle="plan"]'))
    expect(railShown()).toBe(true)
    expect(rail()?.getAttribute('data-tab')).toBe('plan')
    expect(railPills()).toEqual(['Task', 'Find & phases', 'Baseline'])
    expect(host.querySelector('[data-rail-toggle="plan"]')?.getAttribute('aria-pressed')).toBe('true')
    await press(host.querySelector('[data-rail-toggle="display"]'))
    expect(railPills()).toEqual(['Time scale', 'Critical path & columns'])
    await press(host.querySelector('[data-rail-toggle="direct"]'))
    expect(railPills()).toEqual(['Schedule health', 'Export'])
    expect(host.querySelector('[data-rail-body] [data-rail-section="health"]')?.textContent).toContain('tasks')
    // The same toggle again closes the rail.
    await press(host.querySelector('[data-rail-toggle="direct"]'))
    expect(railShown()).toBe(false)

    // The one filled Export opens Direct → Export with PNG, SVG and CSV.
    await press(host.querySelector('button.gantt-studio-primary[data-export]'))
    expect(rail()?.getAttribute('data-tab')).toBe('direct')
    expect(activeSection()).toBe('export')
    expect([...host.querySelectorAll('[data-export-format]')].map(item => item.getAttribute('data-export-format'))).toEqual([
      'png', 'svg', 'csv',
    ])
    await press(byLabel('Close studio rail'))
    expect(railShown()).toBe(false)
  })

  it('selecting a bar shows the Selection Pill without opening the rail; Edit opens Plan → Task', async () => {
    await renderWorkspace()
    await press(host.querySelector('.gantt-task-bar[data-task-id="build"]'))
    const pill = host.querySelector('[data-selection-pill]')!
    expect(pill.querySelector('.gantt-pill-label')?.textContent).toBe('Build')
    expect(railShown()).toBe(false)
    await press([...pill.querySelectorAll('button')].find(item => item.textContent === 'Edit'))
    expect(railShown()).toBe(true)
    expect(rail()?.getAttribute('data-tab')).toBe('plan')
    expect(activeSection()).toBe('task')
    expect(host.querySelector<HTMLInputElement>('[data-rail-section="task"] .gantt-selected input')?.value).toBe('Build')
    await press(byLabel('Clear selection'))
    expect(host.querySelector('[data-selection-pill]')).toBeNull()
  })

  it('W enters clean preview (pills and rail hidden); Escape restores them; typing a W is typing', async () => {
    await renderWorkspace()
    await press(host.querySelector('.gantt-task-bar[data-task-id="spec"]'))
    await press(host.querySelector('[data-rail-toggle="display"]'))
    expect(railShown()).toBe(true)
    expect(host.querySelector('[data-selection-pill]')).not.toBeNull()

    await key({ key: 'w' })
    expect(host.querySelector('[data-clean-hint]')?.textContent).toBe(CLEAN_HINT_TEXT)
    expect(host.querySelector('.gantt-stage')?.hasAttribute('data-clean')).toBe(true)
    expect(host.querySelector('[data-stage-pill]')).toBeNull()
    expect(host.querySelector('[data-selection-pill]')).toBeNull()
    expect(railShown()).toBe(false)

    await key({ key: 'Escape' })
    expect(host.querySelector('[data-clean-hint]')).toBeNull()
    expect(host.querySelector('[data-stage-pill]')).not.toBeNull()
    expect(railShown()).toBe(true)
    // Escape out of clean preview is not also "clear the selection".
    expect(host.querySelector('[data-selection-pill]')).not.toBeNull()

    await key({ key: 'w' })
    await key({ key: 'W' })
    expect(host.querySelector('[data-clean-hint]')).toBeNull()

    // Typing a W into a rail field is typing, not a shortcut.
    await press(host.querySelector('[data-rail-toggle="plan"]'))
    await press(host.querySelector('[data-studio-rail] nav [data-section="phases"]'))
    const field = rail()!.querySelector<HTMLInputElement>('#task-search')!
    expect(field).not.toBeNull()
    await key({ key: 'w' }, field)
    expect(host.querySelector('[data-clean-hint]')).toBeNull()

    // The ⋯ menu's Clean preview and the hint itself lead in and out too.
    await press(host.querySelector('button[aria-label="More actions"]'))
    await press(host.querySelector('[data-menu-item="clean-preview"]'))
    expect(host.querySelector('[data-clean-hint]')).not.toBeNull()
    await press(host.querySelector('[data-clean-hint]'))
    expect(host.querySelector('[data-clean-hint]')).toBeNull()
  })

  it('at ≤ 560px the header shows only [Open Studio] [⋯] [Export], and Open Studio opens the rail', async () => {
    const original = window.matchMedia
    window.matchMedia = windowWidth(390)
    try {
      await renderWorkspace()
      const bar = host.querySelector('[data-gantt-studio-bar]')!
      expect(bar.querySelector('[data-rail-toggle]')).toBeNull()
      expect(bar.querySelector('button[aria-label="Undo"]')).toBeNull()
      expect(bar.querySelector('[data-part="save-status"]')).toBeNull()
      expect(
        [...bar.querySelectorAll('button')].map(item => item.getAttribute('aria-label') ?? item.textContent?.trim()),
      ).toEqual(['Open Studio', 'More actions', 'Export'])
      // Undo, Redo and the save state are one tap away in ⋯.
      await press(byLabel('More actions'))
      expect(host.querySelector('[data-menu-item="bar-undo"]')).not.toBeNull()
      expect(host.querySelector('[data-menu-item="bar-status"]')?.textContent).toContain('Saved')
      await press(byLabel('More actions'))
      await press(byLabel('Open Studio'))
      expect(railShown()).toBe(true)
      await press(byLabel('Open Studio'))
      expect(railShown()).toBe(false)
    } finally {
      window.matchMedia = original
    }
  })

  it('held in a page, the compact layout keeps its own bar and sidebar, with no stage chrome', async () => {
    await renderWorkspace(true)
    expect(host.querySelector('.gantt-shell')?.getAttribute('data-compact')).toBe('plan')
    expect(host.querySelector('.gantt-shell')?.hasAttribute('data-stage')).toBe(false)
    expect(host.querySelector('.gantt-sidebar')).not.toBeNull()
    expect(host.querySelector('[data-gantt-studio-bar]')).toBeNull()
    expect(host.querySelector('[data-stage-pill]')).toBeNull()
    expect(host.querySelector('[data-studio-rail]')).toBeNull()
    expect(host.querySelector('.gantt-stage')?.hasAttribute('data-desk')).toBe(false)
    await key({ key: 'w' })
    expect(host.querySelector('[data-clean-hint]')).toBeNull()
  })
})

describe('icon-only buttons', () => {
  it('every icon-only button in the header, rail, pills and note carries a title and an aria-label', async () => {
    function Everything() {
      return createElement(
        'div',
        null,
        createElement(Bar, barProps({ rail: 'plan' })),
        createElement(Bar, barProps({ tiny: true })),
        createElement(GanttStudioRail, { tab: 'plan', sections, onTab: () => {}, onSection: () => {}, onClose: () => {} }),
        createElement(GanttStagePill, { viewMode: 'Week', onViewMode: () => {}, onToday: () => {}, onFit: () => {}, onAddTask: () => {} }),
        createElement(GanttSelectionPill, { label: 'A', onEdit: () => {}, onFocus: () => {}, onDelete: () => {}, onClear: () => {} }),
        createElement(StageNote, { onDismiss: () => {}, children: 'Exported launch.png' }),
      )
    }
    await render(createElement(Everything))
    const icons = iconOnly(host.querySelectorAll('button'))
    expect(icons.length).toBeGreaterThanOrEqual(12)
    for (const item of icons) {
      expect(item.getAttribute('aria-label'), item.outerHTML).toBeTruthy()
      expect(item.getAttribute('title'), item.outerHTML).toBeTruthy()
    }
    // The pill's word-and-glyph buttons keep a name when a narrow window hides their word.
    for (const label of ['Jump to Today', 'Fit timeline', 'Add task', 'Day scale']) {
      expect(byLabel(label)?.title, label).toBeTruthy()
    }
  })

  it('and so does every icon-only button of the stage chrome in the live workspace, on every rail tab', async () => {
    await renderWorkspace()
    await press(host.querySelector('.gantt-task-bar[data-task-id="spec"]'))
    const chrome = () =>
      host.querySelectorAll<HTMLButtonElement>(
        '[data-stage-chrome] button, [data-studio-rail] > header button, [data-studio-rail] > nav button',
      )
    for (const tab of ['plan', 'display', 'direct'] as const) {
      await press(host.querySelector(`[data-rail-toggle="${tab}"]`))
      expect(rail()?.getAttribute('data-tab')).toBe(tab)
      const icons = iconOnly(chrome())
      expect(icons.length).toBeGreaterThanOrEqual(9)
      for (const item of icons) {
        expect(item.getAttribute('aria-label'), item.outerHTML).toBeTruthy()
        expect(item.getAttribute('title'), item.outerHTML).toBeTruthy()
      }
    }
  })
})
