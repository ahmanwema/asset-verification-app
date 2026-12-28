import jsQR from 'jsqr'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '../db/db'
import { resetDb, seedFixture, type Fixture } from '../test/fixtures'
import { disposeAssets, moveAssets } from './asset-events'
import { deleteEntry, retagRoomEntries, saveEntry } from './entries'
import { drawSheets, sheetCells, sheetGrid, stickerPdf } from './sticker-sheet'
import {
  addSpareStickers, assignStickers, collectStickers, formatSticker, linkSpares, readSticker, registerWithSpares, releaseSpare,
  setStickersAttached, spareStickers, stickerPath, stickersByTag,
} from './stickers'
import type { AssetType, Room } from '../types'

let fx: Fixture

beforeEach(async () => {
  await resetDb()
  fx = await seedFixture()
})

const add = (assetType: AssetType, quantity: number, room: Room = fx.room, id?: string, preferredTagNumbers?: string[]) =>
  saveEntry({
    id, exerciseId: fx.exercise.id, room, floor: fx.floor, assetType, isUnlistedItem: false, quantity, serialNumbers: [],
    model: '', brand: '', condition: 'G', remarks: '', inspectorId: fx.inspector.id, notPresent: false, preferredTagNumbers,
  })
const assign = () => assignStickers(fx.exercise.id, fx.org.id, 'snps')
const codeOf = async (tag: string) => (await stickersByTag(fx.exercise.id)).get(tag)?.code

describe('sticker numbers', () => {
  it('reads a number however it is typed, and refuses a mistyped one', () => {
    const code = formatSticker('SNPS', 10_042)
    expect(code).toMatch(/^SNPS10042\d$/)
    for (const typed of [code, code.toLowerCase(), code.slice(4), `SNPS ${code.slice(4)}`]) {
      expect(readSticker(typed, 'SNPS')).toEqual({ code })
    }
    expect(readSticker('SLP-1F-P3-001', 'SNPS')).toEqual({ error: 'format' })
    expect(readSticker(code.replace('SNPS', 'ABCD'), 'SNPS')).toEqual({ error: 'format' })

    const digits = code.slice(4)
    for (let i = 0; i < 6; i += 1) {
      for (let wrong = 0; wrong < 10; wrong += 1) {
        if (String(wrong) === digits[i]) continue
        expect(readSticker(digits.slice(0, i) + wrong + digits.slice(i + 1), 'SNPS')).toEqual({ error: 'digit' })
      }
      if (i < 5 && digits[i] !== digits[i + 1]) {
        const swapped = digits.slice(0, i) + digits[i + 1] + digits[i] + digits.slice(i + 2)
        expect(readSticker(swapped, 'SNPS')).toEqual({ error: 'digit' })
      }
    }
  })

  it('numbers the register room by room, and later only what is new', async () => {
    await add(fx.chair, 2, fx.room2)
    await add(fx.table, 1)
    await add(fx.chair, 2)
    expect(await assign()).toBe(5)
    const labels = await collectStickers(fx.exercise.id)
    expect(labels.map((label) => label.room)).toEqual(['P3', 'P3', 'P3', 'P4', 'P4'])
    expect(labels.map((label) => label.sticker!.code.slice(0, -1))).toEqual(['SNPS10001', 'SNPS10002', 'SNPS10003', 'SNPS10004', 'SNPS10005'])

    expect(await assign()).toBe(0)
    const extra = await add(fx.table, 1, fx.room2)
    expect(await assign()).toBe(1)
    expect((await codeOf(extra.tagNumbers[0]))?.slice(0, -1)).toBe('SNPS10006')
  })

  it('stays with an asset that moves, is retagged or is disposed of', async () => {
    const entry = await add(fx.chair, 2)
    await assign()
    const [moving, renamed] = entry.tagNumbers
    const [movingCode, renamedCode] = [await codeOf(moving), await codeOf(renamed)]

    const common = { exerciseId: fx.exercise.id, date: '2026-11-09', actorId: fx.inspector.id }
    await moveAssets({ ...common, tags: [moving], toRoomId: fx.room2.id })
    const there = (await db.entries.where('roomId').equals(fx.room2.id).toArray())[0]
    expect(await stickerPath(fx.exercise.id, movingCode!)).toBe(`/asset/${there.id}?tag=${moving}`)

    await retagRoomEntries({ roomId: fx.room.id, actorId: fx.inspector.id, changes: [{ entryId: entry.id, currentTag: renamed, proposedTag: 'X-1' }] })
    expect(await codeOf('X-1')).toBe(renamedCode)

    await disposeAssets({ ...common, tags: [moving], method: 'donated', recipient: 'Orphanage' })
    expect(await stickerPath(fx.exercise.id, movingCode!)).toContain(`tag=${moving}`)
  })

  it('never passes a number on to another asset that is given the same tag', async () => {
    const entry = await add(fx.chair, 2)
    const table = await add(fx.table, 1)
    await assign()
    const [kept, dropped] = entry.tagNumbers
    const old = await codeOf(dropped)
    await add(fx.chair, 1, fx.room, entry.id, [kept])
    expect(await stickerPath(fx.exercise.id, old!)).toBeNull()
    await add(fx.chair, 2, fx.room, entry.id)
    expect(await codeOf(dropped)).toBeUndefined()
    expect(await assign()).toBe(1)
    expect(await codeOf(dropped)).not.toBe(old)

    await deleteEntry(table.id)
    expect(await codeOf(table.tagNumbers[0])).toBeUndefined()
  })

  it('remembers what is stuck on', async () => {
    const entry = await add(fx.chair, 2)
    await assign()
    const [first] = await collectStickers(fx.exercise.id)
    await setStickersAttached([first.sticker!.id], true, fx.inspector.id)
    const after = await stickersByTag(fx.exercise.id)
    expect(after.get(first.tag)).toMatchObject({ attachedBy: fx.inspector.id, syncStatus: 'pending' })
    expect(after.get(entry.tagNumbers[1])?.attachedAt).toBeUndefined()
  })
})

