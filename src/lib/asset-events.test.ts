import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '../db/db'
import { resetDb, seedFixture, type Fixture } from '../test/fixtures'
import {
  activeDisposals,
  assetTimeline,
  custodyFrom,
  disposeAssets,
  locateAsset,
  moveAssets,
  recordCondition,
  registerAssets,
  registerBuilding,
  restoreAsset,
  setAssetCustodian,
  setRoomCustodian,
} from './asset-events'
import { SUGGESTED_POLICIES } from './categories'
import { calculateDepreciation, fullyDepreciated, saveFinancialRecords } from './depreciation'
import { deleteEntry, moveEntriesToRoom, planRoomTagNames, retagRoomEntries, saveEntry } from './entries'
import { buildReportBundle } from './export-excel'
import { setLabelsPrinted } from './label-prints'
import { collectLabels } from './labels'
import { itemConditions, loadFloorProgress } from './queries'
import type { AssetType, InspectionEntry, Room } from '../types'

let fx: Fixture

beforeEach(async () => {
  await resetDb()
  fx = await seedFixture()
})

function record(assetType: AssetType, room: Room, quantity: number, extra = {}) {
  return saveEntry({
    exerciseId: fx.exercise.id,
    room,
    floor: fx.floor,
    assetType,
    isUnlistedItem: false,
    quantity,
    serialNumbers: [],
    model: '',
    brand: '',
    condition: 'G',
    remarks: '',
    inspectorId: fx.inspector.id,
    notPresent: false,
    ...extra,
  })
}

const base = (date = '2026-11-20') => ({ exerciseId: fx.exercise.id, date, actorId: fx.inspector.id })
const live = async () => (await db.entries.toArray()).filter((entry) => !entry.deleted)
const inRoom = async (room: Room) => (await live()).filter((entry) => entry.roomId === room.id)
const events = () => db.assetEvents.toArray()
const cost = (entry: InspectionEntry, tagNumber: string) =>
  saveFinancialRecords(
    entry,
    [
      {
        tagNumber,
        acquisitionDate: '2025-01-01',
        availableForUseDate: '2025-01-01',
        originalCost: 100_000,
        residualValue: 0,
        usefulLifeMonths: 96,
        annualDepreciationRate: 12.5,
        depreciationMethod: 'straight_line',
        openingAccumulatedDepreciation: 0,
        openingBalanceDate: '',
        supplier: '',
        invoiceNumber: '',
        fundingSource: '',
        notes: '',
        updatedAt: Date.now(),
        updatedBy: fx.inspector.id,
      } as never,
    ],
    fx.inspector.id,
  )

