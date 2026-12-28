/** Shared domain types. Every syncable record carries updatedAt + syncStatus. */

export type SyncStatus = 'pending' | 'synced' | 'conflict'
export type Condition = 'G' | 'F' | 'P' | 'U'
export type Role = 'admin' | 'inspector' | 'viewer'
export type ExerciseStatus = 'draft' | 'active' | 'completed'
export type Lang = 'en' | 'sw'
export type DepreciationMethod = 'diminishing_balance' | 'straight_line'

export const CONDITIONS: Condition[] = ['G', 'F', 'P', 'U']

/** How one asset category is depreciated, as approved by the institution. */
export interface CategoryPolicy {
  category: string
  method: DepreciationMethod
  /** Percent a year, under either method. */
  annualRate: number
  usefulLifeYears: number
}

export interface Organization {
  id: string
  name: string
  address: string
  logo?: string // data URL
  /**
   * Month the financial year ends in, 1-12. Absent on records created before
   * the setting existed, which the readers treat as December.
   */
  fiscalYearEndMonth?: number
  /** Asset categories and their rates; absent until an administrator saves them. */
  categoryPolicies?: CategoryPolicy[]
  updatedAt: number
  syncStatus: SyncStatus
}

export interface Exercise {
  id: string
  orgId: string
  name: string
  date: string // ISO yyyy-mm-dd
  /**
   * Date the accounting figures are stated as at. The verification date is
   * when the counting happened; a register is read at a reporting date, which
   * is usually a year end. Absent means "use the exercise date".
   */
  reportingDate?: string
  status: ExerciseStatus
  approvedBy: string
  teamLeaderId: string
  updatedAt: number
  syncStatus: SyncStatus
}

export interface Block {
  id: string
  exerciseId: string
  name: string
  code: string
  sortOrder: number
  deleted?: boolean
  updatedAt: number
  syncStatus: SyncStatus
}

export interface Floor {
  id: string
  exerciseId: string
  /** Optional for data created before blocks were introduced. */
  blockId?: string
  name: string
  code: string // used in tag numbers, e.g. GF, 1F
  sortOrder: number
  /** Tombstone kept for sync so a deleted floor cannot be restored by the server. */
  deleted?: boolean
  updatedAt: number
  syncStatus: SyncStatus
}

export interface Room {
  id: string
  floorId: string
  exerciseId: string
  /** Overrides the floor's default block when one floor contains rooms from multiple blocks. */
  blockId?: string
  name: string
  code: string // used in tag numbers, e.g. P3
  sortOrder: number
  /** Tombstone kept for sync so a deleted room cannot be restored by the server. */
  deleted?: boolean
  updatedAt: number
  syncStatus: SyncStatus
}

/** Printed label formats, from the full 50x30mm label down to a flag for a cable. */
export type LabelSize = 'large' | 'small' | 'mini' | 'cable'

export interface AssetType {
  id: string
  orgId: string
  name: string
  nameSw?: string
  code: string // e.g. SC
  category: string
  /** Percent a year where this type differs from its category, such as a bus among cars. */
  annualRate?: number
  /** Label format chosen for this type; unset follows the item's name. */
  labelSize?: LabelSize
  sortOrder: number
  active: boolean
  updatedAt: number
  syncStatus: SyncStatus
}

export interface Inspector {
  id: string
  /** Tenant that owns this cached account. Used to keep offline sign-in isolated. */
  orgId?: string
  name: string
  role: Role
  email: string
  phone?: string
  active: boolean
  /** SHA-256 of the password, for offline login. The server stores a scrypt hash. */
  passwordHash?: string
  updatedAt: number
  syncStatus: SyncStatus
}

/**
 * One field-level change to an entry that was already saved.
 *
 * Values are stored as the strings the data model holds — a condition is `"G"`,
 * a quantity `"3"` — not as display text, so the log can be rendered in either
 * language and in the English reports from the same record.
 */
export interface EditRecord {
  /** Canonical field key, e.g. "quantity", "material". */
  field: string
  oldValue: string
  newValue: string
  /** Inspector id of whoever made the change. */
  editedBy: string
  editedAt: number
}

/** The person who answers for an asset or a room. Need not have an account. */
export interface Custodian {
  name: string
  title?: string
  phone?: string
}

export type AssetEventKind = 'registered' | 'moved' | 'custodian' | 'condition' | 'disposed' | 'restored'
export type ConditionCause = 'wear' | 'damage' | 'fire' | 'repair' | 'other'
export type DisposalMethod = 'sold' | 'donated' | 'burnt' | 'worn' | 'lost' | 'other'

/**
 * One thing that happened to an asset. Events are added, never edited, so two
 * phones working offline cannot overwrite each other's history.
 */
export interface AssetEvent {
  id: string
  exerciseId: string
  kind: AssetEventKind
  /** The asset. Absent when a custodian is named for a whole room. */
  tagNumber?: string
  /** The entry the asset was in at the time; a printed label may name it. */
  entryId?: string
  assetName?: string
  /** Day it happened, ISO yyyy-mm-dd; `createdAt` is when it was written down. */
  date: string
  roomId?: string
  fromRoomId?: string
  toRoomId?: string
  /** Set by the "Move items" correction, where nothing physically moved. */
  correction?: boolean
  /** Absent on a custodian event that ends a custody. */
  custodian?: Custodian
  cause?: ConditionCause
  fromCondition?: Condition
  toCondition?: Condition
  method?: DisposalMethod
  /** Money received for this one asset. */
  proceeds?: number
  recipient?: string
  reference?: string
  approvedBy: string
  note: string
  /** The asset's last record, as an entry of one item. */
  snapshot?: InspectionEntry
  actorId: string
  createdAt: number
  updatedAt: number
  syncStatus: SyncStatus
}