describe('spare stickers', () => {
  const free = async () => (await spareStickers(fx.exercise.id)).free.map((row) => row.code)
  const found = () => ({
    exerciseId: fx.exercise.id, actorId: fx.inspector.id, date: '2026-01-05', roomId: fx.room.id, condition: 'G' as const,
  })
  const photo = { id: 'ph_1', data: new ArrayBuffer(4), contentType: 'image/jpeg', width: 1, height: 1 }

  beforeEach(async () => {
    await add(fx.chair, 2)
    await assign()
    await addSpareStickers(fx.exercise.id, fx.org.id, 4)
  })

  it('follow the numbers already given and belong to nothing', async () => {
    expect((await free()).map((code) => code.slice(0, -1))).toEqual(['SNPS10003', 'SNPS10004', 'SNPS10005', 'SNPS10006'])
    expect(await stickerPath(fx.exercise.id, (await free())[0])).toBe(`/stickers/spare/${(await free())[0]}`)
    expect((await stickersByTag(fx.exercise.id)).size).toBe(2)
    // The next asset is numbered after them, not with one of them.
    await add(fx.table, 1)
    expect(await assign()).toBe(1)
    expect(await free()).toHaveLength(4)
  })

  it('register what was found, on the card of its kind, one sticker for each', async () => {
    const [a, b, c] = await free()
    const saved = await registerWithSpares({ ...found(), assetTypeId: fx.chair.id, brand: 'Kenpoly' }, [b, a], [photo])
    expect(saved.tags).toHaveLength(2)
    expect(await codeOf(saved.tags[0])).toBe(b)
    expect(await codeOf(saved.tags[1])).toBe(a)
    const card = (await db.entries.get(saved.entryId))!
    expect(card.quantity).toBe(4)
    for (const tag of card.tagNumbers) {
      const detail = card.itemDetails!.find((item) => item.tagNumber === tag)!
      const isNew = saved.tags.includes(tag)
      expect([detail.brand, detail.representativePhotoIds]).toEqual(isNew ? ['Kenpoly', ['ph_1']] : ['', []])
    }
    expect(await db.photos.get('ph_1')).toMatchObject({ entryId: saved.entryId, syncStatus: 'pending' })
    expect((await stickersByTag(fx.exercise.id)).get(saved.tags[0])).toMatchObject({ attachedBy: fx.inspector.id, syncStatus: 'pending' })
    expect(await stickerPath(fx.exercise.id, a)).toBe(`/asset/${saved.entryId}?tag=${saved.tags[1]}`)

    const named = await registerWithSpares({ ...found(), assetTypeId: '', name: 'Fish tank' }, [c], [])
    expect(await db.entries.get(named.entryId)).toMatchObject({ isUnlistedItem: true, unlistedItemName: 'Fish tank', assetTypeId: null, quantity: 1 })
    expect(await spareStickers(fx.exercise.id)).toMatchObject({ used: 3, free: [{}] })
  })

  it('save nothing at all when a sticker was used meanwhile', async () => {
    const [a, b] = await free()
    const chairs = (await collectStickers(fx.exercise.id)).map((label) => label.tag)
    await linkSpares(fx.exercise.id, [a], [chairs[0]], fx.inspector.id)
    const before = [await db.entries.toArray(), await db.assetEvents.count()]
    await expect(registerWithSpares({ ...found(), assetTypeId: fx.table.id }, [b, a], [photo])).rejects.toMatchObject({ code: 'used' })
    await expect(linkSpares(fx.exercise.id, [b, b], chairs, fx.inspector.id)).rejects.toMatchObject({ code: 'used' })
    expect([await db.entries.toArray(), await db.assetEvents.count()]).toEqual(before)
    expect(await db.photos.count()).toBe(0)
    expect(await free()).toContain(b)
  })

  it('replace a lost sticker for good, but come free again after a mistake', async () => {
    const [a, b] = await free()
    const [first] = await collectStickers(fx.exercise.id)
    await linkSpares(fx.exercise.id, [a], [first.tag], fx.inspector.id)
    expect(await codeOf(first.tag)).toBe(a)
    expect(await stickerPath(fx.exercise.id, first.sticker!.code)).toBeNull()

    // Put on the wrong asset: the sticker is still there to be scanned.
    await releaseSpare(fx.exercise.id, first.tag)
    expect(await codeOf(first.tag)).toBeUndefined()
    expect(await free()).toContain(a)

    // Spoiled in its turn: that number is over.
    await linkSpares(fx.exercise.id, [a], [first.tag], fx.inspector.id)
    await linkSpares(fx.exercise.id, [b], [first.tag], fx.inspector.id)
    expect(await stickerPath(fx.exercise.id, a)).toBeNull()

    const saved = await registerWithSpares({ ...found(), assetTypeId: fx.table.id }, [(await free())[0]], [])
    const [code] = [(await codeOf(saved.tags[0]))!]
    await deleteEntry(saved.entryId)
    expect(await free()).toContain(code)
  })
})