describe('moving assets', () => {
  it('takes only the chosen asset, with its serial, photo, cost and printed label', async () => {
    const entry = await record(fx.chair, fx.room, 2, {
      itemDetails: [
        { brand: 'A', model: '', serialNumber: 'S1', photoIds: ['ph_1'], representativePhotoIds: [] },
        { brand: 'B', model: '', serialNumber: 'S2', photoIds: ['ph_2'], representativePhotoIds: [] },
      ],
      photoIds: ['ph_1', 'ph_2'],
    })
    const [stays, goes] = entry.tagNumbers
    await cost(entry, goes)
    await setLabelsPrinted([{ entryId: entry.id, tag: goes }], true)

    await moveAssets({ ...base(), tags: [goes], toRoomId: fx.room2.id })

    const [here] = await inRoom(fx.room)
    const [there] = await inRoom(fx.room2)
    expect(here).toMatchObject({ id: entry.id, quantity: 1, tagNumbers: [stays], photoIds: ['ph_1'], serialNumbers: ['S1'] })
    expect(there).toMatchObject({ quantity: 1, tagNumbers: [goes], photoIds: ['ph_2'], serialNumbers: ['S2'] })
    expect(here.financialRecords).toEqual([])
    expect(there.financialRecords?.[0].originalCost).toBe(100_000)
    expect(Object.keys((await db.labelPrints.get(there.id))!.tags)).toEqual([goes])
    expect(await events()).toMatchObject([{ kind: 'moved', tagNumber: goes, fromRoomId: fx.room.id, toRoomId: fx.room2.id }])

    // The label already stuck to it names the entry it was printed from.
    expect(await locateAsset(entry.id, goes, '')).toMatchObject({ entry: { id: there.id }, tag: goes })
    expect(await locateAsset(entry.id, '', '2')).toMatchObject({ entry: { id: there.id }, tag: goes })
  })

  it('joins the card of its kind in the new room, each keeping its condition', async () => {
    const from = await record(fx.chair, fx.room, 1, { condition: 'P' })
    await record(fx.chair, fx.room2, 2)
    await moveAssets({ ...base(), tags: from.tagNumbers, toRoomId: fx.room2.id })
    const cards = await inRoom(fx.room2)
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ quantity: 3, conditionBreakdown: { G: 2, P: 1 } })
    expect(itemConditions(cards[0])[cards[0].tagNumbers.indexOf(from.tagNumbers[0])]).toBe('P')
    expect(await inRoom(fx.room)).toHaveLength(0)
  })

  it('changes nothing when one of the assets cannot move', async () => {
    const chair = await record(fx.chair, fx.room, 1)
    const table = await record(fx.table, fx.room2, 1)
    const tags = [...chair.tagNumbers, ...table.tagNumbers]
    await expect(moveAssets({ ...base(), tags, toRoomId: fx.room2.id })).rejects.toThrow('same-room')
    await expect(moveAssets({ ...base('2999-01-01'), tags: chair.tagNumbers, toRoomId: fx.room2.id })).rejects.toThrow('bad-date')
    expect(await inRoom(fx.room)).toHaveLength(1)
    expect(await events()).toHaveLength(0)
  })

  it('refuses a move dated before one already recorded', async () => {
    const { tagNumbers: tags } = await record(fx.chair, fx.room, 1)
    await moveAssets({ ...base('2026-11-20'), tags, toRoomId: fx.room2.id })
    await expect(moveAssets({ ...base('2026-11-10'), tags, toRoomId: fx.room.id })).rejects.toThrow('out-of-order')
  })

  it('never gives the number of a moved asset to a new one', async () => {
    const first = await record(fx.chair, fx.room, 1)
    await moveAssets({ ...base(), tags: first.tagNumbers, toRoomId: fx.room2.id })
    const second = await record(fx.chair, fx.room, 1)
    expect(second.tagNumbers[0]).not.toBe(first.tagNumbers[0])
  })

  it('logs whole cards moved from the room page as a correction', async () => {
    const entry = await record(fx.chair, fx.room, 2)
    await moveEntriesToRoom({ sourceRoomId: fx.room.id, targetRoomId: fx.room2.id, entryIds: [entry.id], actorId: fx.inspector.id })
    expect((await events()).map((event) => [event.kind, event.correction])).toEqual([['moved', true], ['moved', true]])
  })

  it('keeps a photo that a moved asset still uses when the old card is deleted', async () => {
    const entry = await record(fx.chair, fx.room, 2, { photoIds: ['ph_shared'] })
    await db.photos.add({ id: 'ph_shared', entryId: entry.id, exerciseId: fx.exercise.id, data: new ArrayBuffer(1), contentType: 'image/jpeg', width: 1, height: 1, createdAt: 1, syncStatus: 'pending' })
    await moveAssets({ ...base(), tags: [entry.tagNumbers[1]], toRoomId: fx.room2.id })
    await deleteEntry(entry.id)
    expect(await db.photos.get('ph_shared')).toBeTruthy()
  })
})

describe('custodians', () => {
  it('falls back to the custodian of the room the asset is in', async () => {
    const { tagNumbers } = await record(fx.chair, fx.room, 2)
    const [own, plain] = tagNumbers
    await setRoomCustodian({ ...base(), roomId: fx.room.id, custodian: { name: 'Asha' } })
    await setRoomCustodian({ ...base(), roomId: fx.room2.id, custodian: { name: 'Juma' } })
    await setAssetCustodian({ ...base(), tags: [own], custodian: { name: 'Neema', title: 'Teacher' } })
    let custody = custodyFrom(await events())
    expect(custody.of(own, fx.room.id)?.name).toBe('Neema')
    expect(custody.of(plain, fx.room.id)?.name).toBe('Asha')
    expect(custody.of(plain, fx.room2.id)?.name).toBe('Juma')

    await new Promise((resolve) => setTimeout(resolve, 5))
    await setAssetCustodian({ ...base(), tags: [own] })
    custody = custodyFrom(await events())
    expect(custody.of(own, fx.room.id)?.name).toBe('Asha')
  })

  it('needs a name', async () => {
    const { tagNumbers: tags } = await record(fx.chair, fx.room, 1)
    await expect(setAssetCustodian({ ...base(), tags, custodian: { name: '  ' } })).rejects.toThrow('custodian-required')
  })
})

