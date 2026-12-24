import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '../db/db'
import { resetDb, seedFixture, type Fixture } from '../test/fixtures'
import { changeSelectedAssetNames, retagRoomEntries, saveEntry } from './entries'
import { setLabelsPrinted } from './label-prints'
import { collectLabels, roomsInLabels } from './labels'

let fx: Fixture

beforeEach(async () => {
  await resetDb()
  fx = await seedFixture()
})

function chairs(quantity: number, id?: string) {
  return saveEntry({
    id, exerciseId: fx.exercise.id, room: fx.room, floor: fx.floor, assetType: fx.chair, isUnlistedItem: false,
    quantity, serialNumbers: [], model: '', brand: '', condition: 'G', remarks: '',
    inspectorId: fx.inspector.id, notPresent: false,
  })
}

const labels = async () => (await collectLabels({ exerciseId: fx.exercise.id, scope: 'exercise' })).labels
const waiting = async () => (await labels()).filter((label) => !label.printedAt).map((label) => label.tag)

describe('printed labels', () => {
  it('shows only the item added after the room was printed as waiting', async () => {
    const entry = await chairs(2)
    await setLabelsPrinted(await labels(), true)
    expect(await waiting()).toEqual([])

    const after = await chairs(3, entry.id)
    expect(await waiting()).toEqual([after.tagNumbers[2]])
    expect(roomsInLabels(await labels())[0]).toMatchObject({ count: 3, unprinted: 1 })
  })

  it('leaves the entry itself untouched, so printing never clashes with an inspector', async () => {
    const entry = await chairs(2)
    await setLabelsPrinted(await labels(), true)
    expect(await db.entries.get(entry.id)).toEqual(entry)
  })

  it('takes one mark back without touching the others', async () => {
    const entry = await chairs(2)
    await setLabelsPrinted(await labels(), true)
    await setLabelsPrinted([{ entryId: entry.id, tag: entry.tagNumbers[0] }], false)
    expect(await waiting()).toEqual([entry.tagNumbers[0]])
  })

  it('forgets a tag that was given up, so a reissued number waits again', async () => {
    const entry = await chairs(3)
    await setLabelsPrinted(await labels(), true)
    await chairs(2, entry.id)
    const again = await chairs(3, entry.id)
    expect(again.tagNumbers).toEqual(entry.tagNumbers)
    expect(await waiting()).toEqual([entry.tagNumbers[2]])
  })

  it('asks for a renamed tag again, including when two items swap tags', async () => {
    const entry = await chairs(3)
    const [a, b] = entry.tagNumbers
    await setLabelsPrinted(await labels(), true)
    await retagRoomEntries({
      roomId: fx.room.id,
      actorId: fx.inspector.id,
      changes: [
        { entryId: entry.id, currentTag: a, proposedTag: b },
        { entryId: entry.id, currentTag: b, proposedTag: a },
      ],
    })
    expect((await waiting()).sort()).toEqual([a, b].sort())
  })

  it('asks for an item again once its asset name is corrected', async () => {
    const entry = await chairs(2)
    await setLabelsPrinted(await labels(), true)
    await changeSelectedAssetNames({
      roomId: fx.room.id,
      actorId: fx.inspector.id,
      selections: [{ entryId: entry.id, tagNumber: entry.tagNumbers[1] }],
      target: { kind: 'custom', name: 'Bar stool' },
    })
    expect(await waiting()).toEqual([entry.tagNumbers[1]])
  })
})
