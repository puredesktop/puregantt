import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  CalendarDays,
  Crosshair,
  Download,
  ListTree,
  Maximize2,
  PanelRightOpen,
  Pencil,
  Plus,
  Redo2,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  X,
  type LucideIcon,
} from 'lucide-react'
import { GANTT_VIEW_MODES } from '../constants'
import type { GanttViewMode } from '../types'
import {
  GANTT_STUDIO_RAIL_ID,
  GANTT_STUDIO_TABS,
  type GanttStudioTab,
} from './GanttStudioRail'
import { ToolbarMenu, type ToolbarMenuEntry } from './ToolbarMenu'
import './GanttStage.css'

/*
 * PureGantt's stage chrome, in the same visual language as Canvas, PureSlides,
 * PureSite, PureDesign, Pure3D, PureChart, PureImage and PureGraph: the one
 * 44px Studio header row (seated in AppFrame's header), the floating stage pill
 * at the bottom of the desk, the floating selection pill at its top, a quiet
 * one-line note for transient status, and the clean-preview hint. Everything
 * reads the theme's variables, so Light, Dark and Sepia follow. Every bar
 * carries data-stage-chrome so the narrow "toolbars wrap" rule leaves it one row.
 */

/** True while the window is at most `px` wide. */
export function useNarrow(px: number): boolean {
  const query = `(max-width: ${px}px)`
  const read = () =>
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(query).matches
  const [narrow, setNarrow] = useState(read)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const list = window.matchMedia(query)
    const update = () => setNarrow(list.matches)
    update()
    list.addEventListener?.('change', update)
    return () => list.removeEventListener?.('change', update)
  }, [query])
  return narrow
}

/** True while the event's target is somewhere a person types: no single-key shortcut fires there. */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target instanceof Element ? target : null
  if (!el) return false
  if ((el as HTMLElement).isContentEditable) return true
  return Boolean(
    el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'),
  )
}

export type StageKeyAction = 'toggle-clean' | 'exit-clean' | null

/** The stage's own keys: W toggles the clean preview and Escape leaves it. Never while typing or with a modifier. */
export function stageKeyAction(
  event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'target'>,
  state: { clean: boolean },
): StageKeyAction {
  if (isTypingTarget(event.target)) return null
  if (event.key === 'Escape') return state.clean ? 'exit-clean' : null
  if (
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    event.key.toLowerCase() === 'w'
  ) {
    return 'toggle-clean'
  }
  return null
}

/**
 * Owns the stage keys. The listener runs in the capture phase, ahead of the
 * workspace's own key handler, and marks what it handled with preventDefault
 * so that handler (Escape → clear the selection) leaves those presses alone.
 */
export function useStageKeys({
  enabled,
  clean,
  setClean,
}: {
  enabled: boolean
  clean: boolean
  setClean: (clean: boolean) => void
}): void {
  const latest = useRef({ clean, setClean })
  latest.current = { clean, setClean }
  useEffect(() => {
    if (!enabled) return undefined
    const down = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return
      if (
        typeof document !== 'undefined' &&
        document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')
      ) {
        return
      }
      const now = latest.current
      const action = stageKeyAction(event, now)
      if (!action) return
      event.preventDefault()
      now.setClean(action === 'toggle-clean' ? !now.clean : false)
    }
    window.addEventListener('keydown', down, true)
    return () => window.removeEventListener('keydown', down, true)
  }, [enabled])
}

export const RAIL_ICONS: Record<GanttStudioTab, LucideIcon> = {
  plan: ListTree,
  display: SlidersHorizontal,
  direct: Sparkles,
}

export type SaveState = 'saving' | 'saved' | 'problem'

/** How the quiet save state reads: working, settled, or needing attention. */
export function saveState(status: string, error = false): SaveState {
  if (error) return 'problem'
  if (/saving|opening|switching/i.test(status)) return 'saving'
  if (/fail|could not|error|not saved|unsaved|retry/i.test(status)) return 'problem'
  return 'saved'
}

/** Ids the bar adds to ⋯ itself at phone width; the workspace's own entries never use them. */
const TINY_IDS = new Set(['bar-undo', 'bar-redo', 'bar-status'])

