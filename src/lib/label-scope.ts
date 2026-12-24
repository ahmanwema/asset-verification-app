import type { LabelData } from './labels'

/** The parts of a register a print run can be narrowed to. */
export const SCOPE_FACETS = ['block', 'floor', 'room', 'type'] as const
export type ScopeFacet = (typeof SCOPE_FACETS)[number]

/**
 * What to print. Choices within one facet add up (this room or that one), and
 * the facets narrow each other (these rooms, and only the chairs in them).
 * A facet with nothing chosen does not narrow anything.
 */
export type LabelScopeChoice = Record<ScopeFacet, string[]> & {
  /** Only items recorded on or after this day, yyyy-mm-dd; empty for any day. */
  since: string
}

export const WHOLE_EXERCISE: LabelScopeChoice = { block: [], floor: [], room: [], type: [], since: '' }

export interface ScopeOption {
  key: string
  name: string
  /** Where it is, to tell apart two floors or rooms with one name. */
  context: string
  count: number
}

/** A floor can hold rooms of several blocks, so it is chosen per block. */
export function facetKey(label: LabelData, facet: ScopeFacet): string {
  if (facet === 'block') return label.blockId
  if (facet === 'floor') return `${label.blockId}|${label.floorId}`
  if (facet === 'room') return label.roomId
  return label.description
}

/** Local midnight, so "today" follows the clock on the wall. */
function startOfDay(isoDate: string): number {
  const [year, month, day] = isoDate.split('-').map(Number)
  return new Date(year, month - 1, day).getTime()
}

/** The local calendar day some days ago, as yyyy-mm-dd. */
export function daysAgo(days: number, now = new Date()): string {
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days)
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
}

export function labelInScope(label: LabelData, scope: LabelScopeChoice): boolean {
  if (scope.since && label.recordedAt < startOfDay(scope.since)) return false
  return SCOPE_FACETS.every((facet) => scope[facet].length === 0 || scope[facet].includes(facetKey(label, facet)))
}

/** Choices above a facet decide what it offers: a block its floors, a floor its rooms. */
function parentsOf(facet: ScopeFacet): ScopeFacet[] {
  return SCOPE_FACETS.slice(0, SCOPE_FACETS.indexOf(facet))
}

/** What one facet offers, in the order the labels already carry. */
export function scopeOptions(labels: LabelData[], scope: LabelScopeChoice, facet: ScopeFacet): ScopeOption[] {
  const above: LabelScopeChoice = { ...WHOLE_EXERCISE, since: scope.since }
  for (const parent of parentsOf(facet)) above[parent] = scope[parent]

  const options = new Map<string, ScopeOption>()
  for (const label of labels) {
    if (!labelInScope(label, above)) continue
    const key = facetKey(label, facet)
    const option = options.get(key)
    if (option) {
      option.count += 1
      continue
    }
    const place = facet === 'floor' ? [label.block] : facet === 'room' ? [label.block, label.floor] : []
    options.set(key, {
      key,
      name: (facet === 'type' ? label.description : label[facet]) || '—',
      context: place.filter(Boolean).join(' · '),
      count: 1,
    })
  }
  const list = [...options.values()]
  return facet === 'type' ? list.sort((a, b) => a.name.localeCompare(b.name)) : list
}

/**
 * Changes one choice and drops those below it that it no longer offers. A room
 * left chosen in a block that is not would silently print nothing.
 */
export function changeScope(
  labels: LabelData[],
  scope: LabelScopeChoice,
  change: Partial<LabelScopeChoice>,
): LabelScopeChoice {
  const next = { ...scope, ...change }
  for (const facet of SCOPE_FACETS) {
    if (next[facet].length === 0) continue
    const offered = new Set(scopeOptions(labels, next, facet).map((option) => option.key))
    next[facet] = next[facet].filter((key) => offered.has(key))
  }
  return next
}
