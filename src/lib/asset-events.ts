import { db, uid } from '../db/db'
import type {
  AssetEvent,
  AssetFinancialRecord,
  AssetType,
  Condition,
  ConditionCause,
  Custodian,
  DisposalMethod,
  InspectionEntry,
  ItemDetail,
  Room,
} from '../types'
import { CONDITIONS } from '../types'
import { EDIT_HISTORY_LIMIT, diffEntries, itemDetailFor } from './entries'
import { transferPrintedTags } from './label-prints'
import { itemConditions } from './queries'
import { BUILDING, isBuildingType, policyForType, rateFields } from './categories'
import { allocateTagNumbers, deriveCode, parseTag } from './tags'

export type AssetEventErrorCode =
  | 'no-selection'
  | 'asset-not-found'
  | 'room-not-found'
  | 'same-room'
  | 'bad-date'
  | 'out-of-order'
  | 'custodian-required'
  | 'already-restored'
  | 'building-stays'
  | 'bad-quantity'

export class AssetEventError extends Error {
  constructor(readonly code: AssetEventErrorCode) {
    super(code)
  }
}

/** Today on this device's calendar, as the date fields hold it. */
export function today(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** When it happened, then when it was written down. */
export function byTime(a: AssetEvent, b: AssetEvent): number {
  return a.date.localeCompare(b.date) || a.createdAt - b.createdAt
}

// ------------------------------------------------------------ reading ------

export interface Custody {
  /** Who answers for an asset: its own custodian, or else its room's. */
  of(tag: string, roomId: string): Custodian | undefined
  own(tag: string): Custodian | undefined
  room(roomId: string): Custodian | undefined
}

export function custodyFrom(events: AssetEvent[]): Custody {
  const own = new Map<string, Custodian | undefined>()
  const rooms = new Map<string, Custodian | undefined>()
  for (const event of events.filter((e) => e.kind === 'custodian').sort(byTime)) {
    if (event.tagNumber) own.set(event.tagNumber, event.custodian)
    else if (event.roomId) rooms.set(event.roomId, event.custodian)
  }
  return {
    of: (tag, roomId) => own.get(tag) ?? rooms.get(roomId),
    own: (tag) => own.get(tag),
    room: (roomId) => rooms.get(roomId),
  }
}

/** The disposal in force for each tag; one that was taken back is left out. */
export function activeDisposals(events: AssetEvent[]): Map<string, AssetEvent> {
  const disposed = new Map<string, AssetEvent>()
  for (const event of [...events].sort((a, b) => a.createdAt - b.createdAt)) {
    if (!event.tagNumber) continue
    if (event.kind === 'disposed') disposed.set(event.tagNumber, event)
    else if (event.kind === 'restored') disposed.delete(event.tagNumber)
  }
  return disposed
}

/**
 * Disposed assets that were still held on a date, as entries of one item. The
 * accounts are read at a reporting date, and an asset sold after it has to
 * stay in them.
 */
export function disposedAfter(events: AssetEvent[], asOfDate: string): Array<{ entry: InspectionEntry; disposal: AssetEvent }> {
  return [...activeDisposals(events).values()].flatMap((disposal) =>
    disposal.snapshot && disposal.date > asOfDate ? [{ entry: disposal.snapshot, disposal }] : [],
  )
}

export interface TimelineItem {
  event: AssetEvent
  /** On a move, the custodian the asset came under in the new room. */
  custodianThere?: Custodian
}

/**
 * Everything that happened to one asset, oldest first. A change of room
 * custodian belongs to the history of whatever was in the room that day, so it
 * is included for the time the asset stood there without a custodian of its own.
 */
export function assetTimeline(tag: string, currentRoomId: string, events: AssetEvent[]): TimelineItem[] {
  const ordered = [...events].sort(byTime)
  const own = ordered.filter((event) => event.tagNumber === tag)
  const firstMove = own.find((event) => event.kind === 'moved')
  let roomId = firstMove?.fromRoomId ?? currentRoomId
  let ownCustodian: Custodian | undefined
  let gone = false
  const roomCustodians = new Map<string, Custodian | undefined>()
  const out: TimelineItem[] = []
  for (const event of ordered) {
    if (!event.tagNumber) {
      if (event.kind !== 'custodian' || !event.roomId) continue
      roomCustodians.set(event.roomId, event.custodian)
      if (event.roomId === roomId && !ownCustodian && !gone) out.push({ event })
      continue
    }
    if (event.tagNumber !== tag) continue
    if (event.kind === 'moved' && event.toRoomId) roomId = event.toRoomId
    if (event.kind === 'custodian') ownCustodian = event.custodian
    if (event.kind === 'disposed') gone = true
    if (event.kind === 'restored') gone = false
    out.push({
      event,
      custodianThere: event.kind === 'moved' && !ownCustodian ? roomCustodians.get(roomId) : undefined,
    })
  }
  return out
}

export interface LocatedAsset {
  entry: InspectionEntry
  tag: string
  /** Set when the asset has left the register; `entry` is then its last record. */
  disposal?: AssetEvent
}

/**
 * Finds the asset a printed label stands for. The label names the entry the
 * asset was in when it was printed, and moving an asset can put it in another.
 */
export async function locateAsset(entryId: string, tag: string, item: string): Promise<LocatedAsset | null> {
  const entry = await db.entries.get(entryId)
  if (!entry) return null
  const live = entry.deleted ? undefined : entry
  const wantedSeq = /^\d+$/.test(item.trim()) ? Number(item) : null
  const matches = (candidate: string) =>
    tag
      ? candidate === tag
      : wantedSeq !== null
        ? parseTag(candidate)?.seq === wantedSeq
        : candidate.toUpperCase() === item.trim().toUpperCase()

  if (tag || item) {
    const here = live?.tagNumbers.find(matches)
    if (live && here) return { entry: live, tag: here }
    const left = (await db.assetEvents.where('entryId').equals(entryId).toArray()).find(
      (event) => event.tagNumber && matches(event.tagNumber),
    )
    const wanted = tag || left?.tagNumber
    if (wanted) {
      const entries = await db.entries.where('exerciseId').equals(entry.exerciseId).toArray()
      const elsewhere = entries.find((candidate) => !candidate.deleted && candidate.tagNumbers.includes(wanted))
      if (elsewhere) return { entry: elsewhere, tag: wanted }
      const events = await db.assetEvents.where('tagNumber').equals(wanted).toArray()
      const disposal = activeDisposals(events.filter((event) => event.exerciseId === entry.exerciseId)).get(wanted)
      if (disposal?.snapshot) return { entry: disposal.snapshot, tag: wanted, disposal }
    }
  }
  return live ? { entry: live, tag: live.tagNumbers[0] ?? tag } : null
}

/** Custodians already named in the exercise, to pick from instead of retyping. */
export function knownCustodians(events: AssetEvent[]): Custodian[] {
  const byName = new Map<string, Custodian>()
  for (const event of [...events].sort(byTime)) {
    if (event.custodian) byName.set(event.custodian.name.toLowerCase(), event.custodian)
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
}

// ------------------------------------------- splitting and joining cards ------

function photosOf(details: ItemDetail[]): string[] {
  return [...new Set(details.flatMap((detail) => [...detail.photoIds, ...detail.representativePhotoIds]))]
}

/** Each tagged item of a card as a card of its own. */
function unitsOf(entry: InspectionEntry): InspectionEntry[] {
  const conditions = itemConditions(entry)
  return entry.tagNumbers.map((tag, index) => {
    const detail: ItemDetail = { ...itemDetailFor(entry, tag, index), condition: conditions[index] }
    return {
      ...entry,
      id: uid('en_'),
      quantity: 1,
      tagNumbers: [tag],
      acceptedTagNumbers: entry.acceptedTagNumbers?.includes(tag) ? [tag] : [],
      itemDetails: [detail],
      serialNumbers: [detail.serialNumber],
      brand: detail.brand,
      model: detail.model,
      condition: conditions[index],
      conditionBreakdown: undefined,
      photoIds: photosOf([detail]),
      financialRecords: (entry.financialRecords ?? []).filter((record) => record.tagNumber === tag),
      conflictWith: undefined,
    }
  })
}

/** Puts single items back together on one card, in tag order as saving does. */
function cardFrom(base: InspectionEntry, units: InspectionEntry[], updatedAt: number): InspectionEntry {
  const sorted = [...units].sort((a, b) => a.tagNumbers[0].localeCompare(b.tagNumbers[0]))
  const details = sorted.map((unit) => unit.itemDetails![0])
  const counts: Partial<Record<Condition, number>> = {}
  for (const unit of sorted) counts[unit.condition] = (counts[unit.condition] ?? 0) + 1
  const present = CONDITIONS.filter((condition) => counts[condition])
  return {
    ...base,
    quantity: sorted.length,
    tagNumbers: sorted.map((unit) => unit.tagNumbers[0]),
    acceptedTagNumbers: sorted.flatMap((unit) => unit.acceptedTagNumbers ?? []),
    itemDetails: details,
    serialNumbers: details.map((detail) => detail.serialNumber),
    brand: details[0]?.brand ?? '',
    model: details[0]?.model ?? '',
    condition: present.includes(base.condition) ? base.condition : (present[0] ?? base.condition),
    conditionBreakdown: present.length > 1 ? counts : undefined,
    photoIds: photosOf(details),
    financialRecords: sorted.flatMap((unit) => unit.financialRecords ?? []),
    notPresent: false,
    updatedAt,
    syncStatus: 'pending',
  }
}

function logged(before: InspectionEntry, after: InspectionEntry, actorId: string): InspectionEntry {
  return {
    ...after,
    editHistory: [...(before.editHistory ?? []), ...diffEntries(before, after, actorId)].slice(-EDIT_HISTORY_LIMIT),
  }
}

/** Takes some items off a card. A card left empty becomes a sync tombstone. */
async function takeOut(entry: InspectionEntry, tags: Set<string>, actorId: string, now: number): Promise<InspectionEntry[]> {
  const units = unitsOf(entry)
  const leaving = units.filter((unit) => tags.has(unit.tagNumbers[0]))
  const staying = units.filter((unit) => !tags.has(unit.tagNumbers[0]))
  if (staying.length === 0) {
    await db.entries.put({ ...entry, deleted: true, updatedAt: now, syncStatus: 'pending' })
    return leaving
  }
  const rest = cardFrom(entry, staying, now)
  // A photo of the card as a whole, tied to no item, stays with the card.
  const gone = new Set(leaving.flatMap((unit) => unit.photoIds))
  rest.photoIds = [...new Set([...entry.photoIds.filter((id) => !gone.has(id)), ...rest.photoIds])]
  await db.entries.put(logged(entry, rest, actorId))
  return leaving
}

/** Puts items in a room, on the card of their kind when the room has one. */
async function putIn(units: InspectionEntry[], room: Room, actorId: string, now: number, carried = true): Promise<InspectionEntry> {
  const [first] = units
  const name = (entry: InspectionEntry) => (entry.unlistedItemName ?? '').trim().toLowerCase()
  const card = (await db.entries.where('roomId').equals(room.id).toArray()).find(
    (entry) =>
      !entry.deleted &&
      entry.isUnlistedItem === first.isUnlistedItem &&
      (first.isUnlistedItem ? name(entry) === name(first) : entry.assetTypeId === first.assetTypeId),
  )
  // The label is stuck to the asset: it keeps its number in the new room.
  const arriving = carried ? units.map((unit) => ({ ...unit, acceptedTagNumbers: unit.tagNumbers })) : units
  if (card) {
    const joined = cardFrom(card, [...(card.notPresent ? [] : unitsOf(card)), ...arriving], now)
    joined.photoIds = [...new Set([...card.photoIds, ...joined.photoIds])]
    const saved = logged(card, joined, actorId)
    await db.entries.put(saved)
    return saved
  }
  const fresh: InspectionEntry = {
    ...cardFrom(first, arriving, now),
    id: uid('en_'),
    roomId: room.id,
    deleted: false,
    specificPosition: '',
    expectedRoomId: first.expectedRoomId === room.id ? undefined : first.expectedRoomId,
  }
  await db.entries.put(fresh)
  return fresh
}

// ------------------------------------------------------------ writing ------

interface Common {
  exerciseId: string
  date: string
  note?: string
  approvedBy?: string
  actorId: string
}

function checkDate(date: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) || date > today()) {
    throw new AssetEventError('bad-date')
  }
}

