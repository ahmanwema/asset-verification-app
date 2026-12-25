import { db } from '../db/db'
import type { AssetFinancialRecord, InspectionEntry } from '../types'
import { EDIT_HISTORY_LIMIT } from './entries'

export interface DepreciationResult {
  depreciableAmount: number
  accumulatedDepreciation: number
  currentPeriodDepreciation: number
  carryingAmount: number
  complete: boolean
}

const DAY_MS = 24 * 60 * 60 * 1000
const YEAR_DAYS = 365.25
const DEFAULT_FISCAL_YEAR_END_MONTH = 12

function dateValue(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const ts = Date.parse(`${value}T00:00:00Z`)
  return Number.isFinite(ts) ? ts : null
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** Last calendar day of a month, so a February year end lands on 28 or 29. */
function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

/**
 * The financial year end immediately before `asOfDate`. The charge for the
 * current period is whatever has accrued since that day, so a school whose
 * year ends in June gets its own period rather than a calendar one.
 */
export function priorFiscalYearEnd(asOfDate: string, fiscalYearEndMonth = DEFAULT_FISCAL_YEAR_END_MONTH): string {
  const month = Number(asOfDate.slice(5, 7))
  const day = Number(asOfDate.slice(8, 10))
  const year = Number(asOfDate.slice(0, 4))
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return asOfDate
  const end = Math.min(12, Math.max(1, Math.round(fiscalYearEndMonth) || DEFAULT_FISCAL_YEAR_END_MONTH))
  const endedThisYear = month > end || (month === end && day > lastDayOfMonth(year, end))
  const y = endedThisYear ? year : year - 1
  return `${y}-${pad(end)}-${pad(lastDayOfMonth(y, end))}`
}

/** True when the method needs an annual rate; straight line derives it from the life. */
function usesRate(record: AssetFinancialRecord): boolean {
  return record.depreciationMethod !== 'straight_line'
}

function amountThrough(record: AssetFinancialRecord, asOfDate: string): number {
  const asOf = dateValue(asOfDate)
  const start = dateValue(record.availableForUseDate)
  if (asOf === null || start === null || asOf < start || record.usefulLifeMonths <= 0) return 0

  const cap = Math.max(0, record.originalCost - record.residualValue)
  if (cap === 0) return 0
  const lifeDays = (record.usefulLifeMonths / 12) * YEAR_DAYS
  const opening = Math.min(cap, Math.max(0, record.openingAccumulatedDepreciation || 0))

  // An approved opening balance is never discarded. Dated before the asset was
  // available for use — or left undated — it is taken to stand at the start
  // date rather than dropped, which used to happen silently.
  const openingRaw = dateValue(record.openingBalanceDate)
  const openingDate = openingRaw === null ? (opening > 0 ? start : null) : Math.max(openingRaw, start)
  const from = openingDate ?? start
  const base = openingDate === null ? 0 : opening
  if (asOf <= from) return base

  const elapsedDays = (asOf - from) / DAY_MS
  const consumedDays = (from - start) / DAY_MS
  // Useful life is an input the accountant entered, so it has to bind: at the
  // end of the life the asset stands at its residual value under either
  // method, and any balance the rate has not written off is written off then.
  if (consumedDays + elapsedDays >= lifeDays) return cap

  if (record.depreciationMethod === 'straight_line') {
    return Math.min(cap, base + (cap * elapsedDays) / lifeDays)
  }

  const rate = record.annualDepreciationRate / 100
  if (!(rate > 0 && rate <= 1)) return 0
  const carryingAtStart = Math.max(record.residualValue, record.originalCost - base)
  const carryingAmount = Math.max(
    record.residualValue,
    carryingAtStart * Math.pow(1 - rate, elapsedDays / YEAR_DAYS),
  )
  return Math.min(cap, record.originalCost - carryingAmount)
}

/**
 * Depreciation to `asOfDate` under the record's own method. The approved
 * accounting policy remains authoritative; this is the register's estimate.
 */
export function calculateDepreciation(
  record: AssetFinancialRecord | undefined,
  asOfDate: string,
  fiscalYearEndMonth = DEFAULT_FISCAL_YEAR_END_MONTH,
): DepreciationResult {
  const complete = Boolean(
    record &&
      record.availableForUseDate &&
      record.originalCost >= 0 &&
      record.usefulLifeMonths > 0 &&
      record.residualValue >= 0 &&
      record.residualValue <= record.originalCost &&
      (!usesRate(record) || (record.annualDepreciationRate > 0 && record.annualDepreciationRate <= 100)),
  )
  if (!record || !complete) {
    return { depreciableAmount: 0, accumulatedDepreciation: 0, currentPeriodDepreciation: 0, carryingAmount: 0, complete: false }
  }

  const accumulatedDepreciation = amountThrough(record, asOfDate)
  const openingForYear = amountThrough(record, priorFiscalYearEnd(asOfDate, fiscalYearEndMonth))
  const depreciableAmount = Math.max(0, record.originalCost - record.residualValue)

  return {
    depreciableAmount,
    accumulatedDepreciation,
    currentPeriodDepreciation: Math.max(0, accumulatedDepreciation - openingForYear),
    carryingAmount: Math.max(record.residualValue, record.originalCost - accumulatedDepreciation),
    complete: true,
  }
}

/**
 * True once the books have written an asset down to its residual value. It may
 * well still be in use, so this is a prompt to look at it, not a disposal.
 */
export function fullyDepreciated(record: AssetFinancialRecord | undefined, asOfDate: string): boolean {
  if (!record || record.originalCost <= record.residualValue) return false
  const result = calculateDepreciation(record, asOfDate)
  return result.complete && result.accumulatedDepreciation >= result.depreciableAmount - 0.5
}

/**
 * Carrying amount the rate alone would leave at the end of the useful life.
 * A reducing-balance rate rarely lands exactly on the residual value, and the
 * difference is written off in the final period — the editor says so before
 * the figure is saved rather than leaving it to be discovered in the export.
 */
export function residualAtEndOfLife(record: AssetFinancialRecord): number | null {
  if (record.depreciationMethod === 'straight_line') return null
  const rate = record.annualDepreciationRate / 100
  if (!(rate > 0 && rate <= 1) || record.usefulLifeMonths <= 0 || record.originalCost <= 0) return null
  const years = record.usefulLifeMonths / 12
  return Math.max(record.residualValue, record.originalCost * Math.pow(1 - rate, years))
}

export function financialRecordFor(entry: InspectionEntry, tagNumber: string): AssetFinancialRecord | undefined {
  return (entry.financialRecords ?? []).find((record) => record.tagNumber === tagNumber)
}

export function financialRecordComplete(record: AssetFinancialRecord | undefined): boolean {
  return Boolean(
    record &&
      record.acquisitionDate &&
      record.availableForUseDate &&
      record.originalCost >= 0 &&
      record.usefulLifeMonths > 0 &&
      record.residualValue >= 0 &&
      record.residualValue <= record.originalCost &&
      (!usesRate(record) || (record.annualDepreciationRate > 0 && record.annualDepreciationRate <= 100)),
  )
}

export async function saveFinancialRecord(
  entry: InspectionEntry,
  record: AssetFinancialRecord,
  actorId: string,
): Promise<void> {
  await saveFinancialRecords(entry, [record], actorId)
}

/** Writes a purchase batch in one IndexedDB update, so sync never sees half a batch. */
export async function saveFinancialRecords(
  entry: InspectionEntry,
  incoming: AssetFinancialRecord[],
  actorId: string,
): Promise<void> {
  const records = [...(entry.financialRecords ?? [])]
  const summary = (item: AssetFinancialRecord | undefined) => item
    ? JSON.stringify({
        acquisitionDate: item.acquisitionDate,
        availableForUseDate: item.availableForUseDate,
        originalCost: item.originalCost,
        residualValue: item.residualValue,
        usefulLifeMonths: item.usefulLifeMonths,
        depreciationMethod: item.depreciationMethod,
        annualDepreciationRate: item.annualDepreciationRate,
        openingAccumulatedDepreciation: item.openingAccumulatedDepreciation,
        openingBalanceDate: item.openingBalanceDate,
        supplier: item.supplier,
        invoiceNumber: item.invoiceNumber,
        fundingSource: item.fundingSource,
        notes: item.notes,
      })
    : ''
  let changed = false
  for (const record of incoming) {
    const index = records.findIndex((item) => item.tagNumber === record.tagNumber)
    const before = index >= 0 ? records[index] : undefined
    if (summary(before) !== summary(record)) changed = true
    if (index >= 0) records[index] = record
    else records.push(record)
  }

  const history = !changed
    ? (entry.editHistory ?? [])
    : [
        ...(entry.editHistory ?? []),
        {
          field: 'financialDetails',
          oldValue: incoming.length === 1 ? summary(financialRecordFor(entry, incoming[0].tagNumber)) : '',
          newValue: incoming.length === 1 ? summary(incoming[0]) : `Batch: ${incoming.length} assets`,
          editedBy: actorId,
          editedAt: Date.now(),
        },
      ].slice(-EDIT_HISTORY_LIMIT)

  await db.entries.put({
    ...entry,
    financialRecords: records,
    editHistory: history,
    // Keep the original recorder; the finance editor is already in history.
    inspectorId: entry.inspectorId,
    updatedAt: Date.now(),
    syncStatus: 'pending',
  })
}

/** One tagged item that a bulk costing run can write to. */
export interface FinanceTarget {
  entry: InspectionEntry
  tagNumber: string
  hasRecord: boolean
  /** A record exists and carries every figure depreciation needs. */
  complete: boolean
}

/** Everything that can carry a cost, grouped per asset type for bulk entry. */
export async function financeTargets(exerciseId: string): Promise<FinanceTarget[]> {
  const entries = await db.entries.where('exerciseId').equals(exerciseId).toArray()
  const targets: FinanceTarget[] = []
  for (const entry of entries) {
    if (entry.deleted || entry.notPresent) continue
    for (const tagNumber of entry.tagNumbers) {
      const record = financialRecordFor(entry, tagNumber)
      targets.push({ entry, tagNumber, hasRecord: Boolean(record), complete: financialRecordComplete(record) })
    }
  }
  return targets
}

/** A photo that shows what an asset type looks like, and the entry it belongs to. */
export interface GroupPhoto {
  photoId: string
  entryId: string
}

/** Where some of a type's tags stand: one entry, which is one room's card. */
export interface CostPlace {
  entryId: string
  room: string
  floor: string
  count: number
  /** Tags with no financial record at all, which is what a bulk run fills. */
  blank: number
}

/** A photo with the place it was taken in. */
export interface PlacedPhoto extends GroupPhoto {
  room: string
  floor: string
  /** How many of the type stand there. */
  count: number
}

/** One asset type, how much of it is costed, and the photo that shows it. */
export interface CostGroup {
  key: string
  name: string
  total: number
  /** Tags without a record complete enough to depreciate. */
  missing: number
  brands: string[]
  /** Rooms holding the type's tags, most first. */
  rooms: Array<{ name: string; floor: string; count: number }>
  /** A tag to open the asset card from the list: the first still missing, else the first. */
  sampleEntryId: string
  sampleTag: string
  /** Best photo to show for the type; undefined when nobody photographed it. */
  photo?: GroupPhoto
  photoCount: number
  /** Every photo of the type, the best one first, then room by room. */
  photos: PlacedPhoto[]
  places: CostPlace[]
  /** Sum of the original cost of the complete records. */
  costedTotal: number
  /** Distinct cost per item among complete records, lowest first. */
  unitCosts: number[]
  suppliers: string[]
  invoices: string[]
  acquisitionDates: string[]
  /** A complete record of the type, to start an edit from. */
  sampleRecord?: AssetFinancialRecord
}

/**
 * Every asset type with how far its costing has got, and a photo of each.
 *
 * The person asked to find a price usually knows the item by sight, not by its
 * register name, so each type carries the clearest picture the inspection
 * took: one of the item itself before a shared make/model shot, and one from a
 * tag still missing a cost before any other.
 */
export async function costGroups(
  exerciseId: string,
  nameFor: (entry: InspectionEntry) => string,
): Promise<CostGroup[]> {
  const [targets, rooms, floors] = await Promise.all([
    financeTargets(exerciseId),
    db.rooms.where('exerciseId').equals(exerciseId).toArray(),
    db.floors.where('exerciseId').equals(exerciseId).toArray(),
  ])
  const roomById = new Map(rooms.map((room) => [room.id, room]))
  const floorById = new Map(floors.map((floor) => [floor.id, floor]))

  interface Working extends CostGroup {
    roomCounts: Map<string, { name: string; floor: string; count: number }>
    brandSet: Set<string>
    photoIds: Map<string, string>
    placeByEntry: Map<string, CostPlace>
    photoRank: number
    costSet: Set<number>
    supplierSet: Set<string>
    invoiceSet: Set<string>
    dateSet: Set<string>
  }
  const groups = new Map<string, Working>()
  for (const target of targets) {
    const key = financeGroupKey(target.entry)
    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        name: nameFor(target.entry),
        total: 0,
        missing: 0,
        brands: [],
        rooms: [],
        sampleEntryId: '',
        sampleTag: '',
        photoCount: 0,
        photos: [],
        places: [],
        costedTotal: 0,
        unitCosts: [],
        suppliers: [],
        invoices: [],
        acquisitionDates: [],
        roomCounts: new Map(),
        brandSet: new Set(),
        photoIds: new Map(),
        placeByEntry: new Map(),
        photoRank: Number.POSITIVE_INFINITY,
        costSet: new Set(),
        supplierSet: new Set(),
        invoiceSet: new Set(),
        dateSet: new Set(),
      }
      groups.set(key, group)
    }
    group.total += 1
    const { entry, tagNumber } = target
    const detail = entry.itemDetails?.find((item) => item.tagNumber === tagNumber)
    const ownPhotos = detail ? detail.photoIds : entry.photoIds
    const sharedPhotos = detail?.representativePhotoIds ?? []
    // Any photo on the entry shows what the type looks like, even one the
    // asset card keeps to a single tag.
    for (const id of [...entry.photoIds, ...ownPhotos, ...sharedPhotos]) {
      if (!group.photoIds.has(id)) group.photoIds.set(id, entry.id)
    }

    // Lower rank wins: own photo of a missing tag, shared photo of a missing
    // tag, then the same for tags already costed.
    const candidates: Array<[string | undefined, number]> = [
      [ownPhotos[0], target.complete ? 2 : 0],
      [sharedPhotos[0], target.complete ? 3 : 1],
      [entry.photoIds[0], target.complete ? 3 : 1],
    ]
    for (const [photoId, rank] of candidates) {
      if (photoId && rank < group.photoRank) {
        group.photo = { photoId, entryId: entry.id }
        group.photoRank = rank
      }
    }

    if (!group.sampleEntryId || (!target.complete && group.missing === 0)) {
      group.sampleEntryId = entry.id
      group.sampleTag = tagNumber
    }
    if (target.complete) {
      const record = financialRecordFor(entry, tagNumber)
      if (record) {
        group.costedTotal += record.originalCost
        group.costSet.add(record.originalCost)
        if (record.supplier.trim()) group.supplierSet.add(record.supplier.trim())
        if (record.invoiceNumber.trim()) group.invoiceSet.add(record.invoiceNumber.trim())
        if (record.acquisitionDate) group.dateSet.add(record.acquisitionDate)
        group.sampleRecord ??= record
      }
    } else {
      group.missing += 1
    }
    const brand = (detail?.brand || entry.brand || '').trim()
    if (brand) group.brandSet.add(brand)
    const room = roomById.get(entry.roomId)
    const floor = room ? floorById.get(room.floorId) : undefined
    const roomKey = room?.id ?? entry.roomId
    const counted = group.roomCounts.get(roomKey) ?? { name: room?.name ?? '', floor: floor?.name ?? '', count: 0 }
    counted.count += 1
    group.roomCounts.set(roomKey, counted)
    const place = group.placeByEntry.get(entry.id) ?? { entryId: entry.id, room: counted.name, floor: counted.floor, count: 0, blank: 0 }
    place.count += 1
    if (!target.hasRecord) place.blank += 1
    group.placeByEntry.set(entry.id, place)
  }

  const sorted = (set: Set<string>) => [...set].sort((a, b) => a.localeCompare(b))
  return [...groups.values()]
    .map(({ roomCounts, brandSet, photoIds, placeByEntry, photoRank: _rank, costSet, supplierSet, invoiceSet, dateSet, ...group }) => ({
      ...group,
      ...placed(photoIds, placeByEntry, group.photo),
      brands: sorted(brandSet),
      rooms: [...roomCounts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
      photoCount: photoIds.size,
      unitCosts: [...costSet].sort((a, b) => a - b),
      suppliers: sorted(supplierSet),
      invoices: sorted(invoiceSet),
      acquisitionDates: [...dateSet].sort(),
    }))
    .sort((a, b) => b.missing - a.missing || b.total - a.total || a.name.localeCompare(b.name))
}

