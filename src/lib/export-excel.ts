import type * as XLSXTypes from 'xlsx'
import { db } from '../db/db'
import { EDIT_FIELD_LABEL, itemDetailFor } from './entries'
import { activeDisposals, byTime, custodyFrom, disposedAfter } from './asset-events'
import { entryConditionCounts, itemConditions } from './queries'
import { stickersByTag } from './stickers'
import type { AssetEvent, Condition, Custodian, DisposalMethod, InspectionEntry } from '../types'
import { CONDITIONS } from '../types'
import { calculateDepreciation, financialRecordFor, fullyDepreciated } from './depreciation'
import type { AssetFinancialRecord } from '../types'

const CONDITION_LABEL: Record<Condition, string> = {
  G: 'Good',
  F: 'Fair',
  P: 'Poor',
  U: 'Unserviceable',
}

/** Unserviceable first — that is the order a maintenance team acts on. */
const CONDITION_PRIORITY: Record<Condition, number> = { U: 1, P: 2, F: 3, G: 4 }

const METHOD_LABEL: Record<string, string> = {
  diminishing_balance: 'Diminishing balance',
  straight_line: 'Straight line',
}

function methodLabel(record: AssetFinancialRecord | undefined): string {
  return record ? (METHOD_LABEL[record.depreciationMethod] ?? record.depreciationMethod) : ''
}

const METHOD_OF_DISPOSAL: Record<DisposalMethod, string> = {
  sold: 'Sold',
  donated: 'Donated / charity',
  burnt: 'Written off: destroyed by fire',
  worn: 'Written off: worn out',
  lost: 'Written off: lost or stolen',
  other: 'Written off: other reason',
}

const CAUSE_LABEL = { wear: 'Worn', damage: 'Damaged', fire: 'Damaged by fire', repair: 'Repaired', other: 'Condition changed' }

function personLabel(custodian: Custodian | undefined): string {
  return [custodian?.name, custodian?.title].filter(Boolean).join(', ')
}

function eventLabel(event: AssetEvent): string {
  if (event.kind === 'registered') return 'Registered'
  if (event.kind === 'moved') return event.correction ? 'Location corrected' : 'Moved'
  if (event.kind === 'custodian') return event.custodian ? 'Custodian assigned' : 'Custodian ended'
  if (event.kind === 'condition') return CAUSE_LABEL[event.cause ?? 'other']
  if (event.kind === 'restored') return 'Disposal reversed'
  return `Disposed: ${METHOD_OF_DISPOSAL[event.method ?? 'other']}`
}

const MONTH_END_LABEL = [
  '', '31 January', '28/29 February', '31 March', '30 April', '31 May', '30 June',
  '31 July', '31 August', '30 September', '31 October', '30 November', '31 December',
]

export type ReportKind = 'register' | 'depreciation' | 'rooms' | 'condition' | 'variance' | 'tags' | 'history' | 'disposals' | 'editlog'

export interface ReportBundle {
  meta: {
    organization: string
    address: string
    exercise: string
    date: string
    approvedBy: string
    teamLeader: string
    generatedAt: string
    /** Date the accounting columns are stated as at. */
    asOfDate: string
    fiscalYearEnd: string
  }
  summary: Array<Record<string, string | number>>
  register: Array<Record<string, string | number>>
  depreciation: Array<Record<string, string | number>>
  rooms: Array<Record<string, string | number>>
  roomTotals: Array<Record<string, string | number>>
  condition: Array<Record<string, string | number>>
  variance: Array<Record<string, string | number>>
  tags: Array<Record<string, string | number>>
  /** Movements, custodians, condition changes and disposals, newest first. */
  history: Array<Record<string, string | number>>
  disposals: Array<Record<string, string | number>>
  editLog: Array<Record<string, string | number>>
}