function eventBase(opts: Common, kind: AssetEvent['kind'], createdAt: number): AssetEvent {
  return {
    id: uid('ev_'),
    exerciseId: opts.exerciseId,
    kind,
    date: opts.date,
    note: opts.note?.trim() ?? '',
    approvedBy: opts.approvedBy?.trim() ?? '',
    actorId: opts.actorId,
    createdAt,
    updatedAt: createdAt,
    syncStatus: 'pending',
  }
}

function cleanCustodian(custodian: Custodian): Custodian {
  const name = custodian.name.trim().replace(/\s+/g, ' ')
  if (!name) throw new AssetEventError('custodian-required')
  return { name, title: custodian.title?.trim() ?? '', phone: custodian.phone?.trim() ?? '' }
}

/** The live cards holding the chosen tags. */
async function cardsFor(exerciseId: string, tags: string[]): Promise<Array<{ entry: InspectionEntry; tags: string[] }>> {
  const wanted = new Set(tags)
  if (wanted.size === 0) throw new AssetEventError('no-selection')
  const found: Array<{ entry: InspectionEntry; tags: string[] }> = []
  let count = 0
  for (const entry of await db.entries.where('exerciseId').equals(exerciseId).toArray()) {
    if (entry.deleted || entry.notPresent) continue
    const here = entry.tagNumbers.filter((tag) => wanted.has(tag))
    if (here.length > 0) found.push({ entry, tags: here })
    count += here.length
  }
  if (count !== wanted.size) throw new AssetEventError('asset-not-found')
  return found
}

