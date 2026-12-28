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

/**
 * Withdraws the numbers of tags the register gave up; the tag may be issued
 * again. A spare becomes free instead: whoever undoes a wrong registration
 * still has that sticker on the item, and gives it its right record next. When
 * the sticker itself is lost or spoiled (`lost`), a spare is withdrawn too.
 */
export async function retireStickers(exerciseId: string, tags: string[], lost = false): Promise<void> {
  if (tags.length === 0) return
  const rows = (await db.stickers.where('tagNumber').anyOf(tags).toArray()).filter(
    (row) => row.exerciseId === exerciseId && !row.retired,
  )
  await db.stickers.bulkPut(
    rows.map((row) => ({
      ...row,
      ...(row.spare && !lost ? { tagNumber: '', attachedAt: undefined, attachedBy: undefined } : { retired: true }),
      updatedAt: Date.now(),
      syncStatus: 'pending' as const,
    })),
  )
}