function fmtDate(ts: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * The edit log stores raw model values ("G", "true") so it can be shown in either
 * language; the spreadsheet is English, so they are expanded here.
 */
function logValue(field: string, value: string): string {
  if (!value) return ''
  if (field === 'condition') return CONDITION_LABEL[value as Condition] ?? value
  if (field === 'notPresent') return value === 'true' ? 'Yes' : 'No'
  return value
}

function conditionSummary(entry: InspectionEntry): string {
  const counts = entryConditionCounts(entry)
  const parts = CONDITIONS.filter((c) => (counts[c] ?? 0) > 0).map((c) => `${counts[c]} ${CONDITION_LABEL[c]}`)
  return parts.join(', ')
}

/** Pulls everything the reports need and shapes the rows for each sheet. */
export async function buildReportBundle(
  exerciseId: string,
  options?: { asOfDate?: string },
): Promise<ReportBundle> {
  const [exercise, blocks, floors, rooms, assetTypes, inspectors, entriesRaw, signoffs, orgs, events, stickers] = await Promise.all([
    db.exercises.get(exerciseId),
    db.blocks.where('exerciseId').equals(exerciseId).toArray().then((rows) => rows.filter((block) => !block.deleted)),
    db.floors
      .where('exerciseId')
      .equals(exerciseId)
      .toArray()
      .then((rows) => rows.filter((floor) => !floor.deleted)),
    db.rooms
      .where('exerciseId')
      .equals(exerciseId)
      .toArray()
      .then((rows) => rows.filter((room) => !room.deleted)),
    db.assetTypes.toArray(),
    db.inspectors.toArray(),
    db.entries.where('exerciseId').equals(exerciseId).toArray(),
    db.signoffs.where('exerciseId').equals(exerciseId).toArray(),
    db.organizations.toArray(),
    db.assetEvents.where('exerciseId').equals(exerciseId).toArray(),
    stickersByTag(exerciseId),
  ])
  const custody = custodyFrom(events)

  const org = orgs.find((o) => o.id === exercise?.orgId)
  // Counting happened on the exercise date; the accounts are read at a
  // reporting date, which is normally a year end. An explicit option wins,
  // then the saved reporting date, then the exercise date.
  const asOfDate = options?.asOfDate || exercise?.reportingDate || exercise?.date || ''
  const fiscalYearEndMonth = org?.fiscalYearEndMonth ?? 12
  const blockById = new Map(blocks.map((b) => [b.id, b]))
  const floorById = new Map(floors.map((f) => [f.id, f]))
  const roomById = new Map(rooms.map((r) => [r.id, r]))
  const typeById = new Map(assetTypes.map((a) => [a.id, a]))
  const whoById = new Map(inspectors.map((i) => [i.id, i]))
  const signoffByRoom = new Map(signoffs.filter((s) => !s.deleted).map((s) => [s.roomId, s]))
  const entries = entriesRaw.filter((e) => !e.deleted)

  const locationOf = (roomId: string) => {
    const room = roomById.get(roomId)
    const floor = room ? floorById.get(room.floorId) : undefined
    const effectiveBlockId = room?.blockId ?? floor?.blockId
    const block = effectiveBlockId ? blockById.get(effectiveBlockId) : undefined
    return {
      blockName: block?.name ?? '',
      blockCode: block?.code ?? '',
      blockOrder: block?.sortOrder ?? 99,
      floorName: floor?.name ?? '',
      floorCode: floor?.code ?? '',
      floorOrder: floor?.sortOrder ?? 99,
      roomName: room?.name ?? '',
      roomCode: room?.code ?? '',
      roomOrder: room?.sortOrder ?? 99,
    }
  }

  /** A building stands in no room, only on its own block. */
  const placeOf = (entry: InspectionEntry) => {
    const place = locationOf(entry.roomId)
    const block = entry.blockId ? blockById.get(entry.blockId) : undefined
    return block ? { ...place, blockName: block.name, blockCode: block.code, blockOrder: block.sortOrder } : place
  }

  const sorted = [...entries].sort((a, b) => {
    const la = placeOf(a)
    const lb = placeOf(b)
    if (la.blockOrder !== lb.blockOrder) return la.blockOrder - lb.blockOrder
    if (la.floorOrder !== lb.floorOrder) return la.floorOrder - lb.floorOrder
    if (la.roomOrder !== lb.roomOrder) return la.roomOrder - lb.roomOrder
    return (a.tagNumbers[0] ?? '').localeCompare(b.tagNumbers[0] ?? '')
  })

  const nameOf = (e: InspectionEntry) =>
    e.isUnlistedItem ? (e.unlistedItemName ?? 'Unlisted item') : (typeById.get(e.assetTypeId ?? '')?.name ?? 'Unknown')

  const detailSummary = (e: InspectionEntry, field: 'brand' | 'model' | 'serialNumber') =>
    [...new Set(e.tagNumbers.map((tag, index) => itemDetailFor(e, tag, index)[field]).filter(Boolean))].join(', ')

  // --- Fixed assets register: one row per tagged item ---------------------
  const register: Array<Record<string, string | number>> = []
  for (const e of sorted) {
    if (e.notPresent || e.quantity === 0) continue
    const loc = placeOf(e)
    const at = typeById.get(e.assetTypeId ?? '')
    const perItem = itemConditions(e)
    const tags = e.tagNumbers.length > 0 ? e.tagNumbers : Array.from({ length: e.quantity }, () => '')

    tags.forEach((tag, i) => {
      const detail = itemDetailFor(e, tag, i)
      const finance = financialRecordFor(e, tag)
      const depreciation = calculateDepreciation(finance, asOfDate, fiscalYearEndMonth)
      register.push({
        'Tag Number': tag,
        'Sticker Number': stickers.get(tag)?.code ?? '',
        'Asset Description': nameOf(e),
        'Asset Code': e.isUnlistedItem ? 'UNLISTED' : (at?.code ?? ''),
        Category: e.isUnlistedItem ? 'Unlisted' : (at?.category ?? ''),
        Block: loc.blockName,
        Floor: loc.floorName,
        Room: loc.roomName,
        Custodian: personLabel(custody.of(tag, e.roomId)),
        'Serial Number': detail.serialNumber || 'N/A',
        Brand: detail.brand,
        Model: detail.model,
        Condition: CONDITION_LABEL[perItem[i] ?? e.condition],
        'Acquisition Date': finance?.acquisitionDate ?? '',
        'Available for Use': finance?.availableForUseDate ?? '',
        'Original Cost (TZS)': finance?.originalCost ?? '',
        'Residual Value (TZS)': finance?.residualValue ?? '',
        'Useful Life (Years)': finance?.usefulLifeMonths ? finance.usefulLifeMonths / 12 : '',
        'Annual Rate (%)': finance && finance.depreciationMethod !== 'straight_line' ? finance.annualDepreciationRate : '',
        'Depreciation Method': methodLabel(finance),
        'Accumulated Depreciation (TZS)': depreciation.complete ? Math.round(depreciation.accumulatedDepreciation * 100) / 100 : '',
        'Net Book Value (TZS)': depreciation.complete ? Math.round(depreciation.carryingAmount * 100) / 100 : '',
        'Valued As At': finance ? asOfDate : '',
        'Item Type': e.itemType ?? '',
        Material: e.material ?? '',
        Colour: e.colour ?? '',
        Description: e.description ?? '',
        'Additional Features': e.additionalFeatures ?? '',
        'Position in Room': e.specificPosition ?? '',
        'Qty in Entry': e.quantity,
        Photos: new Set([...detail.photoIds, ...detail.representativePhotoIds]).size,
        'AI Assisted': e.aiAssisted ? 'Yes' : '',
        Inspector: whoById.get(e.inspectorId)?.name ?? '',
        'Inspected At': fmtDate(e.inspectedAt),
        Remarks: e.remarks,
      })
    })
  }

  // --- Depreciation schedule: one accounting row per tagged asset ---------
  const depreciation: Array<Record<string, string | number>> = []
  const held = [
    ...sorted.map((entry) => ({ entry, disposal: undefined })),
    ...disposedAfter(events, asOfDate),
  ]
  for (const { entry: e, disposal } of held) {
    if (e.notPresent || e.quantity === 0) continue
    const loc = placeOf(e)
    e.tagNumbers.forEach((tag, index) => {
      const detail = itemDetailFor(e, tag, index)
      const finance = financialRecordFor(e, tag)
      const result = calculateDepreciation(finance, asOfDate, fiscalYearEndMonth)
      depreciation.push({
        'Tag Number': tag,
        'Asset Description': nameOf(e),
        Category: e.isUnlistedItem ? 'Unlisted' : (typeById.get(e.assetTypeId ?? '')?.category ?? ''),
        Block: loc.blockName,
        Floor: loc.floorName,
        Room: loc.roomName,
        'Serial Number': detail.serialNumber,
        'Acquisition Date': finance?.acquisitionDate ?? '',
        'Available for Use': finance?.availableForUseDate ?? '',
        'Original Cost (TZS)': finance?.originalCost ?? '',
        'Residual Value (TZS)': finance?.residualValue ?? '',
        'Useful Life (Years)': finance?.usefulLifeMonths ? finance.usefulLifeMonths / 12 : '',
        'Annual Rate (%)': finance && finance.depreciationMethod !== 'straight_line' ? finance.annualDepreciationRate : '',
        Method: methodLabel(finance),
        'Opening Accumulated Depreciation (TZS)': finance?.openingAccumulatedDepreciation ?? '',
        'Opening Balance Date': finance?.openingBalanceDate ?? '',
        'Current Period Depreciation (TZS)': result.complete ? Math.round(result.currentPeriodDepreciation * 100) / 100 : '',
        'Accumulated Depreciation (TZS)': result.complete ? Math.round(result.accumulatedDepreciation * 100) / 100 : '',
        'Net Book Value (TZS)': result.complete ? Math.round(result.carryingAmount * 100) / 100 : '',
        'As At': asOfDate,
        Supplier: finance?.supplier ?? '',
        'Invoice / Reference': finance?.invoiceNumber ?? '',
        'Funding Source': finance?.fundingSource ?? '',
        Status: result.complete ? 'Complete' : 'Financial details missing',
        'Fully Depreciated': fullyDepreciated(finance, asOfDate) ? 'Yes' : '',
        'Disposed On': disposal?.date ?? '',
        Notes: finance?.notes ?? '',
      })
    })
  }

  // --- Room-by-room summary ----------------------------------------------
  const roomRows: Array<Record<string, string | number>> = []
  const roomTotals: Array<Record<string, string | number>> = []
  const orderedRooms = [...rooms].sort((a, b) => {
    const fa = floorById.get(a.floorId)?.sortOrder ?? 99
    const fb = floorById.get(b.floorId)?.sortOrder ?? 99
    return fa !== fb ? fa - fb : a.sortOrder - b.sortOrder
  })

  for (const room of orderedRooms) {
    const loc = locationOf(room.id)
    const roomEntries = sorted.filter((e) => e.roomId === room.id)
    const signoff = signoffByRoom.get(room.id)

    for (const e of roomEntries) {
      roomRows.push({
        Block: loc.blockName,
        Floor: loc.floorName,
        Room: room.name,
        Item: nameOf(e),
        Quantity: e.notPresent ? 0 : e.quantity,
        Condition: e.notPresent ? 'Not present' : conditionSummary(e),
        'Tag Numbers': e.tagNumbers.join(', '),
        'Serial Numbers': detailSummary(e, 'serialNumber'),
        Brand: detailSummary(e, 'brand'),
        Model: detailSummary(e, 'model'),
        'Item Type': e.itemType ?? '',
        Material: e.material ?? '',
        Colour: e.colour ?? '',
        Description: e.description ?? '',
        'Additional Features': e.additionalFeatures ?? '',
        'Position in Room': e.specificPosition ?? '',
        Photos: e.photoIds.length,
        'AI Assisted': e.aiAssisted ? 'Yes' : '',
        'Belongs In': e.expectedRoomId ? (roomById.get(e.expectedRoomId)?.name ?? '') : '',
        Edits: (e.editHistory ?? []).length,
        Remarks: e.remarks,
        Inspector: whoById.get(e.inspectorId)?.name ?? '',
      })
    }

    const found = roomEntries.filter((e) => !e.notPresent).reduce((n, e) => n + e.quantity, 0)
    roomTotals.push({
      Block: loc.blockName,
      Floor: loc.floorName,
      Room: room.name,
      'Room Code': room.code,
      'Item Types Checked': new Set(roomEntries.filter((e) => !e.isUnlistedItem).map((e) => e.assetTypeId)).size,
      'Items Found': found,
      'Tags Issued': roomEntries.reduce((n, e) => n + e.tagNumbers.length, 0),
      'Not Present': roomEntries.filter((e) => e.notPresent).length,
      Unlisted: roomEntries.filter((e) => e.isUnlistedItem).length,
      Status: signoff ? 'Signed off' : roomEntries.length > 0 ? 'In progress' : 'Not started',
      'Signed Off By': signoff ? (whoById.get(signoff.inspectorId)?.name ?? '') : '',
      'Signed At': signoff ? fmtDate(signoff.signedAt) : '',
      'Sign-off Notes': signoff?.notes ?? '',
    })
  }

  // --- Condition report: anything not Good, worst first -------------------
  const condition: Array<Record<string, string | number>> = []
  for (const e of sorted) {
    if (e.notPresent) continue
    const counts = entryConditionCounts(e)
    const loc = placeOf(e)
    for (const c of CONDITIONS) {
      const n = counts[c] ?? 0
      if (n === 0 || c === 'G') continue
      condition.push({
        Priority: CONDITION_PRIORITY[c],
        Condition: CONDITION_LABEL[c],
        Quantity: n,
        Item: nameOf(e),
        Block: loc.blockName,
        Floor: loc.floorName,
        Room: loc.roomName,
        'Tag Numbers': e.tagNumbers.join(', '),
        'Serial Numbers': detailSummary(e, 'serialNumber'),
        Brand: detailSummary(e, 'brand'),
        Model: detailSummary(e, 'model'),
        'Position in Room': e.specificPosition ?? '',
        'Item Type': e.itemType ?? '',
        Material: e.material ?? '',
        Colour: e.colour ?? '',
        Description: e.description ?? '',
        'Additional Features': e.additionalFeatures ?? '',
        Photos: e.photoIds.length,
        'AI Assisted': e.aiAssisted ? 'Yes' : '',
        Remarks: e.remarks,
        Inspector: whoById.get(e.inspectorId)?.name ?? '',
        'Inspected At': fmtDate(e.inspectedAt),
      })
    }
  }
  condition.sort((a, b) => Number(a.Priority) - Number(b.Priority))

  // --- Variance report: expected-but-missing, plus unlisted finds ---------
  const variance: Array<Record<string, string | number>> = []
  for (const e of sorted) {
    const loc = placeOf(e)
    if (e.notPresent) {
      variance.push({
        Type: 'Expected but not found',
        Item: nameOf(e),
        Block: loc.blockName,
        Floor: loc.floorName,
        Room: loc.roomName,
        Quantity: 0,
        'Belongs In': '',
        Remarks: e.remarks,
        Inspector: whoById.get(e.inspectorId)?.name ?? '',
        'Recorded At': fmtDate(e.inspectedAt),
      })
    } else if (e.expectedRoomId && e.expectedRoomId !== e.roomId) {
      // Found somewhere it does not belong: an actionable row, because
      // someone has to carry it back.
      const home = roomById.get(e.expectedRoomId)
      const homeFloor = home ? floorById.get(home.floorId) : undefined
      variance.push({
        Type: 'Found in the wrong room',
        Item: nameOf(e),
        Block: loc.blockName,
        Floor: loc.floorName,
        Room: loc.roomName,
        Quantity: e.quantity,
        'Belongs In': home ? `${homeFloor?.name ?? ''} / ${home.name}` : e.expectedRoomId,
        Remarks: e.remarks,
        Inspector: whoById.get(e.inspectorId)?.name ?? '',
        'Recorded At': fmtDate(e.inspectedAt),
      })
    } else if (e.isUnlistedItem) {
      variance.push({
        Type: 'Unlisted item found',
        Item: nameOf(e),
        Block: loc.blockName,
        Floor: loc.floorName,
        Room: loc.roomName,
        Quantity: e.quantity,
        'Belongs In': '',
        Remarks: e.remarks,
        Inspector: whoById.get(e.inspectorId)?.name ?? '',
        'Recorded At': fmtDate(e.inspectedAt),
      })
    }
  }

  // Rooms never visited are a variance too: nothing was recorded at all.
  for (const room of orderedRooms) {
    const loc = locationOf(room.id)
    if (!sorted.some((e) => e.roomId === room.id)) {
      variance.push({
        Type: 'Room not inspected',
        Item: '',
        Block: loc.blockName,
        Floor: loc.floorName,
        Room: room.name,
        Quantity: 0,
        'Belongs In': '',
        Remarks: '',
        Inspector: '',
        'Recorded At': '',
      })
    }
  }

  // --- Tag register -------------------------------------------------------
  const tags: Array<Record<string, string | number>> = []
  for (const e of sorted) {
    const loc = placeOf(e)
    e.tagNumbers.forEach((tag, i) => {
      const detail = itemDetailFor(e, tag, i)
      tags.push({
        'Tag Number': tag,
        'Asset Description': nameOf(e),
        Block: loc.blockName,
        Floor: loc.floorName,
        Room: loc.roomName,
        'Serial Number': detail.serialNumber,
        Brand: detail.brand,
        Model: detail.model,
        Condition: CONDITION_LABEL[e.condition],
        'Issued At': fmtDate(e.inspectedAt),
        Printed: '',
      })
    })
  }
  tags.sort((a, b) => String(a['Tag Number']).localeCompare(String(b['Tag Number'])))

  // --- Edit log: every field changed after an item was first recorded --------
  const editRows: Array<{ ts: number; row: Record<string, string | number> }> = []
  for (const e of sorted) {
    const loc = placeOf(e)
    for (const h of e.editHistory ?? []) {
      editRows.push({
        ts: h.editedAt,
        row: {
          'Edited At': fmtDate(h.editedAt),
          'Edited By': whoById.get(h.editedBy)?.name ?? '',
          Field: EDIT_FIELD_LABEL[h.field] ?? h.field,
          'Old Value': logValue(h.field, h.oldValue),
          'New Value': logValue(h.field, h.newValue),
          Item: nameOf(e),
          Block: loc.blockName,
          Floor: loc.floorName,
          Room: loc.roomName,
          'Tag Numbers': e.tagNumbers.join(', '),
          'Serial Numbers': e.serialNumbers.join(', '),
        },
      })
    }
  }
  // Newest first, sorted on the raw timestamp so same-minute edits keep their order.
  editRows.sort((a, b) => b.ts - a.ts)
  const editLog = editRows.map((r) => r.row)

  // --- History of the assets ----------------------------------------------
  const roomLabel = (id?: string) => {
    if (!id) return ''
    const loc = locationOf(id)
    return [loc.blockName, loc.floorName, loc.roomName].filter(Boolean).join(' / ')
  }
  const history = [...events].sort(byTime).reverse().map((event) => ({
    Date: event.date,
    'Tag Number': event.tagNumber ?? '',
    'Asset Description': event.tagNumber ? (event.assetName ?? '') : 'Whole room',
    Event: eventLabel(event),
    'From Room': roomLabel(event.fromRoomId),
    'To Room': roomLabel(event.toRoomId),
    Room: roomLabel(event.roomId),
    Custodian: personLabel(event.custodian),
    'Condition Before': event.fromCondition ? CONDITION_LABEL[event.fromCondition] : '',
    'Condition After': event.toCondition ? CONDITION_LABEL[event.toCondition] : '',
    'Received By / Buyer': event.recipient ?? '',
    'Proceeds (TZS)': event.proceeds || '',
    Reference: event.reference ?? '',
    'Approved By': event.approvedBy,
    Notes: event.note,
    'Recorded By': whoById.get(event.actorId)?.name ?? '',
    'Recorded At': fmtDate(event.createdAt),
  }))

  const round = (value: number) => Math.round(value * 100) / 100
  const disposals = [...activeDisposals(events).values()].sort(byTime).reverse().map((event) => {
    const finance = event.snapshot && event.tagNumber ? financialRecordFor(event.snapshot, event.tagNumber) : undefined
    // Depreciation stops on the day the asset left.
    const result = calculateDepreciation(finance, event.date, fiscalYearEndMonth)
    return {
      'Disposal Date': event.date,
      'Tag Number': event.tagNumber ?? '',
      'Asset Description': event.assetName ?? '',
      Category: typeById.get(event.snapshot?.assetTypeId ?? '')?.category ?? '',
      Method: METHOD_OF_DISPOSAL[event.method ?? 'other'],
      'Last Room': roomLabel(event.roomId),
      'Received By / Buyer': event.recipient ?? '',
      Reference: event.reference ?? '',
      'Approved By': event.approvedBy,
      'Original Cost (TZS)': finance?.originalCost ?? '',
      'Accumulated Depreciation (TZS)': result.complete ? round(result.accumulatedDepreciation) : '',
      'Net Book Value (TZS)': result.complete ? round(result.carryingAmount) : '',
      'Proceeds (TZS)': event.proceeds ?? 0,
      'Gain / Loss (TZS)': result.complete ? round((event.proceeds ?? 0) - result.carryingAmount) : '',
      Notes: event.note,
      'Recorded By': whoById.get(event.actorId)?.name ?? '',
    }
  })

  const conditionTotals = entries.reduce(
    (acc, e) => {
      const counts = entryConditionCounts(e)
      for (const c of CONDITIONS) acc[c] += counts[c] ?? 0
      return acc
    },
    { G: 0, F: 0, P: 0, U: 0 } as Record<Condition, number>,
  )

  const summary: Array<Record<string, string | number>> = [
    { Metric: 'Organization', Value: org?.name ?? '' },
    { Metric: 'Address', Value: org?.address ?? '' },
    { Metric: 'Exercise', Value: exercise?.name ?? '' },
    { Metric: 'Exercise date', Value: exercise?.date ?? '' },
    { Metric: 'Accounting figures as at', Value: asOfDate },
    { Metric: 'Financial year ends', Value: MONTH_END_LABEL[fiscalYearEndMonth] ?? '31 December' },
    { Metric: 'Team leader', Value: whoById.get(exercise?.teamLeaderId ?? '')?.name ?? '' },
    { Metric: 'Approval authority', Value: exercise?.approvedBy ?? '' },
    { Metric: 'Report generated', Value: fmtDate(Date.now()) },
    { Metric: 'Blocks', Value: blocks.length },
    { Metric: 'Floors', Value: floors.length },
    { Metric: 'Rooms', Value: rooms.length },
    { Metric: 'Rooms signed off', Value: signoffByRoom.size },
    { Metric: 'Asset types in catalog', Value: assetTypes.filter((a) => a.active).length },
    { Metric: 'Items counted', Value: entries.filter((e) => !e.notPresent).reduce((n, e) => n + e.quantity, 0) },
    { Metric: 'Tags issued', Value: tags.length },
    { Metric: 'Assets with financial details', Value: depreciation.filter((row) => row.Status === 'Complete').length },
    { Metric: 'Total historical cost (TZS)', Value: depreciation.reduce((sum, row) => sum + Number(row['Original Cost (TZS)'] || 0), 0) },
    { Metric: 'Total net book value (TZS)', Value: depreciation.reduce((sum, row) => sum + Number(row['Net Book Value (TZS)'] || 0), 0) },
    { Metric: 'Photos attached', Value: entries.reduce((n, e) => n + e.photoIds.length, 0) },
    { Metric: 'Good', Value: conditionTotals.G },
    { Metric: 'Fair', Value: conditionTotals.F },
    { Metric: 'Poor', Value: conditionTotals.P },
    { Metric: 'Unserviceable', Value: conditionTotals.U },
    { Metric: 'Expected but not found', Value: entries.filter((e) => e.notPresent).length },
    { Metric: 'Unlisted items found', Value: entries.filter((e) => e.isUnlistedItem).length },
    { Metric: 'Entries pre-filled by photo recognition', Value: entries.filter((e) => e.aiAssisted).length },
    { Metric: 'Assets disposed', Value: disposals.length },
    { Metric: 'Field changes logged', Value: editLog.length },
  ]

  return {
    meta: {
      organization: org?.name ?? '',
      address: org?.address ?? '',
      exercise: exercise?.name ?? '',
      date: exercise?.date ?? '',
      approvedBy: exercise?.approvedBy ?? '',
      teamLeader: whoById.get(exercise?.teamLeaderId ?? '')?.name ?? '',
      generatedAt: fmtDate(Date.now()),
      asOfDate,
      fiscalYearEnd: MONTH_END_LABEL[fiscalYearEndMonth] ?? '31 December',
    },
    summary,
    register,
    depreciation,
    rooms: roomRows,
    roomTotals,
    condition,
    variance,
    tags,
    history,
    disposals,
    editLog,
  }
}

/**
 * SheetJS is ~430 KB — a third of the bundle — and only ever runs when someone
 * taps Export, so it is loaded on demand. The service worker still precaches the
 * chunk, so exporting keeps working with no signal.
 */
let xlsxPromise: Promise<typeof XLSXTypes> | null = null
function loadXlsx(): Promise<typeof XLSXTypes> {
  xlsxPromise ??= import('xlsx')
  return xlsxPromise
}

function sheetFrom(XLSX: typeof XLSXTypes, rows: Array<Record<string, string | number>>, placeholder: string): XLSXTypes.WorkSheet {
  if (rows.length === 0) return XLSX.utils.aoa_to_sheet([[placeholder]])
  const ws = XLSX.utils.json_to_sheet(rows)
  const headers = Object.keys(rows[0])
  ws['!cols'] = headers.map((h) => {
    const longest = rows.reduce((max, r) => Math.max(max, String(r[h] ?? '').length), h.length)
    return { wch: Math.min(42, Math.max(10, longest + 2)) }
  })
  ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: headers.length - 1 } }) }
  ws['!freeze'] = { xSplit: '0', ySplit: '1' }
  return ws
}