/** Where an asset stood is worked out from its moves in order, so a move or a
 *  disposal cannot be dated before one already recorded. */
async function checkOrder(tags: string[], exerciseId: string, date: string): Promise<void> {
  const events = await db.assetEvents.where('tagNumber').anyOf(tags).toArray()
  const later = events.some(
    (event) =>
      event.exerciseId === exerciseId && ['moved', 'disposed', 'restored'].includes(event.kind) && event.date > date,
  )
  if (later) throw new AssetEventError('out-of-order')
}

const tables = () => [db.rooms, db.assetTypes, db.entries, db.labelPrints, db.assetEvents]

async function nameOf(entry: InspectionEntry): Promise<string> {
  if (entry.isUnlistedItem) return entry.unlistedItemName?.trim() || 'Unlisted item'
  return (entry.assetTypeId ? await db.assetTypes.get(entry.assetTypeId) : undefined)?.name ?? 'Asset'
}

/** Moves tagged assets to another room and writes the move into their history. */
export async function moveAssets(
  opts: Common & { tags: string[]; toRoomId: string; custodian?: Custodian },
): Promise<number> {
  checkDate(opts.date)
  const custodian = opts.custodian ? cleanCustodian(opts.custodian) : undefined
  return db.transaction('rw', tables(), async () => {
    const room = await db.rooms.get(opts.toRoomId)
    if (!room || room.deleted || room.exerciseId !== opts.exerciseId) throw new AssetEventError('room-not-found')
    const cards = await cardsFor(opts.exerciseId, opts.tags)
    if (cards.some(({ entry }) => !entry.roomId)) throw new AssetEventError('building-stays')
    if (cards.some(({ entry }) => entry.roomId === room.id)) throw new AssetEventError('same-room')
    await checkOrder(opts.tags, opts.exerciseId, opts.date)

    const now = Date.now()
    const events: AssetEvent[] = []
    for (const { entry, tags } of cards) {
      const assetName = await nameOf(entry)
      const units = await takeOut(entry, new Set(tags), opts.actorId, now)
      const card = await putIn(units, room, opts.actorId, now)
      await transferPrintedTags(entry.id, card.id, opts.exerciseId, tags)
      for (const tagNumber of tags) {
        const about = { tagNumber, entryId: entry.id, assetName }
        events.push({ ...eventBase(opts, 'moved', now), ...about, fromRoomId: entry.roomId, toRoomId: room.id })
        if (custodian) {
          events.push({ ...eventBase({ ...opts, note: '' }, 'custodian', now + 1), ...about, roomId: room.id, custodian })
        }
      }
    }
    await db.assetEvents.bulkAdd(events)
    return opts.tags.length
  })
}

