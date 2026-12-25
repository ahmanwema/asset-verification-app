import { db } from '../db/db'
import type { AssetFinancialRecord, CategoryPolicy, DepreciationMethod, InspectionEntry, Organization } from '../types'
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

/** [category, annual rate %, what belongs in it — sent to the AI] */
const SUGGESTED: Array<[string, number, string]> = [
  ['Furniture', 12.5, 'chairs, stools, tables, desks, benches, workbenches, cabinets, shelves, racks, beds, sofas, lockers, lecterns'],
  ['ICT Equipment', 37.5, 'computers, laptops, tablets, phones, printers, scanners, keyboards, network switches, access points, patch panels, data racks'],
  ['Audio-Visual Equipment', 12.5, 'televisions, decoders, projectors, speakers, amplifiers, microphones, cameras, lenses, tripods and their accessories'],
  ['Teaching Equipment', 12.5, 'whiteboards, greenboards, smart boards, notice boards, teaching aids'],
  ['Laboratory Equipment', 12.5, 'microscopes, burners, retort stands and other scientific apparatus; not laboratory furniture'],
  ['Electrical Equipment', 12.5, 'fans, air conditioners, air coolers, lights, stabilizers'],
  ['Solar & Power Equipment', 12.5, 'solar panels, inverters, charge controllers, batteries, generators, solar lights'],
  ['Kitchen & Catering Equipment', 12.5, 'ovens, freezers, mixers, water dispensers, coffee machines'],
  ['Safety & Security Equipment', 12.5, 'fire extinguishers, hose reels, alarms, security cameras, safes, strong boxes, first aid boxes, two-way radios, attendance terminals'],
  ['Sanitation & Water Equipment', 12.5, 'dustbins, mops, soap dispensers, sinks, water tanks'],
  ['Workshop Equipment', 12.5, 'sewing machines, vocational machines and tools'],
  ['Office Equipment', 12.5, 'paper cutters, laminators, suggestion boxes and other non-ICT office machines'],
  ['Fixtures & Decor', 12.5, 'framed portraits, mirrors, rugs, curtains, trophies'],
  ['Light Vehicles', 37.5, 'cars, pickups, motorcycles, minibuses under 30 seats, goods vehicles under 7 tonnes'],
  ['Heavy Vehicles', 25, 'buses with 30 seats or more, heavy trucks, dump trucks, trailers'],
  ['Other', 12.5, 'only when nothing else fits'],
]

/**
 * Starting point offered to the administrator: the reducing-balance rates of
 * the Tanzanian income tax classes (37.5%, 25%, 12.5%). They are tax rates, and
 * a school's accounts may use others, so nothing is applied until saved.
 */
export const SUGGESTED_POLICIES: CategoryPolicy[] = SUGGESTED.map(([category, annualRate]) => ({
  category,
  method: 'diminishing_balance',
  annualRate,
  usefulLifeYears: defaultLifeYears('diminishing_balance', annualRate),
}))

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
    const policy = approvedPolicy(org, typeById.get(entry.assetTypeId)?.category)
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
