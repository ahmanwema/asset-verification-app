import { afterEach, beforeEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrowserRouter } from 'react-router-dom'
import App from '../App'
import { I18nProvider } from '../i18n'
import { SessionProvider } from '../state/session'
import { SEED_PASSWORD, seedIfEmpty } from '../db/seed'
import { db } from '../db/db'
import { saveEntry } from '../lib/entries'
import { assignStickers } from '../lib/stickers'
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