/** Names who answers for these assets, or with no custodian hands them back to their room's. */
export async function setAssetCustodian(opts: Common & { tags: string[]; custodian?: Custodian }): Promise<number> {
  checkDate(opts.date)
  const custodian = opts.custodian ? cleanCustodian(opts.custodian) : undefined
  return db.transaction('rw', tables(), async () => {
    const now = Date.now()
    const events: AssetEvent[] = []
    for (const { entry, tags } of await cardsFor(opts.exerciseId, opts.tags)) {
      const assetName = await nameOf(entry)
      for (const tagNumber of tags) {
        events.push({ ...eventBase(opts, 'custodian', now), tagNumber, entryId: entry.id, assetName, roomId: entry.roomId, custodian })
      }
    }
    await db.assetEvents.bulkAdd(events)
    return events.length
  })
}

/** Names who answers for a room and everything in it without a custodian of its own. */
export async function setRoomCustodian(opts: Common & { roomId: string; custodian?: Custodian }): Promise<void> {
  checkDate(opts.date)
  const custodian = opts.custodian ? cleanCustodian(opts.custodian) : undefined
  await db.assetEvents.add({ ...eventBase(opts, 'custodian', Date.now()), roomId: opts.roomId, custodian })
}

/** Records wear, damage or a repair, and the condition it left the assets in. */
export async function recordCondition(
  opts: Common & { tags: string[]; condition: Condition; cause: ConditionCause },
): Promise<number> {
  checkDate(opts.date)
  return db.transaction('rw', tables(), async () => {
    const now = Date.now()
    const events: AssetEvent[] = []
    for (const { entry, tags } of await cardsFor(opts.exerciseId, opts.tags)) {
      const assetName = await nameOf(entry)
      const chosen = new Set(tags)
      const mixed = new Set(itemConditions(entry)).size > 1
      const units = unitsOf(entry).map((unit) => {
        const [tagNumber] = unit.tagNumbers
        if (!chosen.has(tagNumber)) return unit
        events.push({
          ...eventBase(opts, 'condition', now),
          tagNumber,
          entryId: entry.id,
          assetName,
          roomId: entry.roomId,
          cause: opts.cause,
          // On a mixed card without item conditions, which one it was is a guess.
          fromCondition:
            mixed && !entry.itemDetails?.find((detail) => detail.tagNumber === tagNumber)?.condition
              ? undefined
              : unit.condition,
          toCondition: opts.condition,
        })
        return { ...unit, condition: opts.condition, itemDetails: [{ ...unit.itemDetails![0], condition: opts.condition }] }
      })
      const after = cardFrom(entry, units, now)
      after.photoIds = [...new Set([...entry.photoIds, ...after.photoIds])]
      await db.entries.put(logged(entry, after, opts.actorId))
    }
    await db.assetEvents.bulkAdd(events)
    return events.length
  })
}

