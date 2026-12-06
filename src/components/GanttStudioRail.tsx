import { useId, type ReactNode } from 'react'
import { X } from 'lucide-react'
import './GanttStage.css'

/**
 * The PureGantt studio rail: one collapsible 320px panel docked flush to the
 * right of the desk, closed by default, with three top tabs (Plan, Display,
 * Direct) and compact sub-tabs inside each — the same paradigm as Canvas,
 * PureSlides, PureSite, PureDesign, Pure3D, PureChart, PureImage and PureGraph.
 * What used to be the left sidebar (find, phases, the selected task) and the
 * header's View and Baseline menus are sub-tabs here, so the timeline keeps the
 * rest of the window.
 *
 * The rail owns layout only; GanttWorkspace passes what each sub-tab shows, so
 * the same functions serve the rail, the stage pills, the ⋯ menu and the
 * agent's tools. Every section stays mounted (inactive ones hidden), so a draft
 * typed into one survives switching tabs or closing the rail.
 */
export type GanttStudioTab = 'plan' | 'display' | 'direct'

export interface GanttStudioSection {
  id: string
  label: string
  /** A quiet count beside the label. Hidden when 0 or empty. */
  badge?: number
  content: ReactNode
}

export type GanttStudioSections = Record<GanttStudioTab, GanttStudioSection[]>

export const GANTT_STUDIO_TABS: ReadonlyArray<{
  id: GanttStudioTab
  label: string
  title: string
}> = [
  { id: 'plan', label: 'Plan', title: 'Plan: Tasks, Milestones, Dependencies & Baseline' },
  { id: 'display', label: 'Display', title: 'Display: Time Scale, Critical Path & Columns' },
  { id: 'direct', label: 'Direct', title: 'Direct: Schedule Health, Summary & Export' },
]

/** The sub-tabs of each top tab, in order. GanttWorkspace fills them; the ids are the rail's contract. */
export const GANTT_STUDIO_SECTION_IDS: Record<GanttStudioTab, readonly string[]> = {
  plan: ['task', 'phases', 'baseline'],
  display: ['scale', 'overlays'],
  direct: ['health', 'export'],
}

/** The sub-tab each top tab opens on when none is asked for. */
export const DEFAULT_STUDIO_SECTION: Record<GanttStudioTab, string> = {
  plan: 'task',
  display: 'scale',
  direct: 'health',
}

/** The DOM id of the rail; header toggles point at it with aria-controls. */
export const GANTT_STUDIO_RAIL_ID = 'puregantt-studio-rail'

/** The section a tab shows: the requested one when it exists, otherwise the tab's first. */
export function resolveStudioSection(
  sections: readonly GanttStudioSection[],
  requested?: string,
): GanttStudioSection | undefined {
  return sections.find(section => section.id === requested) ?? sections[0]
}

export interface GanttStudioRailProps {
  tab: GanttStudioTab
  /** The requested sub-tab; falls back to the tab's first. */
  section?: string
  sections: GanttStudioSections
  /** Closed (or in clean preview): the rail stays mounted, so drafts in it survive, but takes no room. */
  hidden?: boolean
  onTab: (tab: GanttStudioTab) => void
  onSection: (section: string) => void
  onClose: () => void
}

export function GanttStudioRail({
  tab,
  section,
  sections,
  hidden = false,
  onTab,
  onSection,
  onClose,
}: GanttStudioRailProps): React.ReactElement {
  const id = useId()
  const list = sections[tab] ?? []
  const active = resolveStudioSection(list, section)
  const tabLabel = GANTT_STUDIO_TABS.find(item => item.id === tab)?.label ?? 'Studio'
  return (
    <aside
      id={GANTT_STUDIO_RAIL_ID}
      className="gantt-studio-rail"
      aria-label="Timeline studio"
      data-studio-rail=""
      data-chrome="sidebar"
      data-side="right"
      data-tab={tab}
      hidden={hidden}
    >
      <header>
        <div role="tablist" aria-label="Studio">
          {GANTT_STUDIO_TABS.map(item => (
            <button
              key={item.id}
              type="button"
              role="tab"
              className="gantt-rail-tab"
              id={`${id}-tab-${item.id}`}
              data-rail-tab={item.id}
              aria-selected={item.id === tab}
              aria-controls={`${id}-panel`}
              title={item.title}
              onClick={() => onTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="gantt-rail-close"
          aria-label="Close studio rail"
          title="Close studio rail"
          onClick={onClose}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </header>
      {list.length > 1 ? (
        <nav role="tablist" aria-label={`${tabLabel} sections`}>
          {list.map(item => (
            <button
              key={item.id}
              type="button"
              role="tab"
              className="gantt-rail-pill"
              data-section={item.id}
              aria-selected={item.id === active?.id}
              title={`${tabLabel} → ${item.label}`}
              onClick={() => onSection(item.id)}
            >
              {item.label}
              {item.badge ? (
                <span className="gantt-rail-badge" aria-label={`${item.badge} to look at`}>
                  {item.badge}
                </span>
              ) : null}
            </button>
          ))}
        </nav>
      ) : null}
      <div
        className="gantt-rail-body"
        data-rail-body=""
        id={`${id}-panel`}
        role="tabpanel"
        aria-labelledby={`${id}-tab-${tab}`}
        data-active-section={active?.id}
      >
        {GANTT_STUDIO_TABS.flatMap(item =>
          (sections[item.id] ?? []).map(entry => (
            <section
              key={`${item.id}:${entry.id}`}
              className="gantt-rail-section"
              data-rail-section={entry.id}
              data-rail-section-tab={item.id}
              aria-label={entry.label}
              hidden={item.id !== tab || entry.id !== active?.id}
            >
              {entry.content}
            </section>
          )),
        )}
        {active ? null : (
          <p className="gantt-rail-empty">Nothing here for this timeline.</p>
        )}
      </div>
    </aside>
  )
}
