import { GANTT_EXPORTS_DIR, GANTT_PACKAGE_SUFFIX } from '../constants'
import type { GanttDocument, GanttTask } from '../types'
import { inclusiveDurationDays } from './criticalPath'
import { addDays, diffDays, formatDate, parseDate } from './ganttDates'
import { dependencyIds } from './ganttDependencies'

/**
 * Exports of the plan as other people read it: a picture (SVG or PNG) of
 * every task on its dates, and a CSV table of the same rows. The SVG is
 * self-contained — no app CSS — so it opens anywhere.
 */
export type GanttExportFormat = 'png' | 'svg' | 'csv'

export const GANTT_EXPORT_FORMATS: ReadonlyArray<{
  format: GanttExportFormat
  label: string
  description: string
}> = [
  { format: 'png', label: 'PNG image', description: 'A picture of the whole plan, for slides and messages.' },
  { format: 'svg', label: 'SVG image', description: 'The same picture, sharp at any size.' },
  { format: 'csv', label: 'CSV table', description: 'Every task as a row, for spreadsheets.' },
]

export const GANTT_EXPORT_MIME: Record<GanttExportFormat, string> = {
  png: 'image/png',
  svg: 'image/svg+xml',
  csv: 'text/csv',
}

/** A file name from the timeline title: lower-case words joined by dashes. */
export function ganttExportFileName(
  title: string,
  format: GanttExportFormat,
): string {
  const stem =
    title
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'timeline'
  return `${stem}.${format}`
}

/** Where an export lands: the open package's exports folder, or null for an unsaved draft. */
export function ganttExportPath(
  documentPath: string | null,
  fileName: string,
): string | null {
  const root = documentPath?.replace(/[\\/]+$/, '')
  if (!root || !root.toLowerCase().endsWith(GANTT_PACKAGE_SUFFIX)) return null
  return `${root}/${GANTT_EXPORTS_DIR}/${fileName}`
}