/**
 * Takes assets off the register: sold, donated, burnt and so on. They leave
 * the count of their room, and their last record, costs included, is kept in
 * the event so the history and the disposal report stay complete.
 */
export async function disposeAssets(
  opts: Common & { tags: string[]; method: DisposalMethod; proceeds?: number; recipient?: string; reference?: string },
): Promise<number> {
  checkDate(opts.date)
  return db.transaction('rw', tables(), async () => {
    const cards = await cardsFor(opts.exerciseId, opts.tags)
    await checkOrder(opts.tags, opts.exerciseId, opts.date)
    const now = Date.now()
    const events: AssetEvent[] = []
    for (const { entry, tags } of cards) {
      const assetName = await nameOf(entry)
      for (const unit of await takeOut(entry, new Set(tags), opts.actorId, now)) {
        // Every asset of the card carries a copy, so only the latest edits go along.
        const snapshot = { ...unit, editHistory: (unit.editHistory ?? []).slice(-20) }
        events.push({
          ...eventBase(opts, 'disposed', now),
          tagNumber: snapshot.tagNumbers[0],
          entryId: entry.id,
          assetName,
          roomId: entry.roomId,
          method: opts.method,
          proceeds: opts.proceeds && opts.proceeds > 0 ? opts.proceeds : 0,
          recipient: opts.recipient?.trim() ?? '',
          reference: opts.reference?.trim() ?? '',
          snapshot,
        })
      }
    }
    await db.assetEvents.bulkAdd(events)
    return events.length
  })
}

export interface Registration {
  /** Empty for an item outside the catalog, which then goes by `name`. */
  assetTypeId: string
  name?: string
  roomId: string
  quantity: number
  condition: Condition
  brand?: string
  model?: string
  serialNumber?: string
  custodian?: Custodian
  /** For each asset; needs an approved rate for its category. */
  cost?: number
  /** Photos of what is registered: of the item itself, or of one like the others. */
  photoIds?: string[]
  /** What a photo told about it. */
  details?: Partial<Pick<InspectionEntry, 'itemType' | 'material' | 'colour' | 'additionalFeatures' | 'description' | 'aiAssisted'>>
}