describe('the history of one asset', () => {
  it('tells its moves, custodians, wear and disposal in order, and nobody else’s', async () => {
    const { tagNumbers } = await record(fx.chair, fx.room, 2)
    const [tag, other] = tagNumbers
    await setRoomCustodian({ ...base('2026-11-10'), roomId: fx.room.id, custodian: { name: 'Asha' } })
    await setRoomCustodian({ ...base('2026-11-10'), roomId: fx.room2.id, custodian: { name: 'Juma' } })
    await moveAssets({ ...base('2026-11-12'), tags: [tag], toRoomId: fx.room2.id })
    await recordCondition({ ...base('2026-11-14'), tags: [tag], condition: 'U', cause: 'wear' })
    await disposeAssets({ ...base('2026-11-16'), tags: [tag], method: 'sold', proceeds: 5000 })
    await setRoomCustodian({ ...base('2026-11-18'), roomId: fx.room2.id, custodian: { name: 'Late' } })

    const timeline = assetTimeline(tag, fx.room2.id, await events())
    expect(timeline.map((item) => item.event.kind)).toEqual(['custodian', 'moved', 'condition', 'disposed'])
    expect(timeline[0].event.custodian?.name).toBe('Asha')
    expect(timeline[1].custodianThere?.name).toBe('Juma')
    expect(assetTimeline(other, fx.room.id, await events()).map((item) => item.event.kind)).toEqual(['custodian'])
  })

  it('follows the asset when its tag is renamed', async () => {
    const entry = await record(fx.chair, fx.room, 1)
    await moveAssets({ ...base(), tags: entry.tagNumbers, toRoomId: fx.room2.id })
    const [there] = await inRoom(fx.room2)
    await retagRoomEntries({
      roomId: fx.room2.id,
      actorId: fx.inspector.id,
      changes: [{ entryId: there.id, currentTag: entry.tagNumbers[0], proposedTag: 'SC-1F-P4-009' }],
    })
    expect((await events())[0].tagNumber).toBe('SC-1F-P4-009')
  })
})

describe('disposing of assets', () => {
  it('takes the asset off the count and keeps its number out of use', async () => {
    const entry = await record(fx.chair, fx.room, 1)
    const [tag] = entry.tagNumbers
    await disposeAssets({ ...base(), tags: [tag], method: 'burnt' })
    expect(await live()).toHaveLength(0)
    expect(await locateAsset(entry.id, tag, '')).toMatchObject({ tag, disposal: { method: 'burnt' } })
    const next = await record(fx.chair, fx.room, 1)
    expect(next.tagNumbers[0]).not.toBe(tag)
    expect((await planRoomTagNames(fx.room.id)).map((change) => change.proposedTag)).not.toContain(tag)
  })

  it('can be reversed, once', async () => {
    const entry = await record(fx.chair, fx.room, 2)
    const [tag] = entry.tagNumbers
    await disposeAssets({ ...base(), tags: [tag], method: 'lost' })
    await restoreAsset({ ...base('2026-11-21'), tag })
    const [card] = await inRoom(fx.room)
    expect(card.tagNumbers).toEqual(entry.tagNumbers)
    expect(activeDisposals(await events()).size).toBe(0)
    await expect(restoreAsset({ ...base('2026-11-21'), tag })).rejects.toThrow('already-restored')
  })

  it('stops depreciation on the day, reports the gain, and keeps earlier accounts whole', async () => {
    const entry = await record(fx.chair, fx.room, 2)
    const [tag] = entry.tagNumbers
    await cost(entry, tag)
    await disposeAssets({ ...base('2026-11-20'), tags: [tag], method: 'sold', proceeds: 90_000, recipient: 'Mzee Ali' })

    const before = await buildReportBundle(fx.exercise.id, { asOfDate: '2026-11-08' })
    expect(before.depreciation.find((row) => row['Tag Number'] === tag)?.['Disposed On']).toBe('2026-11-20')
    const after = await buildReportBundle(fx.exercise.id, { asOfDate: '2026-12-31' })
    expect(after.depreciation.some((row) => row['Tag Number'] === tag)).toBe(false)
    expect(after.register.some((row) => row['Tag Number'] === tag)).toBe(false)

    const [row] = after.disposals
    // 688 days of an eight-year life.
    const nbv = 100_000 - (100_000 * 688) / (8 * 365.25)
    expect(row['Net Book Value (TZS)']).toBeCloseTo(nbv, 1)
    expect(row['Gain / Loss (TZS)']).toBeCloseTo(90_000 - nbv, 1)
    expect(row).toMatchObject({ Method: 'Sold', 'Received By / Buyer': 'Mzee Ali' })
    expect(after.history).toHaveLength(1)
  })
})