/** The ⋯ menu as the bar shows it: at phone width Undo, Redo and the save state fold in ahead of the timeline's actions. */
export function studioBarMenuEntries({
  tiny,
  canUndo,
  canRedo,
  status,
  onUndo,
  onRedo,
  moreEntries,
}: {
  tiny: boolean
  canUndo: boolean
  canRedo: boolean
  status: string
  onUndo: () => void
  onRedo: () => void
  moreEntries: ToolbarMenuEntry[]
}): ToolbarMenuEntry[] {
  if (!tiny) return moreEntries
  return [
    { kind: 'action', id: 'bar-undo', label: 'Undo', shortcut: '⌘Z', disabled: !canUndo, onSelect: onUndo },
    { kind: 'action', id: 'bar-redo', label: 'Redo', shortcut: '⇧⌘Z', disabled: !canRedo, onSelect: onRedo },
    { kind: 'action', id: 'bar-status', label: status || 'Saved', disabled: true, onSelect: () => {} },
    { kind: 'divider', id: 'bar-divider' },
    ...moreEntries.filter(entry => !TINY_IDS.has(entry.id)),
  ]
}

export interface GanttStageMenuHandlers {
  clean: boolean
  hasTasks: boolean
  onToggleClean: () => void
  onFit: () => void
  onToday: () => void
  onExport: (format: 'png' | 'svg' | 'csv') => void
}

/**
 * The stage's own entries at the head of ⋯: clean preview, fit, today and
 * the three exports. Every one runs a control that also lives on a key, the
 * stage pill or the rail.
 */
export function ganttStageMenuEntries({
  clean,
  hasTasks,
  onToggleClean,
  onFit,
  onToday,
  onExport,
}: GanttStageMenuHandlers): ToolbarMenuEntry[] {
  return [
    {
      kind: 'action',
      id: 'clean-preview',
      label: clean ? 'Leave clean preview' : 'Clean preview',
      title: 'Show the timeline alone on the desk (W)',
      shortcut: 'W',
      onSelect: onToggleClean,
    },
    { kind: 'action', id: 'fit-timeline', label: 'Fit timeline', title: 'Fit the whole plan into the width of the desk', disabled: !hasTasks, onSelect: onFit },
    { kind: 'action', id: 'jump-today', label: 'Jump to Today', title: 'Scroll the timeline to today', onSelect: onToday },
    { kind: 'divider', id: 'stage-divider-export' },
    { kind: 'action', id: 'export-png', label: 'Export PNG…', title: 'Save a picture of the plan', disabled: !hasTasks, onSelect: () => onExport('png') },
    { kind: 'action', id: 'export-svg', label: 'Export SVG…', title: 'Save a scalable picture of the plan', disabled: !hasTasks, onSelect: () => onExport('svg') },
    { kind: 'action', id: 'export-csv', label: 'Export CSV…', title: 'Save every task as a spreadsheet row', disabled: !hasTasks, onSelect: () => onExport('csv') },
  ]
}

export function MoreGlyph(): React.ReactElement {
  return (
    <svg className="gantt-glyph gantt-glyph-more" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <circle cx="3.5" cy="8" r="1.25" />
      <circle cx="8" cy="8" r="1.25" />
      <circle cx="12.5" cy="8" r="1.25" />
    </svg>
  )
}

export interface GanttStudioBarProps {
  /** Phone width (≤ 560px): Undo, Redo and the save state fold into ⋯; the rail toggles become one Open Studio. */
  tiny: boolean
  canUndo: boolean
  canRedo: boolean
  onUndo: () => void
  onRedo: () => void
  /** The quiet save state: Saved, Saving changes…, New timeline. */
  status: string
  /** Longer text for the save state's tooltip (filters, counts). */
  statusTitle?: string
  /** The last save or open failed: the state reads as a problem. */
  error?: boolean
  /** Quiet meta beside the save state (critical path span and finish). */
  meta?: ReactNode
  /** The rail tab that is open, or null while the rail is closed. */
  rail: GanttStudioTab | null
  onToggleRail: (tab: GanttStudioTab) => void
  onOpenStudio: () => void
  moreEntries: ToolbarMenuEntry[]
  exportDisabled?: boolean
  onExport: () => void
}

/**
 * The one Studio header: Undo and Redo lead; the quiet save state, the three
 * rail toggles, ⋯ and the one filled Export trail. Seven controls at most,
 * one row, never wraps. Drawn inside the workspace's `.gantt-appbar` row,
 * which is either AppFrame's header slot or the workspace's own 44px bar.
 */
