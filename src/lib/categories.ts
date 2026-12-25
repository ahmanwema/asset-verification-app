import { db } from '../db/db'
import type { AssetFinancialRecord, AssetType, CategoryPolicy, DepreciationMethod, InspectionEntry, Organization } from '../types'
import { financialRecordComplete, saveFinancialRecords } from './depreciation'

/**
 * Useful life that goes with a rate.
 *
 * Straight line has no choice: 12.5% a year is eight years. A reducing balance
 * never reaches zero, and the engine writes off whatever is left when the life
 * ends, so the life runs until about 5% of the cost remains. Taking 100 / rate
 * there would write off a third of the cost in one day.
 */
export function defaultLifeYears(method: DepreciationMethod, annualRate: number): number {
  if (!(annualRate > 0)) return 0
  if (annualRate >= 100) return 1
  if (method === 'straight_line') return 100 / annualRate
  return Math.ceil(Math.log(0.05) / Math.log(1 - annualRate / 100))
}

export const BUILDING = 'Building'

/** [category, annual rate %, what belongs in it — sent to the AI, method] */
const SUGGESTED: Array<[string, number, string, DepreciationMethod?]> = [
  ['Furniture and Fittings', 12.5, 'chairs, tables, desks, benches, workbenches, cabinets, shelves, beds, sofas, lockers, lecterns, portraits, mirrors, rugs, curtains'],
  [BUILDING, 5, 'whole buildings and permanent structures, never an item inside one', 'straight_line'],
  ['Motor Vehicles', 37.5, 'cars, pickups, motorcycles, buses, trucks, trailers'],
  ['ICT Equipment', 37.5, 'computers, laptops, tablets, phones, printers, scanners, keyboards, network switches, access points, patch panels, data racks'],
  ['Office Equipment', 12.5, 'paper cutters, laminators, suggestion boxes and other non-ICT office machines'],
  ['Equipment', 12.5, 'everything else: electrical, solar, laboratory, kitchen, safety, security, cleaning and workshop equipment, teaching boards, televisions, speakers, cameras'],
]

/**
 * Starting point offered to the administrator: the rates of the Tanzanian
 * income tax classes (reducing balance 37.5%, 25% and 12.5%; buildings 5%
 * straight line). They are tax rates, and a school's accounts may use others,
 * so nothing is applied until saved.
 */
export const SUGGESTED_POLICIES: CategoryPolicy[] = SUGGESTED.map(
  ([category, annualRate, , method = 'diminishing_balance']) => ({
    category,
    method,
    annualRate,
    usefulLifeYears: defaultLifeYears(method, annualRate),
  }),
)

const HINTS = new Map(SUGGESTED.map(([category, , hint]) => [category, hint]))

export function policiesFor(org: Organization | undefined): CategoryPolicy[] {
  return org?.categoryPolicies?.length ? org.categoryPolicies : SUGGESTED_POLICIES
}

