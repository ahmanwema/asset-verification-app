import { db } from '../db/db'
import type { LabelPrint } from '../types'

/** One tag of one entry, which is what a printed label stands for. */
export interface PrintedTag {
  entryId: string
  tag: string
}

function groupTags(items: PrintedTag[]): Map<string, string[]> {
  const grouped = new Map<string, string[]>()
  for (const { entryId, tag } of items) grouped.set(entryId, [...(grouped.get(entryId) ?? []), tag])
  return grouped
}

/**
 * Records that labels came out of the printer, or takes that back.
 *
 * Kept apart from the entries on purpose. Printing a room touches every entry
 * in it, and writing to the entries themselves would clash with — or silently
 * overwrite — what an inspector is recording there on another phone.
 */
export async function setLabelsPrinted(items: PrintedTag[], printed: boolean): Promise<void> {
  const grouped = groupTags(items)
  await db.transaction('rw', db.entries, db.labelPrints, async () => {
    const ids = [...grouped.keys()]
    const [entries, records] = await Promise.all([db.entries.bulkGet(ids), db.labelPrints.bulkGet(ids)])
    const updatedAt = Date.now()
    const changed: LabelPrint[] = []
    ids.forEach((id, index) => {
      const entry = entries[index]
      if (!entry) return
      const tags = { ...records[index]?.tags }
      for (const tag of grouped.get(id)!) {
        if (printed) tags[tag] = updatedAt
        else delete tags[tag]
      }
      changed.push({ id, exerciseId: entry.exerciseId, tags, updatedAt, syncStatus: 'pending' })
    })
    await db.labelPrints.bulkPut(changed)
  })
}

/** Carries printed marks along when assets change entry: the labels stay on them. */
export async function transferPrintedTags(fromId: string, toId: string, exerciseId: string, tags: string[]): Promise<void> {
  if (fromId === toId) return
  const [from, to] = await db.labelPrints.bulkGet([fromId, toId])
  const printed = tags.filter((tag) => from?.tags[tag])
  if (!from || printed.length === 0) return
  const updatedAt = Date.now()
  const moved = Object.fromEntries(printed.map((tag) => [tag, from.tags[tag]]))
  const kept = Object.fromEntries(Object.entries(from.tags).filter(([tag]) => !printed.includes(tag)))
  await db.labelPrints.bulkPut([
    { ...from, tags: kept, updatedAt, syncStatus: 'pending' },
    { id: toId, exerciseId, tags: { ...to?.tags, ...moved }, updatedAt, syncStatus: 'pending' },
  ])
}

/**
 * Drops the marks of tags an entry has given up. A tag number can be issued
 * again later, to an item whose label was never printed.
 */
export async function forgetPrintedTags(items: PrintedTag[]): Promise<void> {
  for (const [id, tags] of groupTags(items)) {
    const record = await db.labelPrints.get(id)
    if (!record || !tags.some((tag) => tag in record.tags)) continue
    const kept = Object.fromEntries(Object.entries(record.tags).filter(([tag]) => !tags.includes(tag)))
    await db.labelPrints.put({ ...record, tags: kept, updatedAt: Date.now(), syncStatus: 'pending' })
  }
}