/** Counts per condition; used when quantity > 1 and items differ. */
export type ConditionBreakdown = Partial<Record<Condition, number>>

/**
 * Accounting details for one physical asset/tag. An inspection entry can hold
 * many identical items, but each tagged item needs its own acquisition history
 * and carrying amount.
 */
export interface AssetFinancialRecord {
  tagNumber: string
  acquisitionDate: string
  availableForUseDate: string
  originalCost: number
  residualValue: number
  usefulLifeMonths: number
  depreciationMethod: DepreciationMethod
  /** Fixed annual reducing-balance rate, expressed as a percentage (e.g. 25). */
  annualDepreciationRate: number
  openingAccumulatedDepreciation: number
  openingBalanceDate: string
  supplier: string
  invoiceNumber: string
  fundingSource: string
  notes: string
  updatedAt: number
  updatedBy: string
}

export interface InspectionEntry {
  id: string
  exerciseId: string
  /** Empty for a building, which stands in no room; see `blockId`. */
  roomId: string
  /** Set only on a building. */
  blockId?: string
  assetTypeId: string | null // null only for unlisted items
  quantity: number
  serialNumbers: string[]
  model: string
  brand: string
  tagNumbers: string[]
  /** Explicitly accepted custom tag names for this room. */
  acceptedTagNumbers?: string[]
  condition: Condition
  /** Set when the quantity splits across conditions, e.g. { G: 28, P: 2 }. */
  conditionBreakdown?: ConditionBreakdown
  photoIds: string[]
  /** Per-tag identity. Older entries fall back to the scalar fields above. */
  itemDetails?: ItemDetail[]
  remarks: string

  /** One accounting record per tag number; older entries legitimately omit it. */
  financialRecords?: AssetFinancialRecord[]

  // --- Detailed description fields (optional, captured under "More details") ---
  /** What the item is made of, e.g. "Wooden seat and backrest with metal frame". */
  material: string
  /** Visible colours, e.g. "Light Brown / Grey". */
  colour: string
  /** Sub-type within the asset type, e.g. "Top-Loading Water Dispenser". */
  itemType: string
  /** Notable extras, e.g. "pen groove on tabletop", "three water taps". */
  additionalFeatures: string
  /** Full sentence describing the item physically. */
  description: string
  /** Where it sits in the room, e.g. "Front left corner", "Mounted on east wall". */
  specificPosition: string
  /** Set when the fields were pre-filled by photo recognition and not yet edited. */
  aiAssisted?: boolean
  /**
   * Where the item belongs, when that is not the room it was found in.
   * A physical verification records what is there; this records that it is
   * there by mistake, so it can be put back.
   */
  expectedRoomId?: string

  /**
   * Field-level change log, oldest first. Entries created before schema v3 are
   * backfilled with an empty array by the migration; readers still default to
   * `[]` so a record pulled from a client that predates v3 cannot crash a report.
   */
  editHistory: EditRecord[]

  inspectorId: string
  inspectedAt: number
  isUnlistedItem: boolean
  unlistedItemName?: string
  /** True when the inspector tapped "Not present" (quantity 0). */
  notPresent: boolean
  updatedAt: number
  deleted: boolean
  syncStatus: SyncStatus
  /** Server copy kept aside when a conflict is detected. */
  conflictWith?: Omit<InspectionEntry, 'conflictWith'>
}

export interface ItemDetail {
  tagNumber: string
  brand: string
  model: string
  serialNumber: string
  /** Photos of this exact tagged item or its serial plate. */
  photoIds: string[]
  /** Shared make/model photos, explicitly labelled as representative. */
  representativePhotoIds: string[]
  /** Known once an event was recorded for this item; see `itemConditions`. */
  condition?: Condition
}

export interface RoomSignoff {
  id: string
  exerciseId: string
  roomId: string
  inspectorId: string
  signedAt: number
  totalItemsFound: number
  notes: string
  updatedAt: number
  deleted: boolean
  syncStatus: SyncStatus
}

/** Which labels of one entry have been printed. The id is the entry's own. */
export interface LabelPrint {
  id: string
  exerciseId: string
  /** Tag number to the time its label was printed; a tag not listed never was. */
  tags: Record<string, number>
  updatedAt: number
  syncStatus: SyncStatus
}

/** The number printed on an asset's sticker; see `lib/stickers`. The id holds the number. */
export interface Sticker {
  id: string
  exerciseId: string
  code: string
  /** The asset it belongs to, by its tag in the register; empty on a spare not used yet. */
  tagNumber: string
  /** Printed without an asset, to be given one where an item is found without a sticker. */
  spare?: boolean
  /** When it was stuck on; absent while it still has to be. */
  attachedAt?: number
  attachedBy?: string
  /** Its tag left the register by a correction. The number is not used again. */
  retired?: boolean
  updatedAt: number
  syncStatus: SyncStatus
}

export interface Photo {
  id: string
  entryId: string
  exerciseId: string
  /**
   * Raw JPEG bytes rather than a Blob: older iOS Safari mishandles Blobs stored
   * in IndexedDB, and bytes survive every structured-clone implementation.
   */
  data: ArrayBuffer
  contentType: string
  width: number
  height: number
  createdAt: number
  remoteUrl?: string
  syncStatus: SyncStatus
}

export interface Meta {
  key: string
  value: unknown
}

/** Room progress rollup used by the dashboard and room list. */
export type RoomStatus = 'not_started' | 'in_progress' | 'done'