export function categoryChoices(org: Organization | undefined): Array<{ name: string; hint: string }> {
  return policiesFor(org).map(({ category }) => ({ name: category, hint: HINTS.get(category) ?? '' }))
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** The approved rate for a category; undefined until an administrator saves one. */
export function approvedPolicy(org: Organization | undefined, category: string | undefined): CategoryPolicy | undefined {
  return category ? org?.categoryPolicies?.find((policy) => same(policy.category, category)) : undefined
}

/** A building is registered as a whole, so it is on no room's checklist. */
export function isBuildingType(type: Pick<AssetType, 'category'> | undefined): boolean {
  return type !== undefined && same(type.category, BUILDING)
}

/** The approved rate for an asset type: its own when it has one, or its category's. */
export function policyForType(org: Organization | undefined, type: AssetType | undefined): CategoryPolicy | undefined {
  const policy = approvedPolicy(org, type?.category)
  if (!policy || !type?.annualRate) return policy
  return { ...policy, annualRate: type.annualRate, usefulLifeYears: defaultLifeYears(policy.method, type.annualRate) }
}

/** Where the categories used before the list was cut to six went. */
const MERGED: Record<string, { to: string; annualRate?: number }> = {
  furniture: { to: 'Furniture and Fittings' },
  fittings: { to: 'Furniture and Fittings' },
  'fixtures & decor': { to: 'Furniture and Fittings' },
  'light vehicles': { to: 'Motor Vehicles' },
  // Buses and lorries are in a lower tax class than cars.
  'heavy vehicles': { to: 'Motor Vehicles', annualRate: 25 },
  ...Object.fromEntries(
    [
      'audio-visual equipment', 'teaching equipment', 'laboratory equipment', 'lab equipment', 'electrical equipment',
      'electrical', 'solar & power equipment', 'power', 'kitchen & catering equipment', 'appliance',
      'safety & security equipment', 'sanitation & water equipment', 'workshop equipment',
    ].map((name) => [name, { to: 'Equipment' }]),
  ),
}

export interface CategoryMove {
  type: AssetType
  to: string
  annualRate?: number
}

/** The asset types still under a category that has since been merged. */
export function planCategoryMerge(types: AssetType[]): CategoryMove[] {
  return types.flatMap((type) => {
    const merged = MERGED[type.category.trim().toLowerCase()]
    return merged ? [{ type, to: merged.to, annualRate: type.annualRate ?? merged.annualRate }] : []
  })
}

/**
 * Moves asset types into the six categories. Rates approved for a category
 * that no longer exists cannot carry over, so they have to be approved again;
 * figures already saved on assets are not touched.
 */
export async function mergeCategories(orgId: string): Promise<number> {
  return db.transaction('rw', db.assetTypes, db.organizations, async () => {
    const moves = planCategoryMerge(await db.assetTypes.where('orgId').equals(orgId).toArray())
    const updatedAt = Date.now()
    await db.assetTypes.bulkPut(
      moves.map(({ type, to, annualRate }) => ({ ...type, category: to, annualRate, updatedAt, syncStatus: 'pending' as const })),
    )
    const org = await db.organizations.get(orgId)
    if (org?.categoryPolicies?.some((policy) => MERGED[policy.category.trim().toLowerCase()])) {
      await db.organizations.put({ ...org, categoryPolicies: undefined, updatedAt, syncStatus: 'pending' })
    }
    return moves.length
  })
}

export type RateFields = Pick<AssetFinancialRecord, 'depreciationMethod' | 'annualDepreciationRate' | 'usefulLifeMonths'>

export function rateFields(policy: CategoryPolicy): RateFields {
  const straight = policy.method === 'straight_line'
  const years = straight ? defaultLifeYears(policy.method, policy.annualRate) : policy.usefulLifeYears
  return {
    depreciationMethod: policy.method,
    // Straight line derives its charge from the life; see AssetFinancePage.
    annualDepreciationRate: straight ? 0 : policy.annualRate,
    usefulLifeMonths: Math.max(1, Math.round(years * 12)),
  }
}

/** Life in years as typed into a form, without a long tail of decimals. */
export function lifeYearsText(policy: CategoryPolicy): string {
  return String(Math.round((rateFields(policy).usefulLifeMonths / 12) * 100) / 100)
}

function repriced(entry: InspectionEntry, policy: CategoryPolicy): AssetFinancialRecord[] {
  const fields = rateFields(policy)
  return (entry.financialRecords ?? [])
    .filter((record) => entry.tagNumbers.includes(record.tagNumber) && financialRecordComplete(record))
    .filter(
      (record) =>
        record.depreciationMethod !== fields.depreciationMethod ||
        record.annualDepreciationRate !== fields.annualDepreciationRate ||
        record.usefulLifeMonths !== fields.usefulLifeMonths,
    )
    .map((record) => ({ ...record, ...fields }))
}

/** Costed assets whose saved rate differs from their category's approved one. */
async function staleEntries(exerciseId: string) {
  const exercise = await db.exercises.get(exerciseId)
  const [org, types, entries] = await Promise.all([
    exercise ? db.organizations.get(exercise.orgId) : undefined,
    db.assetTypes.toArray(),
    db.entries.where('exerciseId').equals(exerciseId).toArray(),
  ])
  const typeById = new Map(types.map((type) => [type.id, type]))
  return entries.flatMap((entry) => {
    if (entry.deleted || entry.notPresent || !entry.assetTypeId) return []
    const policy = policyForType(org, typeById.get(entry.assetTypeId))
    const records = policy ? repriced(entry, policy) : []
    return records.length > 0 && policy ? [{ entryId: entry.id, policy, count: records.length }] : []
  })
}

export async function countStaleRates(exerciseId: string): Promise<number> {
  return (await staleEntries(exerciseId)).reduce((sum, item) => sum + item.count, 0)
}

/**
 * Moves costed assets onto their category's approved rate. Costs, dates,
 * residual values and opening balances stay as entered, and every entry keeps
 * the change in its edit history.
 */
export async function applyCategoryRates(exerciseId: string, actorId: string): Promise<number> {
  let written = 0
  for (const { entryId, policy } of await staleEntries(exerciseId)) {
    // Re-read inside the loop: a sync may have replaced the entry meanwhile.
    const entry = await db.entries.get(entryId)
    if (!entry || entry.deleted) continue
    const savedAt = Date.now()
    const records = repriced(entry, policy).map((record) => ({ ...record, updatedAt: savedAt, updatedBy: actorId }))
    if (records.length === 0) continue
    await saveFinancialRecords(entry, records, actorId)
    written += records.length
  }
  return written
}
