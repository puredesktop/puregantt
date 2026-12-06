import { compactPart } from '../hooks/useCompactInRoom'
import {
  Fragment,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  type PointerEvent,
  type UIEvent,
  type WheelEvent,
} from 'react'
import { createPortal } from 'react-dom'
import {
  comparePlanToBaseline,
  createBaseline,
  deleteBaseline,
  getBaselineTaskSnapshot,
  renameBaseline,
} from '../lib/baselines'
import {
  analyzeCriticalPath,
  dependencyEdgeKey,
  inclusiveDurationDays,
  parseDependencyEdgeKey,
} from '../lib/criticalPath'
import {
  addDays,
  diffDays,
  formatDate,
  parseDate,
  todayDate,
} from '../lib/ganttDates'
import {
  addDependency as linkTasks,
  dependencyIds,
  findDependencyCycle,
  removeDependency as unlinkTasks,
  removeTask,
} from '../lib/ganttDependencies'
import { GANTT_SAMPLES } from '../lib/ganttSamples'
import { GANTT_VIEW_MODES } from '../constants'
import { documentRefs, phaseRefs, taskRefs } from '../lib/agentRefs'
import { writeBinaryFile, writeTextFile } from '../bridge/platformBridge'
import {
  GANTT_EXPORT_FORMATS,
  downloadExport,
  ganttCsv,
  ganttExportFileName,
  ganttExportPath,
  ganttSvg,
  pngFromSvg,
  type GanttExportFormat,
} from '../lib/ganttExport'
import {
  emptyHistory,
  recordEdit,
  redoEdit,
  undoEdit,
  type HistoryMove,
} from '../lib/ganttHistory'
import { scheduleHealth } from '../lib/scheduleHealth'
import {
  CleanHint,
  GanttSelectionPill,
  GanttStagePill,
  GanttStudioBar,
  MoreGlyph,
  StageNote,
  ganttStageMenuEntries,
  useNarrow,
  useStageKeys,
} from './GanttStageChrome'
import {
  DEFAULT_STUDIO_SECTION,
  GanttStudioRail,
  type GanttStudioSections,
  type GanttStudioTab,
} from './GanttStudioRail'
import type {
  GanttBaseline,
  GanttDocument,
  GanttTask,
  GanttView,
  GanttViewControls,
  GanttViewMode,
} from '../types'
import { ToolbarMenu, type ToolbarMenuEntry } from './ToolbarMenu'
import './GanttWorkspace.css'

interface GanttWorkspaceProps {
  document: GanttDocument
  documentPath: string | null
  status: string
  error: string | null
  onChange: (document: GanttDocument) => void
  onCommitTitle: (title: string) => void
  onNew: () => void
  /** A sample opens as its own new draft — never over the open timeline. */
  onLoadSample: (document: GanttDocument) => void
  /** Assigned every render so the drawer's setView tool shares this state. */
  viewRef: RefObject<GanttViewControls | null>
  /** Held inside a page (useCompactInRoom): the plan first; a task opens beside it when selected. */
  compact?: boolean
  /**
   * The app header's tool slot. When given, the timeline tools sit in that
   * one 44px row; without it (held in a page, standalone, tests) they draw as
   * the panel's own 44px bar.
   */
  toolbarHost?: HTMLElement | null
}

type Density = 'compact' | 'comfortable'
type Zoom = 'fit' | 'detail' | 'wide'
type EditSurface = 'bar' | 'label'
type TimelineStyle = CSSProperties & Record<`--${string}`, string | number>
type DragMode = 'move' | 'resize-start' | 'resize-end'

interface ActiveDrag {
  taskId: string
  mode: DragMode
  originX: number
  originY: number
  initialVisibleIndex: number
  currentVisibleIndex: number
  initialStart: Date
  initialEnd: Date
  pointerId?: number
  moved: boolean
}

interface LinkDrag {
  sourceId: string
  startX: number
  startY: number
  currentX: number
  currentY: number
}

interface CanvasPan {
  originX: number
  originY: number
  scrollLeft: number
  scrollTop: number
}


const MIN_GESTURE_ZOOM = 0.5
const MAX_GESTURE_ZOOM = 2.5
const PHASE_KEYS = [
  'planning',
  'discovery',
  'build',
  'review',
  'launch',
  'strategy',
  'validation',
  'marketing',
  'editorial',
  'production',
  'writing',
  'approvals',
  'procurement',
  'construction',
  'infrastructure',
  'fitout',
] as const

type PhaseKey = (typeof PHASE_KEYS)[number]

function startOfWeek(date: Date): Date {
  const next = new Date(date)
  const day = next.getDay()
  next.setDate(next.getDate() - day)
  return next
}

function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1)
}

function startOfYear(date: Date): Date {
  return new Date(date.getFullYear(), 0, 1)
}

function endOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth() + 1, 0)
}

function endOfYear(date: Date): Date {
  return new Date(date.getFullYear(), 11, 31)
}

function nextTaskId(
  tasks: readonly GanttTask[],
  baselines: readonly GanttBaseline[] = [],
): string {
  let index = tasks.length + 1
  const ids = new Set(tasks.map(task => task.id))
  for (const baseline of baselines) {
    for (const snapId of Object.keys(baseline.tasks)) {
      ids.add(snapId)
    }
  }
  while (ids.has(`task-${index}`)) index += 1
  return `task-${index}`
}

const ZOOM_OPTIONS: ReadonlyArray<{ value: Zoom; label: string }> = [
  { value: 'fit', label: 'Fit' },
  { value: 'detail', label: 'Detail' },
  { value: 'wide', label: 'Wide' },
]

function PlusGlyph(): React.ReactElement {
  return (
    <svg
      className="gantt-glyph gantt-glyph-plus"
      viewBox="0 0 12 12"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M6 2.5v7M2.5 6h7" />
    </svg>
  )
}

/** A notice that reports a refusal or failure stays until dismissed; anything else fades on its own. */
const PROBLEM_NOTICE = /^not |could not|cannot|fail|error/i
const NOTICE_FADE_MS = 5_000

function taskPhase(task: GanttTask): string {
  return (
    task.phase?.trim() || task.custom_class?.replace(/^task-/, '') || 'Work'
  )
}

function taskPhaseInputValue(task: GanttTask): string {
  return task.phase === undefined ? taskPhase(task) : task.phase
}

function phaseKey(phase: string): PhaseKey {
  const normalized = phase.trim().toLowerCase()
  if (normalized.includes('discover') || normalized.includes('research')) {
    return 'discovery'
  }
  if (
    normalized.includes('build') ||
    normalized.includes('develop') ||
    normalized.includes('prototype')
  ) {
    return 'build'
  }
  if (normalized.includes('review') || normalized.includes('inspect')) {
    return 'review'
  }
  if (normalized.includes('launch') || normalized.includes('release')) {
    return 'launch'
  }
  if (normalized.includes('strategy') || normalized.includes('market')) {
    return normalized.includes('market') ? 'marketing' : 'strategy'
  }
  if (normalized.includes('valid') || normalized.includes('test')) {
    return 'validation'
  }
  if (normalized.includes('edit')) return 'editorial'
  if (normalized.includes('prod')) return 'production'
  if (normalized.includes('writ')) return 'writing'
  if (normalized.includes('approv') || normalized.includes('permit')) {
    return 'approvals'
  }
  if (normalized.includes('procure')) return 'procurement'
  if (normalized.includes('construct') || normalized.includes('site')) {
    return 'construction'
  }
  if (normalized.includes('infra') || normalized.includes('utilit')) {
    return 'infrastructure'
  }
  if (normalized.includes('fit')) return 'fitout'

  let hash = 0
  for (const char of phase) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return PHASE_KEYS[hash % PHASE_KEYS.length]
}

function phaseColor(phase: string, tone: 'fill' | 'edge' = 'fill'): string {
  return `var(--gantt-phase-${phaseKey(phase)}-${tone})`
}

function clampGestureZoom(value: number): number {
  return Math.max(MIN_GESTURE_ZOOM, Math.min(MAX_GESTURE_ZOOM, value))
}

function scaleFor(
  viewMode: GanttViewMode,
  zoom: Zoom,
  gestureZoom: number,
): number {
  const base =
    viewMode === 'Day'
      ? 38
      : viewMode === 'Week'
      ? 22
      : viewMode === 'Month'
      ? 14
      : 5
  const presetScale =
    zoom === 'fit' ? base : zoom === 'detail' ? base * 1.35 : base * 0.72
  return presetScale * gestureZoom
}

function tickStepFor(viewMode: GanttViewMode): number {
  if (viewMode === 'Day') return 1
  if (viewMode === 'Week') return 7
  if (viewMode === 'Month') return 14
  return 30
}

function tickLabel(date: Date, viewMode: GanttViewMode): string {
  if (viewMode === 'Day') {
    return date.toLocaleDateString([], { month: 'short', day: 'numeric' })
  }
  if (viewMode === 'Week') {
    return date.toLocaleDateString([], { month: 'short', day: 'numeric' })
  }
  if (viewMode === 'Month') {
    return date.toLocaleDateString([], { month: 'short', day: 'numeric' })
  }
  return date.toLocaleDateString([], { month: 'short', year: 'numeric' })
}

function defaultTaskDuration(viewMode: GanttViewMode): number {
  if (viewMode === 'Day') return 2
  if (viewMode === 'Week') return 7
  if (viewMode === 'Month') return 14
  return 30
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tagName = target.tagName.toLowerCase()
  return (
    target.isContentEditable ||
    tagName === 'input' ||
    tagName === 'textarea' ||
    tagName === 'select'
  )
}

function insertTaskAtVisibleIndex(
  tasks: GanttTask[],
  visibleTasks: GanttTask[],
  task: GanttTask,
  targetVisibleIndex: number,
): GanttTask[] {
  if (!visibleTasks.length) return [...tasks, task]
  const boundedTargetIndex = Math.max(
    0,
    Math.min(visibleTasks.length, targetVisibleIndex),
  )

  if (boundedTargetIndex >= visibleTasks.length) {
    const lastVisibleTask = visibleTasks[visibleTasks.length - 1]
    const lastVisibleIndex = tasks.findIndex(
      item => item.id === lastVisibleTask.id,
    )
    const nextTasks = [...tasks]
    nextTasks.splice(lastVisibleIndex + 1, 0, task)
    return nextTasks
  }

  const targetTask = visibleTasks[boundedTargetIndex]
  const targetTaskIndex = tasks.findIndex(item => item.id === targetTask.id)
  const nextTasks = [...tasks]
  nextTasks.splice(Math.max(0, targetTaskIndex), 0, task)
  return nextTasks
}

function swapTaskWithVisibleIndex(
  tasks: GanttTask[],
  visibleTasks: GanttTask[],
  taskId: string,
  targetVisibleIndex: number,
): GanttTask[] {
  const boundedTargetIndex = Math.max(
    0,
    Math.min(visibleTasks.length - 1, targetVisibleIndex),
  )
  const targetTask = visibleTasks[boundedTargetIndex]
  if (!targetTask || targetTask.id === taskId) return tasks

  const sourceIndex = tasks.findIndex(task => task.id === taskId)
  const targetIndex = tasks.findIndex(task => task.id === targetTask.id)
  if (sourceIndex === -1 || targetIndex === -1) return tasks

  const nextTasks = [...tasks]
  nextTasks[sourceIndex] = tasks[targetIndex]
  nextTasks[targetIndex] = tasks[sourceIndex]
  return nextTasks
}

