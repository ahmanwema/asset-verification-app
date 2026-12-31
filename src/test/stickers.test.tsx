import { afterEach, beforeEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrowserRouter } from 'react-router-dom'
import App from '../App'
import { I18nProvider } from '../i18n'
import { SessionProvider } from '../state/session'
import { SEED_PASSWORD, seedIfEmpty } from '../db/seed'
import { db } from '../db/db'
import { saveEntry } from '../lib/entries'
import { addSpareStickers, assignStickers, spareStickers } from '../lib/stickers'
import { resetDb } from './fixtures'

beforeEach(async () => {
  await resetDb()
  window.localStorage.clear()
  await seedIfEmpty()
  const room = (await db.rooms.toArray()).find((candidate) => candidate.name === 'P3')!
  await saveEntry({
    exerciseId: room.exerciseId, room, floor: (await db.floors.get(room.floorId))!,
    assetType: (await db.assetTypes.toArray()).find((type) => type.name === 'Student Chair'),
    isUnlistedItem: false, quantity: 2, serialNumbers: [], model: '', brand: '', condition: 'G', remarks: '',
    inspectorId: (await db.inspectors.toArray())[0].id, notPresent: false,
  })
})
afterEach(async () => {
  cleanup()
  await new Promise((resolve) => setTimeout(resolve, 100))
})

async function open(path: string) {
  window.history.pushState({}, '', path)
  render(<I18nProvider><SessionProvider><BrowserRouter><App /></BrowserRouter></SessionProvider></I18nProvider>)
  fireEvent.change(await screen.findByLabelText(/email/i), { target: { value: 'admin@sufa.ac.tz' } })
  fireEvent.change(screen.getByLabelText(/password/i), { target: { value: SEED_PASSWORD } })
  fireEvent.click(screen.getByRole('button', { name: /sign in/i }))
}

it('gives out no numbers while the server cannot be asked', async () => {
  window.confirm = () => true
  await open('/stickers')
  expect(await screen.findByText('2 assets have no number yet')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Letters before the number'), { target: { value: 'snps' } })
  fireEvent.click(screen.getByRole('button', { name: 'Give 2 assets their numbers' }))
  expect(await screen.findByText(/Connect to the internet first/)).toBeTruthy()
  expect(await db.stickers.count()).toBe(0)
})

it('shows a room which number goes where, and finds the asset by its number', async () => {
  const exercise = (await db.exercises.toArray())[0]
  await assignStickers(exercise.id, exercise.orgId, 'SNPS')
  const [first, second] = (await db.stickers.toArray()).map((row) => row.code)
  await open('/stickers')
  // Printing waits until the server holds the numbers.
  expect(await screen.findByText(/2 numbers have not reached the server/)).toBeTruthy()

  fireEvent.click(await screen.findByRole('link', { name: /P3/ }))
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(first) }))
  await waitFor(() => expect(screen.getByRole('button', { name: new RegExp(first) }).getAttribute('aria-pressed')).toBe('true'))
  expect((await db.stickers.where('code').equals(first).first())?.attachedAt).toBeTruthy()
  expect((await db.stickers.where('code').equals(second).first())?.attachedAt).toBeUndefined()

  fireEvent.click(screen.getByRole('link', { name: 'Back' }))
  const search = await screen.findByLabelText('Find by sticker number')
  fireEvent.change(search, { target: { value: first.slice(4, 9) + ((Number(first[9]) + 1) % 10) } })
  fireEvent.click(screen.getByRole('button', { name: 'Show asset' }))
  expect(await screen.findByText(/mistyped/)).toBeTruthy()
  fireEvent.change(search, { target: { value: first.slice(4) } })
  fireEvent.click(screen.getByRole('button', { name: 'Show asset' }))
  expect(await screen.findByRole('heading', { name: 'Student Chair' })).toBeTruthy()
  expect(screen.getByText(first)).toBeTruthy()
})

it('shows every photo of an item beside its numbers', async () => {
  const exercise = (await db.exercises.toArray())[0]
  await assignStickers(exercise.id, exercise.orgId, 'SNPS')
  const [chair] = await db.entries.toArray()
  const take = async (ids: string[]) => {
    await db.photos.bulkPut(ids.map((id) => ({
      id, entryId: chair.id, exerciseId: exercise.id, data: new ArrayBuffer(1), contentType: 'image/jpeg', width: 1, height: 1, createdAt: 1, syncStatus: 'synced' as const,
    })))
    await db.entries.update(chair.id, { photoIds: ids, itemDetails: undefined })
  }
  await take(['ph_1'])
  await open(`/stickers/${chair.roomId}`)
  expect(await screen.findByText('Photos taken: 1, for 2 items')).toBeTruthy()
  expect(screen.queryByRole('group', { name: 'Photos: Student Chair' })).toBeNull()

  await take(['ph_1', 'ph_2', 'ph_3'])
  expect(await screen.findByRole('group', { name: 'Photos: Student Chair' })).toBeTruthy()
  expect(screen.queryByText(/Photos taken/)).toBeNull()
  fireEvent.click(await screen.findByRole('button', { name: 'See the photos larger: Student Chair, 3 / 3' }))
  expect(await screen.findByText('3 / 3')).toBeTruthy()
})