export type NewAsset = Common & Registration

/** A new asset before it is given its place; `opts.date` is when it was acquired. */
function newEntry(opts: Common, item: Omit<Registration, 'roomId'>, type: AssetType | undefined, tag: string, now: number, record?: AssetFinancialRecord): InspectionEntry {
  const detail: ItemDetail = {
    tagNumber: tag,
    brand: item.brand?.trim() ?? '',
    model: item.model?.trim() ?? '',
    serialNumber: item.serialNumber?.trim() ?? '',
    photoIds: item.quantity === 1 ? (item.photoIds ?? []) : [],
    representativePhotoIds: item.quantity === 1 ? [] : (item.photoIds ?? []),
    condition: item.condition,
  }
  return {
    id: uid('en_'),
    exerciseId: opts.exerciseId,
    roomId: '',
    assetTypeId: type?.id ?? null,
    quantity: 1,
    serialNumbers: [detail.serialNumber],
    model: detail.model,
    brand: detail.brand,
    tagNumbers: [tag],
    acceptedTagNumbers: [],
    condition: item.condition,
    photoIds: item.photoIds ?? [],
    itemDetails: [detail],
    remarks: opts.note?.trim() ?? '',
    material: '',
    colour: '',
    itemType: '',
    additionalFeatures: '',
    description: '',
    specificPosition: '',
    ...item.details,
    financialRecords: record ? [record] : [],
    inspectorId: opts.actorId,
    inspectedAt: now,
    isUnlistedItem: !type,
    unlistedItemName: type ? undefined : item.name!.trim(),
    notPresent: false,
    editHistory: [],
    updatedAt: now,
    deleted: false,
    syncStatus: 'pending',
  }
}

/** The figures of a new asset at its approved rate, or none without a cost. */
async function costRecord(opts: Common, type: AssetType, cost: number | undefined, now: number) {
  if (!cost || !(cost > 0)) return undefined
  const org = await db.organizations.get(type.orgId)
  const policy = policyForType(org, type)
  if (!policy) return undefined
  return (tagNumber: string): AssetFinancialRecord => ({
    tagNumber,
    acquisitionDate: opts.date,
    availableForUseDate: opts.date,
    originalCost: cost,
    residualValue: 0,
    ...rateFields(policy),
    openingAccumulatedDepreciation: 0,
    openingBalanceDate: '',
    supplier: '',
    invoiceNumber: '',
    fundingSource: '',
    notes: '',
    updatedAt: now,
    updatedBy: opts.actorId,
  })
}

async function logRegistration(opts: Common, entry: InspectionEntry, tags: string[], custodian: Custodian | undefined, now: number) {
  const assetName = await nameOf(entry)
  await db.assetEvents.bulkAdd(
    tags.flatMap((tagNumber) => {
      const about = { tagNumber, entryId: entry.id, assetName, roomId: entry.roomId }
      const registered: AssetEvent = { ...eventBase(opts, 'registered', now), ...about }
      return custodian ? [registered, { ...eventBase({ ...opts, note: '' }, 'custodian', now + 1), ...about, custodian }] : [registered]
    }),
  )
}

export const registerTables = () => [...tables(), db.floors, db.blocks, db.organizations]

/** Registers new assets in a room, each with a tag of its own. */
export async function registerAssets(opts: Common & Registration): Promise<{ entryId: string; tags: string[] }> {
  checkDate(opts.date)
  if (!Number.isInteger(opts.quantity) || opts.quantity < 1 || opts.quantity > 500) throw new AssetEventError('bad-quantity')
  const custodian = opts.custodian ? cleanCustodian(opts.custodian) : undefined
  return db.transaction('rw', registerTables(), async () => {
    const [type, room] = await Promise.all([db.assetTypes.get(opts.assetTypeId), db.rooms.get(opts.roomId)])
    const name = opts.name?.trim()
    if (type ? isBuildingType(type) : opts.assetTypeId || !name) throw new AssetEventError('asset-not-found')
    const floor = room ? await db.floors.get(room.floorId) : undefined
    if (!room || room.deleted || !floor || room.exerciseId !== opts.exerciseId) throw new AssetEventError('room-not-found')
    const blockId = room.blockId ?? floor.blockId
    const block = blockId ? await db.blocks.get(blockId) : undefined
    const now = Date.now()
    const tags = await allocateTagNumbers({
      roomId: room.id,
      assetCode: type?.code ?? deriveCode(name!),
      floorCode: floor.code,
      roomCode: room.code,
      blockCode: block?.code,
      quantity: opts.quantity,
    })
    const record = type && (await costRecord(opts, type, opts.cost, now))
    const units = tags.map((tag) => newEntry(opts, opts, type, tag, now, record?.(tag)))
    const card = await putIn(units, room, opts.actorId, now, false)
    await logRegistration(opts, card, tags, custodian, now)
    return { entryId: card.id, tags }
  })
}