function fileName(bundle: ReportBundle, suffix: string): string {
  const org = (bundle.meta.organization || 'Organization').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '')
  const date = bundle.meta.date || new Date().toISOString().slice(0, 10)
  return `${org}-${suffix}-${date}.xlsx`
}

const SHEETS: Record<ReportKind, { name: string; suffix: string }> = {
  register: { name: 'Fixed Assets Register', suffix: 'Assets-Register' },
  depreciation: { name: 'Depreciation Schedule', suffix: 'Depreciation-Schedule' },
  rooms: { name: 'Room Summary', suffix: 'Room-Summary' },
  condition: { name: 'Condition Report', suffix: 'Condition-Report' },
  variance: { name: 'Variance Report', suffix: 'Variance-Report' },
  tags: { name: 'Tag Register', suffix: 'Tag-Register' },
  history: { name: 'Asset History', suffix: 'Asset-History' },
  disposals: { name: 'Disposals', suffix: 'Disposals' },
  editlog: { name: 'Edit Log', suffix: 'Edit-Log' },
}

/** Downloads a single report as its own workbook. */
export async function exportReport(
  exerciseId: string,
  kind: ReportKind,
  options?: { asOfDate?: string },
): Promise<number> {
  const [XLSX, bundle] = await Promise.all([loadXlsx(), buildReportBundle(exerciseId, options)])
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, sheetFrom(XLSX, bundle.summary, 'No data'), 'Summary')

  const rows =
    kind === 'register'
      ? bundle.register
      : kind === 'depreciation'
        ? bundle.depreciation
      : kind === 'rooms'
        ? bundle.rooms
        : kind === 'condition'
          ? bundle.condition
          : kind === 'variance'
            ? bundle.variance
            : kind === 'tags'
              ? bundle.tags
              : kind === 'history'
                ? bundle.history
                : kind === 'disposals'
                  ? bundle.disposals
                  : bundle.editLog

  const placeholder = kind === 'editlog' ? 'No edits recorded' : 'Nothing recorded yet'
  XLSX.utils.book_append_sheet(wb, sheetFrom(XLSX, rows, placeholder), SHEETS[kind].name)
  if (kind === 'rooms') {
    XLSX.utils.book_append_sheet(wb, sheetFrom(XLSX, bundle.roomTotals, 'No rooms'), 'Room Totals')
  }
  XLSX.writeFile(wb, fileName(bundle, SHEETS[kind].suffix))
  return rows.length
}

