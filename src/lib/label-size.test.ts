import { describe, expect, it } from 'vitest'
import QRCode from 'qrcode'
import { defaultLabelSize, entryIdFromShort, labelSizeFor, shortLabelPath, tagFromShort } from './label-size'
import { labelShortOrgName, renderLabelsHtml, tagLines, type LabelData } from './labels'
import type { LabelSize } from '../types'

const ORIGIN = 'https://asset-verification-app.vercel.app'
// Same shape as uid('en_'): 8 characters of time and 16 random.
const entry = {
  id: 'en_mb1x2y3z0f9c1b7e5a534f0e',
  tagNumbers: ['MS-MAIN-GF-CL1-001', 'MS-MAIN-GF-CL1-012'],
}

function label(size: LabelSize): LabelData {
  return {
    tag: entry.tagNumbers[1], description: 'Computer <Mouse>', block: 'Main', floor: 'Ground', room: 'Computer Lab 1',
    serial: '', brand: 'HP', model: '', photoCount: 0, photoIds: [], entryId: entry.id, roomId: 'r1', floorId: 'f1', blockId: 'b1', recordedAt: 0,
    tagMatchesLocation: true, condition: 'G', size, shortPath: shortLabelPath(entry, entry.tagNumbers[1]),
  }
}

describe('label sizes', () => {
  it('picks a size from the item name until one is chosen', () => {
    const expected: Record<string, LabelSize> = {
      'Computer Mouse': 'mini', 'Wireless Access Point': 'mini', 'Security Camera2': 'cable',
      'Camera battery charger': 'cable', 'Computer keyboard': 'small', 'Student Chair': 'small',
      'Solar Charge Controller': 'small', 'Student Table': 'large', 'Network Cabinet': 'large', 'Air condition': 'large',
    }
    for (const [name, size] of Object.entries(expected)) expect([name, defaultLabelSize(name)]).toEqual([name, size])
    expect(labelSizeFor({ labelSize: 'large' }, 'Computer Mouse')).toBe('large')
  })

  it('gives small labels an address short enough to scan at 10mm', () => {
    const path = shortLabelPath(entry, entry.tagNumbers[1])!
    expect(path).toBe('/E/MB1X2Y3Z0F9C1B7E5A534F0E/12')
    expect(QRCode.create(ORIGIN.toUpperCase() + path, { errorCorrectionLevel: 'L' }).modules.size).toBeLessThanOrEqual(29)

    const [, , id, item] = path.split('/')
    expect(entryIdFromShort(id)).toBe(entry.id)
    expect(tagFromShort(entry.tagNumbers, item)).toBe(entry.tagNumbers[1])
  })

  it('spells out the tag when its number is not unique in the entry', () => {
    const mixed = { ...entry, tagNumbers: ['MS-GF-CL1-001', 'MS-GF-CL2-001'] }
    const path = shortLabelPath(mixed, 'MS-GF-CL2-001')!
    expect(tagFromShort(mixed.tagNumbers, decodeURIComponent(path.split('/')[3]))).toBe('MS-GF-CL2-001')
    expect(shortLabelPath({ ...entry, id: 'legacy-1' }, 'MS-GF-CL1-001')).toBeNull()
  })

  it('prints each size in its own block with its own markup', async () => {
    const labels = (['mini', 'large', 'cable', 'small', 'mini'] as const).map(label)
    const html = await renderLabelsHtml({ organization: 'Sufa Schools Company Limited', verifiedOn: '2026-12-23', labels }, ORIGIN)
    expect(html.match(/class="label-grid"/g)).toHaveLength(4)
    expect(html.match(/class="av-label mini"/g)).toHaveLength(2)
    expect(html.match(/class="av-label-flag"/g)).toHaveLength(2)
    expect(html).toContain('SUFA SCHOOLS<')
    expect(html).not.toContain('<Mouse>')
  })

  it('breaks a tag at its hyphens without losing any of it', () => {
    expect(tagLines('SB-MAIN-GF-LBS-007')).toEqual(['SB-MAIN-GF-', 'LBS-007'])
    expect(labelShortOrgName('Sufa Schools Company Ltd')).toBe('Sufa Schools')
  })
})