export function GanttStudioBar({
  tiny,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  status,
  statusTitle,
  error = false,
  meta,
  rail,
  onToggleRail,
  onOpenStudio,
  moreEntries,
  exportDisabled = false,
  onExport,
}: GanttStudioBarProps): React.ReactElement {
  const shownStatus = status || 'Saved'
  const entries = studioBarMenuEntries({
    tiny,
    canUndo,
    canRedo,
    status: shownStatus,
    onUndo,
    onRedo,
    moreEntries,
  })
  return (
    <>
      <div className="gantt-studio-lead" role="group" aria-label="Edit history">
        {tiny ? null : (
          <>
            <button
              type="button"
              className="gantt-studio-icon"
              aria-label="Undo"
              title="Undo (⌘Z)"
              disabled={!canUndo}
              onClick={onUndo}
            >
              <Undo2 size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="gantt-studio-icon"
              aria-label="Redo"
              title="Redo (⇧⌘Z)"
              disabled={!canRedo}
              onClick={onRedo}
            >
              <Redo2 size={15} aria-hidden="true" />
            </button>
          </>
        )}
      </div>
      <div className="gantt-studio-trail" data-studio-trail="">
        {tiny ? null : meta}
        {tiny ? null : (
          <span
            className="gantt-studio-save"
            role="status"
            aria-live="polite"
            data-chrome="meta"
            data-part="save-status"
            data-save-state={saveState(shownStatus, error)}
            title={statusTitle ?? shownStatus}
          >
            {shownStatus}
          </span>
        )}
        {tiny ? (
          <button
            type="button"
            className="gantt-studio-icon"
            data-studio-toggle=""
            aria-label="Open Studio"
            title="Open Studio"
            aria-pressed={rail !== null}
            aria-controls={GANTT_STUDIO_RAIL_ID}
            onClick={onOpenStudio}
          >
            <PanelRightOpen size={15} aria-hidden="true" />
          </button>
        ) : (
          <div className="gantt-studio-toggles" role="group" aria-label="Studio rail">
            {GANTT_STUDIO_TABS.map(item => {
              const Icon = RAIL_ICONS[item.id]
              return (
                <button
                  key={item.id}
                  type="button"
                  className="gantt-studio-icon"
                  data-rail-toggle={item.id}
                  aria-label={item.title}
                  title={item.title}
                  aria-pressed={rail === item.id}
                  aria-controls={GANTT_STUDIO_RAIL_ID}
                  onClick={() => onToggleRail(item.id)}
                >
                  <Icon size={15} aria-hidden="true" />
                </button>
              )
            })}
          </div>
        )}
        <ToolbarMenu
          className="gantt-more-menu"
          icon={<MoreGlyph />}
          ariaLabel="More actions"
          title="More actions"
          align="end"
          entries={entries}
        />
        <button
          type="button"
          className="gantt-studio-primary"
          data-export=""
          data-puregantt-primary=""
          title="Export the timeline as PNG, SVG or CSV (Direct → Export)"
          disabled={exportDisabled}
          onClick={onExport}
        >
          <Download size={13} aria-hidden="true" />
          <span>Export</span>
        </button>
      </div>
    </>
  )
}

export interface GanttStagePillProps {
  viewMode: GanttViewMode
  onViewMode: (mode: GanttViewMode) => void
  onToday: () => void
  onFit: () => void
  onAddTask: () => void
  fitDisabled?: boolean
}

