import Dexie, { type Table } from 'dexie'
import type {
  AssetEvent,
  AssetType,
  Block,
  Exercise,
  Floor,
  InspectionEntry,
  Inspector,
  LabelPrint,
  Meta,
  Organization,
  Photo,
  Room,
  RoomSignoff,
  Sticker,
} from '../types'

export class AssetDB extends Dexie {
  organizations!: Table<Organization, string>
  exercises!: Table<Exercise, string>
  blocks!: Table<Block, string>
  floors!: Table<Floor, string>
  rooms!: Table<Room, string>
  assetTypes!: Table<AssetType, string>
  inspectors!: Table<Inspector, string>
  entries!: Table<InspectionEntry, string>
  signoffs!: Table<RoomSignoff, string>
  labelPrints!: Table<LabelPrint, string>
  assetEvents!: Table<AssetEvent, string>
  stickers!: Table<Sticker, string>
  photos!: Table<Photo, string>
  meta!: Table<Meta, string>

  constructor() {
    super('asset-verification')
    this.version(1).stores({
      organizations: 'id, updatedAt, syncStatus',
      exercises: 'id, orgId, updatedAt, syncStatus',
      floors: 'id, exerciseId, [exerciseId+sortOrder], updatedAt, syncStatus',
      rooms: 'id, floorId, exerciseId, [floorId+sortOrder], updatedAt, syncStatus',
      assetTypes: 'id, orgId, code, sortOrder, updatedAt, syncStatus',
      inspectors: 'id, email, updatedAt, syncStatus',
      entries:
        'id, exerciseId, roomId, assetTypeId, [roomId+assetTypeId], [exerciseId+roomId], inspectorId, updatedAt, syncStatus',
      signoffs: 'id, roomId, exerciseId, [exerciseId+roomId], updatedAt, syncStatus',
      photos: 'id, entryId, exerciseId, syncStatus',
      meta: 'key',
    })

    // v2 adds the detailed description fields. No index changes, but existing
    // entries are backfilled so reports never print "undefined".
    this.version(2)
      .stores({})
      .upgrade(async (tx) => {
        await tx
          .table('entries')
          .toCollection()
          .modify((entry: Record<string, unknown>) => {
            entry.material ??= ''
            entry.colour ??= ''
            entry.itemType ??= ''
            entry.additionalFeatures ??= ''
            entry.description ??= ''
            entry.specificPosition ??= ''
          })
      })

    // v3 adds the per-field edit log. Existing entries start with an empty one:
    // their history begins at the first edit after this upgrade, because there is
    // no record of earlier changes and inventing one would fabricate an audit
    // trail that nobody actually wrote.
    this.version(3)
      .stores({})
      .upgrade(async (tx) => {
        await tx
          .table('entries')
          .toCollection()
          .modify((entry: Record<string, unknown>) => {
            entry.editHistory ??= []
          })
      })

    // v4 introduces one accounting/depreciation record per tagged asset.
    this.version(4)
      .stores({})
      .upgrade(async (tx) => {
        await tx
          .table('entries')
          .toCollection()
          .modify((entry: Record<string, unknown>) => {
            entry.financialRecords ??= []
          })
      })

    // v5 replaces the provisional straight-line calculation with the
    // institution's diminishing-balance policy. A rate is deliberately not
    // guessed: an accountant must enter the approved percentage.
    this.version(5)
      .stores({})
      .upgrade(async (tx) => {
        await tx
          .table('entries')
          .toCollection()
          .modify((entry: Record<string, unknown>) => {
            const records = Array.isArray(entry.financialRecords)
              ? (entry.financialRecords as Array<Record<string, unknown>>)
              : []
            entry.financialRecords = records.map((record) => ({
              ...record,
              depreciationMethod: 'diminishing_balance',
              annualDepreciationRate: Number(record.annualDepreciationRate || 0),
            }))
          })
      })

    // v6 adds a block/building level above floors. Existing floors deliberately
    // remain unassigned so an admin can place them in the correct real block.
    this.version(6).stores({
      blocks: 'id, exerciseId, [exerciseId+sortOrder], updatedAt, syncStatus',
      floors: 'id, exerciseId, blockId, [exerciseId+sortOrder], [blockId+sortOrder], updatedAt, syncStatus',
    })

    // v7 lets individual rooms override a floor's default block. This supports
    // imported floor lists where rooms from different buildings were mixed.
    this.version(7).stores({
      rooms: 'id, floorId, exerciseId, blockId, [floorId+sortOrder], [blockId+sortOrder], updatedAt, syncStatus',
    })

    // v8 remembers which labels have been printed. The previous version of the
    // app ignored these records while moving its sync mark past them, so the
    // next sync starts from the beginning to collect any it missed.
    this.version(8)
      .stores({ labelPrints: 'id, exerciseId, updatedAt, syncStatus' })
      .upgrade(async (tx) => {
        await tx.table('meta').where('key').equals('lastSyncAt').modify({ value: 0 })
      })

    // v9 adds the history of each asset. Sync restarts for the same reason.
    this.version(9)
      .stores({ assetEvents: 'id, exerciseId, tagNumber, entryId, roomId, updatedAt, syncStatus' })
      .upgrade(async (tx) => {
        await tx.table('meta').where('key').equals('lastSyncAt').modify({ value: 0 })
      })

    // v10 adds the numbers printed on stickers. Sync restarts for the same reason.
    this.version(10)
      .stores({ stickers: 'id, exerciseId, code, tagNumber, updatedAt, syncStatus' })
      .upgrade(async (tx) => {
        await tx.table('meta').where('key').equals('lastSyncAt').modify({ value: 0 })
      })
  }
}

export const db = new AssetDB()

/** Short, collision-resistant id that works without crypto.randomUUID on old WebViews. */
export function uid(prefix = ''): string {
  const rnd =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10)
  return `${prefix}${Date.now().toString(36)}${rnd}`
}

export async function getMeta<T>(key: string, fallback: T): Promise<T> {
  const row = await db.meta.get(key)
  return row === undefined ? fallback : (row.value as T)
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  await db.meta.put({ key, value })
}
