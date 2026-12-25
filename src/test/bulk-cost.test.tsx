import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { BrowserRouter } from 'react-router-dom'
import App from '../App'
import { I18nProvider } from '../i18n'
import { SessionProvider } from '../state/session'
import { SEED_PASSWORD, seedIfEmpty } from '../db/seed'
import { db } from '../db/db'
import { saveEntry } from '../lib/entries'
import { resetDb } from './fixtures'

beforeEach(async () => {
  await resetDb()
  window.localStorage.clear()
  await seedIfEmpty()
  // jsdom has no object URLs.
  URL.createObjectURL = vi.fn(() => 'blob:photo')
  URL.revokeObjectURL = vi.fn()
  const chair = (await db.assetTypes.toArray()).find((type) => type.name === 'Student Chair')!
  for (const [name, quantity] of [['P3', 3], ['P4', 2]] as const) {
    const room = (await db.rooms.toArray()).find((candidate) => candidate.name === name)!
    const entry = await saveEntry({
      exerciseId: room.exerciseId, room, floor: (await db.floors.get(room.floorId))!, assetType: chair, isUnlistedItem: false, quantity,
      serialNumbers: [], model: '', brand: '', condition: 'G', remarks: '', inspectorId: (await db.inspectors.toArray())[0].id, notPresent: false,
    })
    await db.photos.add({
      id: `ph-${name}`, entryId: entry.id, exerciseId: room.exerciseId, data: new ArrayBuffer(8), contentType: 'image/jpeg',
      width: 1, height: 1, createdAt: 1, syncStatus: 'synced',
    })
    await db.entries.update(entry.id, { photoIds: [`ph-${name}`] })
  }
})
afterEach(async () => {
  cleanup()
  await new Promise((resolve) => setTimeout(resolve, 100))
})

it('steps through the photos of a type and costs only the room shown', async () => {
  window.history.pushState({}, '', '/finance/bulk')
  render(<I18nProvider><SessionProvider><BrowserRouter><App /></BrowserRouter></SessionProvider></I18nProvider>)
  fireEvent.change(await screen.findByLabelText(/email/i), { target: { value: 'admin@sufa.ac.tz' } })
  fireEvent.change(screen.getByLabelText(/password/i), { target: { value: SEED_PASSWORD } })
  fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

  fireEvent.click(await screen.findByRole('button', { name: /Choose an asset type/ }))
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'chair' } })
  fireEvent.click(await screen.findByRole('button', { name: /Student Chair.*5 of 5 without a cost/ }))

  const photos = await screen.findByRole('group', { name: 'Photos: Student Chair' })
  expect(within(photos).getByText('1 / 2')).toBeTruthy()
  expect(await within(photos).findByAltText('Student Chair, P3')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Apply to'), { target: { value: 'rooms' } })
  fireEvent.click(within(photos).getByRole('button', { name: 'Next photo' }))
  expect(within(photos).getByText('2 / 2')).toBeTruthy()
  fireEvent.click(within(photos).getByLabelText('Cost the items in this room'))

  fireEvent.change(screen.getByLabelText('Acquisition date'), { target: { value: '2024-01-10' } })
  fireEvent.change(screen.getByLabelText('Cost per item (TZS)'), { target: { value: '45000' } })
  fireEvent.change(screen.getByLabelText('Useful life (years)'), { target: { value: '8' } })
  fireEvent.click(screen.getByRole('button', { name: 'Apply to 2 tags' }))

  await waitFor(async () => {
    const counts = (await db.entries.toArray()).map((entry) => [entry.quantity, entry.financialRecords?.length ?? 0]).sort()
    expect(counts).toEqual([[2, 2], [3, 0]])
  })
  // Still here, ready for the other room at another price.
  expect(await screen.findByText('2 costed')).toBeTruthy()
  expect((screen.getByLabelText('Cost per item (TZS)') as HTMLInputElement).value).toBe('')
}, 10_000)