/** Day | Week | Month | Year · Today · Fit · + Task, floating 14px above the bottom of the desk. */
export function GanttStagePill({
  viewMode,
  onViewMode,
  onToday,
  onFit,
  onAddTask,
  fitDisabled = false,
}: GanttStagePillProps): React.ReactElement {
  return (
    <div
      className="gantt-floating gantt-stage-pill"
      role="toolbar"
      aria-label="Stage"
      data-stage-chrome=""
      data-stage-pill=""
    >
      <div className="gantt-pill-group" role="group" aria-label="Time scale">
        {GANTT_VIEW_MODES.map(mode => (
          <button
            key={mode}
            type="button"
            data-scale={mode}
            aria-pressed={viewMode === mode}
            aria-label={`${mode} scale`}
            title={`Show the timeline by ${mode.toLowerCase()}`}
            onClick={() => onViewMode(mode)}
          >
            <span className="gantt-pill-full">{mode}</span>
            <span className="gantt-pill-short" aria-hidden="true">
              {mode.charAt(0)}
            </span>
          </button>
        ))}
      </div>
      <span className="gantt-pill-sep" aria-hidden="true" />
      <button type="button" aria-label="Jump to Today" title="Scroll the timeline to today" onClick={onToday}>
        <CalendarDays size={13} aria-hidden="true" />
        <span className="gantt-pill-word">Today</span>
      </button>
      <button type="button" aria-label="Fit timeline" title="Fit the whole plan into the width of the desk" disabled={fitDisabled} onClick={onFit}>
        <Maximize2 size={13} aria-hidden="true" />
        <span className="gantt-pill-word">Fit</span>
      </button>
      <span className="gantt-pill-sep" aria-hidden="true" />
      <button
        type="button"
        className="gantt-new-task"
        data-add-task=""
        aria-label="Add task"
        title="Add a task after the selected one (N)"
        onClick={onAddTask}
      >
        <Plus size={13} aria-hidden="true" />
        <span className="gantt-pill-word">Task</span>
      </button>
    </div>
  )
}

export interface GanttSelectionPillProps {
  label: string
  /** Absent for a selected link: there is nothing to edit or focus but the link. */
  onEdit?: () => void
  onFocus?: () => void
  onDelete: () => void
  onClear: () => void
  deleteLabel?: string
}

/** What is selected, and what to do with it: Edit · Focus · Delete · ×. Never opens the rail by itself. */
export function GanttSelectionPill({
  label,
  onEdit,
  onFocus,
  onDelete,
  onClear,
  deleteLabel = 'Delete task',
}: GanttSelectionPillProps): React.ReactElement {
  return (
    <div
      className="gantt-floating gantt-selection-pill"
      role="toolbar"
      aria-label="Selection"
      data-stage-chrome=""
      data-selection-pill=""
    >
      <span className="gantt-pill-label" title={label}>
        {label}
      </span>
      <span className="gantt-pill-sep" aria-hidden="true" />
      {onEdit ? (
        <button type="button" title="Edit this task's dates, owner and links (Plan → Task)" onClick={onEdit}>
          <Pencil size={13} aria-hidden="true" />
          <span>Edit</span>
        </button>
      ) : null}
      {onFocus ? (
        <button type="button" title="Scroll the timeline to this task" onClick={onFocus}>
          <Crosshair size={13} aria-hidden="true" />
          <span>Focus</span>
        </button>
      ) : null}
      <button
        type="button"
        className="gantt-pill-icon"
        aria-label={deleteLabel}
        title={`${deleteLabel} (Delete)`}
        onClick={onDelete}
      >
        <Trash2 size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="gantt-pill-icon"
        aria-label="Clear selection"
        title="Clear selection (Esc)"
        onClick={onClear}
      >
        <X size={13} aria-hidden="true" />
      </button>
    </div>
  )
}

/** Transient status floating just above the stage pill: always one line; the full text is its title. */
export function StageNote({
  children,
  tone,
  alone = false,
  onDismiss,
}: {
  children: string
  tone?: 'problem'
  alone?: boolean
  onDismiss?: () => void
}): React.ReactElement {
  return (
    <div
      className="gantt-floating gantt-stage-note"
      role="status"
      aria-live="polite"
      data-stage-chrome=""
      data-stage-note=""
      data-tone={tone}
      data-alone={alone ? '' : undefined}
    >
      <span className="gantt-note-text" title={children}>
        {children}
      </span>
      {onDismiss ? (
        <button
          type="button"
          className="gantt-pill-icon"
          aria-label="Dismiss notice"
          title="Dismiss notice"
          onClick={onDismiss}
        >
          <X size={13} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  )
}

export const CLEAN_HINT_TEXT = 'Clean preview · Press W or Esc to edit'

/** Clean preview: the timeline alone on the desk, and one whisper-quiet pill saying how to come back. */
export function CleanHint({ onExit }: { onExit: () => void }): React.ReactElement {
  return (
    <button
      type="button"
      className="gantt-clean-hint"
      data-clean-hint=""
      title="Leave clean preview (W or Esc)"
      onClick={onExit}
    >
      {CLEAN_HINT_TEXT}
    </button>
  )
}