describe('the print file', () => {
  it('fits as many stickers on a sheet as promised to the printer', () => {
    expect(sheetGrid('metre', '30x15')).toEqual({ columns: 30, rows: 57, perSheet: 1710 })
    expect(sheetGrid('metre', '30x10')).toEqual({ columns: 30, rows: 81, perSheet: 2430 })
    expect(sheetGrid('a4', '30x15').perSheet).toBe(96)
    expect(sheetGrid('a3', '30x15')).toEqual({ columns: 8, rows: 23, perSheet: 184 })
  })

  it('marks each room, and can leave its name out', async () => {
    await add(fx.chair, 2)
    await add(fx.chair, 1, fx.room2)
    await assign()
    const labels = await collectStickers(fx.exercise.id)
    const cells = sheetCells(labels, { nameRooms: true })
    expect(cells.map((cell) => (cell.kind === 'room' ? cell.title : '#'))).toEqual(['P3', '#', '#', 'P4', '#'])
    const [page] = await drawSheets(sheetCells(labels, { nameRooms: false }), 'a4', '30x15')
    expect(page).not.toMatch(/P3|P4|Floor/)
    const withSpares = sheetCells(labels, { nameRooms: false, spares: { title: 'Spare', codes: ['SNPS100990', 'SNPS100991'] } })
    expect(withSpares.slice(-3)).toEqual([
      { kind: 'room', title: 'Spare', place: '', range: '2: SNPS100990 - 100991' },
      { kind: 'sticker', code: 'SNPS100990' },
      { kind: 'sticker', code: 'SNPS100991' },
    ])
  })

  it('writes long room and floor names on a marker in full', async () => {
    // Account section filled the width exactly, and lost its last letter to rounding.
    const titles = ['Under Staircase - Cleaning store', 'Account section', 'Library temporary dormitory', 'Ladies staff toilet']
    const [page] = await drawSheets(
      titles.map((title) => ({ kind: 'room', title, place: 'Administration Block, 2nd Floor', range: '9: SNPS100526 - 100604' })),
      'a4',
      '30x15',
    )
    for (const title of titles) expect(page).toContain(`(${title.toUpperCase()})`)
    expect(page.split('(Administration Block, 2nd Floor)')).toHaveLength(titles.length + 1)
  })

  it.each(['30x15', '30x10'] as const)('draws a QR that reads as the number, blank space included (%s)', async (size) => {
    const code = formatSticker('SNPS', 10_042)
    const [page] = await drawSheets([{ kind: 'sticker', code }], 'a4', size)
    const [, scale, quiet] = /q ([\d.]+) 0 0 \1 ([\d.]+) \2 cm/.exec(page)!
    // Four blank modules, as the QR standard asks.
    expect(Number(quiet) / Number(scale)).toBeCloseTo(4, 1)

    const dots = 6
    const side = 29 * dots
    const pixels = new Uint8ClampedArray(side * side * 4).fill(255)
    const drawing = page.slice(page.indexOf(' cm\n', page.indexOf(`q ${scale}`)), page.indexOf('f\n'))
    for (const [, x, y, width] of drawing.matchAll(/^(\d+) (\d+) (\d+) 1 re$/gm)) {
      for (let row = 0; row < dots; row += 1) {
        for (let column = 0; column < Number(width) * dots; column += 1) {
          const at = (((24 - Number(y)) * dots + row) * side + (4 + Number(x)) * dots + column) * 4
          pixels.fill(0, at, at + 3)
        }
      }
    }
    expect(jsQR(pixels, side, side)?.data).toBe(code)
  })

  it('writes a PDF whose index points at its objects', async () => {
    const cells = Array.from({ length: 100 }, (_, i) => ({ kind: 'sticker' as const, code: formatSticker('SNPS', 10_001 + i) }))
    const blob = await stickerPdf(cells, 'a4', '30x15')
    const bytes = await new Promise<ArrayBuffer>((resolve) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as ArrayBuffer)
      reader.readAsArrayBuffer(blob)
    })
    const file = Array.from(new Uint8Array(bytes), (byte) => String.fromCharCode(byte)).join('')
    expect(file).toContain('/Count 2')
    const xref = Number(/startxref\n(\d+)/.exec(file)![1])
    expect(file.slice(xref, xref + 4)).toBe('xref')
    const offsets = [...file.slice(xref).matchAll(/^(\d{10}) 00000 n /gm)].map((match) => Number(match[1]))
    expect(offsets).toHaveLength(7)
    offsets.forEach((offset, i) => expect(file.slice(offset, offset + 7)).toBe(`${i + 1} 0 obj`))
  })
})
