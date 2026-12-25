import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '../db/db'
import { resetDb, seedFixture, type Fixture } from '../test/fixtures'
import type { AssetFinancialRecord, CategoryPolicy } from '../types'
import { SUGGESTED_POLICIES, applyCategoryRates, approvedPolicy, countStaleRates, defaultLifeYears, mergeCategories, policyForType, rateFields } from './categories'
import { calculateDepreciation, saveFinancialRecords } from './depreciation'
import { saveEntry } from './entries'

const furniture: CategoryPolicy = { category: 'Furniture', method: 'diminishing_balance', annualRate: 12.5, usefulLifeYears: 23 }

describe('rates', () => {
  it('reads a straight-line rate as a life, and lets a reducing balance run down to about 5%', () => {
    expect(defaultLifeYears('straight_line', 12.5)).toBe(8)
    for (const { method, annualRate, usefulLifeYears } of SUGGESTED_POLICIES) {
      if (method === 'straight_line') continue
      expect(Math.pow(1 - annualRate / 100, usefulLifeYears)).toBeLessThanOrEqual(0.05)
    }
    expect(rateFields({ ...furniture, method: 'straight_line' })).toEqual({
      depreciationMethod: 'straight_line', annualDepreciationRate: 0, usefulLifeMonths: 96,
    })
  })

  it('offers suggestions but approves nothing until they are saved', async () => {
    await resetDb()
    const { org } = await seedFixture()
    expect(approvedPolicy(org, 'Furniture')).toBeUndefined()
    expect(approvedPolicy({ ...org, categoryPolicies: [furniture] }, ' furniture ')).toEqual(furniture)
  })
})

describe('the six categories', () => {
  it('merges the old categories, keeps a lower rate for heavy vehicles and asks for rates again', async () => {
    await resetDb()
    const { org, chair } = await seedFixture()
    const add = (id: string, category: string) => db.assetTypes.add({ ...chair, id, code: id.toUpperCase(), name: id, category })
    await add('car', 'Light Vehicles')
    await add('bus', 'Heavy Vehicles')
    await add('microscope', 'Laboratory Equipment')
    await add('own', 'Prayer Items')
    await db.organizations.update(org.id, { categoryPolicies: [furniture] })

    expect(await mergeCategories(org.id)).toBe(5)
    const category = async (id: string) => (await db.assetTypes.get(id))?.category
    expect(await category(chair.id)).toBe('Furniture and Fittings')
    expect(await category('car')).toBe('Motor Vehicles')
    expect(await category('microscope')).toBe('Equipment')
    expect(await category('own')).toBe('Prayer Items')
    const saved = { ...(await db.organizations.get(org.id))! }
    expect(saved.categoryPolicies).toBeUndefined()

    saved.categoryPolicies = SUGGESTED_POLICIES
    expect(policyForType(saved, await db.assetTypes.get('car'))?.annualRate).toBe(37.5)
    expect(policyForType(saved, await db.assetTypes.get('bus'))).toMatchObject({ category: 'Motor Vehicles', annualRate: 25 })
    expect(await mergeCategories(org.id)).toBe(0)
  })
})

describe('applying category rates to costed assets', () => {
  let fx: Fixture
  let entryId: string
  const cost = (tagNumber: string): AssetFinancialRecord => ({
    tagNumber, acquisitionDate: '2024-01-01', availableForUseDate: '2024-01-01', originalCost: 100_000, residualValue: 0,
    usefulLifeMonths: 60, depreciationMethod: 'straight_line', annualDepreciationRate: 0, openingAccumulatedDepreciation: 0,
    openingBalanceDate: '', supplier: 'Duka', invoiceNumber: 'INV-1', fundingSource: '', notes: '', updatedAt: 1, updatedBy: 'x',
  })

  beforeEach(async () => {
    await resetDb()
    fx = await seedFixture()
    const entry = await saveEntry({
      exerciseId: fx.exercise.id, room: fx.room, floor: fx.floor, assetType: fx.chair, isUnlistedItem: false, quantity: 2,
      serialNumbers: [], model: '', brand: '', condition: 'G', remarks: '', inspectorId: fx.inspector.id, notPresent: false,
    })
    entryId = entry.id
    await saveFinancialRecords(entry, [cost(entry.tagNumbers[0])], fx.inspector.id)
  })

  it('leaves everything alone until a rate is approved', async () => {
    expect(await countStaleRates(fx.exercise.id)).toBe(0)
    expect(await applyCategoryRates(fx.exercise.id, 'admin')).toBe(0)
  })

  it('changes only the rate, costs no uncosted tag, and settles after one run', async () => {
    await db.organizations.update(fx.org.id, { categoryPolicies: [furniture] })
    expect(await countStaleRates(fx.exercise.id)).toBe(1)
    expect(await applyCategoryRates(fx.exercise.id, 'admin')).toBe(1)

    const entry = await db.entries.get(entryId)
    expect(entry?.financialRecords).toHaveLength(1)
    const record = entry!.financialRecords![0]
    expect(record).toMatchObject({
      originalCost: 100_000, supplier: 'Duka', acquisitionDate: '2024-01-01',
      depreciationMethod: 'diminishing_balance', annualDepreciationRate: 12.5, usefulLifeMonths: 276, updatedBy: 'admin',
    })
    expect(calculateDepreciation(record, '2025-01-01').carryingAmount).toBeCloseTo(87_500, -2)
    expect(entry?.syncStatus).toBe('pending')
    expect(await countStaleRates(fx.exercise.id)).toBe(0)
  })
})
