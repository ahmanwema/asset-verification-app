import { beforeEach, describe, expect, it } from 'vitest'
import { resetDb, seedFixture, type Fixture } from '../test/fixtures'
import { db } from '../db/db'
import { saveEntry } from './entries'
import { WHOLE_EXERCISE, changeScope, daysAgo, facetKey, labelInScope, scopeOptions } from './label-scope'
import { collectLabels, labelMatchesSearchTerms, labelSearchSuggestions, type LabelData } from './labels'

let fx: Fixture
let base: LabelData

beforeEach(async () => {
  await resetDb()
  fx = await seedFixture()
  await chairs(1)
  base = (await collectLabels({ exerciseId: fx.exercise.id, scope: 'exercise' })).labels[0]
})

function chairs(quantity: number, id?: string) {
  return saveEntry({
    id, exerciseId: fx.exercise.id, room: fx.room, floor: fx.floor, assetType: fx.chair, isUnlistedItem: false,
    quantity, serialNumbers: [], model: '', brand: '', condition: 'G', remarks: '',
    inspectorId: fx.inspector.id, notPresent: false,
  })
}

/** Two blocks sharing one floor record, as in the imported floor lists. */
function register(): LabelData[] {
  const at = (block: string, room: string, description: string): LabelData => ({
    ...base, blockId: block, block, floorId: 'gf', floor: 'Ground', roomId: room, room, description, tag: `${room}-${description}`,
  })
  return [at('A', 'A1', 'Chair'), at('A', 'A1', 'Table'), at('A', 'A2', 'Chair'), at('B', 'B1', 'Chair'), at('B', 'B1', 'Mouse')]
}
const tagsIn = (scope: typeof WHOLE_EXERCISE) => register().filter((l) => labelInScope(l, scope)).map((l) => l.tag)

describe('print scope', () => {
  it('adds up choices of one kind and narrows across kinds', () => {
    expect(tagsIn(WHOLE_EXERCISE)).toHaveLength(5)
    expect(tagsIn({ ...WHOLE_EXERCISE, room: ['A2', 'B1'] })).toEqual(['A2-Chair', 'B1-Chair', 'B1-Mouse'])
    expect(tagsIn({ ...WHOLE_EXERCISE, block: ['A'], type: ['Chair', 'Mouse'] })).toEqual(['A1-Chair', 'A2-Chair'])
  })

  it('keeps a floor shared by two blocks apart', () => {
    const floors = scopeOptions(register(), WHOLE_EXERCISE, 'floor')
    expect(floors.map((f) => [f.name, f.context, f.count])).toEqual([['Ground', 'A', 3], ['Ground', 'B', 2]])
    expect(tagsIn({ ...WHOLE_EXERCISE, floor: [floors[1].key] })).toEqual(['B1-Chair', 'B1-Mouse'])
  })

  it('offers only what is inside the choices above, and drops choices left outside', () => {
    const labels = register()
    const inA = { ...WHOLE_EXERCISE, block: ['A'] }
    expect(scopeOptions(labels, inA, 'room').map((o) => o.name)).toEqual(['A1', 'A2'])
    const scope = { ...inA, room: ['A1'], type: ['Table', 'Chair'] }
    expect(changeScope(labels, scope, { block: ['B'] })).toEqual({ ...WHOLE_EXERCISE, block: ['B'], type: ['Chair'] })
    expect(facetKey(labels[3], 'room')).toBe('B1')
  })

  it('dates an item added to an old entry by the day it was added', async () => {
    const entry = (await db.entries.toArray())[0]
    await db.entries.put({ ...entry, inspectedAt: new Date(2020, 0, 1).getTime() })
    const after = await chairs(2, entry.id)
    const { labels } = await collectLabels({ exerciseId: fx.exercise.id, scope: 'exercise' })
    const today = { ...WHOLE_EXERCISE, since: daysAgo(0) }
    expect(labels.filter((l) => labelInScope(l, today)).map((l) => l.tag)).toEqual([after.tagNumbers[1]])
  })

  it('counts days by the local calendar, across a month end', () => {
    expect(daysAgo(6, new Date(2026, 2, 3, 0, 30))).toBe('2026-02-25')
  })
})

describe('search chips', () => {
  it('finds both rooms when two are chosen, and still offers the second one', () => {
    const labels = register()
    const one = [{ field: 'room' as const, value: 'A1' }]
    expect(labelSearchSuggestions(labels, one, '').map((s) => s.value)).toEqual(['A2', 'B1'])
    const two = [...one, { field: 'room' as const, value: 'B1' }]
    expect(labels.filter((l) => labelMatchesSearchTerms(l, two))).toHaveLength(4)
    expect(labels.filter((l) => labelMatchesSearchTerms(l, [...two, { field: 'description', value: 'Mouse' }]))).toHaveLength(1)
  })
})
