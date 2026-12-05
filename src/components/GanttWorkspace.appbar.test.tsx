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

describe('GanttWorkspace app bar', () => {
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

  it('is one bar with one filled primary, no agent banner, no duplicate New, every control named', async () => {
    await act(async () => root.render(<StatefulWorkspace initial={PLAN} />))

    const bars = container.querySelectorAll('.gantt-appbar')
    expect(bars).toHaveLength(1)
    expect(container.textContent).not.toContain('Ask the agent')
    expect(container.querySelector('.gantt-agent-bar')).toBeNull()

    // Exactly one "new task" control anywhere, and it is the bar's primary.
    const newButtons = [...container.querySelectorAll('button')].filter(button =>
      /^\+?\s*New( task)?$/.test(button.textContent?.trim() ?? ''),
    )
    expect(newButtons).toHaveLength(1)
    expect(newButtons[0]!.classList.contains('gantt-new-task')).toBe(true)

    // At most 7 visible controls in the bar, one switcher (the View menu).
    const bar = bars[0]!
    const controls = bar.querySelectorAll('button, input, select')
    expect(controls.length).toBeLessThanOrEqual(7)
    expect(bar.querySelectorAll('select')).toHaveLength(0)
    expect(bar.querySelectorAll('[role="group"]')).toHaveLength(0)

    // R18: every button in the bar carries a tooltip.
    for (const button of bar.querySelectorAll('button')) {
      expect(button.getAttribute('title')).toBeTruthy()
    }
  })

  it('folds scale, zoom, rows and overlays into the one View menu', async () => {
    const onChange = vi.fn()
    await act(async () =>
      root.render(<StatefulWorkspace initial={PLAN} onChange={onChange} />),
    )

    const trigger = container.querySelector<HTMLButtonElement>(
      '.gantt-view-menu .gantt-menu-trigger',
    )!
    expect(trigger.textContent).toContain('Week')
    expect(trigger.getAttribute('aria-label')).toBe('View: Week scale, Fit zoom')

    await openMenu(container, 'View')
    const menu = container.querySelector('[role="menu"]')!
    expect(menu.textContent).toContain('Scale')
    expect(menu.textContent).toContain('Zoom')
    for (const id of ['scale-Day', 'scale-Week', 'scale-Month', 'scale-Year', 'zoom-fit', 'zoom-detail', 'zoom-wide', 'rows-compact', 'rows-comfortable', 'show-links', 'show-weekends', 'show-owners']) {
      expect(menuItem(container, id)).toBeTruthy()
    }

    await act(async () => menuItem(container, 'scale-Day').click())
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ viewMode: 'Day' }),
    )
    expect(trigger.textContent).toContain('Day')

    await act(async () => menuItem(container, 'zoom-detail').click())
    expect(menuItem(container, 'zoom-detail').getAttribute('aria-checked')).toBe('true')
    expect(trigger.getAttribute('aria-label')).toBe('View: Day scale, Detail zoom')

    expect(container.querySelectorAll('.gantt-dependency-line')).toHaveLength(1)
    await act(async () => menuItem(container, 'show-links').click())
    expect(menuItem(container, 'show-links').getAttribute('aria-checked')).toBe('false')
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
      const bar = host.querySelector('.gantt-appbar.is-in-header')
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

      // The timeline itself is right under the bar: no other chrome rows.
      const panel = container.querySelector('.gantt-chart-panel')!
      expect(panel.firstElementChild?.classList.contains('gantt-project-timeline')).toBe(true)
    } finally {
      host.remove()
    }
  })

  it('keeps samples, new timeline and delete reachable from ⋯', async () => {
    await act(async () => root.render(<StatefulWorkspace initial={PLAN} />))
    await openMenu(container, 'More actions')
    expect(menuItem(container, 'new-timeline')).toBeTruthy()
    expect(menuItem(container, 'rename-timeline')).toBeTruthy()
    expect(menuItem(container, 'delete-selected').getAttribute('aria-disabled')).toBe('true')
  })
})
