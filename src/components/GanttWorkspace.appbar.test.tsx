import { act, createRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultGanttDocument } from '../lib/ganttDocument'
import type { GanttDocument, GanttViewControls } from '../types'
import { GanttWorkspace } from './GanttWorkspace'

vi.mock('../bridge/platformBridge', async importOriginal => ({
  ...(await importOriginal<object>()),
  openAgentDrawer: vi.fn(),
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true

const PLAN: GanttDocument = {
  ...createDefaultGanttDocument('Launch'),
  viewMode: 'Week',
  tasks: [
    { id: 'spec', name: 'Write Spec', start: '2026-05-01', end: '2026-05-05', progress: 100, phase: 'Discovery' },
    { id: 'build', name: 'Build', start: '2026-05-06', end: '2026-05-12', progress: 0, dependencies: 'spec', phase: 'Build' },
  ],
}

function StatefulWorkspace({
  initial,
  toolbarHost = null,
  onChange,
}: {
  initial: GanttDocument
  toolbarHost?: HTMLElement | null
  onChange?: (document: GanttDocument) => void
}) {
  const [doc, setDoc] = useState(initial)
  return (
    <GanttWorkspace
      document={doc}
      documentPath="/Documents/launch.gantt"
      status="Saved."
      error={null}
      onChange={next => {
        setDoc(next)
        onChange?.(next)
      }}
      onCommitTitle={vi.fn()}
      onNew={vi.fn()}
      onLoadSample={vi.fn()}
      viewRef={createRef<GanttViewControls>()}
      toolbarHost={toolbarHost}
    />
  )
}

async function openMenu(scope: ParentNode, name: string): Promise<void> {
  const trigger = [
    ...scope.querySelectorAll<HTMLButtonElement>('.gantt-menu-trigger'),
  ].find(button => button.getAttribute('aria-label')?.startsWith(name))
  if (!trigger) throw new Error(`No menu trigger named ${name}`)
  if (trigger.getAttribute('aria-expanded') !== 'true') {
    await act(async () => trigger.click())
  }
}

function menuItem(scope: ParentNode, id: string): HTMLButtonElement {
  const item = scope.querySelector<HTMLButtonElement>(`[data-menu-item="${id}"]`)
  if (!item) throw new Error(`No menu item ${id}`)
  return item
}

async function press(element: Element | null): Promise<void> {
  if (!element) throw new Error('Nothing to press')
  await act(async () => (element as HTMLElement).click())
}

describe('GanttWorkspace Studio header', () => {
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

  it('is one bar with ONE filled primary (Export), at most 7 trail controls, no agent banner, every control named', async () => {
    await act(async () => root.render(<StatefulWorkspace initial={PLAN} />))

    const bars = container.querySelectorAll('.gantt-appbar')
    expect(bars).toHaveLength(1)
    const bar = bars[0]!
    expect(bar.getAttribute('data-stage-chrome')).toBe('')
    expect(container.textContent).not.toContain('Ask the agent')
    expect(container.querySelector('.gantt-agent-bar')).toBeNull()

    // The one filled control in the header is Export; nothing else is filled.
    const primaries = container.querySelectorAll('.gantt-studio-primary, .gantt-button-primary')
    expect(primaries).toHaveLength(1)
    expect(primaries[0]!.textContent?.trim()).toBe('Export')
    expect(bar.contains(primaries[0]!)).toBe(true)

    // Exactly one add-task control anywhere: the ghost + Task on the stage pill.
    const addTask = container.querySelectorAll('.gantt-new-task')
    expect(addTask).toHaveLength(1)
    expect(addTask[0]!.closest('[data-stage-pill]')).not.toBeNull()

    // Undo and Redo lead; the trail holds at most 7 controls (3 rail toggles, ⋯, Export).
    expect(bar.querySelector('.gantt-studio-lead button[aria-label="Undo"]')).not.toBeNull()
    expect(bar.querySelector('.gantt-studio-lead button[aria-label="Redo"]')).not.toBeNull()
    const trail = bar.querySelector('.gantt-studio-trail')!
    const trailControls = trail.querySelectorAll('button, input, select')
    expect(trailControls).toHaveLength(5)
    expect(trailControls.length).toBeLessThanOrEqual(7)
    expect(trail.querySelector('[data-part="save-status"]')?.textContent).toBe('Saved')
    expect(bar.querySelectorAll('select')).toHaveLength(0)

    // R18: every button in the bar carries a tooltip; icon-only ones a name too.
    for (const button of bar.querySelectorAll('button')) {
      expect(button.getAttribute('title'), button.outerHTML).toBeTruthy()
      if (!button.textContent?.trim()) {
        expect(button.getAttribute('aria-label'), button.outerHTML).toBeTruthy()
      }
    }

    // The old left sidebar is gone; the rail is there but closed.
    expect(container.querySelector('.gantt-sidebar')).toBeNull()
    expect(container.querySelector<HTMLElement>('[data-studio-rail]')?.hidden).toBe(true)
  })

  it('moves scale onto the stage pill and zoom, rows and overlays into Display', async () => {
    const onChange = vi.fn()
    await act(async () =>
      root.render(<StatefulWorkspace initial={PLAN} onChange={onChange} />),
    )

    const week = container.querySelector('[data-stage-pill] button[data-scale="Week"]')!
    expect(week.getAttribute('aria-pressed')).toBe('true')
    await press(container.querySelector('[data-stage-pill] button[data-scale="Day"]'))
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ viewMode: 'Day' }))
    expect(
      container.querySelector('[data-stage-pill] button[data-scale="Day"]')?.getAttribute('aria-pressed'),
    ).toBe('true')

    await press(container.querySelector('[data-rail-toggle="display"]'))
    const rail = container.querySelector<HTMLElement>('[data-studio-rail]')!
    expect(rail.hidden).toBe(false)
    expect(rail.getAttribute('data-tab')).toBe('display')
    expect([...rail.querySelectorAll('nav [role="tab"]')].map(tab => tab.textContent)).toEqual([
      'Time scale',
      'Critical path & columns',
    ])
    // The rail's scale and the pill's scale are one setting.
    expect(rail.querySelector('[data-display-scale="Day"]')?.getAttribute('aria-pressed')).toBe('true')

    await press(rail.querySelector('[data-display-zoom="detail"]'))
    expect(rail.querySelector('[data-display-zoom="detail"]')?.getAttribute('aria-pressed')).toBe('true')
    await press(rail.querySelector('[data-display-rows="compact"]'))
    expect(rail.querySelector('[data-display-rows="compact"]')?.getAttribute('aria-pressed')).toBe('true')

    await press(rail.querySelector('nav [data-section="overlays"]'))
    expect(container.querySelectorAll('.gantt-dependency-line')).toHaveLength(1)
    await press(rail.querySelector('[data-display-overlay="links"]'))
    expect(container.querySelectorAll('.gantt-dependency-line')).toHaveLength(0)
  })

  it('closes a menu on Escape and returns focus to its trigger', async () => {
    await act(async () => root.render(<StatefulWorkspace initial={PLAN} />))
    await openMenu(container, 'More actions')
    const menu = container.querySelector<HTMLElement>('[role="menu"]')!
    await act(async () => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(container.querySelector('[role="menu"]')).toBeNull()
    expect(document.activeElement?.getAttribute('aria-label')).toBe('More actions')
  })

  it('sits in the app header slot when given one, with the title shown only while renaming', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    try {
      await act(async () =>
        root.render(<StatefulWorkspace initial={PLAN} toolbarHost={host} />),
      )
      expect(container.querySelector('.gantt-appbar')).toBeNull()
      const bar = host.querySelector('.gantt-appbar.is-in-header.is-studio')
      expect(bar).toBeTruthy()
      // The shell header already names the document.
      expect(host.querySelector('input[aria-label="Timeline title"]')).toBeNull()

      await openMenu(host, 'More actions')
      await act(async () => menuItem(host, 'rename-timeline').click())
      const title = host.querySelector<HTMLInputElement>(
        'input[aria-label="Timeline title"]',
      )
      expect(title?.value).toBe('Launch')
      expect(document.activeElement).toBe(title)

      await act(async () => title!.blur())
      expect(host.querySelector('input[aria-label="Timeline title"]')).toBeNull()

      // No second bar above the desk: the stage starts right under the header, and the board holds the timeline.
      const panel = container.querySelector('.gantt-chart-panel')!
      expect(panel.firstElementChild?.classList.contains('gantt-stage')).toBe(true)
      expect(panel.querySelector('.gantt-stage')?.hasAttribute('data-desk')).toBe(true)
      expect(
        panel.querySelector('.gantt-board')?.firstElementChild?.classList.contains('gantt-project-timeline'),
      ).toBe(true)
    } finally {
      host.remove()
    }
  })

  it('keeps clean preview, fit, today, exports, samples, new timeline and delete reachable from ⋯', async () => {
    await act(async () => root.render(<StatefulWorkspace initial={PLAN} />))
    await openMenu(container, 'More actions')
    for (const id of ['clean-preview', 'fit-timeline', 'jump-today', 'export-png', 'export-svg', 'export-csv', 'critical-path', 'new-timeline', 'rename-timeline']) {
      expect(menuItem(container, id)).toBeTruthy()
    }
    expect(menuItem(container, 'clean-preview').textContent).toContain('W')
    expect(menuItem(container, 'delete-selected').getAttribute('aria-disabled')).toBe('true')
  })

  it('undoes and redoes hand edits from the header and from ⌘Z / ⇧⌘Z', async () => {
    await act(async () => root.render(<StatefulWorkspace initial={PLAN} />))
    const undo = () => container.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')!
    const redo = () => container.querySelector<HTMLButtonElement>('button[aria-label="Redo"]')!
    const bars = () => container.querySelectorAll('.gantt-task-bar').length
    expect(undo().disabled).toBe(true)
    expect(redo().disabled).toBe(true)

    await press(container.querySelector('.gantt-new-task'))
    expect(bars()).toBe(3)
    expect(undo().disabled).toBe(false)

    await press(undo())
    expect(bars()).toBe(2)
    expect(redo().disabled).toBe(false)
    await press(redo())
    expect(bars()).toBe(3)

    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true }))
    })
    expect(bars()).toBe(2)
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(bars()).toBe(3)
  })
})
