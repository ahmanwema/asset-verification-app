import { afterEach, beforeEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { BrowserRouter } from 'react-router-dom'
import App from '../App'
import { I18nProvider } from '../i18n'
import { SessionProvider } from '../state/session'
import { SEED_PASSWORD, seedIfEmpty } from '../db/seed'
import { db } from '../db/db'
import { saveEntry } from '../lib/entries'
import type { InspectionEntry } from '../types'
import { resetDb } from './fixtures'

let entry: InspectionEntry

beforeEach(async () => {
  await resetDb()
  window.localStorage.clear()
  await seedIfEmpty()
  const room = (await db.rooms.toArray()).find((candidate) => candidate.name === 'P3')!
  entry = await saveEntry({
    exerciseId: room.exerciseId,
    room,
    floor: (await db.floors.get(room.floorId))!,
    assetType: (await db.assetTypes.toArray()).find((type) => type.name === 'Student Chair'),
    isUnlistedItem: false,
    quantity: 2,
    serialNumbers: [],
    model: '',
    brand: '',
    condition: 'G',
    remarks: '',
    inspectorId: (await db.inspectors.toArray())[0].id,
    notPresent: false,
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

it('moves an asset with a new custodian, then disposes of it, from its own page', async () => {
  const [tag] = entry.tagNumbers
  await open(`/asset/${entry.id}?tag=${tag}`)
  fireEvent.click(await screen.findByRole('button', { name: 'Move to a room' }))
  let dialog = await screen.findByRole('dialog')
  const p4 = (await db.rooms.toArray()).find((room) => room.name === 'P4')!
  await within(dialog).findByRole('option', { name: 'P4' })
  fireEvent.change(within(dialog).getByLabelText('Move to'), { target: { value: p4.id } })
  fireEvent.change(within(dialog).getByLabelText(/New custodian/), { target: { value: 'Neema' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

  expect(await screen.findByText('Moved from P3 to P4')).toBeTruthy()
  expect(screen.getByText('Custodian: Neema')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'Dispose' }))
  dialog = await screen.findByRole('dialog')
  fireEvent.change(within(dialog).getByLabelText('How it left'), { target: { value: 'donated' } })
  fireEvent.change(within(dialog).getByLabelText('Given to'), { target: { value: 'Orphanage' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

  expect(await screen.findByText(/no longer in the register/)).toBeTruthy()
  expect(screen.getByText('To Orphanage')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Move to a room' })).toBeNull()
}, 10_000)

it('names one custodian for several chosen assets', async () => {
  await open('/movements')
  fireEvent.click(await screen.findByRole('button', { name: 'Select all 2' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Set custodian' }))
  const dialog = await screen.findByRole('dialog')
  fireEvent.change(within(dialog).getByLabelText('Custodian name'), { target: { value: 'Asha' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(screen.getAllByText('Asha')).toHaveLength(2))
  expect(await db.assetEvents.count()).toBe(2)
}, 10_000)