function csvField(value: string | number | boolean | undefined): string {
  let text = value === undefined ? '' : String(value)
  // A cell that starts like a formula is read as text by spreadsheets.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

const CSV_COLUMNS = [
  'id',
  'name',
  'phase',
  'owner',
  'start',
  'end',
  'durationDays',
  'progress',
  'milestone',
  'dependencies',
] as const

/** Every task as one CSV row, in plan order. */
export function ganttCsv(document: GanttDocument): string {
  const rows = document.tasks.map(task =>
    [
      task.id,
      task.name,
      task.phase ?? '',
      task.owner ?? '',
      task.start,
      task.end,
      inclusiveDurationDays(task.start, task.end),
      task.progress,
      task.milestone ? 'yes' : 'no',
      dependencyIds(task).join(' '),
    ]
      .map(csvField)
      .join(','),
  )
  return `${[CSV_COLUMNS.join(','), ...rows].join('\r\n')}\r\n`
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** Phase colours for the picture: a light fill and a deeper edge, as on the chart. */
const PHASE_SWATCHES: ReadonlyArray<[fill: string, edge: string]> = [
  ['#e6dcf5', '#6a45a8'],
  ['#d6eaf2', '#24708a'],
  ['#d8efe0', '#2f7a4b'],
  ['#f6e1cf', '#9a5a22'],
  ['#ece6c9', '#7a6a1c'],
  ['#dbe3f6', '#3a5aa6'],
  ['#f3dbe4', '#a33a62'],
  ['#e2eed3', '#557a2a'],
]

export interface GanttSvg {
  svg: string
  width: number
  height: number
}

const LABEL_WIDTH = 240
const ROW_HEIGHT = 30
const TITLE_HEIGHT = 48
const SCALE_HEIGHT = 30
const PADDING = 24
const TARGET_PLOT_WIDTH = 960

function taskPhaseName(task: GanttTask): string {
  return task.phase?.trim() || task.custom_class?.replace(/^task-/, '') || 'Work'
}

/** The whole plan as one standalone SVG: names on the left, bars on their dates, links, today. */
export function ganttSvg(document: GanttDocument, today?: string): GanttSvg {
  const tasks = document.tasks
  const starts = tasks.map(task => parseDate(task.start).getTime())
  const ends = tasks.map(task => parseDate(task.end).getTime())
  const first = new Date(starts.length ? Math.min(...starts) : Date.now())
  const last = new Date(ends.length ? Math.max(...ends) : Date.now())
  const origin = new Date(first.getFullYear(), first.getMonth(), 1)
  const end = new Date(last.getFullYear(), last.getMonth() + 1, 0)
  const days = Math.max(1, diffDays(origin, end) + 1)
  const dayWidth = Math.max(3, Math.min(36, TARGET_PLOT_WIDTH / days))
  const plotWidth = Math.round(days * dayWidth)
  const width = PADDING * 2 + LABEL_WIDTH + plotWidth
  const bodyTop = PADDING + TITLE_HEIGHT + SCALE_HEIGHT
  const height = bodyTop + Math.max(1, tasks.length) * ROW_HEIGHT + PADDING
  const plotLeft = PADDING + LABEL_WIDTH
  const x = (date: string) => plotLeft + diffDays(origin, parseDate(date)) * dayWidth

  const phases: string[] = []
  for (const task of tasks) {
    const phase = taskPhaseName(task)
    if (!phases.includes(phase)) phases.push(phase)
  }
  const swatch = (task: GanttTask) =>
    PHASE_SWATCHES[phases.indexOf(taskPhaseName(task)) % PHASE_SWATCHES.length]!

  const parts: string[] = []
  parts.push(
    `<rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff"/>`,
    `<text x="${PADDING}" y="${PADDING + 22}" font-size="18" font-weight="700" fill="#14171a">${escapeXml(document.title || 'Timeline')}</text>`,
  )

  // Month bands and labels.
  for (let month = new Date(origin); month <= end; month = new Date(month.getFullYear(), month.getMonth() + 1, 1)) {
    const mx = plotLeft + diffDays(origin, month) * dayWidth
    parts.push(
      `<line x1="${mx}" y1="${bodyTop - SCALE_HEIGHT}" x2="${mx}" y2="${height - PADDING}" stroke="#e2e5e8" stroke-width="1"/>`,
      `<text x="${mx + 6}" y="${bodyTop - 10}" font-size="11" fill="#666c75">${escapeXml(month.toLocaleDateString('en', { month: 'short', year: 'numeric' }))}</text>`,
    )
  }
  parts.push(
    `<line x1="${PADDING}" y1="${bodyTop}" x2="${width - PADDING}" y2="${bodyTop}" stroke="#c8ccd2" stroke-width="1"/>`,
  )

  const rowOf = new Map(tasks.map((task, index) => [task.id, index]))
  const barTop = (index: number) => bodyTop + index * ROW_HEIGHT + 6
  const barHeight = ROW_HEIGHT - 12

  tasks.forEach((task, index) => {
    const y = bodyTop + index * ROW_HEIGHT
    if (index % 2 === 1) {
      parts.push(`<rect x="${PADDING}" y="${y}" width="${width - PADDING * 2}" height="${ROW_HEIGHT}" fill="#f6f7f8"/>`)
    }
    const meta = [taskPhaseName(task), task.owner].filter(Boolean).join(' · ')
    parts.push(
      `<text x="${PADDING + 8}" y="${y + 19}" font-size="12" font-weight="600" fill="#14171a">${escapeXml(task.name.slice(0, 30))}${meta ? `<tspan font-weight="400" fill="#666c75"> ${escapeXml(meta.slice(0, 24))}</tspan>` : ''}</text>`,
    )
  })

  // Links under the bars.
  tasks.forEach((target, targetIndex) => {
    for (const sourceId of dependencyIds(target)) {
      const sourceIndex = rowOf.get(sourceId)
      if (sourceIndex === undefined) continue
      const source = tasks[sourceIndex]!
      const x1 = source.milestone ? x(source.start) + barHeight / 2 : x(formatDate(addDays(parseDate(source.end), 1)))
      const x2 = x(target.start)
      const y1 = barTop(sourceIndex) + barHeight / 2
      const y2 = barTop(targetIndex) + barHeight / 2
      const mid = Math.max(x1 + 6, Math.min(x2 - 6, x1 + 12))
      parts.push(
        `<path d="M ${x1} ${y1} H ${mid} V ${y2} H ${x2}" fill="none" stroke="#5a6068" stroke-width="1.2"/>`,
      )
    }
  })

  tasks.forEach((task, index) => {
    const [fill, edge] = swatch(task)
    const top = barTop(index)
    if (task.milestone) {
      const cx = x(task.start) + barHeight / 2
      const cy = top + barHeight / 2
      const r = barHeight / 2
      parts.push(`<path d="M ${cx} ${cy - r} L ${cx + r} ${cy} L ${cx} ${cy + r} L ${cx - r} ${cy} Z" fill="${edge}"/>`)
      return
    }
    const left = x(task.start)
    const barWidth = Math.max(inclusiveDurationDays(task.start, task.end) * dayWidth, 6)
    const progress = Math.max(0, Math.min(100, task.progress)) / 100
    parts.push(
      `<rect x="${left}" y="${top}" width="${barWidth}" height="${barHeight}" fill="${fill}" stroke="${edge}" stroke-width="1"/>`,
    )
    if (progress > 0) {
      parts.push(`<rect x="${left}" y="${top + barHeight - 4}" width="${barWidth * progress}" height="4" fill="${edge}"/>`)
    }
  })

  if (today) {
    const offset = diffDays(origin, parseDate(today))
    if (offset >= 0 && offset <= days) {
      const tx = plotLeft + offset * dayWidth
      parts.push(
        `<line x1="${tx}" y1="${bodyTop - SCALE_HEIGHT + 4}" x2="${tx}" y2="${height - PADDING}" stroke="#2f3134" stroke-width="1.5" stroke-dasharray="3 3"/>`,
      )
    }
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="Geist, 'Source Sans 3', system-ui, sans-serif">${parts.join('')}</svg>`
  return { svg, width, height }
}

/** Draw an SVG onto a canvas and return PNG bytes. Browser only. */
export async function pngFromSvg(
  svg: string,
  width: number,
  height: number,
  scale = 2,
): Promise<Uint8Array> {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }))
  try {
    const image = new Image()
    image.decoding = 'async'
    const loaded = new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('The timeline picture could not be drawn.'))
    })
    image.src = url
    await loaded
    const canvas = globalThis.document.createElement('canvas')
    canvas.width = Math.round(width * scale)
    canvas.height = Math.round(height * scale)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('This window cannot draw images.')
    context.scale(scale, scale)
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)
    context.drawImage(image, 0, 0, width, height)
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(result => (result ? resolve(result) : reject(new Error('The PNG could not be made.'))), 'image/png'),
    )
    return new Uint8Array(await blob.arrayBuffer())
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** Hand a file to the browser's download (for a draft with no package yet). Browser only. */
export function downloadExport(
  fileName: string,
  content: string | Uint8Array,
  format: GanttExportFormat,
): void {
  const part: BlobPart = typeof content === 'string' ? content : new Uint8Array(content)
  const url = URL.createObjectURL(new Blob([part], { type: GANTT_EXPORT_MIME[format] }))
  const anchor = globalThis.document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.rel = 'noopener'
  anchor.style.display = 'none'
  globalThis.document.body.append(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000)
}
