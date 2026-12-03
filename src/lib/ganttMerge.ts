import type { GanttDocument } from '../types'
import { threeWayMerge } from './threeWayMerge'

/** A plain list merged by value: what either added stays, what either took away goes. */
function mergeValues(base: string[] = [], local: string[] = [], remote: string[] = []): string[] {
  const added = remote.filter(value => !base.includes(value) && !local.includes(value))
  return [...local.filter(value => remote.includes(value) || !base.includes(value)), ...added]
}

/**
 * Two copies' work on one plan: task by task, and field by field inside a task. How a copy is zoomed in time stays its
 * own. Phases are a plain list of names, merged by name.
 */
export function mergeGantts(base: GanttDocument, local: GanttDocument, remote: GanttDocument): GanttDocument {
  const withBaselines = (doc: GanttDocument): GanttDocument => ({
    ...doc,
    baselines: doc.baselines ?? [],
  })
  const merged = threeWayMerge(
    withBaselines(base),
    withBaselines(local),
    withBaselines(remote),
    { ownFields: ['viewMode', 'activeBaselineId'] },
  )
  const phases = mergeValues(base.phases, local.phases, remote.phases)
  let next: GanttDocument = phases.length || merged.phases ? { ...merged, phases } : merged
  if (next.baselines && next.baselines.length === 0) {
    const { baselines: _empty, ...rest } = next
    next = rest
  }
  if (
    next.activeBaselineId &&
    !next.baselines?.some(baseline => baseline.id === next.activeBaselineId)
  ) {
    const { activeBaselineId: _dropped, ...rest } = next
    return rest
  }
  return next
}
