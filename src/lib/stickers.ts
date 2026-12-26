import { db } from '../db/db'
import type { Sticker } from '../types'
import { activeDisposals } from './asset-events'
import { collectLabels, type LabelData } from './labels'

/*
 * The number stuck on an asset. Unlike the tag it says nothing about what the
 * asset is or where it stands: a stranger reads "SNPS100014", and only the
 * register knows the rest. Being meaningless, it also stays true when the
 * asset moves.
 *
 * PREFIX + five serial digits + one check digit.
 */

const FIRST_SERIAL = 10_001
const LAST_SERIAL = 99_999

/** Damm's table: catches every single wrong digit and every swapped pair. */
const DAMM = [
  '0317598642', '7092154863', '4206871359', '1750983426', '6123045978',
  '3674209581', '5869720134', '8945362017', '9438617205', '2581436790',
]

function damm(digits: string): number {
  return [...digits].reduce((carry, digit) => Number(DAMM[carry][Number(digit)]), 0)
}

export function formatSticker(prefix: string, serial: number): string {
  return `${prefix}${serial}${damm(String(serial))}`
}

export type StickerInput = { code: string } | { error: 'format' | 'digit' }

/** Reads a number as people type it: any case, spaces, with or without the letters. */
export function readSticker(input: string, prefix: string): StickerInput {
  const match = /^([A-Z]*)(\d{6})$/.exec(input.toUpperCase().replace(/[\s-]/g, ''))
  if (!match || (match[1] && match[1] !== prefix)) return { error: 'format' }
  if (damm(match[2]) !== 0) return { error: 'digit' }
  return { code: prefix + match[2] }
}

export const PREFIX_PATTERN = /^[A-Z]{2,4}$/

/** The letters in use, which are fixed once the first number is given out. */
export async function stickerPrefix(orgId: string): Promise<string> {
  const first = await db.stickers.where('id').startsWith(`sk_${orgId}_`).first()
  return first ? first.code.slice(0, -6) : ''
}

export async function stickersByTag(exerciseId: string): Promise<Map<string, Sticker>> {
  const rows = await db.stickers.where('exerciseId').equals(exerciseId).toArray()
  return new Map(rows.filter((row) => !row.retired).map((row) => [row.tagNumber, row]))
}

export interface StickerLabel extends LabelData {
  sticker?: Sticker
}

/** Every tagged asset that can carry a sticker, room by room, with its number. */
export async function collectStickers(exerciseId: string): Promise<StickerLabel[]> {
  const [{ labels }, byTag] = await Promise.all([
    collectLabels({ exerciseId, scope: 'exercise' }),
    stickersByTag(exerciseId),
  ])
  return labels.map((label) => ({ ...label, sticker: byTag.get(label.tag) }))
}

export class StickerError extends Error {
  constructor(readonly code: 'prefix' | 'full') {
    super(code)
  }
}

/**
 * Gives a number to every asset without one, walking the register room by room
 * so that the labels of a room come off the sheet together. A number is never
 * given out twice, even after its asset is gone.
 *
 * The record's id is the number itself: if two devices ever give out the same
 * one, sync keeps a single owner, and the other asset simply has none again.
 */
export async function assignStickers(exerciseId: string, orgId: string, wantedPrefix: string): Promise<number> {
  const labels = await collectStickers(exerciseId)
  return db.transaction('rw', db.stickers, async () => {
    const prefix = (await stickerPrefix(orgId)) || wantedPrefix.trim().toUpperCase()
    if (!PREFIX_PATTERN.test(prefix)) throw new StickerError('prefix')
    const taken = await db.stickers.where('id').startsWith(`sk_${orgId}_`).toArray()
    let serial = taken.reduce((max, row) => Math.max(max, Number(row.code.slice(-6, -1)) + 1), FIRST_SERIAL)
    const missing = labels.filter((label) => !label.sticker)
    if (serial + missing.length - 1 > LAST_SERIAL) throw new StickerError('full')
    const updatedAt = Date.now()
    await db.stickers.bulkAdd(
      missing.map((label): Sticker => {
        const code = formatSticker(prefix, serial)
        serial += 1
        return { id: `sk_${orgId}_${code}`, exerciseId, code, tagNumber: label.tag, updatedAt, syncStatus: 'pending' }
      }),
    )
    return missing.length
  })
}

/** Records that stickers are on their assets, or takes that back. */
export async function setStickersAttached(ids: string[], attached: boolean, actorId: string): Promise<void> {
  await db.transaction('rw', db.stickers, async () => {
    const updatedAt = Date.now()
    const rows = (await db.stickers.bulkGet(ids)).filter((row): row is Sticker => Boolean(row))
    await db.stickers.bulkPut(
      rows.map((row) => ({
        ...row,
        attachedAt: attached ? updatedAt : undefined,
        attachedBy: attached ? actorId : undefined,
        updatedAt,
        syncStatus: 'pending' as const,
      })),
    )
  })
}

/** The page of the asset a number belongs to; null when no asset carries it. */
export async function stickerPath(exerciseId: string, code: string): Promise<string | null> {
  const row = await db.stickers.where('code').equals(code).filter((item) => item.exerciseId === exerciseId && !item.retired).first()
  if (!row) return null
  const entries = await db.entries.where('exerciseId').equals(exerciseId).toArray()
  let entryId = entries.find((entry) => !entry.deleted && entry.tagNumbers.includes(row.tagNumber))?.id
  if (!entryId) {
    // Sold or written off: its last record is kept with the disposal.
    const events = await db.assetEvents.where('tagNumber').equals(row.tagNumber).toArray()
    entryId = activeDisposals(events.filter((event) => event.exerciseId === exerciseId)).get(row.tagNumber)?.entryId
  }
  return entryId ? `/asset/${entryId}?tag=${encodeURIComponent(row.tagNumber)}` : null
}
