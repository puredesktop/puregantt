import { describe, expect, it } from 'vitest'
import { analyzeCriticalPath } from './criticalPath'
import { createDefaultGanttDocument } from './ganttDocument'
import {
  ganttCsv,
  ganttExportFileName,
  ganttExportPath,
  ganttSvg,
} from './ganttExport'
import { scheduleHealth } from './scheduleHealth'
import type { GanttDocument } from '../types'

const PLAN: GanttDocument = {
  ...createDefaultGanttDocument('Q3 Launch: "Final"'),
  tasks: [
    { id: 'spec', name: 'Write spec', start: '2026-05-01', end: '2026-05-05', progress: 100, phase: 'Discovery', owner: 'Ada' },
    { id: 'build', name: '=Build, test', start: '2026-05-06', end: '2026-05-12', progress: 40, dependencies: 'spec', phase: 'Build' },
    { id: 'ship', name: 'Ship <it>', start: '2026-05-13', end: '2026-05-13', progress: 0, dependencies: 'build', milestone: true },
  ],
}

describe('ganttExport', () => {
  it('names files from the title and places them in the package exports folder', () => {
    expect(ganttExportFileName('Q3 Launch: "Final"', 'png')).toBe('q3-launch-final.png')
    expect(ganttExportFileName('   ', 'csv')).toBe('timeline.csv')
    expect(ganttExportPath('/Docs/launch.gantt/', 'a.svg')).toBe('/Docs/launch.gantt/assets/exports/a.svg')
    expect(ganttExportPath('/Docs/launch.gantt.json', 'a.svg')).toBeNull()
    expect(ganttExportPath(null, 'a.svg')).toBeNull()
  })

  it('writes every task as a CSV row, quoting commas and neutralising formulas', () => {
    const lines = ganttCsv(PLAN).trimEnd().split('\r\n')
    expect(lines[0]).toBe('id,name,phase,owner,start,end,durationDays,progress,milestone,dependencies')
    expect(lines).toHaveLength(4)
    expect(lines[1]).toBe('spec,Write spec,Discovery,Ada,2026-05-01,2026-05-05,5,100,no,')
    expect(lines[2]).toBe(`build,"'=Build, test",Build,,2026-05-06,2026-05-12,7,40,no,spec`)
    expect(lines[3]).toContain(',yes,build')
  })

  it('draws a standalone SVG with every task, escaped names, links and a milestone diamond', () => {
    const { svg, width, height } = ganttSvg(PLAN, '2026-05-08')
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true)
    expect(width).toBeGreaterThan(240)
    expect(height).toBeGreaterThan(3 * 30)
    expect(svg).toContain('Write spec')
    expect(svg).toContain('Ship &lt;it&gt;')
    expect(svg).toContain('Q3 Launch: &quot;Final&quot;')
    expect(svg).not.toContain('<it>')
    expect((svg.match(/<path d="M [^"]+ H /g) ?? []).length).toBe(2)
    expect(svg).toContain('stroke-dasharray')
  })
})

describe('scheduleHealth', () => {
  it('summarises progress, span, overdue work and upcoming milestones', () => {
    const health = scheduleHealth(PLAN.tasks, analyzeCriticalPath(PLAN.tasks), '2026-05-12')
    expect(health.taskCount).toBe(3)
    expect(health.milestoneCount).toBe(1)
    expect(health.linkCount).toBe(2)
    expect(health.doneCount).toBe(1)
    expect(health.averageProgress).toBe(47)
    expect(health.startDate).toBe('2026-05-01')
    expect(health.finishDate).toBe('2026-05-13')
    expect(health.overdue).toEqual([])
    expect(health.upcomingMilestones.map(item => item.id)).toEqual(['ship'])
    expect(health.hasCycle).toBe(false)
    expect(health.criticalCount).toBe(3)
    const later = scheduleHealth(PLAN.tasks, analyzeCriticalPath(PLAN.tasks), '2026-05-20')
    expect(later.overdue.map(item => item.id)).toEqual(['build', 'ship'])
    expect(later.upcomingMilestones).toEqual([])
  })
})