it('gives a spare sticker to a new item, and another to one of the register', async () => {
  const exercise = (await db.exercises.toArray())[0]
  await assignStickers(exercise.id, exercise.orgId, 'SNPS')
  await addSpareStickers(exercise.id, exercise.orgId, 3)
  const [a, b, c] = (await spareStickers(exercise.id)).free.map((row) => row.code)
  const [chair] = await db.entries.toArray()
  await open(`/stickers/${chair.roomId}`)
  expect(await screen.findByRole('button', { name: /Scan a spare one/ })).toBeTruthy()
  fireEvent.click(screen.getByRole('link', { name: 'Back' }))
  expect(await screen.findByText('3 left, 0 used')).toBeTruthy()

  fireEvent.change(await screen.findByLabelText('Find by sticker number'), { target: { value: a } })
  fireEvent.click(screen.getByRole('button', { name: 'Show asset' }))
  expect(await screen.findByRole('heading', { name: 'This sticker has no asset yet' })).toBeTruthy()
  // The room just worked in is chosen, and what still waits there is pointed out.
  await waitFor(() => expect((screen.getByLabelText('Room') as HTMLSelectElement).value).toBe(chair.roomId))
  expect(await screen.findByText('Student Chair (2)')).toBeTruthy()

  fireEvent.change(screen.getByLabelText('Sticker number'), { target: { value: b.slice(4) } })
  fireEvent.click(screen.getByRole('button', { name: 'Add' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Register 2 item(s) with this sticker' }))
  expect(await screen.findByText('Choose the asset type')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Asset type'), { target: { value: 'unlisted' } })
  fireEvent.change(await screen.findByLabelText('Item name'), { target: { value: 'Fish tank' } })
  fireEvent.click(screen.getByRole('button', { name: 'Register 2 item(s) with this sticker' }))
  expect(await screen.findByText('2 sticker(s) have their asset')).toBeTruthy()
  expect((await db.entries.toArray()).find((entry) => entry.unlistedItemName === 'Fish tank')?.quantity).toBe(2)

  window.history.pushState({}, '', `/stickers/spare/${c}`)
  window.dispatchEvent(new PopStateEvent('popstate'))
  fireEvent.click(await screen.findByRole('radio', { name: 'In the register' }).catch(() => screen.getByRole('button', { name: 'In the register' })))
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(chair.tagNumbers[0]) }))
  fireEvent.click(screen.getByRole('button', { name: 'Put the sticker on this asset (1 of 1 chosen)' }))
  expect(await screen.findByText('1 sticker(s) have their asset')).toBeTruthy()
  expect((await db.stickers.where('code').equals(c).first())?.tagNumber).toBe(chair.tagNumbers[0])
  expect((await spareStickers(exercise.id)).used).toBe(3)
})

it('adds a missing item with the next spare numbers, to be stuck on later', async () => {
  const exercise = (await db.exercises.toArray())[0]
  await assignStickers(exercise.id, exercise.orgId, 'SNPS')
  await addSpareStickers(exercise.id, exercise.orgId, 3)
  const [a, b, c] = (await spareStickers(exercise.id)).free.map((row) => row.code)
  const [chair] = await db.entries.toArray()
  await open(`/stickers/${chair.roomId}`)
  fireEvent.click(await screen.findByRole('link', { name: /Add an item missing here/ }))
  expect(await screen.findByText(a)).toBeTruthy()

  fireEvent.change(screen.getByLabelText('How many of this item'), { target: { value: '9' } })
  fireEvent.change(screen.getByLabelText('Asset type'), { target: { value: 'unlisted' } })
  fireEvent.change(await screen.findByLabelText('Item name'), { target: { value: 'CPU desktop' } })
  fireEvent.click(screen.getByRole('button', { name: /^Add \d+ item/ }))
  expect(await screen.findByText('Write a number from 1 to 3')).toBeTruthy()
  expect((await spareStickers(exercise.id)).used).toBe(0)

  fireEvent.change(screen.getByLabelText('How many of this item'), { target: { value: '2' } })
  fireEvent.click(await screen.findByRole('button', { name: 'Add 2 item(s)' }))
  expect(await screen.findByText(`${a}, ${b}`)).toBeTruthy()
  const added = (await db.entries.toArray()).find((entry) => entry.unlistedItemName === 'CPU desktop')!
  expect(added.roomId).toBe(chair.roomId)
  const rows = await db.stickers.where('code').anyOf([a, b]).toArray()
  expect(rows.map((row) => row.tagNumber).sort()).toEqual([...added.tagNumbers].sort())
  expect(rows.every((row) => row.attachedAt === undefined && row.syncStatus === 'pending')).toBe(true)
  expect((await spareStickers(exercise.id)).free.map((row) => row.code)).toEqual([c])

  fireEvent.click(screen.getByRole('link', { name: 'Back to the room' }))
  expect(await screen.findByText(`On the spare sheet: ${a}, ${b}`)).toBeTruthy()
  fireEvent.click(screen.getByRole('link', { name: 'Back' }))
  fireEvent.click(await screen.findByRole('link', { name: /Spare stickers still to stick on \(2\)/ }))
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(a) }))
  await waitFor(() => expect(screen.queryByRole('button', { name: new RegExp(a) })).toBeNull())
  expect((await db.stickers.where('code').equals(a).first())?.attachedAt).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: new RegExp(b) }))
  expect(await screen.findByText('No spare stickers are waiting to be stuck on')).toBeTruthy()
})