describe('registering', () => {
  const approve = () =>
    db.organizations.update(fx.org.id, { categoryPolicies: [...SUGGESTED_POLICIES, { category: 'Furniture', method: 'diminishing_balance', annualRate: 12.5, usefulLifeYears: 23 }] })

  it('adds new assets to the card of their kind, numbered on, with cost and custodian', async () => {
    const counted = await record(fx.chair, fx.room, 2)
    await approve()
    const { entryId, tags } = await registerAssets({
      ...base(), assetTypeId: fx.chair.id, roomId: fx.room.id, quantity: 2, condition: 'F', custodian: { name: 'Asha' }, cost: 80_000,
    })
    expect(entryId).toBe(counted.id)
    expect(tags).toEqual(['SC-1F-P3-003', 'SC-1F-P3-004'])
    const [card] = await inRoom(fx.room)
    expect(card).toMatchObject({ quantity: 4, tagNumbers: [...counted.tagNumbers, ...tags] })
    expect(itemConditions(card)).toEqual(['G', 'G', 'F', 'F'])
    expect(card.financialRecords?.map((row) => row.tagNumber)).toEqual(tags)
    expect(card.financialRecords?.[0]).toMatchObject({ originalCost: 80_000, annualDepreciationRate: 12.5, acquisitionDate: '2026-11-20' })
    expect(custodyFrom(await events()).own(tags[0])?.name).toBe('Asha')
    expect(assetTimeline(tags[0], fx.room.id, await events()).map((item) => item.event.kind)).toEqual(['registered', 'custodian'])
  })

  it('refuses a bad quantity, a future date or a missing room, and writes nothing', async () => {
    const item = { assetTypeId: fx.chair.id, roomId: fx.room.id, quantity: 1, condition: 'G' as const }
    await expect(registerAssets({ ...base(), ...item, quantity: 0 })).rejects.toMatchObject({ code: 'bad-quantity' })
    await expect(registerAssets({ ...base('2999-01-01'), ...item })).rejects.toMatchObject({ code: 'bad-date' })
    await expect(registerAssets({ ...base(), ...item, roomId: 'none' })).rejects.toMatchObject({ code: 'room-not-found' })
    expect(await db.entries.count()).toBe(0)
    expect(await db.assetEvents.count()).toBe(0)
  })

  it('keeps a building whole: on its block, off the room lists and labels, and never moved', async () => {
    await db.blocks.add({ id: 'bk', exerciseId: fx.exercise.id, name: 'Main Block', code: 'MB', sortOrder: 0, updatedAt: 1, syncStatus: 'pending' })
    await approve()
    const register = () => registerBuilding({ ...base(), orgId: fx.org.id, blockId: 'bk', condition: 'G', cost: 100_000_000 })
    const { entryId, tags } = await register()
    expect(tags).toEqual(['BLD-MB-001'])
    expect((await register()).tags).toEqual(['BLD-MB-002'])
    expect((await db.assetTypes.toArray()).filter((type) => type.category === 'Building')).toHaveLength(1)
    const building = (await db.entries.get(entryId))!
    expect(building).toMatchObject({ roomId: '', blockId: 'bk', quantity: 1 })
    expect(calculateDepreciation(building.financialRecords![0], '2027-11-20').accumulatedDepreciation).toBeCloseTo(5_000_000, -5)

    expect((await loadFloorProgress(fx.exercise.id))[0].rooms[0].total).toBe(2)
    expect((await collectLabels({ exerciseId: fx.exercise.id, scope: 'exercise' })).labels).toHaveLength(0)
    const bundle = await buildReportBundle(fx.exercise.id)
    expect(JSON.stringify(bundle)).toContain('Main Block')

    await expect(moveAssets({ ...base(), tags, toRoomId: fx.room.id })).rejects.toMatchObject({ code: 'building-stays' })
    await disposeAssets({ ...base(), tags, method: 'sold', proceeds: 1 })
    expect((await live()).flatMap((entry) => entry.tagNumbers)).toEqual(['BLD-MB-002'])
    await restoreAsset({ ...base(), tag: tags[0] })
    expect((await live()).find((entry) => entry.tagNumbers[0] === tags[0])).toMatchObject({ roomId: '', blockId: 'bk' })
    // A restored building must not merge with the other one on the same block.
    expect(await live()).toHaveLength(2)
  })

  it('knows when the books have written an asset down to its residual value', async () => {
    const entry = await record(fx.chair, fx.room, 1)
    await cost(entry, entry.tagNumbers[0])
    const row = (await db.entries.get(entry.id))!.financialRecords![0]
    expect(fullyDepreciated(row, '2032-01-01')).toBe(false)
    expect(fullyDepreciated(row, '2033-02-01')).toBe(true)
    expect(fullyDepreciated(undefined, '2033-02-01')).toBe(false)
  })
})
