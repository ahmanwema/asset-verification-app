import { db } from '../db/db'

/** Keeps the number on an asset whose tag is renamed. */
export async function renameStickerTags(exerciseId: string, renamed: Map<string, string>): Promise<void> {
  const rows = (await db.stickers.where('tagNumber').anyOf([...renamed.keys()]).toArray()).filter(
    (row) => row.exerciseId === exerciseId && !row.retired,
  )
  await db.stickers.bulkPut(
    rows.map((row) => ({
      ...row,
      tagNumber: renamed.get(row.tagNumber)!,
      updatedAt: Date.now(),
      syncStatus: 'pending' as const,
    })),
  )
}

/** Withdraws the numbers of tags the register gave up; the tag may be issued again. */
export async function retireStickers(exerciseId: string, tags: string[]): Promise<void> {
  if (tags.length === 0) return
  const rows = (await db.stickers.where('tagNumber').anyOf(tags).toArray()).filter(
    (row) => row.exerciseId === exerciseId && !row.retired,
  )
  await db.stickers.bulkPut(
    rows.map((row) => ({ ...row, retired: true, updatedAt: Date.now(), syncStatus: 'pending' as const })),
  )
}