/** Downloads every report as one multi-sheet workbook. */
export async function exportFullWorkbook(exerciseId: string, options?: { asOfDate?: string }): Promise<number> {
  const [XLSX, bundle] = await Promise.all([loadXlsx(), buildReportBundle(exerciseId, options)])
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, sheetFrom(XLSX, bundle.summary, 'No data'), 'Summary')
  XLSX.utils.book_append_sheet(wb, sheetFrom(XLSX, bundle.register, 'Nothing recorded yet'), 'Fixed Assets Register')
  XLSX.utils.book_append_sheet(wb, sheetFrom(XLSX, bundle.depreciation, 'Nothing recorded yet'), 'Depreciation Schedule')
  XLSX.utils.book_append_sheet(wb, sheetFrom(XLSX, bundle.rooms, 'Nothing recorded yet'), 'Room Summary')
  XLSX.utils.book_append_sheet(wb, sheetFrom(XLSX, bundle.roomTotals, 'No rooms'), 'Room Totals')
  XLSX.utils.book_append_sheet(wb, sheetFrom(XLSX, bundle.condition, 'No items need attention'), 'Condition Report')
  XLSX.utils.book_append_sheet(wb, sheetFrom(XLSX, bundle.variance, 'No variances'), 'Variance Report')
  XLSX.utils.book_append_sheet(wb, sheetFrom(XLSX, bundle.tags, 'No tags issued'), 'Tag Register')
  XLSX.utils.book_append_sheet(wb, sheetFrom(XLSX, bundle.history, 'No events recorded'), 'Asset History')
  XLSX.utils.book_append_sheet(wb, sheetFrom(XLSX, bundle.disposals, 'No disposals'), 'Disposals')
  XLSX.utils.book_append_sheet(wb, sheetFrom(XLSX, bundle.editLog, 'No edits recorded'), 'Edit Log')
  XLSX.writeFile(wb, fileName(bundle, 'Verification-Workbook'))
  return bundle.register.length
}
