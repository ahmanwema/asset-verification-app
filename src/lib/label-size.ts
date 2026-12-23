import { parseTag } from './tags'
import type { AssetType, InspectionEntry, LabelSize } from '../types'

export const LABEL_SIZES: LabelSize[] = ['large', 'small', 'mini', 'cable']

/**
 * What fits an item nobody has chosen a size for, judged by its name. First
 * match wins, so a camera charger is a charger before it is a camera.
 */
const NAME_RULES: Array<[RegExp, LabelSize]> = [
  // Hangs from a cable, or is mounted where only its cable can be reached.
  [/charger|security camera|cctv/i, 'cable'],
  [/\bmouse\b|access point|adapt[eo]r|camera|microphone(?! receiver)|sensor|two-way radio|phone\b|bunsen/i, 'mini'],
  [/keyboard|laptop|projector|router|network switch|patch panel|receipt printer|charge controller|stabilizer|biometric|microscope|alarm bell|dispenser|first aid|chair|stool/i, 'small'],
]

export function defaultLabelSize(name: string): LabelSize {
  return NAME_RULES.find(([pattern]) => pattern.test(name))?.[1] ?? 'large'
}

/** The size to print: the one chosen for the type, else what its name suggests. */
export function labelSizeFor(assetType: Pick<AssetType, 'labelSize'> | undefined, name: string): LabelSize {
  return assetType?.labelSize ?? defaultLabelSize(name)
}

/*
 * A QR code only shrinks as far as its content does. The full asset address
 * needs 41 modules a side, too dense to scan at 10mm; written in capitals, with
 * the entry id and the tag's sequence number, it needs 29.
 *
 * The entry id is used rather than the tag because tags can be renamed: a label
 * already stuck to an item has to keep opening that item.
 */
const ENTRY_ID = /^en_([a-z0-9]+)$/

/** Path of the short address, or null when the entry id cannot be shortened. */
export function shortLabelPath(entry: Pick<InspectionEntry, 'id' | 'tagNumbers'>, tag: string): string | null {
  const id = ENTRY_ID.exec(entry.id)?.[1]
  if (!id) return null
  const seq = parseTag(tag)?.seq
  const unique = seq !== undefined && entry.tagNumbers.filter((other) => parseTag(other)?.seq === seq).length === 1
  return `/E/${id}/${unique ? seq : encodeURIComponent(tag)}`.toUpperCase()
}

export function entryIdFromShort(short: string): string {
  return `en_${short.toLowerCase()}`
}

/** The tag a short address points at: a sequence number within the entry, or a whole tag. */
export function tagFromShort(tagNumbers: string[], item: string): string | undefined {
  const wanted = item.trim().toUpperCase()
  if (/^\d+$/.test(wanted)) return tagNumbers.find((tag) => parseTag(tag)?.seq === Number(wanted))
  return tagNumbers.find((tag) => tag.toUpperCase() === wanted)
}