/** Registers a whole building on its block. The catalog gets a type for it the first time. */
export async function registerBuilding(
  opts: Common & { orgId: string; blockId: string; condition: Condition; custodian?: Custodian; cost?: number },
): Promise<{ entryId: string; tags: string[] }> {
  checkDate(opts.date)
  const custodian = opts.custodian ? cleanCustodian(opts.custodian) : undefined
  return db.transaction('rw', registerTables(), async () => {
    const block = await db.blocks.get(opts.blockId)
    if (!block || block.deleted || block.exerciseId !== opts.exerciseId) throw new AssetEventError('room-not-found')
    const now = Date.now()
    const types = await db.assetTypes.where('orgId').equals(opts.orgId).toArray()
    let type = types.find((candidate) => candidate.active && isBuildingType(candidate))
    if (!type) {
      const codes = new Set(types.map((candidate) => candidate.code))
      type = {
        id: uid('at_'),
        orgId: opts.orgId,
        name: 'Building',
        nameSw: 'Jengo',
        code: ['BLD', 'BLDG', 'BUILD'].find((code) => !codes.has(code)) ?? 'BLDNG',
        category: BUILDING,
        sortOrder: types.length,
        active: true,
        updatedAt: now,
        syncStatus: 'pending',
      }
      await db.assetTypes.add(type)
    }
    const [entries, events] = await Promise.all([
      db.entries.where('exerciseId').equals(opts.exerciseId).toArray(),
      db.assetEvents.where('exerciseId').equals(opts.exerciseId).toArray(),
    ])
    const used = new Set([
      ...entries.filter((entry) => !entry.deleted).flatMap((entry) => entry.tagNumbers),
      ...events.map((event) => event.tagNumber),
    ])
    let seq = 1
    const tagAt = (n: number) => `${type!.code}-${block.code.trim().toUpperCase()}-${String(n).padStart(3, '0')}`
    while (used.has(tagAt(seq))) seq += 1
    const tag = tagAt(seq)
    const record = await costRecord(opts, type, opts.cost, now)
    const entry = { ...newEntry(opts, { ...opts, assetTypeId: type.id, quantity: 1 }, type, tag, now, record?.(tag)), blockId: block.id }
    await db.entries.add(entry)
    await logRegistration(opts, entry, [tag], custodian, now)
    return { entryId: entry.id, tags: [tag] }
  })
}

/** Takes a disposal back and returns the asset to the room it left. */
export async function restoreAsset(opts: Common & { tag: string }): Promise<void> {
  checkDate(opts.date)
  await db.transaction('rw', tables(), async () => {
    const events = (await db.assetEvents.where('tagNumber').equals(opts.tag).toArray()).filter(
      (event) => event.exerciseId === opts.exerciseId,
    )
    const disposal = activeDisposals(events).get(opts.tag)
    if (!disposal?.snapshot) throw new AssetEventError('already-restored')
    if (disposal.date > opts.date) throw new AssetEventError('out-of-order')
    const now = Date.now()
    let card: InspectionEntry
    if (disposal.snapshot.roomId) {
      const room = await db.rooms.get(disposal.snapshot.roomId)
      if (!room || room.deleted) throw new AssetEventError('room-not-found')
      card = await putIn([disposal.snapshot], room, opts.actorId, now)
    } else {
      card = { ...disposal.snapshot, id: uid('en_'), deleted: false, updatedAt: now, syncStatus: 'pending' }
      await db.entries.put(card)
    }
    await transferPrintedTags(disposal.entryId ?? card.id, card.id, opts.exerciseId, [opts.tag])
    await db.assetEvents.add({
      ...eventBase(opts, 'restored', now),
      tagNumber: opts.tag,
      entryId: card.id,
      assetName: disposal.assetName,
      roomId: card.roomId,
    })
  })
}