function placed(photoIds: Map<string, string>, byEntry: Map<string, CostPlace>, best: GroupPhoto | undefined) {
  const places = [...byEntry.values()].sort((a, b) => b.count - a.count || a.room.localeCompare(b.room))
  const order = new Map(places.map((place, i) => [place.entryId, i]))
  const rank = (photo: GroupPhoto) => (photo.photoId === best?.photoId ? -1 : order.get(photo.entryId)!)
  const photos = [...photoIds]
    .map(([photoId, entryId]): PlacedPhoto => {
      const { room, floor, count } = byEntry.get(entryId)!
      return { photoId, entryId, room, floor, count }
    })
    .sort((a, b) => rank(a) - rank(b))
  return { places, photos }
}

/** The key a bulk run groups by: a listed type, or the name of an unlisted item. */
export function financeGroupKey(entry: InspectionEntry): string {
  return entry.isUnlistedItem ? `unlisted:${entry.unlistedItemName ?? ''}` : (entry.assetTypeId ?? '')
}

export type FinanceTemplate = Omit<AssetFinancialRecord, 'tagNumber' | 'updatedAt' | 'updatedBy'>

/**
 * Writes one financial record per tag across every entry of one asset type.
 *
 * A school buys its furniture in identical batches, so costing them one tag at
 * a time means thousands of passes through the editor. The write is grouped by
 * entry, so each entry is saved once however many of its tags are covered, and
 * `onlyMissing` keeps a bulk run from overwriting figures entered by hand.
 */