export function GanttWorkspace({
  document,
  documentPath,
  status,
  error,
  onChange,
  onCommitTitle,
  onNew,
  onLoadSample,
  viewRef,
  compact = false,
  toolbarHost = null,
}: GanttWorkspaceProps): React.ReactElement {
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  // A refused edit (a dependency loop) explained in the footer until the
  // next change.
  const [notice, setNotice] = useState<string | null>(null)
  const [progressTaskId, setProgressTaskId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [phaseFilter, setPhaseFilter] = useState('all')
  const [density, setDensity] = useState<Density>('comfortable')
  const [zoom, setZoom] = useState<Zoom>('fit')
  const [gestureZoom, setGestureZoom] = useState(1)
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null)
  const [editingTaskName, setEditingTaskName] = useState('')
  const [editingSurface, setEditingSurface] = useState<EditSurface>('bar')
  const [showDependencies, setShowDependencies] = useState(true)
  const [showWeekends, setShowWeekends] = useState(true)
  const [showOwners, setShowOwners] = useState(true)
  const [showCriticalPath, setShowCriticalPath] = useState(false)
  const [baselineDraftMode, setBaselineDraftMode] = useState<
    'none' | 'save' | 'rename'
  >('none')
  const [baselineNameInput, setBaselineNameInput] = useState('')
  // In the app header the document name is the shell's; the title field
  // appears in the bar only while renaming from the ⋯ menu.
  const [renamingTitle, setRenamingTitle] = useState(false)
  const titleInputRef = useRef<HTMLInputElement | null>(null)
  const [selectedDependencyKey, setSelectedDependencyKey] = useState<
    string | null
  >(null)
  const [linkDrag, setLinkDrag] = useState<LinkDrag | null>(null)
  const [linkTargetTaskId, setLinkTargetTaskId] = useState<string | null>(null)
  const [isCanvasPanning, setIsCanvasPanning] = useState(false)
  const activeDragRef = useRef<ActiveDrag | null>(null)
  const canvasPanRef = useRef<CanvasPan | null>(null)
  const documentRef = useRef(document)
  const selectedNameInputRef = useRef<HTMLInputElement | null>(null)
  const inlineNameInputRef = useRef<HTMLInputElement | null>(null)
  const baselineInputRef = useRef<HTMLInputElement | null>(null)
  const timelineScrollRef = useRef<HTMLDivElement | null>(null)
  const timelineBodyRef = useRef<HTMLDivElement | null>(null)
  const taskLabelsRef = useRef<HTMLDivElement | null>(null)

  // ── The stage (whole app only; never held in a page) ──────────────────────
  // The studio rail is closed by default so the timeline owns the window; the
  // clean preview (W) shows the timeline alone on the desk.
  const [railOpen, setRailOpen] = useState(false)
  const [railTab, setRailTab] = useState<GanttStudioTab>('plan')
  const [railSection, setRailSection] = useState<Record<GanttStudioTab, string>>(
    DEFAULT_STUDIO_SECTION,
  )
  const [cleanState, setClean] = useState(false)
  const clean = cleanState && !compact
  const showStageChrome = !compact && !clean
  const tiny = useNarrow(560)
  const [exporting, setExporting] = useState(false)
  useStageKeys({ enabled: !compact, clean, setClean })

  const openRail = (tab: GanttStudioTab, section?: string): void => {
    setRailTab(tab)
    if (section) setRailSection(current => ({ ...current, [tab]: section }))
    setClean(false)
    setRailOpen(true)
  }

  // ── Undo and redo for hand edits ──────────────────────────────────────────
  // Every edit made here is recorded; a document that arrives from outside
  // (another file, an agent write, a merge from a second copy) starts a fresh
  // history, so an undo never rolls back work this copy did not make.
  const historyRef = useRef(emptyHistory())
  const lastEmittedRef = useRef(document)
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)
  const syncHistoryFlags = (): void => {
    setCanUndo(historyRef.current.past.length > 0)
    setCanRedo(historyRef.current.future.length > 0)
  }

  useEffect(() => {
    if (document === lastEmittedRef.current) return
    lastEmittedRef.current = document
    historyRef.current = emptyHistory()
    setCanUndo(false)
    setCanRedo(false)
  }, [document])

  useEffect(() => {
    documentRef.current = document
  }, [document])

  // A passing notice fades; a refusal stays until the next change or a dismiss.
  useEffect(() => {
    if (!notice || PROBLEM_NOTICE.test(notice)) return undefined
    const timer = window.setTimeout(() => setNotice(null), NOTICE_FADE_MS)
    return () => window.clearTimeout(timer)
  }, [notice])

  const syncTaskLabelScroll = (scrollTop: number): void => {
    if (!taskLabelsRef.current) return
    taskLabelsRef.current.style.transform = `translateY(${-scrollTop}px)`
  }

  const handleTimelineScroll = (
    event: UIEvent<HTMLDivElement>,
  ): void => {
    syncTaskLabelScroll(event.currentTarget.scrollTop)
  }

  const handleTaskLabelsWheel = (
    event: WheelEvent<HTMLDivElement>,
  ): void => {
    const scrollTarget = timelineScrollRef.current
    if (!scrollTarget || event.deltaY === 0) return
    event.preventDefault()
    scrollTarget.scrollTop += event.deltaY
    syncTaskLabelScroll(scrollTarget.scrollTop)
  }

  const selectedTask = document.tasks.find(task => task.id === selectedTaskId)
  const taskCount = document.tasks.length
  const averageProgress =
    taskCount === 0
      ? 0
      : Math.round(
          document.tasks.reduce((sum, task) => sum + task.progress, 0) /
            taskCount,
        )

  const phases = useMemo(() => {
    const seen = new Set<string>()
    return [...(document.phases ?? []), ...document.tasks.map(taskPhase)]
      .map(phase => phase.trim())
      .filter(phase => {
        if (!phase) return false
        const key = phase.toLowerCase()
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      .sort()
  }, [document.phases, document.tasks])
  const owners = useMemo(() => {
    const seen = new Set<string>()
    return document.tasks
      .map(task => task.owner?.trim() ?? '')
      .filter(owner => {
        if (!owner) return false
        const key = owner.toLowerCase()
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      .sort()
  }, [document.tasks])
  const phaseListId = useId()
  const ownerListId = useId()

  const dependencyCount = useMemo(
    () =>
      document.tasks.reduce((sum, task) => sum + dependencyIds(task).length, 0),
    [document.tasks],
  )

  const baselines = document.baselines ?? []
  const activeBaseline = useMemo(
    () =>
      baselines.find(baseline => baseline.id === document.activeBaselineId) ??
      null,
    [baselines, document.activeBaselineId],
  )

  const criticalPath = useMemo(
    () => analyzeCriticalPath(document.tasks),
    [document.tasks],
  )
  const criticalPathActive = showCriticalPath && !criticalPath.hasCycle

  const baselineComparison = useMemo(
    () =>
      activeBaseline
        ? comparePlanToBaseline(document.tasks, activeBaseline)
        : null,
    [activeBaseline, document.tasks],
  )

  const filteredTasks = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return document.tasks.filter(task => {
      if (phaseFilter !== 'all' && taskPhase(task) !== phaseFilter) return false
      if (!needle) return true
      return [task.name, task.id, task.owner, taskPhase(task)]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(needle)
    })
  }, [document.tasks, phaseFilter, query])
  const filteredTasksRef = useRef(filteredTasks)

  useEffect(() => {
    filteredTasksRef.current = filteredTasks
  }, [filteredTasks])

  useEffect(() => {
    if (baselineDraftMode === 'none') return
    baselineInputRef.current?.focus()
    baselineInputRef.current?.select()
  }, [baselineDraftMode])

  useEffect(() => {
    setBaselineDraftMode('none')
    setBaselineNameInput('')
  }, [documentPath, activeBaseline?.id])

  useEffect(() => {
    if (!renamingTitle) return
    titleInputRef.current?.focus()
    titleInputRef.current?.select()
  }, [renamingTitle])

  const timeline = useMemo(() => {
    const source = document.tasks.length ? document.tasks : []
    const starts = source.map(task => parseDate(task.start))
    const ends = source.map(task => parseDate(task.end))
    if (activeBaseline) {
      for (const task of source) {
        const snap = getBaselineTaskSnapshot(activeBaseline, task.id)
        if (!snap) continue
        starts.push(parseDate(snap.start))
        ends.push(parseDate(snap.end))
      }
    }
    const min =
      starts.length > 0
        ? new Date(Math.min(...starts.map(date => date.getTime())))
        : parseDate(todayDate())
    const max =
      ends.length > 0
        ? new Date(Math.max(...ends.map(date => date.getTime())))
        : addDays(min, 30)
    const start =
      document.viewMode === 'Day'
        ? startOfWeek(min)
        : document.viewMode === 'Year'
        ? startOfYear(min)
        : startOfMonth(min)
    const end =
      document.viewMode === 'Year'
        ? endOfYear(max)
        : document.viewMode === 'Day'
        ? addDays(max, 7)
        : endOfMonth(max)
    const days = Math.max(1, diffDays(start, end) + 1)
    const scale = scaleFor(document.viewMode, zoom, gestureZoom)
    const hasBaselineLane = activeBaseline !== null
    const rowHeight = hasBaselineLane
      ? density === 'compact'
        ? 46
        : 58
      : density === 'compact'
      ? 36
      : 48
    const barTopOffset = hasBaselineLane ? 6 : 7
    const barHeight = hasBaselineLane ? rowHeight - 24 : rowHeight - 14
    const ghostTopOffset = hasBaselineLane ? barTopOffset + barHeight + 3 : 0
    const ghostHeight = hasBaselineLane ? 8 : 0
    const labelWidth = 260
    const chartWidth = Math.max(days * scale, 720)
    const bodyHeight = Math.max(filteredTasks.length * rowHeight, 240)
    const tickStep = tickStepFor(document.viewMode)
    const ticks = []
    for (let offset = 0; offset <= days; offset += tickStep) {
      const date = addDays(start, offset)
      ticks.push({ offset, date, label: tickLabel(date, document.viewMode) })
    }
    const weekends = []
    for (let offset = 0; offset < days; offset += 1) {
      const date = addDays(start, offset)
      if (date.getDay() === 0 || date.getDay() === 6) weekends.push(offset)
    }
    const todayOffset = diffDays(start, parseDate(todayDate()))
    return {
      start,
      days,
      scale,
      rowHeight,
      barTopOffset,
      barHeight,
      ghostTopOffset,
      ghostHeight,
      labelWidth,
      chartWidth,
      bodyHeight,
      ticks,
      weekends,
      todayOffset,
    }
  }, [
    activeBaseline,
    density,
    document.tasks,
    document.viewMode,
    filteredTasks.length,
    gestureZoom,
    zoom,
  ])

  const visibleTaskMap = useMemo(
    () =>
      new Map(filteredTasks.map((task, index) => [task.id, { task, index }])),
    [filteredTasks],
  )

  const dependencyLines = useMemo(() => {
    if (!showDependencies && !criticalPathActive) return []
    const lines = filteredTasks.flatMap((target, targetIndex) =>
      dependencyIds(target).flatMap(sourceId => {
        const source = visibleTaskMap.get(sourceId)
        if (!source) return []
        const key = dependencyEdgeKey(sourceId, target.id)
        const isCritical =
          criticalPathActive && criticalPath.criticalEdgeIdSet.has(key)
        if (!showDependencies && !isCritical) return []
        const sourceStartOffset = Math.max(
          0,
          diffDays(timeline.start, parseDate(source.task.start)),
        )
        const sourceDur = inclusiveDurationDays(
          source.task.start,
          source.task.end,
        )
        const milestoneHalfExtent = (26 + timeline.barHeight) / (2 * Math.SQRT2)
        const sourceLeft = sourceStartOffset * timeline.scale
        const sourceWidth = source.task.milestone
          ? 26
          : Math.max(sourceDur * timeline.scale, 16)
        const targetStartOffset = Math.max(
          0,
          diffDays(timeline.start, parseDate(target.start)),
        )
        const targetLeft = targetStartOffset * timeline.scale
        const x1 = source.task.milestone
          ? sourceLeft + 13 + milestoneHalfExtent
          : sourceLeft + sourceWidth
        const x2 = target.milestone
          ? Math.max(0, targetLeft + 13 - milestoneHalfExtent)
          : targetLeft
        const y1 =
          source.index * timeline.rowHeight +
          timeline.barTopOffset +
          timeline.barHeight / 2
        const y2 =
          targetIndex * timeline.rowHeight +
          timeline.barTopOffset +
          timeline.barHeight / 2
        let points: string
        if (x2 >= x1 + 14) {
          const mid = x1 + Math.min(20, (x2 - x1) / 2)
          points = `${x1},${y1} ${mid},${y1} ${mid},${y2} ${x2},${y2}`
        } else {
          const laneY =
            y2 >= y1
              ? (source.index + 1) * timeline.rowHeight - 2
              : source.index * timeline.rowHeight + 2
          const exitX = x1 + 10
          const entryX = Math.max(2, x2 - 10)
          points = `${x1},${y1} ${exitX},${y1} ${exitX},${laneY} ${entryX},${laneY} ${entryX},${y2} ${x2},${y2}`
        }
        return [
          {
            key,
            sourceId,
            targetId: target.id,
            isCritical,
            points,
          },
        ]
      }),
    )
    return lines.sort((a, b) => Number(a.isCritical) - Number(b.isCritical))
  }, [
    criticalPath.criticalEdgeIdSet,
    criticalPathActive,
    filteredTasks,
    showDependencies,
    timeline,
    visibleTaskMap,
  ])

  const emitDocument = (nextDocument: GanttDocument): void => {
    documentRef.current = nextDocument
    lastEmittedRef.current = nextDocument
    setNotice(null)
    onChange(nextDocument)
  }

  const updateDocument = (patch: Partial<GanttDocument>): void => {
    const before = documentRef.current
    historyRef.current = recordEdit(historyRef.current, before, Date.now())
    syncHistoryFlags()
    emitDocument({
      ...before,
      ...patch,
      updatedAt: new Date().toISOString(),
    })
  }

  const applyHistoryMove = (move: HistoryMove | null): void => {
    if (!move) return
    historyRef.current = move.history
    syncHistoryFlags()
    setEditingTaskId(null)
    setLinkDrag(null)
    setLinkTargetTaskId(null)
    emitDocument({ ...move.document, updatedAt: new Date().toISOString() })
  }

  const undo = (): void =>
    applyHistoryMove(undoEdit(historyRef.current, documentRef.current))
  const redo = (): void =>
    applyHistoryMove(redoEdit(historyRef.current, documentRef.current))

  const cycleNotice = (cycle: string[]): string =>
    `Not linked: ${cycle.join(' → ')} would wait on each other in a loop.`

  const createPhase = (): void => {
    const rawName = window.prompt('New phase name')
    const phaseName = rawName?.trim()
    if (!phaseName) return

    const existingPhase = phases.find(
      phase => phase.toLowerCase() === phaseName.toLowerCase(),
    )
    if (existingPhase) {
      setPhaseFilter(existingPhase)
      return
    }

    updateDocument({
      phases: [...(documentRef.current.phases ?? []), phaseName],
    })
    setPhaseFilter(phaseName)
  }

  const updateTask = (taskId: string, patch: Partial<GanttTask>): void => {
    updateDocument({
      tasks: documentRef.current.tasks.map(task =>
        task.id === taskId ? { ...task, ...patch } : task,
      ),
    })
  }

  const beginTaskNameEdit = (
    task: GanttTask,
    surface: EditSurface = 'bar',
  ): void => {
    setSelectedTaskId(task.id)
    setProgressTaskId(task.id)
    setEditingTaskId(task.id)
    setEditingTaskName(task.name)
    setEditingSurface(surface)
  }

  const commitTaskNameEdit = (): void => {
    if (!editingTaskId) return
    const currentTask = documentRef.current.tasks.find(
      task => task.id === editingTaskId,
    )
    const nextName = editingTaskName.trim() || currentTask?.name || 'Untitled task'
    // An unchanged name is not an edit: it must not become an empty undo step.
    if (currentTask && nextName !== currentTask.name) {
      updateTask(editingTaskId, { name: nextName })
    }
    setEditingTaskId(null)
    setEditingTaskName('')
  }

  const cancelTaskNameEdit = (): void => {
    setEditingTaskId(null)
    setEditingTaskName('')
  }

  useEffect(() => {
    if (!editingTaskId) return
    inlineNameInputRef.current?.focus()
    inlineNameInputRef.current?.select()
  }, [editingTaskId])

  const applyTaskDrag = (
    drag: ActiveDrag,
    clientX: number,
    clientY: number,
  ): void => {
    const deltaDays = Math.round((clientX - drag.originX) / timeline.scale)
    const deltaRows =
      drag.mode === 'move'
        ? Math.round((clientY - drag.originY) / timeline.rowHeight)
        : 0
    const targetVisibleIndex = Math.max(
      0,
      Math.min(
        filteredTasksRef.current.length - 1,
        drag.initialVisibleIndex + deltaRows,
      ),
    )
    const changedRows =
      drag.mode === 'move' && targetVisibleIndex !== drag.currentVisibleIndex
    if (deltaDays === 0 && !changedRows && !drag.moved) return
    drag.moved = true

    if (drag.mode === 'move') {
      const patchedTasks = documentRef.current.tasks.map(task =>
        task.id === drag.taskId
          ? {
              ...task,
              start: formatDate(addDays(drag.initialStart, deltaDays)),
              end: formatDate(addDays(drag.initialEnd, deltaDays)),
            }
          : task,
      )
      const nextTasks = changedRows
        ? swapTaskWithVisibleIndex(
            patchedTasks,
            filteredTasksRef.current,
            drag.taskId,
            targetVisibleIndex,
          )
        : patchedTasks
      drag.currentVisibleIndex = targetVisibleIndex
      updateDocument({ tasks: nextTasks })
      return
    }

    if (drag.mode === 'resize-start') {
      const nextStart = addDays(drag.initialStart, deltaDays)
      const boundedStart =
        nextStart.getTime() > drag.initialEnd.getTime()
          ? drag.initialEnd
          : nextStart
      updateTask(drag.taskId, { start: formatDate(boundedStart) })
      return
    }

    const nextEnd = addDays(drag.initialEnd, deltaDays)
    const boundedEnd =
      nextEnd.getTime() < drag.initialStart.getTime()
        ? drag.initialStart
        : nextEnd
    updateTask(drag.taskId, { end: formatDate(boundedEnd) })
  }

  const windowMouseMove = (event: globalThis.MouseEvent): void => {
    const drag = activeDragRef.current
    if (!drag) return
    event.preventDefault()
    applyTaskDrag(drag, event.clientX, event.clientY)
  }

  const windowMouseUp = (): void => {
    activeDragRef.current = null
    window.removeEventListener('mousemove', windowMouseMove)
    window.removeEventListener('mouseup', windowMouseUp)
  }

  const startTaskDrag = (
    task: GanttTask,
    mode: DragMode,
    event: PointerEvent<HTMLElement>,
  ): void => {
    event.preventDefault()
    event.stopPropagation()
    setSelectedTaskId(task.id)
    setProgressTaskId(task.id)
    const visibleIndex = Math.max(
      0,
      filteredTasksRef.current.findIndex(item => item.id === task.id),
    )
    const captureTarget =
      event.currentTarget.closest<HTMLElement>('.gantt-task-bar') ??
      event.currentTarget
    captureTarget.focus()
    captureTarget.setPointerCapture(event.pointerId)
    activeDragRef.current = {
      taskId: task.id,
      mode,
      originX: event.clientX,
      originY: event.clientY,
      initialVisibleIndex: visibleIndex,
      currentVisibleIndex: visibleIndex,
      initialStart: parseDate(task.start),
      initialEnd: parseDate(task.end),
      pointerId: event.pointerId,
      moved: false,
    }
  }

  const dragModeFromPoint = (
    target: HTMLElement,
    clientX: number,
    task: GanttTask,
    forceResizeEnd = false,
  ): DragMode => {
    if (forceResizeEnd) return 'resize-end'
    if (task.milestone) return 'move'
    const rect = target.getBoundingClientRect()
    const edgeSize = Math.min(22, rect.width / 3)
    if (clientX - rect.left <= edgeSize) return 'resize-start'
    if (rect.right - clientX <= edgeSize) return 'resize-end'
    return 'move'
  }

  const moveTaskDrag = (event: PointerEvent<HTMLElement>): void => {
    const drag = activeDragRef.current
    if (!drag) return
    event.preventDefault()
    applyTaskDrag(drag, event.clientX, event.clientY)
  }

  const endTaskDrag = (event: PointerEvent<HTMLElement>): void => {
    const drag = activeDragRef.current
    if (!drag) return
    if (
      drag.pointerId !== undefined &&
      event.currentTarget.hasPointerCapture(drag.pointerId)
    ) {
      event.currentTarget.releasePointerCapture(drag.pointerId)
    }
    activeDragRef.current = null
  }

  const startTaskMouseDrag = (
    task: GanttTask,
    mode: DragMode,
    event: MouseEvent<HTMLElement>,
  ): void => {
    if (activeDragRef.current) return
    event.preventDefault()
    event.stopPropagation()
    setSelectedTaskId(task.id)
    setProgressTaskId(task.id)
    const visibleIndex = Math.max(
      0,
      filteredTasksRef.current.findIndex(item => item.id === task.id),
    )
    event.currentTarget.focus()
    activeDragRef.current = {
      taskId: task.id,
      mode,
      originX: event.clientX,
      originY: event.clientY,
      initialVisibleIndex: visibleIndex,
      currentVisibleIndex: visibleIndex,
      initialStart: parseDate(task.start),
      initialEnd: parseDate(task.end),
      moved: false,
    }
    window.addEventListener('mousemove', windowMouseMove)
    window.addEventListener('mouseup', windowMouseUp)
  }

  const nudgeTask = (
    task: GanttTask,
    days: number,
    mode: 'move' | 'resize-end',
  ): void => {
    if (mode === 'resize-end') {
      const nextEnd = addDays(parseDate(task.end), days)
      const boundedEnd =
        nextEnd.getTime() < parseDate(task.start).getTime()
          ? parseDate(task.start)
          : nextEnd
      updateTask(task.id, { end: formatDate(boundedEnd) })
      return
    }
    updateTask(task.id, {
      start: formatDate(addDays(parseDate(task.start), days)),
      end: formatDate(addDays(parseDate(task.end), days)),
    })
  }

  const handleTaskKeyDown = (
    task: GanttTask,
    event: KeyboardEvent<HTMLDivElement>,
  ): void => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const direction = event.key === 'ArrowLeft' ? -1 : 1
    nudgeTask(task, direction, event.shiftKey ? 'resize-end' : 'move')
  }

  const buildStarterRoadmap = (): GanttDocument => {
    const base = parseDate(todayDate())
    const d = (offset: number): string => formatDate(addDays(base, offset))
    return {
      schemaVersion: 1,
      title: 'Studio Launch Roadmap',
      viewMode: 'Day',
      phases: ['Discovery', 'Planning', 'Build', 'Validation', 'Marketing', 'Launch'],
      tasks: [
        {
          id: 'task-1',
          name: 'Editorial scope & architecture',
          start: d(0),
          end: d(4),
          progress: 100,
          phase: 'Discovery',
          owner: 'Maya',
        },
        {
          id: 'task-2',
          name: 'System design & tokens',
          start: d(4),
          end: d(9),
          progress: 85,
          dependencies: 'task-1',
          phase: 'Planning',
          owner: 'Sora',
        },
        {
          id: 'task-3',
          name: 'Core layout & interaction build',
          start: d(8),
          end: d(16),
          progress: 65,
          dependencies: 'task-2',
          phase: 'Build',
          owner: 'Devon',
        },
        {
          id: 'task-4',
          name: 'Accessibility & contrast audit',
          start: d(15),
          end: d(18),
          progress: 30,
          dependencies: 'task-3',
          phase: 'Validation',
          owner: 'Elena',
        },
        {
          id: 'task-5',
          name: 'Release sign-off',
          start: d(19),
          end: d(19),
          progress: 0,
          dependencies: 'task-4',
          phase: 'Validation',
          owner: 'Maya',
        },
        {
          id: 'task-6',
          name: 'Documentation & launch kit',
          start: d(16),
          end: d(20),
          progress: 40,
          dependencies: 'task-3',
          phase: 'Marketing',
          owner: 'Lin',
        },
        {
          id: 'task-7',
          name: 'Final pre-flight QA',
          start: d(20),
          end: d(21),
          progress: 0,
          dependencies: 'task-5,task-6',
          phase: 'Launch',
          owner: 'Devon',
        },
        {
          id: 'task-8',
          name: 'Public launch',
          start: d(22),
          end: d(22),
          progress: 0,
          dependencies: 'task-7',
          phase: 'Launch',
          owner: 'Maya',
          milestone: true,
        },
      ],
      updatedAt: new Date().toISOString(),
    }
  }

  const loadStarterRoadmap = (): void => {
    setSelectedTaskId(null)
    setProgressTaskId(null)
    setSelectedDependencyKey(null)
    setEditingTaskId(null)
    setPhaseFilter('all')
    setQuery('')
    setNotice(null)
    onLoadSample(buildStarterRoadmap())
  }

  const loadSample = (key: string): void => {
    const sample = GANTT_SAMPLES.find(item => item.key === key)
    if (!sample) return
    setSelectedTaskId(null)
    setProgressTaskId(null)
    setSelectedDependencyKey(null)
    setEditingTaskId(null)
    setPhaseFilter('all')
    setQuery('')
    setNotice(null)
    onLoadSample({
      ...sample.document,
      phases: [...(sample.document.phases ?? [])],
      tasks: sample.document.tasks.map(task => ({ ...task })),
    })
  }

  const addTask = (name = 'New task'): void => {
    const id = nextTaskId(document.tasks, document.baselines)
    const start = selectedTask
      ? formatDate(addDays(parseDate(selectedTask.end), 1))
      : todayDate()
    const end = formatDate(
      addDays(parseDate(start), defaultTaskDuration(document.viewMode) - 1),
    )
    const task: GanttTask = {
      id,
      name,
      start,
      end,
      progress: 0,
      dependencies: selectedTask?.id,
      custom_class: 'task-build',
      phase: selectedTask ? taskPhase(selectedTask) : 'Planning',
      owner: selectedTask?.owner ?? '',
    }
    setSelectedTaskId(id)
    setProgressTaskId(id)
    setSelectedDependencyKey(null)
    setEditingTaskId(id)
    setEditingTaskName(name)
    setEditingSurface('bar')
    updateDocument({ tasks: [...document.tasks, task] })
  }

  const addTaskAtChartPoint = (
    clientX: number,
    clientY: number,
    target: HTMLDivElement,
  ): void => {
    const rect = target.getBoundingClientRect()
    const chartX = Math.max(0, clientX - rect.left)
    const chartY = Math.max(0, clientY - rect.top)
    const startOffset = Math.max(
      0,
      Math.min(timeline.days - 1, Math.floor(chartX / timeline.scale)),
    )
    const rowIndex = Math.max(0, Math.floor(chartY / timeline.rowHeight))
    const start = formatDate(addDays(timeline.start, startOffset))
    const end = formatDate(
      addDays(parseDate(start), defaultTaskDuration(document.viewMode) - 1),
    )
    const id = nextTaskId(
      documentRef.current.tasks,
      documentRef.current.baselines,
    )
    const inheritedPhase =
      phaseFilter !== 'all'
        ? phaseFilter
        : selectedTask
        ? taskPhase(selectedTask)
        : 'Planning'
    const task: GanttTask = {
      id,
      name: `New task ${documentRef.current.tasks.length + 1}`,
      start,
      end,
      progress: 0,
      dependencies: selectedTask?.id,
      custom_class: 'task-build',
      phase: inheritedPhase,
      owner: selectedTask?.owner ?? '',
    }
    setQuery('')
    setSelectedTaskId(id)
    setProgressTaskId(id)
    setSelectedDependencyKey(null)
    setEditingTaskId(id)
    setEditingTaskName(task.name)
    setEditingSurface('bar')
    updateDocument({
      tasks: insertTaskAtVisibleIndex(
        documentRef.current.tasks,
        filteredTasksRef.current,
        task,
        rowIndex,
      ),
    })
  }

  const openSaveBaseline = (): void => {
    setBaselineDraftMode('save')
    setBaselineNameInput(`Baseline ${baselines.length + 1}`)
  }

  const openRenameBaseline = (): void => {
    if (!activeBaseline) return
    setBaselineDraftMode('rename')
    setBaselineNameInput(activeBaseline.name)
  }

  const cancelBaselineDraft = (): void => {
    setBaselineDraftMode('none')
    setBaselineNameInput('')
  }

  const commitBaselineDraft = (): void => {
    if (baselineDraftMode === 'save') {
      const nextBaseline = createBaseline(
        baselineNameInput,
        documentRef.current.tasks,
        documentRef.current.baselines ?? [],
      )
      updateDocument({
        baselines: [...(documentRef.current.baselines ?? []), nextBaseline],
        activeBaselineId: nextBaseline.id,
      })
      setBaselineDraftMode('none')
      setBaselineNameInput('')
      return
    }
    if (baselineDraftMode === 'rename' && activeBaseline) {
      const trimmed = baselineNameInput.trim()
      if (trimmed) {
        updateDocument({
          baselines: renameBaseline(
            documentRef.current.baselines ?? [],
            activeBaseline.id,
            trimmed,
          ),
        })
      }
      setBaselineDraftMode('none')
      setBaselineNameInput('')
    }
  }

  const selectActiveBaseline = (baselineId: string): void => {
    setBaselineDraftMode('none')
    updateDocument({ activeBaselineId: baselineId || undefined })
  }

  const removeActiveBaseline = (): void => {
    if (!activeBaseline) return
    const remaining = deleteBaseline(
      documentRef.current.baselines ?? [],
      activeBaseline.id,
    )
    setBaselineDraftMode('none')
    updateDocument({
      baselines: remaining,
      activeBaselineId: undefined,
    })
  }

  const jumpToTask = (taskId: string): void => {
    const task = documentRef.current.tasks.find(item => item.id === taskId)
    if (!task) return
    const isCurrentlyVisible = filteredTasksRef.current.some(
      item => item.id === taskId,
    )
    if (!isCurrentlyVisible) {
      setQuery('')
      setPhaseFilter('all')
    }
    setSelectedDependencyKey(null)
    setProgressTaskId(null)
    setSelectedTaskId(taskId)
    window.requestAnimationFrame(() => {
      const scrollTarget = timelineScrollRef.current
      if (!scrollTarget) return
      const visibleList = isCurrentlyVisible
        ? filteredTasksRef.current
        : documentRef.current.tasks
      const rowIndex = Math.max(
        0,
        visibleList.findIndex(item => item.id === taskId),
      )
      const startOffset = Math.max(
        0,
        diffDays(timeline.start, parseDate(task.start)),
      )
      const targetLeft = Math.max(0, startOffset * timeline.scale - 80)
      const targetTop = Math.max(0, rowIndex * timeline.rowHeight - 40)
      scrollTarget.scrollLeft = targetLeft
      scrollTarget.scrollTop = targetTop
      syncTaskLabelScroll(scrollTarget.scrollTop)
    })
  }

  const breakCycleEdge = (sourceId: string, targetId: string): void => {
    removeDependency(sourceId, targetId)
  }

  /** Scroll so today sits a third of the way across the visible chart. */
  const jumpToToday = (): void => {
    if (timeline.todayOffset < 0 || timeline.todayOffset > timeline.days) {
      setNotice('Today is outside this timeline’s dates.')
      return
    }
    const scrollTarget = timelineScrollRef.current
    if (!scrollTarget) return
    const visibleWidth = Math.max(
      0,
      scrollTarget.clientWidth - timeline.labelWidth,
    )
    scrollTarget.scrollLeft = Math.max(
      0,
      timeline.todayOffset * timeline.scale - visibleWidth / 3,
    )
  }

  /** Fit the whole plan into the visible width of the chart. */
  const fitTimeline = (): void => {
    setZoom('fit')
    const scrollTarget = timelineScrollRef.current
    const available = scrollTarget
      ? scrollTarget.clientWidth - timeline.labelWidth - 24
      : 0
    const base = scaleFor(document.viewMode, 'fit', 1)
    setGestureZoom(
      available > 0 ? clampGestureZoom(available / (timeline.days * base)) : 1,
    )
    window.requestAnimationFrame(() => {
      if (timelineScrollRef.current) timelineScrollRef.current.scrollLeft = 0
    })
  }

  /**
   * Export the plan. A saved timeline keeps its exports inside its package
   * (assets/exports); a draft with no package yet downloads the file.
   */
  const runExport = async (format: GanttExportFormat): Promise<void> => {
    const current = documentRef.current
    if (!current.tasks.length) {
      setNotice('Not exported: add a task first.')
      return
    }
    const fileName = ganttExportFileName(current.title, format)
    setExporting(true)
    try {
      let content: string | Uint8Array
      if (format === 'csv') {
        content = ganttCsv(current)
      } else {
        const picture = ganttSvg(current, todayDate())
        content =
          format === 'svg'
            ? picture.svg
            : await pngFromSvg(picture.svg, picture.width, picture.height)
      }
      const path = ganttExportPath(documentPath, fileName)
      if (path) {
        if (typeof content === 'string') await writeTextFile(path, content)
        else await writeBinaryFile(path, content)
        setNotice(`Exported ${fileName} into this timeline’s exports.`)
      } else {
        downloadExport(fileName, content, format)
        setNotice(`Downloaded ${fileName}.`)
      }
    } catch (exportError) {
      setNotice(
        `Could not export ${fileName}: ${
          exportError instanceof Error ? exportError.message : String(exportError)
        }`,
      )
    } finally {
      setExporting(false)
    }
  }

  // The drawer's setView tool and the sidebar controls share this state.
  viewRef.current = {
    get: (): GanttView => ({
      phaseFilter,
      density,
      zoom,
      showDependencies,
      showWeekends,
      showOwners,
      showCriticalPath,
    }),
    set: (patch: Partial<GanttView>) => {
      if (patch.phaseFilter !== undefined) setPhaseFilter(patch.phaseFilter)
      if (patch.density !== undefined) setDensity(patch.density)
      if (patch.zoom !== undefined) {
        setZoom(patch.zoom)
        setGestureZoom(1)
      }
      if (patch.showDependencies !== undefined)
        setShowDependencies(patch.showDependencies)
      if (patch.showWeekends !== undefined) setShowWeekends(patch.showWeekends)
      if (patch.showOwners !== undefined) setShowOwners(patch.showOwners)
      if (patch.showCriticalPath !== undefined)
        setShowCriticalPath(patch.showCriticalPath)
    },
    phases: () => phases,
  }

  const handleTimelineBodyClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (
      event.target instanceof HTMLElement &&
      event.target.closest('.gantt-task-bar')
    ) {
      return
    }
    setSelectedDependencyKey(null)
    setProgressTaskId(null)
  }

  const handleTimelineBodyDoubleClick = (
    event: MouseEvent<HTMLDivElement>,
  ): void => {
    if (event.target !== event.currentTarget) return
    setSelectedDependencyKey(null)
    addTaskAtChartPoint(event.clientX, event.clientY, event.currentTarget)
  }

  const startCanvasPan = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget || event.button !== 0) return
    const scrollTarget = timelineScrollRef.current
    if (!scrollTarget) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    canvasPanRef.current = {
      originX: event.clientX,
      originY: event.clientY,
      scrollLeft: scrollTarget.scrollLeft,
      scrollTop: scrollTarget.scrollTop,
    }
    setIsCanvasPanning(true)
  }

  const moveCanvasPan = (event: PointerEvent<HTMLDivElement>): void => {
    const pan = canvasPanRef.current
    const scrollTarget = timelineScrollRef.current
    if (!pan || !scrollTarget) return
    event.preventDefault()
    scrollTarget.scrollLeft = pan.scrollLeft - (event.clientX - pan.originX)
    scrollTarget.scrollTop = pan.scrollTop - (event.clientY - pan.originY)
  }

  const endCanvasPan = (event: PointerEvent<HTMLDivElement>): void => {
    if (!canvasPanRef.current) return
    event.preventDefault()
    canvasPanRef.current = null
    setIsCanvasPanning(false)
  }

  const chartPointFromClient = (clientX: number, clientY: number) => {
    const body = timelineBodyRef.current
    if (!body) return null
    const rect = body.getBoundingClientRect()
    return {
      x: Math.max(0, clientX - rect.left),
      y: Math.max(0, clientY - rect.top),
    }
  }

  const linkTargetFromPoint = (
    clientX: number,
    clientY: number,
    sourceId: string,
  ): string | null => {
    const target = globalThis.document
      .elementFromPoint(clientX, clientY)
      ?.closest<HTMLElement>('.gantt-task-bar')
    const targetId = target?.dataset.taskId ?? null
    return targetId && targetId !== sourceId ? targetId : null
  }

  const startLinkDrag = (
    sourceId: string,
    event: PointerEvent<HTMLButtonElement>,
  ): void => {
    const start = chartPointFromClient(event.clientX, event.clientY)
    if (!start) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    setSelectedTaskId(sourceId)
    setSelectedDependencyKey(null)
    setLinkTargetTaskId(null)
    setLinkDrag({
      sourceId,
      startX: start.x,
      startY: start.y,
      currentX: start.x,
      currentY: start.y,
    })
  }

  const moveLinkDrag = (event: PointerEvent<HTMLButtonElement>): void => {
    if (!linkDrag) return
    const point = chartPointFromClient(event.clientX, event.clientY)
    if (!point) return
    event.preventDefault()
    event.stopPropagation()
    setLinkTargetTaskId(
      linkTargetFromPoint(event.clientX, event.clientY, linkDrag.sourceId),
    )
    setLinkDrag({ ...linkDrag, currentX: point.x, currentY: point.y })
  }

  const endLinkDrag = (event: PointerEvent<HTMLButtonElement>): void => {
    if (!linkDrag) return
    event.preventDefault()
    event.stopPropagation()
    const targetId =
      linkTargetTaskId ??
      linkTargetFromPoint(event.clientX, event.clientY, linkDrag.sourceId)
    if (targetId) addDependency(linkDrag.sourceId, targetId)
    setLinkDrag(null)
    setLinkTargetTaskId(null)
  }

  const removeDependency = (sourceId: string, targetId: string): void => {
    updateDocument({
      tasks: unlinkTasks(documentRef.current.tasks, sourceId, targetId),
    })
  }

  const addDependency = (sourceId: string, targetId: string): void => {
    if (sourceId === targetId) return
    const tasks = documentRef.current.tasks
    const target = tasks.find(task => task.id === targetId)
    if (!target) return
    if (dependencyIds(target).includes(sourceId)) {
      setSelectedTaskId(null)
      setProgressTaskId(null)
      setSelectedDependencyKey(dependencyEdgeKey(sourceId, targetId))
      return
    }
    const nextTasks = linkTasks(tasks, sourceId, targetId)
    if (nextTasks === tasks) {
      const cycle = findDependencyCycle([
        ...tasks.filter(task => task.id !== targetId),
        { ...target, dependencies: [...dependencyIds(target), sourceId].join(', ') },
      ])
      setNotice(
        cycle
          ? cycleNotice(cycle)
          : 'Not linked: one of the tasks no longer exists.',
      )
      return
    }
    updateDocument({ tasks: nextTasks })
    setSelectedTaskId(null)
    setProgressTaskId(null)
    setSelectedDependencyKey(dependencyEdgeKey(sourceId, targetId))
  }

  const editDependencies = (taskId: string, value: string): void => {
    const nextTasks = documentRef.current.tasks.map(task =>
      task.id === taskId ? { ...task, dependencies: value } : task,
    )
    const cycle = findDependencyCycle(nextTasks)
    if (cycle) {
      setNotice(cycleNotice(cycle))
      return
    }
    updateDocument({ tasks: nextTasks })
  }

  const deleteSelectedDependency = (): void => {
    if (!selectedDependencyKey) return
    const parsed = parseDependencyEdgeKey(selectedDependencyKey)
    if (!parsed) return
    const [sourceId, targetId] = parsed
    setSelectedDependencyKey(null)
    removeDependency(sourceId, targetId)
  }

  const deleteTask = (taskId: string): void => {
    setSelectedTaskId(currentTaskId =>
      currentTaskId === taskId ? null : currentTaskId,
    )
    setProgressTaskId(currentTaskId =>
      currentTaskId === taskId ? null : currentTaskId,
    )
    setSelectedDependencyKey(currentKey => {
      if (!currentKey) return currentKey
      const parsed = parseDependencyEdgeKey(currentKey)
      if (!parsed) return currentKey
      const [sourceId, targetId] = parsed
      return sourceId === taskId || targetId === taskId ? null : currentKey
    })
    updateDocument({ tasks: removeTask(documentRef.current.tasks, taskId) })
  }

  const deleteSelected = (): void => {
    if (selectedDependencyKey) {
      deleteSelectedDependency()
      return
    }
    if (!selectedTaskId) return
    deleteTask(selectedTaskId)
  }

  useEffect(() => {
    const scrollTarget = timelineScrollRef.current
    if (!scrollTarget) return undefined

    const handleWheel = (event: globalThis.WheelEvent): void => {
      const isZoomGesture = event.ctrlKey || event.metaKey || event.altKey
      if (!isZoomGesture) return

      event.preventDefault()
      event.stopPropagation()

      const rect = scrollTarget.getBoundingClientRect()
      const localX = event.clientX - rect.left - timeline.labelWidth
      const chartX = Math.max(0, scrollTarget.scrollLeft + localX)
      const zoomDelta = Math.exp(-event.deltaY * 0.002)
      const nextGestureZoom = clampGestureZoom(gestureZoom * zoomDelta)
      if (nextGestureZoom === gestureZoom) return

      const ratio = nextGestureZoom / gestureZoom
      setGestureZoom(nextGestureZoom)
      window.requestAnimationFrame(() => {
        scrollTarget.scrollLeft = Math.max(0, chartX * ratio - localX)
      })
    }

    scrollTarget.addEventListener('wheel', handleWheel, { passive: false })
    return () => scrollTarget.removeEventListener('wheel', handleWheel)
  }, [gestureZoom, timeline.labelWidth])

  useEffect(() => {
    const handleWindowKeyDown = (event: globalThis.KeyboardEvent): void => {
      // The stage keys (W, Escape out of clean preview) mark what they handled.
      if (event.defaultPrevented) return
      if (isEditableTarget(event.target)) return
      // ⌘Z / ⇧⌘Z / Ctrl+Y step through this copy's own edits. Fields keep
      // their native undo (the editable check above).
      if ((event.metaKey || event.ctrlKey) && !event.altKey) {
        const key = event.key.toLowerCase()
        if (key === 'z') {
          event.preventDefault()
          if (event.shiftKey) redo()
          else undo()
          return
        }
        if (key === 'y' && event.ctrlKey && !event.metaKey) {
          event.preventDefault()
          redo()
          return
        }
      }
      // ⌘N / ⌘S / ⌘O belong to the document hotkeys; a bare "n" adds a task,
      // a modified one must not also add one to the timeline being left.
      if (event.metaKey || event.ctrlKey || event.altKey) return

      if (event.key === 'Escape') {
        setSelectedTaskId(null)
        setProgressTaskId(null)
        setSelectedDependencyKey(null)
        setLinkDrag(null)
        setLinkTargetTaskId(null)
        return
      }

      if (event.key === 'n' || event.key === 'N') {
        event.preventDefault()
        addTask()
        return
      }

      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault()
        deleteSelected()
        return
      }

      if (!selectedTask) return

      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        nudgeTask(
          selectedTask,
          event.key === 'ArrowLeft' ? -1 : 1,
          event.shiftKey ? 'resize-end' : 'move',
        )
        return
      }

      if (event.key === 'e' || event.key === 'E') {
        event.preventDefault()
        beginTaskNameEdit(selectedTask)
      }
    }

    window.addEventListener('keydown', handleWindowKeyDown)
    return () => window.removeEventListener('keydown', handleWindowKeyDown)
  })

  // ── The one app bar ──────────────────────────────────────────────────────
  // The whole app draws the Studio header (GanttStudioBar): Undo/Redo, the
  // quiet save state, the three rail toggles, ⋯ and one filled Export; scale
  // sits on the stage pill and the rest in the studio rail. Held in a page it
  // draws the compact bar: View menu, Baseline menu, New task and ⋯. In the
  // shell either sits in the app header's row, so the desk starts right under
  // that 44px bar.
  const zoomLabel =
    ZOOM_OPTIONS.find(option => option.value === zoom)?.label ?? 'Fit'

  const viewMenuEntries: ToolbarMenuEntry[] = [
    { kind: 'label', id: 'scale-label', label: 'Scale' },
    ...GANTT_VIEW_MODES.map(
      (mode): ToolbarMenuEntry => ({
        kind: 'radio',
        id: `scale-${mode}`,
        label: mode,
        checked: document.viewMode === mode,
        onSelect: () => {
          if (documentRef.current.viewMode !== mode) {
            updateDocument({ viewMode: mode })
          }
        },
      }),
    ),
    { kind: 'divider', id: 'zoom-divider' },
    { kind: 'label', id: 'zoom-label', label: 'Zoom' },
    ...ZOOM_OPTIONS.map(
      (option): ToolbarMenuEntry => ({
        kind: 'radio',
        id: `zoom-${option.value}`,
        label: option.label,
        checked: zoom === option.value,
        onSelect: () => {
          setZoom(option.value)
          setGestureZoom(1)
        },
      }),
    ),
    { kind: 'divider', id: 'rows-divider' },
    { kind: 'label', id: 'rows-label', label: 'Rows' },
    {
      kind: 'radio',
      id: 'rows-compact',
      label: 'Compact',
      checked: density === 'compact',
      onSelect: () => setDensity('compact'),
    },
    {
      kind: 'radio',
      id: 'rows-comfortable',
      label: 'Roomy',
      checked: density === 'comfortable',
      onSelect: () => setDensity('comfortable'),
    },
    { kind: 'divider', id: 'show-divider' },
    { kind: 'label', id: 'show-label', label: 'Show' },
    {
      kind: 'check',
      id: 'show-links',
      label: 'Links',
      checked: showDependencies,
      onSelect: () => setShowDependencies(current => !current),
    },
    {
      kind: 'check',
      id: 'show-weekends',
      label: 'Weekends',
      checked: showWeekends,
      onSelect: () => setShowWeekends(current => !current),
    },
    {
      kind: 'check',
      id: 'show-owners',
      label: 'Owners',
      checked: showOwners,
      onSelect: () => setShowOwners(current => !current),
    },
  ]

  const baselineMenuEntries: ToolbarMenuEntry[] = [
    { kind: 'label', id: 'compare-label', label: 'Compare against' },
    {
      kind: 'radio',
      id: 'baseline-off',
      label: 'Off',
      checked: !activeBaseline,
      onSelect: () => selectActiveBaseline(''),
    },
    ...baselines.map(
      (baseline): ToolbarMenuEntry => ({
        kind: 'radio',
        id: `baseline-${baseline.id}`,
        label: baseline.name,
        checked: activeBaseline?.id === baseline.id,
        onSelect: () => selectActiveBaseline(baseline.id),
      }),
    ),
    { kind: 'divider', id: 'baseline-divider' },
    {
      kind: 'action',
      id: 'baseline-save',
      label: 'Save baseline…',
      title: 'Snapshot the current plan as a named baseline',
      disabled: document.tasks.length === 0,
      onSelect: openSaveBaseline,
    },
    ...(activeBaseline
      ? ([
          {
            kind: 'action',
            id: 'baseline-rename',
            label: 'Rename baseline…',
            onSelect: openRenameBaseline,
          },
          {
            kind: 'action',
            id: 'baseline-delete',
            label: 'Delete baseline',
            tone: 'danger',
            title: `Delete "${activeBaseline.name}"`,
            onSelect: removeActiveBaseline,
          },
        ] satisfies ToolbarMenuEntry[])
      : []),
  ]

  const moreMenuEntries: ToolbarMenuEntry[] = [
    {
      kind: 'check',
      id: 'critical-path',
      className: `gantt-cp-item ${criticalPath.hasCycle ? 'has-cycle' : ''}`,
      title: criticalPath.hasCycle
        ? 'Critical Path is paused until the dependency cycle is removed'
        : 'Highlight tasks with zero slack and the links between them',
      checked: showCriticalPath,
      onSelect: () => setShowCriticalPath(current => !current),
      label: (
        <>
          <span className="gantt-cp-dot" aria-hidden="true" />
          <span>Critical Path</span>
          <span className="gantt-cp-count">
            {criticalPath.hasCycle
              ? 'Cycle'
              : `(${criticalPath.criticalTaskIds.length})`}
          </span>
        </>
      ),
    },
    { kind: 'divider', id: 'more-divider-document' },
    {
      kind: 'action',
      id: 'rename-timeline',
      label: 'Rename timeline…',
      onSelect: () => setRenamingTitle(true),
    },
    {
      kind: 'action',
      id: 'new-timeline',
      label: 'New timeline',
      title: 'Start a new, empty timeline (⌘N)',
      onSelect: onNew,
    },
    ...(GANTT_SAMPLES.length
      ? ([
          { kind: 'label', id: 'samples-label', label: 'Open sample as new draft' },
          ...GANTT_SAMPLES.map(
            (sample): ToolbarMenuEntry => ({
              kind: 'action',
              id: `sample-${sample.key}`,
              label: sample.label,
              onSelect: () => loadSample(sample.key),
            }),
          ),
        ] satisfies ToolbarMenuEntry[])
      : []),
    { kind: 'divider', id: 'more-divider-delete' },
    {
      kind: 'action',
      id: 'delete-selected',
      label: selectedDependencyKey ? 'Delete selected link' : 'Delete selected task',
      title: 'Delete the selected task or link (Delete)',
      tone: 'danger',
      disabled: !selectedTask && !selectedDependencyKey,
      onSelect: deleteSelected,
    },
  ]

  const isInHeader = toolbarHost !== null
  const showTitleField = !isInHeader || renamingTitle
  const hiddenTaskCount = document.tasks.length - filteredTasks.length
  const statusText = `${error ?? notice ?? status}${
    hiddenTaskCount > 0
      ? ` · ${filteredTasks.length} of ${document.tasks.length} shown`
      : ''
  }`

  const cpMeta =
    criticalPathActive && criticalPath.projectFinishDate ? (
      <span
        className="gantt-cp-meta is-visible"
        data-chrome="meta"
        title="Critical path: project span and finish date"
        {...compactPart(compact, 'hide')}
      >
        <span className="gantt-cp-dot" aria-hidden="true" />
        {`${criticalPath.projectDurationDays}d span · Finish ${criticalPath.projectFinishDate}`}
      </span>
    ) : null

  // One baseline control, drawn in the compact bar or in Plan → Baseline.
  const baselineControl =
    baselineDraftMode === 'none' ? (
      <ToolbarMenu
        className={`gantt-baseline-menu ${activeBaseline ? 'is-active' : ''}`}
        label="Baseline"
        ariaLabel={
          activeBaseline ? `Baseline: ${activeBaseline.name}` : 'Baseline: Off'
        }
        title={
          activeBaseline
            ? `Comparing against "${activeBaseline.name}"`
            : 'Save or compare a named baseline'
        }
        entries={baselineMenuEntries}
      />
    ) : (
      <form
        className="gantt-baseline-form"
        onSubmit={event => {
          event.preventDefault()
          commitBaselineDraft()
        }}
      >
        <input
          ref={baselineInputRef}
          type="text"
          aria-label={
            baselineDraftMode === 'save' ? 'Baseline name' : 'Rename baseline'
          }
          className="gantt-baseline-input"
          placeholder="e.g. Board Approved v1"
          value={baselineNameInput}
          onChange={event => setBaselineNameInput(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.preventDefault()
              cancelBaselineDraft()
            }
          }}
        />
        <button
          type="submit"
          className="gantt-toolbar-btn gantt-toolbar-btn-primary"
          title={
            baselineDraftMode === 'save'
              ? 'Save this baseline'
              : 'Rename this baseline'
          }
        >
          {baselineDraftMode === 'save' ? 'Save' : 'Update'}
        </button>
        <button
          type="button"
          className="gantt-toolbar-btn"
          title="Cancel (Esc)"
          onClick={cancelBaselineDraft}
        >
          Cancel
        </button>
      </form>
    )

  // The whole app's ⋯: the stage's own entries first, then the plan's.
  const studioMoreEntries: ToolbarMenuEntry[] = [
    ...ganttStageMenuEntries({
      clean,
      hasTasks: document.tasks.length > 0,
      onToggleClean: () => setClean(!clean),
      onFit: fitTimeline,
      onToday: jumpToToday,
      onExport: format => void runExport(format),
    }),
    { kind: 'divider', id: 'stage-divider-plan' },
    ...moreMenuEntries,
  ]

  const shownStatus = (error ?? status).replace(/\.$/, '')

  const appBar = (
    <div
      className={`gantt-appbar ${isInHeader ? 'is-in-header' : ''} ${
        compact ? '' : 'is-studio'
      }`}
      role="toolbar"
      aria-label="Timeline tools"
      data-stage-chrome={compact ? undefined : ''}
      data-gantt-studio-bar={compact ? undefined : ''}
    >
      {showTitleField ? (
        // The one title: edited where the plan is.
        <input
          ref={titleInputRef}
          aria-label="Timeline title"
          className="gantt-title-input gantt-chart-title-input"
          value={document.title}
          onBlur={() => {
            onCommitTitle(document.title)
            setRenamingTitle(false)
          }}
          onChange={event => updateDocument({ title: event.target.value })}
          onKeyDown={event => {
            if (event.key === 'Enter' || event.key === 'Escape') {
              event.preventDefault()
              event.currentTarget.blur()
            }
          }}
        />
      ) : null}
      {compact ? (
        // Held in a page: the compact bar, unchanged (compact-in-room.css).
        <>
          <span
            className={`gantt-appbar-status ${error ? 'is-error' : ''}`}
            data-chrome="meta"
            title={statusText}
            {...compactPart(compact, 'hide')}
          >
            {statusText}
          </span>
          {cpMeta}
          <ToolbarMenu
            className="gantt-view-menu"
            label={document.viewMode}
            ariaLabel={`View: ${document.viewMode} scale, ${zoomLabel} zoom`}
            title="Scale, zoom, row density and overlays"
            entries={viewMenuEntries}
          />
          <span className="gantt-appbar-slot" {...compactPart(compact, 'hide')}>
            {baselineControl}
          </span>
          <button
            type="button"
            className="gantt-button-primary gantt-new-task"
            title="Add a task after the selected one (N)"
            onClick={() => addTask()}
          >
            <PlusGlyph />
            <span>New task</span>
          </button>
          <ToolbarMenu
            className="gantt-more-menu"
            icon={<MoreGlyph />}
            ariaLabel="More actions"
            title="More actions"
            align="end"
            entries={moreMenuEntries}
          />
        </>
      ) : (
        // The whole app: the one Studio header.
        <GanttStudioBar
          tiny={tiny}
          canUndo={canUndo}
          canRedo={canRedo}
          onUndo={undo}
          onRedo={redo}
          status={shownStatus}
          statusTitle={statusText}
          error={Boolean(error)}
          meta={cpMeta}
          rail={railOpen && !clean ? railTab : null}
          onToggleRail={tab =>
            railOpen && !clean && railTab === tab
              ? setRailOpen(false)
              : openRail(tab)
          }
          onOpenStudio={() =>
            railOpen && !clean
              ? setRailOpen(false)
              : openRail(selectedTask ? 'plan' : railTab)
          }
          moreEntries={studioMoreEntries}
          onExport={() => openRail('direct', 'export')}
        />
      )}
    </div>
  )

  const hasAnalysisRows =
    Boolean(criticalPath.hasCycle && criticalPath.cycle) ||
    Boolean(baselineComparison && activeBaseline)

  // The selected task's fields: in the compact sidebar, or in Plan → Task.
  // Only one of the two is ever mounted.
  const selectedFields = selectedTask ? (
            <div className="gantt-selected" {...taskRefs(selectedTask)}>
              <label>
                Name
                <input
                  ref={selectedNameInputRef}
                  value={selectedTask.name}
                  onChange={event =>
                    updateTask(selectedTask.id, { name: event.target.value })
                  }
                />
              </label>
              <div className="gantt-two-column">
                <label>
                  Start
                  <input
                    type="date"
                    value={selectedTask.start}
                    onChange={event =>
                      updateTask(selectedTask.id, { start: event.target.value })
                    }
                  />
                </label>
                <label>
                  End
                  <input
                    type="date"
                    value={selectedTask.end}
                    onChange={event =>
                      updateTask(selectedTask.id, { end: event.target.value })
                    }
                  />
                </label>
              </div>
              <div className="gantt-two-column">
                <label>
                  Phase
                  <input
                    value={taskPhase(selectedTask)}
                    onChange={event =>
                      updateTask(selectedTask.id, { phase: event.target.value })
                    }
                  />
                </label>
                <label>
                  Owner
                  <input
                    list={ownerListId}
                    value={selectedTask.owner ?? ''}
                    onChange={event =>
                      updateTask(selectedTask.id, { owner: event.target.value })
                    }
                  />
                </label>
              </div>
              <label>
                Progress
                <input
                  type="range"
                  min="0"
                  max="100"
                  value={selectedTask.progress}
                  onChange={event =>
                    updateTask(selectedTask.id, {
                      progress: Number(event.target.value),
                    })
                  }
                />
              </label>
              <label>
                Dependencies
                <input
                  value={selectedTask.dependencies ?? ''}
                  placeholder="task-id, other-id"
                  onChange={event =>
                    editDependencies(selectedTask.id, event.target.value)
                  }
                />
              </label>
              <label className="gantt-check">
                <input
                  type="checkbox"
                  checked={selectedTask.milestone === true}
                  onChange={event =>
                    updateTask(selectedTask.id, {
                      milestone: event.target.checked,
                    })
                  }
                />
                Milestone
              </label>
              {(() => {
                const metrics = criticalPath.tasks.get(selectedTask.id)
                const variance = baselineComparison?.byTaskId.get(selectedTask.id)
                return (
                  <div className="gantt-inspector-metrics">
                    <div className="gantt-inspector-metric-row">
                      <span>Schedule</span>
                      <strong>
                        {inclusiveDurationDays(
                          selectedTask.start,
                          selectedTask.end,
                        )}
                        d
                        {!criticalPath.hasCycle && metrics ? (
                          <em
                            className={`gantt-badge ${
                              metrics.isCritical
                                ? 'gantt-badge-critical'
                                : 'gantt-badge-slack'
                            }`}
                          >
                            {metrics.isCritical
                              ? '0d slack · Critical'
                              : `+${metrics.totalSlack}d slack`}
                          </em>
                        ) : null}
                      </strong>
                    </div>
                    {!criticalPath.hasCycle && metrics ? (
                      <div className="gantt-inspector-dates">
                        <span>
                          Early: {metrics.earlyStartDate} →{' '}
                          {metrics.earlyFinishDate}
                        </span>
                        <span>
                          Late: {metrics.lateStartDate} →{' '}
                          {metrics.lateFinishDate}
                        </span>
                      </div>
                    ) : null}
                    {variance && activeBaseline ? (
                      <div className="gantt-inspector-metric-row">
                        <span>{activeBaseline.name}</span>
                        <strong>
                          <em
                            className={`gantt-badge gantt-badge-variance is-${variance.status}`}
                          >
                            {variance.label}
                          </em>
                        </strong>
                      </div>
                    ) : null}
                    {variance?.snapshot ? (
                      <div className="gantt-inspector-dates">
                        <span>
                          Planned: {variance.snapshot.start} →{' '}
                          {variance.snapshot.end} ({variance.snapshot.durationDays}
                          d)
                        </span>
                      </div>
                    ) : null}
                  </div>
                )
              })()}
              <button
                type="button"
                className={`gantt-inspector-delete ${
                  compact ? 'gantt-button-danger' : 'gantt-rail-button is-danger'
                }`}
                title="Delete this task and its links (Delete)"
                onClick={() => deleteTask(selectedTask.id)}
              >
                Delete task
              </button>
            </div>
  ) : null

  const phaseLegend = phases.length ? (
    <section className="gantt-legend" aria-label="Phase colours">
      {phases.slice(0, 8).map(phase => (
        <span key={phase} {...phaseRefs(phase)}>
          <i
            style={
              {
                '--task-color': phaseColor(phase),
                '--task-edge': phaseColor(phase, 'edge'),
              } as TimelineStyle
            }
          />
          {phase}
        </span>
      ))}
    </section>
  ) : null

  const health = scheduleHealth(document.tasks, criticalPath, todayDate())
  const finishDelta: number | null =
    baselineComparison?.projectFinishDeltaDays ?? null

  const railSections: GanttStudioSections = {
    plan: [
      {
        id: 'task',
        label: 'Task',
        content: selectedFields ?? (
          <p className="gantt-rail-empty">
            Select a task on the timeline to edit its dates, owner, progress,
            links and milestone flag. Press N or + Task to add one.
          </p>
        ),
      },
      {
        id: 'phases',
        label: 'Find & phases',
        content: (
          <>
            <label className="gantt-rail-field">
              Find
              <input
                id="task-search"
                type="search"
                value={query}
                placeholder="Task, owner, phase"
                onChange={event => setQuery(event.target.value)}
              />
            </label>
            <div className="gantt-rail-group">
              <span className="gantt-rail-heading">Phase</span>
              <div className="gantt-rail-row">
                <ToolbarMenu
                  className="gantt-phase-menu"
                  label={phaseFilter === 'all' ? 'All phases' : phaseFilter}
                  ariaLabel={`Phase filter: ${
                    phaseFilter === 'all' ? 'All phases' : phaseFilter
                  }`}
                  title="Show one phase, or all of them"
                  entries={[
                    {
                      kind: 'radio',
                      id: 'phase-all',
                      label: 'All phases',
                      checked: phaseFilter === 'all',
                      onSelect: () => setPhaseFilter('all'),
                    },
                    ...phases.map(
                      (phase): ToolbarMenuEntry => ({
                        kind: 'radio',
                        id: `phase-${phase}`,
                        label: phase,
                        checked: phaseFilter === phase,
                        onSelect: () => setPhaseFilter(phase),
                      }),
                    ),
                  ]}
                />
                <button
                  type="button"
                  className="gantt-rail-button"
                  title="Add a phase and filter to it"
                  onClick={createPhase}
                >
                  New phase
                </button>
              </div>
            </div>
            {phaseLegend}
            {hiddenTaskCount > 0 ? (
              <p className="gantt-rail-hint">
                {`${filteredTasks.length} of ${document.tasks.length} tasks shown.`}
              </p>
            ) : null}
          </>
        ),
      },
      {
        id: 'baseline',
        label: 'Baseline',
        content: (
          <>
            <p className="gantt-rail-hint">
              Save the plan as a named baseline, then compare the live plan
              against it: ghost bars show where each task was meant to be.
            </p>
            <div className="gantt-rail-row">{baselineControl}</div>
            {activeBaseline && baselineComparison ? (
              <dl className="gantt-rail-facts">
                <div>
                  <dt>Comparing against</dt>
                  <dd>{activeBaseline.name}</dd>
                </div>
                <div>
                  <dt>Slipped</dt>
                  <dd data-tone={baselineComparison.slippedCount ? 'problem' : undefined}>
                    {baselineComparison.slippedCount}
                  </dd>
                </div>
                <div>
                  <dt>Ahead</dt>
                  <dd>{baselineComparison.aheadCount}</dd>
                </div>
              </dl>
            ) : null}
          </>
        ),
      },
    ],
    display: [
      {
        id: 'scale',
        label: 'Time scale',
        content: (
          <>
            <div className="gantt-rail-group">
              <span className="gantt-rail-heading">Scale</span>
              <div className="gantt-rail-segmented" role="group" aria-label="Scale">
                {GANTT_VIEW_MODES.map(mode => (
                  <button
                    key={mode}
                    type="button"
                    data-display-scale={mode}
                    aria-pressed={document.viewMode === mode}
                    title={`Show the timeline by ${mode.toLowerCase()}`}
                    onClick={() => {
                      if (documentRef.current.viewMode !== mode) {
                        updateDocument({ viewMode: mode })
                      }
                    }}
                  >
                    {mode}
                  </button>
                ))}
              </div>
            </div>
            <div className="gantt-rail-group">
              <span className="gantt-rail-heading">Zoom</span>
              <div className="gantt-rail-segmented" role="group" aria-label="Zoom">
                {ZOOM_OPTIONS.map(option => (
                  <button
                    key={option.value}
                    type="button"
                    data-display-zoom={option.value}
                    aria-pressed={zoom === option.value}
                    title={`${option.label} zoom`}
                    onClick={() => {
                      setZoom(option.value)
                      setGestureZoom(1)
                    }}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="gantt-rail-group">
              <span className="gantt-rail-heading">Rows</span>
              <div className="gantt-rail-segmented" role="group" aria-label="Rows">
                <button
                  type="button"
                  data-display-rows="compact"
                  aria-pressed={density === 'compact'}
                  title="Compact rows"
                  onClick={() => setDensity('compact')}
                >
                  Compact
                </button>
                <button
                  type="button"
                  data-display-rows="comfortable"
                  aria-pressed={density === 'comfortable'}
                  title="Roomy rows"
                  onClick={() => setDensity('comfortable')}
                >
                  Roomy
                </button>
              </div>
            </div>
          </>
        ),
      },
      {
        id: 'overlays',
        label: 'Critical path & columns',
        content: (
          <div className="gantt-rail-group">
            <label
              className="gantt-rail-check"
              title={
                criticalPath.hasCycle
                  ? 'Critical Path is paused until the dependency cycle is removed'
                  : 'Highlight tasks with zero slack and the links between them'
              }
            >
              <input
                type="checkbox"
                data-display-overlay="critical-path"
                checked={showCriticalPath}
                onChange={() => setShowCriticalPath(current => !current)}
              />
              Critical path
              <small>
                {criticalPath.hasCycle
                  ? 'Cycle'
                  : `${criticalPath.criticalTaskIds.length} tasks`}
              </small>
            </label>
            <label className="gantt-rail-check">
              <input
                type="checkbox"
                data-display-overlay="links"
                checked={showDependencies}
                onChange={() => setShowDependencies(current => !current)}
              />
              Links
            </label>
            <label className="gantt-rail-check">
              <input
                type="checkbox"
                data-display-overlay="weekends"
                checked={showWeekends}
                onChange={() => setShowWeekends(current => !current)}
              />
              Weekends
            </label>
            <label className="gantt-rail-check">
              <input
                type="checkbox"
                data-display-overlay="owners"
                checked={showOwners}
                onChange={() => setShowOwners(current => !current)}
              />
              Owners column
            </label>
          </div>
        ),
      },
    ],
    direct: [
      {
        id: 'health',
        label: 'Schedule health',
        badge: health.overdue.length + health.conflictCount || undefined,
        content: (
          <>
            <div className="gantt-rail-stats" aria-label="Overview">
              <div>
                <strong>{health.taskCount}</strong>
                <span>tasks</span>
              </div>
              <div>
                <strong>{health.linkCount}</strong>
                <span>links</span>
              </div>
              <div>
                <strong>{health.averageProgress}%</strong>
                <span>done</span>
              </div>
            </div>
            <dl className="gantt-rail-facts">
              <div>
                <dt>Starts</dt>
                <dd>{health.startDate ?? '—'}</dd>
              </div>
              <div>
                <dt>Finishes</dt>
                <dd>{health.finishDate ?? '—'}</dd>
              </div>
              <div>
                <dt>Critical path</dt>
                <dd data-tone={health.hasCycle ? 'problem' : undefined}>
                  {health.hasCycle
                    ? 'Paused: links form a loop'
                    : `${health.criticalCount} tasks · ${health.criticalDurationDays}d`}
                </dd>
              </div>
              <div>
                <dt>Overdue</dt>
                <dd data-tone={health.overdue.length ? 'problem' : undefined}>
                  {health.overdue.length}
                </dd>
              </div>
              <div>
                <dt>Date conflicts</dt>
                <dd data-tone={health.conflictCount ? 'problem' : undefined}>
                  {health.conflictCount}
                </dd>
              </div>
              {health.danglingCount ? (
                <div>
                  <dt>Broken links</dt>
                  <dd data-tone="problem">{health.danglingCount}</dd>
                </div>
              ) : null}
              {finishDelta !== null && activeBaseline ? (
                <div>
                  <dt>Finish vs {activeBaseline.name}</dt>
                  <dd data-tone={finishDelta > 0 ? 'problem' : undefined}>
                    {finishDelta > 0
                      ? `+${finishDelta}d`
                      : finishDelta < 0
                      ? `${finishDelta}d`
                      : 'On baseline'}
                  </dd>
                </div>
              ) : null}
            </dl>
            {health.overdue.length ? (
              <div className="gantt-rail-group">
                <span className="gantt-rail-heading">Overdue</span>
                <ul className="gantt-rail-list">
                  {health.overdue.map(item => (
                    <li key={item.id}>
                      <button
                        type="button"
                        title={`Jump to ${item.name}`}
                        onClick={() => jumpToTask(item.id)}
                      >
                        <span>{item.name}</span>
                        <span>{item.end}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {health.upcomingMilestones.length ? (
              <div className="gantt-rail-group">
                <span className="gantt-rail-heading">Next milestones</span>
                <ul className="gantt-rail-list">
                  {health.upcomingMilestones.map(item => (
                    <li key={item.id}>
                      <button
                        type="button"
                        title={`Jump to ${item.name}`}
                        onClick={() => jumpToTask(item.id)}
                      >
                        <span>{item.name}</span>
                        <span>{item.end}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        ),
      },
      {
        id: 'export',
        label: 'Export',
        content: (
          <>
            <div className="gantt-rail-exports">
              {GANTT_EXPORT_FORMATS.map(item => (
                <div key={item.format} className="gantt-rail-export">
                  <div>
                    <strong>{item.label}</strong>
                    <span>{item.description}</span>
                  </div>
                  <button
                    type="button"
                    className="gantt-rail-button"
                    data-export-format={item.format}
                    title={`Export the timeline as ${item.label}`}
                    disabled={exporting || document.tasks.length === 0}
                    onClick={() => void runExport(item.format)}
                  >
                    Export
                  </button>
                </div>
              ))}
            </div>
            <p className="gantt-rail-hint">
              {ganttExportPath(documentPath, 'x')
                ? 'Exports are kept inside this timeline, in its exports folder.'
                : 'This timeline is not saved yet, so exports download as files.'}
            </p>
          </>
        ),
      },
    ],
  }

  // The selection pill names what is selected: a task, or a link.
  const selectedLink = (() => {
    if (!selectedDependencyKey) return null
    const parsed = parseDependencyEdgeKey(selectedDependencyKey)
    if (!parsed) return null
    const name = (id: string) =>
      document.tasks.find(task => task.id === id)?.name ?? id
    return `${name(parsed[0])} → ${name(parsed[1])}`
  })()

  return (
    <main
      className="gantt-shell"
      data-app="gantt"
      data-stage={compact ? undefined : 'studio'}
      data-rail-open={!compact && railOpen && !clean ? '' : undefined}
      {...(compact ? { 'data-compact': selectedTask || selectedDependencyKey ? 'with-selected' : 'plan' } : undefined)}
    >
      {compact ? (
      <aside
        className="gantt-sidebar"
        data-chrome="sidebar"
        aria-label="Timeline controls"
      >
        <section className="gantt-stats" aria-label="Overview">
          <div>
            <strong>{taskCount}</strong>
            <span data-chrome="section-label">tasks</span>
          </div>
          <div>
            <strong>{dependencyCount}</strong>
            <span data-chrome="section-label">links</span>
          </div>
          <div>
            <strong>{averageProgress}%</strong>
            <span data-chrome="section-label">done</span>
          </div>
        </section>

        <section className="gantt-control-group gantt-filter-group">
          <label htmlFor="task-search" data-chrome="section-label">
            Find
          </label>
          <input
            id="task-search"
            value={query}
            placeholder="Task, owner, phase"
            onChange={event => setQuery(event.target.value)}
          />
          <div className="gantt-phase-filter-row">
            <select
              aria-label="Phase filter"
              value={phaseFilter}
              onChange={event => setPhaseFilter(event.target.value)}
            >
              <option value="all">All phases</option>
              {phases.map(phase => (
                <option key={phase} value={phase}>
                  {phase}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="gantt-button-secondary gantt-phase-new"
              title="Add a phase and filter to it"
              onClick={createPhase}
            >
              New phase
            </button>
          </div>
        </section>

        {phaseLegend}

        <details className="gantt-control-group gantt-selected-details" open>
          <summary>
            <span className="gantt-selected-kicker">Selected</span>
            {selectedTask ? <strong>{selectedTask.name}</strong> : null}
            <span className="gantt-selected-chevron" aria-hidden="true" />
          </summary>
          {selectedFields ?? (
            <p className="gantt-muted">Select a task on the timeline.</p>
          )}
        </details>
      </aside>
      ) : null}

      <section className="gantt-canvas" aria-label="Gantt timeline">
        <datalist id={phaseListId}>
          {phases.map(phase => (
            <option key={phase} value={phase} />
          ))}
        </datalist>
        <datalist id={ownerListId}>
          {owners.map(owner => (
            <option key={owner} value={owner} />
          ))}
        </datalist>
        <div className="gantt-chart-panel" {...documentRefs(documentPath, document.title)}>
          {toolbarHost ? createPortal(appBar, toolbarHost) : appBar}
          {/* The stage: in the whole app the timeline is a board on the calm desk, with the pills floating over the
              desk; held in a page it is a plain column. Always mounted, so the timeline keeps its place either way. */}
          <div
            className="gantt-stage"
            data-desk={compact ? undefined : ''}
            data-clean={clean ? '' : undefined}
          >
          <div className="gantt-board">
          {hasAnalysisRows ? (
          <div className="gantt-analysis-stack">
            {criticalPath.hasCycle && criticalPath.cycle ? (
              <div
                className="gantt-cycle-banner"
                role="alert"
                aria-label="Dependency cycle warning"
              >
                <div className="gantt-cycle-banner-copy">
                  <strong>Dependency cycle blocks Critical Path:</strong>
                  <span>
                    {criticalPath.cycle
                      .map(id => criticalPath.byId.get(id)?.name ?? id)
                      .join(' → ')}
                  </span>
                </div>
                <div className="gantt-cycle-banner-actions">
                  {criticalPath.cycleEdges[0]
                    ? (() => {
                        const edge = criticalPath.cycleEdges[0]!
                        const sourceName =
                          criticalPath.byId.get(edge.sourceId)?.name ??
                          edge.sourceId
                        const targetName =
                          criticalPath.byId.get(edge.targetId)?.name ??
                          edge.targetId
                        const label = `Remove link ${sourceName} → ${targetName}`
                        return (
                          <button
                            type="button"
                            className="gantt-banner-btn gantt-banner-btn-fix"
                            title={label}
                            onClick={() =>
                              breakCycleEdge(edge.sourceId, edge.targetId)
                            }
                          >
                            <span className="gantt-btn-label">{label}</span>
                          </button>
                        )
                      })()
                    : null}
                  {criticalPath.cycleTaskIds.map(taskId => {
                    const label = `Jump to ${
                      criticalPath.byId.get(taskId)?.name ?? taskId
                    }`
                    return (
                      <button
                        key={taskId}
                        type="button"
                        className="gantt-banner-btn"
                        title={label}
                        onClick={() => jumpToTask(taskId)}
                      >
                        <span className="gantt-btn-label">{label}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            ) : null}

            {baselineComparison && activeBaseline ? (
              <div
                className="gantt-baseline-summary"
                aria-label="Baseline variance summary"
              >
                <div className="gantt-baseline-summary-stats">
                  <span className="gantt-baseline-summary-name">
                    <i
                      className="gantt-baseline-legend-swatch"
                      aria-hidden="true"
                    />
                    <strong>{activeBaseline.name}</strong>
                  </span>
                  <span
                    className={`gantt-variance-chip ${
                      baselineComparison.slippedCount > 0
                        ? 'is-slipped'
                        : 'is-on-baseline'
                    }`}
                  >
                    {baselineComparison.slippedCount} slipped
                  </span>
                  {baselineComparison.maxSlipDays > 0 ? (
                    <span className="gantt-variance-chip is-slipped">
                      Max slip: +{baselineComparison.maxSlipDays}d
                    </span>
                  ) : null}
                  {baselineComparison.aheadCount > 0 ? (
                    <span className="gantt-variance-chip is-ahead">
                      {baselineComparison.aheadCount} ahead
                    </span>
                  ) : null}
                  {baselineComparison.addedCount > 0 ? (
                    <span className="gantt-variance-chip is-added">
                      {baselineComparison.addedCount} added
                    </span>
                  ) : null}
                  {baselineComparison.projectFinishDeltaDays !== null ? (
                    <span
                      className={`gantt-variance-chip ${
                        baselineComparison.projectFinishDeltaDays > 0
                          ? 'is-slipped'
                          : baselineComparison.projectFinishDeltaDays < 0
                          ? 'is-ahead'
                          : 'is-on-baseline'
                      }`}
                    >
                      Finish:{' '}
                      {baselineComparison.projectFinishDeltaDays > 0
                        ? `+${baselineComparison.projectFinishDeltaDays}d vs baseline`
                        : baselineComparison.projectFinishDeltaDays < 0
                        ? `${baselineComparison.projectFinishDeltaDays}d vs baseline`
                        : 'On baseline'}
                    </span>
                  ) : null}
                </div>
                {baselineComparison.worstSlipTaskId ? (
                  <button
                    type="button"
                    className="gantt-banner-btn gantt-jump-slip-btn"
                    title={`Jump to worst slip: ${baselineComparison.worstSlipTaskName} +${baselineComparison.maxSlipDays}d`}
                    onClick={() =>
                      jumpToTask(baselineComparison.worstSlipTaskId!)
                    }
                  >
                    <span className="gantt-btn-label">
                      Jump to worst slip ({baselineComparison.worstSlipTaskName}{' '}
                      +{baselineComparison.maxSlipDays}d)
                    </span>
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
          ) : null}
          <div
            className={`gantt-project-timeline ${
              criticalPathActive ? 'is-critical-path-active' : ''
            } ${activeBaseline ? 'has-active-baseline' : ''}`}
          >
            <div
              className="gantt-timeline-label-head"
              style={{ width: timeline.labelWidth }}
            >
              <span>Task</span>
            </div>
            <div
              ref={timelineScrollRef}
              className="gantt-timeline-scroll"
              onScroll={handleTimelineScroll}
              style={
                {
                  '--gantt-label-width': `${timeline.labelWidth}px`,
                  '--gantt-chart-width': `${timeline.chartWidth}px`,
                  '--gantt-body-height': `${timeline.bodyHeight}px`,
                  '--gantt-row-height': `${timeline.rowHeight}px`,
                } as TimelineStyle
              }
            >
              <div className="gantt-timeline-header">
                {timeline.ticks.map(tick => (
                  <div
                    key={`${tick.offset}-${tick.label}`}
                    className="gantt-tick"
                    style={{ left: tick.offset * timeline.scale }}
                  >
                    {tick.label}
                  </div>
                ))}
                {timeline.todayOffset >= 0 &&
                timeline.todayOffset <= timeline.days ? (
                  <div
                    className="gantt-today-marker"
                    style={{ left: timeline.todayOffset * timeline.scale }}
                  >
                    {String(parseDate(todayDate()).getDate()).padStart(2, '0')}
                  </div>
                ) : null}
              </div>
              <div
                ref={timelineBodyRef}
                className={`gantt-timeline-body ${
                  isCanvasPanning ? 'is-panning' : ''
                }`}
                onClick={handleTimelineBodyClick}
                onDoubleClick={handleTimelineBodyDoubleClick}
                onPointerDown={startCanvasPan}
                onPointerMove={moveCanvasPan}
                onPointerUp={endCanvasPan}
                onPointerCancel={endCanvasPan}
              >
                {showWeekends
                  ? timeline.weekends.map(offset => (
                      <div
                        key={offset}
                        className="gantt-weekend"
                        style={{
                          left: offset * timeline.scale,
                          width: timeline.scale,
                        }}
                      />
                    ))
                  : null}
                {timeline.todayOffset >= 0 &&
                timeline.todayOffset <= timeline.days ? (
                  <div
                    className="gantt-today-line"
                    style={{ left: timeline.todayOffset * timeline.scale }}
                  />
                ) : null}
                {dependencyLines.length || linkDrag ? (
                  <svg
                    className="gantt-dependencies"
                    width={timeline.chartWidth}
                    height={timeline.bodyHeight}
                    viewBox={`0 0 ${timeline.chartWidth} ${timeline.bodyHeight}`}
                    aria-label="Task dependencies"
                  >
                    <defs>
                      <marker
                        id="gantt-arrow"
                        viewBox="0 0 7 7"
                        refX="6"
                        refY="3.5"
                        markerWidth="7"
                        markerHeight="7"
                        markerUnits="userSpaceOnUse"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0.5 0.5 L 6 3.5 L 0.5 6.5 z" />
                      </marker>
                      <marker
                        id="gantt-arrow-critical"
                        viewBox="0 0 8 8"
                        refX="6.5"
                        refY="4"
                        markerWidth="8"
                        markerHeight="8"
                        markerUnits="userSpaceOnUse"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0.5 0.5 L 7 4 L 0.5 7.5 z" />
                      </marker>
                      <marker
                        id="gantt-arrow-selected"
                        viewBox="0 0 8 8"
                        refX="6.5"
                        refY="4"
                        markerWidth="8"
                        markerHeight="8"
                        markerUnits="userSpaceOnUse"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0.5 0.5 L 7 4 L 0.5 7.5 z" />
                      </marker>
                      <marker
                        id="gantt-arrow-dim"
                        viewBox="0 0 7 7"
                        refX="6"
                        refY="3.5"
                        markerWidth="7"
                        markerHeight="7"
                        markerUnits="userSpaceOnUse"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0.5 0.5 L 6 3.5 L 0.5 6.5 z" />
                      </marker>
                    </defs>
                    {dependencyLines.map(line => {
                      const selected = line.key === selectedDependencyKey
                      const dimmed =
                        criticalPathActive && !line.isCritical && !selected
                      return (
                        <g key={line.key} data-edge-key={line.key}>
                          <polyline
                            className="gantt-dependency-hit"
                            points={line.points}
                            onClick={event => {
                              event.preventDefault()
                              event.stopPropagation()
                              setSelectedTaskId(null)
                              setProgressTaskId(null)
                              setSelectedDependencyKey(line.key)
                            }}
                          />
                          <polyline
                            data-critical-edge={
                              line.isCritical ? 'true' : undefined
                            }
                            className={`gantt-dependency-line ${
                              selected ? 'is-selected' : ''
                            } ${line.isCritical ? 'is-critical' : ''} ${
                              dimmed ? 'is-dimmed' : ''
                            }`}
                            points={line.points}
                          />
                        </g>
                      )
                    })}
                    {linkDrag ? (
                      <polyline
                        className="gantt-dependency-preview"
                        points={`${linkDrag.startX},${linkDrag.startY} ${Math.max(
                          linkDrag.startX + 18,
                          linkDrag.currentX,
                        )},${linkDrag.startY} ${Math.max(
                          linkDrag.startX + 18,
                          linkDrag.currentX,
                        )},${linkDrag.currentY} ${linkDrag.currentX},${linkDrag.currentY}`}
                      />
                    ) : null}
                  </svg>
                ) : null}
                {activeBaseline && baselineComparison
                  ? filteredTasks.map((task, index) => {
                      const variance = baselineComparison.byTaskId.get(task.id)
                      if (!variance?.snapshot) return null
                      const snap = variance.snapshot
                      const ghostStartOffset = Math.max(
                        0,
                        diffDays(timeline.start, parseDate(snap.start)),
                      )
                      const ghostDuration = inclusiveDurationDays(
                        snap.start,
                        snap.end,
                      )
                      // A milestone ghost is a small diamond centred under
                      // where the 26px live diamond's centre would sit.
                      const ghostLeft = snap.milestone
                        ? ghostStartOffset * timeline.scale +
                          13 -
                          timeline.ghostHeight / 2
                        : ghostStartOffset * timeline.scale
                      const ghostWidth = snap.milestone
                        ? timeline.ghostHeight
                        : Math.max(ghostDuration * timeline.scale, 12)
                      const ghostTop =
                        index * timeline.rowHeight + timeline.ghostTopOffset
                      return (
                        <div
                          key={`baseline-ghost-${task.id}`}
                          className={`gantt-baseline-ghost is-${variance.status} ${
                            snap.milestone ? 'is-milestone-ghost' : ''
                          }`}
                          data-baseline-task-id={task.id}
                          data-variance-status={variance.status}
                          style={{
                            left: ghostLeft,
                            top: ghostTop,
                            width: ghostWidth,
                            height: timeline.ghostHeight,
                          }}
                          title={`${activeBaseline.name}: ${snap.start} to ${snap.end} (${variance.label})`}
                          aria-label={`Baseline ${activeBaseline.name} for ${task.name}: ${snap.start} to ${snap.end} (${variance.label})`}
                        />
                      )
                    })
                  : null}
                {filteredTasks.map((task, index) => {
                  const startOffset = Math.max(
                    0,
                    diffDays(timeline.start, parseDate(task.start)),
                  )
                  const duration = inclusiveDurationDays(task.start, task.end)
                  const left = startOffset * timeline.scale
                  const width = Math.max(duration * timeline.scale, 36)
                  const top = index * timeline.rowHeight + timeline.barTopOffset
                  const color = phaseColor(taskPhase(task))
                  const edgeColor = phaseColor(taskPhase(task), 'edge')
                  const selected = task.id === selectedTaskId
                  const metrics = criticalPath.tasks.get(task.id)
                  const isCritical =
                    criticalPathActive &&
                    criticalPath.criticalTaskIdSet.has(task.id)
                  const isNonCritical = criticalPathActive && !isCritical
                  const isCyclic =
                    criticalPath.hasCycle &&
                    criticalPath.cycleTaskIds.includes(task.id)
                  const variance = baselineComparison?.byTaskId.get(task.id)
                  const tooltipParts = [
                    `${task.name} (${task.start} to ${task.end}, ${duration}d)`,
                  ]
                  if (!criticalPath.hasCycle && metrics) {
                    tooltipParts.push(
                      metrics.isCritical
                        ? 'Critical path · 0d slack'
                        : `Slack: +${metrics.totalSlack}d`,
                    )
                  }
                  if (variance && activeBaseline) {
                    tooltipParts.push(
                      variance.snapshot
                        ? `${activeBaseline.name}: ${variance.snapshot.start} to ${variance.snapshot.end} (${variance.label})`
                        : `${activeBaseline.name}: ${variance.label}`,
                    )
                  }
                  const barWidth = task.milestone ? 26 : width
                  const varianceTag =
                    variance &&
                    (variance.status === 'slipped' ||
                      variance.status === 'ahead')
                      ? variance.endDeltaDays > 0
                        ? `+${variance.endDeltaDays}d`
                        : `${variance.endDeltaDays}d`
                      : null
                  return (
                    <Fragment key={task.id}>
                    <div
                      role="button"
                      tabIndex={0}
                      data-task-id={task.id}
                      data-critical={isCritical ? 'true' : undefined}
                      data-slack={
                        metrics ? String(metrics.totalSlack) : undefined
                      }
                      data-variance-status={variance?.status}
                      {...taskRefs(task)}
                      aria-label={`${task.name} (${task.start} to ${task.end})`}
                      className={`gantt-task-bar ${
                        selected ? 'is-selected' : ''
                      } ${
                        task.id === linkTargetTaskId ? 'is-link-target' : ''
                      } ${task.milestone ? 'is-milestone' : ''} ${
                        isCritical ? 'is-critical' : ''
                      } ${isNonCritical ? 'is-non-critical' : ''} ${
                        isCyclic ? 'is-cyclic' : ''
                      } ${
                        variance && variance.status !== 'on-baseline'
                          ? `has-variance-${variance.status}`
                          : ''
                      }`}
                      style={
                        {
                          left,
                          top,
                          width: barWidth,
                          height: timeline.barHeight,
                          '--task-color': color,
                          '--task-edge': edgeColor,
                        } as TimelineStyle
                      }
                      onDoubleClick={event => {
                        event.preventDefault()
                        event.stopPropagation()
                        beginTaskNameEdit(task)
                      }}
                      onPointerDown={event =>
                        startTaskDrag(
                          task,
                          dragModeFromPoint(
                            event.currentTarget,
                            event.clientX,
                            task,
                            event.shiftKey,
                          ),
                          event,
                        )
                      }
                      onPointerMove={moveTaskDrag}
                      onPointerUp={endTaskDrag}
                      onPointerCancel={endTaskDrag}
                      onMouseDown={event =>
                        startTaskMouseDrag(
                          task,
                          dragModeFromPoint(
                            event.currentTarget,
                            event.clientX,
                            task,
                            event.shiftKey,
                          ),
                          event,
                        )
                      }
                      onKeyDown={event => handleTaskKeyDown(task, event)}
                      onClick={() => {
                        setSelectedDependencyKey(null)
                        setSelectedTaskId(task.id)
                        setProgressTaskId(task.id)
                      }}
                      title={tooltipParts.join(' · ')}
                    >
                      {!task.milestone ? (
                        <span
                          className="gantt-resize-handle is-start"
                          aria-hidden="true"
                        />
                      ) : null}
                      <span
                        className="gantt-task-progress"
                        style={{ width: `${task.progress}%` }}
                      />
                      {editingTaskId === task.id && editingSurface === 'bar' ? (
                        <input
                          ref={inlineNameInputRef}
                          className="gantt-inline-name"
                          value={editingTaskName}
                          onChange={event =>
                            setEditingTaskName(event.target.value)
                          }
                          onBlur={commitTaskNameEdit}
                          onClick={event => event.stopPropagation()}
                          onMouseDown={event => event.stopPropagation()}
                          onPointerDown={event => event.stopPropagation()}
                          onKeyDown={event => {
                            event.stopPropagation()
                            if (event.key === 'Enter') {
                              event.preventDefault()
                              commitTaskNameEdit()
                            }
                            if (event.key === 'Escape') {
                              event.preventDefault()
                              cancelTaskNameEdit()
                            }
                          }}
                        />
                      ) : !task.milestone && barWidth < 88 ? null : (
                        <span className="gantt-task-title">
                          {task.milestone ? '◆' : task.name}
                        </span>
                      )}
                      {!task.milestone &&
                      (progressTaskId === task.id ||
                        editingTaskId === task.id) ? (
                        <span
                          className="gantt-inline-progress-control"
                          onClick={event => event.stopPropagation()}
                          onMouseDown={event => event.stopPropagation()}
                          onPointerDown={event => event.stopPropagation()}
                          onKeyDown={event => event.stopPropagation()}
                        >
                          <input
                            type="range"
                            min="0"
                            max="100"
                            aria-label={`Progress for ${task.name}`}
                            className="gantt-inline-progress"
                            value={task.progress}
                            onChange={event =>
                              updateTask(task.id, {
                                progress: Number(event.target.value),
                              })
                            }
                          />
                          <span className="gantt-inline-progress-value">
                            {task.progress}%
                          </span>
                        </span>
                      ) : null}
                      {!task.milestone ? (
                        <button
                          type="button"
                          className="gantt-link-outlet"
                          aria-label={`Create dependency from ${task.name}`}
                          title="Drag to another task to link"
                          onClick={event => {
                            event.preventDefault()
                            event.stopPropagation()
                          }}
                          onMouseDown={event => event.stopPropagation()}
                          onPointerDown={event => startLinkDrag(task.id, event)}
                          onPointerMove={moveLinkDrag}
                          onPointerUp={endLinkDrag}
                          onPointerCancel={event => {
                            event.preventDefault()
                            event.stopPropagation()
                            setLinkDrag(null)
                            setLinkTargetTaskId(null)
                          }}
                        />
                      ) : null}
                      {!task.milestone ? (
                        <span
                          className="gantt-resize-handle is-end"
                          aria-hidden="true"
                        />
                      ) : null}
                      {!task.milestone && varianceTag ? (
                        <span
                          className={`gantt-bar-variance-tag is-${variance!.status}`}
                          aria-hidden="true"
                        >
                          {varianceTag}
                        </span>
                      ) : null}
                    </div>
                    {/* Narrow bars place their title cleanly to the right so labels never truncate to one letter. */}
                    {!task.milestone &&
                    barWidth < 88 &&
                    !(editingTaskId === task.id && editingSurface === 'bar') ? (
                      <span
                        className="gantt-task-outside-title"
                        style={{
                          left: left + barWidth + (varianceTag ? 52 : 10),
                          top: top + timeline.barHeight / 2,
                        }}
                        onClick={() => {
                          setSelectedDependencyKey(null)
                          setSelectedTaskId(task.id)
                          setProgressTaskId(task.id)
                        }}
                        onDoubleClick={event => {
                          event.preventDefault()
                          event.stopPropagation()
                          beginTaskNameEdit(task)
                        }}
                      >
                        {task.name}
                      </span>
                    ) : null}
                    {/* The milestone diamond is rotated; its flag sits beside it, upright. */}
                    {task.milestone && varianceTag ? (
                      <span
                        className={`gantt-bar-variance-tag is-${variance!.status} is-beside-milestone`}
                        aria-hidden="true"
                        style={{
                          left: left + barWidth + 8,
                          top: top + timeline.barHeight / 2,
                        }}
                      >
                        {varianceTag}
                      </span>
                    ) : null}
                    </Fragment>
                  )
                })}
              </div>
            </div>
            <div
              ref={taskLabelsRef}
              className="gantt-task-labels"
              onWheel={handleTaskLabelsWheel}
            >
              {filteredTasks.map(task => {
                const labelMetrics = criticalPath.tasks.get(task.id)
                const labelIsCritical =
                  criticalPathActive &&
                  criticalPath.criticalTaskIdSet.has(task.id)
                const labelIsNonCritical =
                  criticalPathActive && !labelIsCritical
                const labelIsCyclic =
                  criticalPath.hasCycle &&
                  criticalPath.cycleTaskIds.includes(task.id)
                const labelVariance = baselineComparison?.byTaskId.get(task.id)
                return (
                <div
                  key={task.id}
                  role="button"
                  tabIndex={0}
                  {...taskRefs(task)}
                  className={`gantt-task-label ${
                    task.id === selectedTaskId ? 'is-selected' : ''
                  } ${labelIsCritical ? 'is-critical' : ''} ${
                    labelIsNonCritical ? 'is-non-critical' : ''
                  } ${labelIsCyclic ? 'is-cyclic' : ''}`}
                  style={{ height: timeline.rowHeight }}
                  onClick={() => {
                    setSelectedDependencyKey(null)
                    setProgressTaskId(null)
                    setSelectedTaskId(task.id)
                  }}
                  onDoubleClick={event => {
                    event.preventDefault()
                    beginTaskNameEdit(task, 'label')
                  }}
                  onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
                    if (isEditableTarget(event.target)) return
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      setSelectedDependencyKey(null)
                      setProgressTaskId(null)
                      setSelectedTaskId(task.id)
                    }
                  }}
                >
                  {editingTaskId === task.id && editingSurface === 'label' ? (
                    <input
                      ref={inlineNameInputRef}
                      className="gantt-label-inline-name"
                      value={editingTaskName}
                      onChange={event => setEditingTaskName(event.target.value)}
                      onBlur={commitTaskNameEdit}
                      onClick={event => event.stopPropagation()}
                      onKeyDown={event => {
                        event.stopPropagation()
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          commitTaskNameEdit()
                        }
                        if (event.key === 'Escape') {
                          event.preventDefault()
                          cancelTaskNameEdit()
                        }
                      }}
                    />
                  ) : (
                    <strong>{task.name}</strong>
                  )}
                  {task.id === selectedTaskId ? (
                    <button
                      type="button"
                      className="gantt-label-delete"
                      aria-label={`Delete ${task.name}`}
                      title="Delete task"
                      onClick={event => {
                        event.preventDefault()
                        event.stopPropagation()
                        deleteTask(task.id)
                      }}
                      onDoubleClick={event => event.stopPropagation()}
                      onMouseDown={event => event.stopPropagation()}
                      onKeyDown={event => event.stopPropagation()}
                    >
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 24 24"
                        focusable="false"
                      >
                        <path d="M8 7V5.5C8 4.7 8.7 4 9.5 4h5c.8 0 1.5.7 1.5 1.5V7" />
                        <path d="M5 7h14" />
                        <path d="M10 11v6" />
                        <path d="M14 11v6" />
                        <path d="M7 7l.8 12.2c.1.8.7 1.3 1.5 1.3h5.4c.8 0 1.4-.5 1.5-1.3L17 7" />
                      </svg>
                    </button>
                  ) : null}
                  {task.id === selectedTaskId ? (
                    <div className="gantt-label-meta-edit">
                      <span className="gantt-label-phase-combo">
                        <input
                          aria-label={`Phase for ${task.name}`}
                          className="gantt-label-phase-input"
                          list={phaseListId}
                          value={taskPhaseInputValue(task)}
                          onChange={event =>
                            updateTask(task.id, { phase: event.target.value })
                          }
                          onClick={event => event.stopPropagation()}
                          onDoubleClick={event => event.stopPropagation()}
                          onMouseDown={event => event.stopPropagation()}
                          onKeyDown={event => {
                            event.stopPropagation()
                            if (event.key === 'Escape') {
                              event.preventDefault()
                              event.currentTarget.blur()
                            }
                          }}
                        />
                        <select
                          aria-label={`Choose phase for ${task.name}`}
                          className="gantt-label-phase-select"
                          value={
                            phases.includes(taskPhaseInputValue(task))
                              ? taskPhaseInputValue(task)
                              : ''
                          }
                          onChange={event => {
                            if (event.target.value) {
                              updateTask(task.id, { phase: event.target.value })
                            }
                          }}
                          onClick={event => event.stopPropagation()}
                          onDoubleClick={event => event.stopPropagation()}
                          onMouseDown={event => event.stopPropagation()}
                          onKeyDown={event => event.stopPropagation()}
                        >
                          <option value="" disabled>
                            Phase
                          </option>
                          {phases.map(phase => (
                            <option key={phase} value={phase}>
                              {phase}
                            </option>
                          ))}
                        </select>
                      </span>
                      {showOwners ? (
                        <span className="gantt-label-owner-combo">
                          <input
                            aria-label={`Owner for ${task.name}`}
                            className="gantt-label-owner-input"
                            list={ownerListId}
                            value={task.owner ?? ''}
                            placeholder="Owner"
                            onChange={event =>
                              updateTask(task.id, { owner: event.target.value })
                            }
                            onClick={event => event.stopPropagation()}
                            onDoubleClick={event => event.stopPropagation()}
                            onMouseDown={event => event.stopPropagation()}
                            onKeyDown={event => {
                              event.stopPropagation()
                              if (event.key === 'Escape') {
                                event.preventDefault()
                                event.currentTarget.blur()
                              }
                            }}
                          />
                          <select
                            aria-label={`Choose owner for ${task.name}`}
                            className="gantt-label-owner-select"
                            value={
                              owners.includes(task.owner ?? '')
                                ? task.owner ?? ''
                                : ''
                            }
                            onChange={event =>
                              updateTask(task.id, {
                                owner: event.target.value,
                              })
                            }
                            onClick={event => event.stopPropagation()}
                            onDoubleClick={event => event.stopPropagation()}
                            onMouseDown={event => event.stopPropagation()}
                            onKeyDown={event => event.stopPropagation()}
                          >
                            <option value="" disabled>
                              Owner
                            </option>
                            {owners.map(owner => (
                              <option key={owner} value={owner}>
                                {owner}
                              </option>
                            ))}
                          </select>
                        </span>
                      ) : null}
                    </div>
                  ) : (
                    <span className="gantt-task-label-meta">
                      <span className="gantt-task-label-meta-text">
                        {taskPhase(task)}
                        {showOwners && task.owner ? ` · ${task.owner}` : ''}
                      </span>
                      {criticalPathActive && labelMetrics ? (
                        <em
                          className={`gantt-badge ${
                            labelMetrics.isCritical
                              ? 'gantt-badge-critical'
                              : 'gantt-badge-slack'
                          }`}
                        >
                          {labelMetrics.isCritical
                            ? '0d slack'
                            : `+${labelMetrics.totalSlack}d slack`}
                        </em>
                      ) : null}
                      {labelVariance ? (
                        <em
                          className={`gantt-badge gantt-badge-variance is-${labelVariance.status}`}
                        >
                          {labelVariance.status === 'added'
                            ? 'Added'
                            : labelVariance.label}
                        </em>
                      ) : null}
                    </span>
                  )}
                </div>
                )
              })}
            </div>
            {/* Inside the timeline so the bar and analysis rows above stay clickable. */}
            {!filteredTasks.length ? (
              <div className="gantt-empty">
                <strong>
                  {document.tasks.length ? 'No matching tasks' : 'No tasks yet'}
                </strong>
                <span>
                  {document.tasks.length
                    ? 'Clear the search or phase filter to see the plan.'
                    : compact
                    ? 'Press New task, double-click the chart, or ask the agent (⌘J).'
                    : 'Press + Task, double-click the chart, or load a sample roadmap.'}
                </span>
                {!document.tasks.length ? (
                  <button
                    type="button"
                    className="gantt-empty-sample-btn"
                    onClick={loadStarterRoadmap}
                  >
                    Load sample roadmap
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
          </div>
          {showStageChrome && selectedTask ? (
            <GanttSelectionPill
              label={selectedTask.name}
              onEdit={() => openRail('plan', 'task')}
              onFocus={() => jumpToTask(selectedTask.id)}
              onDelete={() => deleteTask(selectedTask.id)}
              onClear={() => {
                setSelectedTaskId(null)
                setProgressTaskId(null)
                setEditingTaskId(null)
              }}
            />
          ) : showStageChrome && selectedLink ? (
            <GanttSelectionPill
              label={selectedLink}
              deleteLabel="Delete link"
              onDelete={deleteSelectedDependency}
              onClear={() => setSelectedDependencyKey(null)}
            />
          ) : null}
          {showStageChrome && notice ? (
            <StageNote
              tone={PROBLEM_NOTICE.test(notice) ? 'problem' : undefined}
              onDismiss={() => setNotice(null)}
            >
              {notice}
            </StageNote>
          ) : null}
          {showStageChrome ? (
            <GanttStagePill
              viewMode={document.viewMode}
              onViewMode={mode => {
                if (documentRef.current.viewMode !== mode) {
                  updateDocument({ viewMode: mode })
                }
              }}
              onToday={jumpToToday}
              onFit={fitTimeline}
              fitDisabled={document.tasks.length === 0}
              onAddTask={() => addTask()}
            />
          ) : null}
          {clean ? <CleanHint onExit={() => setClean(false)} /> : null}
          </div>
        </div>
      </section>
      {compact ? null : (
        <GanttStudioRail
          tab={railTab}
          section={railSection[railTab]}
          sections={railSections}
          hidden={!railOpen || clean}
          onTab={tab => setRailTab(tab)}
          onSection={section =>
            setRailSection(current => ({ ...current, [railTab]: section }))
          }
          onClose={() => setRailOpen(false)}
        />
      )}
    </main>
  )
}
