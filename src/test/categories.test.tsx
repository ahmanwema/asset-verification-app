import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrowserRouter } from 'react-router-dom'
import App from '../App'
import { I18nProvider } from '../i18n'
import { SessionProvider } from '../state/session'
import { SEED_PASSWORD, seedIfEmpty } from '../db/seed'
import { db, setMeta } from '../db/db'
import { saveEntry } from '../lib/entries'
import { resetDb } from './fixtures'

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(async () => {
  await resetDb()
  window.localStorage.clear()
  window.history.pushState({}, '', '/')
  await seedIfEmpty()
})
afterEach(async () => {
  // Let the page finish its background reads before the next test closes the database.
  cleanup()
  await new Promise((resolve) => setTimeout(resolve, 100))
  vi.unstubAllGlobals()
})

async function openAssetTypes() {
  render(<I18nProvider><SessionProvider><BrowserRouter><App /></BrowserRouter></SessionProvider></I18nProvider>)
  fireEvent.change(await screen.findByLabelText(/email/i), { target: { value: 'admin@sufa.ac.tz' } })
  fireEvent.change(screen.getByLabelText(/password/i), { target: { value: SEED_PASSWORD } })
  fireEvent.click(screen.getByRole('button', { name: /sign in/i }))
  fireEvent.click(await screen.findByText('Setup'))
  fireEvent.click(await screen.findByRole('button', { name: 'Asset types' }))
}

it('shows both services side by side and saves only what the admin accepts', async () => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/vision/status')) return reply({ configured: true, model: 'gpt-4o', models: [], providers: ['openai', 'claude'] })
    if (url.includes('/classify')) {
      const { provider, items } = JSON.parse(String(init?.body)) as { provider: string; items: Array<{ id: string; name: string }> }
      return reply({ results: items.map(({ id, name }) => ({
        id,
        category: name === 'Burner' ? (provider === 'claude' ? 'Office Equipment' : 'Equipment') : 'Equipment',
        confidence: provider === 'claude' ? 0.8 : 0.9,
      })) })
    }
    return reply({}, 401)
  }))
  for (const type of await db.assetTypes.toArray()) await db.assetTypes.update(type.id, { category: 'Other' })
  await openAssetTypes()
  await setMeta('syncToken', 'test-token')

  const button = await screen.findByRole('button', { name: /Sort the unsorted/ })
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(button)
  fireEvent.click(await screen.findByRole('button', { name: /Claude: Office Equipment/ }))
  const category = async () => (await db.assetTypes.toArray()).find((type) => type.name === 'Burner')?.category
  expect(await category()).toBe('Other')

  fireEvent.click(screen.getByRole('button', { name: /^Save \d+ changes$/ }))
  await waitFor(async () => expect(await category()).toBe('Office Equipment'))
})

it('prices a new cost at the approved rate of its category', async () => {
  const exercise = (await db.exercises.toArray())[0]
  const room = (await db.rooms.toArray())[0]
  const floor = (await db.floors.get(room.floorId))!
  const chair = (await db.assetTypes.toArray()).find((type) => type.name === 'Student Chair')!
  await saveEntry({
    exerciseId: exercise.id, room, floor, assetType: chair, isUnlistedItem: false, quantity: 1, serialNumbers: [], model: '',
    brand: '', condition: 'G', remarks: '', inspectorId: exercise.teamLeaderId, notPresent: false,
  })
  await openAssetTypes()
  fireEvent.click(await screen.findByRole('button', { name: 'Save categories and rates' }))
  await waitFor(async () => expect((await db.organizations.toArray())[0].categoryPolicies?.length).toBeGreaterThan(0))

  window.history.pushState({}, '', '/finance/types')
  window.dispatchEvent(new PopStateEvent('popstate'))
  fireEvent.click(await screen.findByRole('button', { name: /Fill in the cost/ }))
  expect(await screen.findByText(/Furniture and Fittings: 12.5% a year/)).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Acquisition date'), { target: { value: '2024-01-10' } })
  fireEvent.change(screen.getByLabelText('Cost per item (TZS)'), { target: { value: '120000' } })
  fireEvent.click(screen.getByRole('button', { name: /^Save for 1 tag/ }))
  await waitFor(async () => {
    const record = (await db.entries.toArray())[0].financialRecords?.[0]
    expect(record).toMatchObject({ depreciationMethod: 'diminishing_balance', annualDepreciationRate: 12.5, originalCost: 120_000 })
  })
})

it('fills the category of a new asset type from its name, but never over a manual choice', async () => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) =>
    String(input).includes('/classify')
      ? reply({ results: [{ id: 'new', category: 'ICT Equipment', confidence: 0.95 }] })
      : reply({}, 401)))
  await openAssetTypes()
  await setMeta('syncToken', 'test-token')
  const category = (await screen.findByLabelText('Category')) as HTMLSelectElement
  expect(category.tagName).toBe('SELECT')
  expect(category.options.length).toBe(7)

  const name = screen.getByLabelText('English name (default)')
  fireEvent.change(name, { target: { value: 'Laptop' } })
  fireEvent.blur(name)
  await waitFor(() => expect(category.value).toBe('ICT Equipment'))

  fireEvent.change(category, { target: { value: 'Furniture and Fittings' } })
  fireEvent.change(name, { target: { value: 'Laptop stand' } })
  fireEvent.blur(name)
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(category.value).toBe('Furniture and Fittings')
})

it('asks for a manual choice when the category could not be found', async () => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) =>
    String(input).includes('/classify') ? reply({ error: 'internal' }, 500) : reply({}, 401)))
  await openAssetTypes()
  await setMeta('syncToken', 'test-token')
  const name = await screen.findByLabelText('English name (default)')
  fireEvent.change(name, { target: { value: 'Laptop' } })
  fireEvent.blur(name)
  expect(await screen.findByText(/Choose it from the list/)).toBeTruthy()
  expect((screen.getByLabelText('Category') as HTMLSelectElement).value).toBe('Other')
})