export async function applyFinanceTemplate(
  exerciseId: string,
  groupKey: string,
  template: FinanceTemplate,
  options: { onlyMissing: boolean; includeIncomplete?: boolean; entryIds?: string[] },
  actorId: string,
): Promise<number> {
  // `entryIds` narrows the run to the rooms chosen by their photos.
  // `includeIncomplete` also reaches tags whose record lacks a figure
  // depreciation needs: to the register those are still missing a cost.
  const wanted = (target: FinanceTarget) =>
    !options.onlyMissing || !target.hasRecord || (options.includeIncomplete === true && !target.complete)
  const targets = (await financeTargets(exerciseId)).filter(
    (target) => financeGroupKey(target.entry) === groupKey && wanted(target) && (!options.entryIds || options.entryIds.includes(target.entry.id)),
  )
  const byEntry = new Map<string, { entry: InspectionEntry; tags: string[] }>()
  for (const target of targets) {
    const group = byEntry.get(target.entry.id) ?? { entry: target.entry, tags: [] }
    group.tags.push(target.tagNumber)
    byEntry.set(target.entry.id, group)
  }

  const savedAt = Date.now()
  let written = 0
  for (const { entry, tags } of byEntry.values()) {
    // Re-read inside the loop: an entry may have been edited since the scan.
    const current = await db.entries.get(entry.id)
    if (!current || current.deleted) continue
    await saveFinancialRecords(
      current,
      tags.map((tagNumber) => ({ ...template, tagNumber, updatedAt: savedAt, updatedBy: actorId })),
      actorId,
    )
    written += tags.length
  }
  return written
}
