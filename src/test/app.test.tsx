import { shortLabelPath } from '../lib/label-size'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { BrowserRouter } from 'react-router-dom'
import App from '../App'
import { I18nProvider } from '../i18n'
import { SessionProvider } from '../state/session'
import { SEED_PASSWORD, seedIfEmpty, startFresh } from '../db/seed'
import { db, setMeta } from '../db/db'
import { sha256 } from '../lib/hash'
import { resetDb } from './fixtures'
import { saveEntry } from '../lib/entries'

function renderApp() {
  return render(
    <I18nProvider>
      <SessionProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </SessionProvider>
    </I18nProvider>,
  )
}

async function signIn() {
  renderApp()
  const email = await screen.findByLabelText(/email/i)
  const password = screen.getByLabelText(/password/i)
  fireEvent.change(email, { target: { value: 'admin@sufa.ac.tz' } })
  fireEvent.change(password, { target: { value: SEED_PASSWORD } })
  fireEvent.click(screen.getByRole('button', { name: /sign in/i }))
}

beforeEach(async () => {
  await resetDb()
  window.localStorage.clear()
  window.history.pushState({}, '', '/')
  await seedIfEmpty()
})

describe('sample data', () => {
  it('loads the Sufa Schools layout exactly once', async () => {
    expect(await db.blocks.count()).toBe(1)
    expect(await db.floors.count()).toBe(5)
    expect(await db.rooms.count()).toBe(51)
    expect(await db.assetTypes.count()).toBe(16)

    await seedIfEmpty() // idempotent: a second call must not duplicate anything
    expect(await db.rooms.count()).toBe(51)
  })
})

describe('blocks', () => {
  it('keeps a deleted room as a sync tombstone and hides it from the floor plan', async () => {
    await signIn()
    fireEvent.click(await screen.findByText('Setup'))
    fireEvent.click(await screen.findByRole('button', { name: 'Blocks, floors & rooms' }))

    fireEvent.click(await screen.findByText('Ground Floor'))
    const roomInput = await screen.findByDisplayValue('Toilet Boys')
    const roomRow = roomInput.closest('li') as HTMLElement
    const ground = await db.floors.filter((candidate) => candidate.name === 'Ground Floor').first()
    const room = await db.rooms
      .filter((candidate) => candidate.name === 'Toilet Boys' && candidate.floorId === ground?.id)
      .first()

    fireEvent.click(within(roomRow).getByRole('button', { name: 'Delete' }))

    await waitFor(async () => {
      expect(await db.rooms.get(room!.id)).toMatchObject({ deleted: true, syncStatus: 'pending' })
      expect(screen.queryByDisplayValue('Toilet Boys')).toBeNull()
    })

    fireEvent.click(screen.getByText('Inspect'))
    fireEvent.click(await screen.findByText('Ground Floor'))
    expect(screen.queryByText('Toilet Boys')).toBeNull()
  })

  it('adds a block and moves one room without moving the rest of its floor', async () => {
    await signIn()
    fireEvent.click(await screen.findByText('Setup'))
    fireEvent.click(await screen.findByRole('button', { name: 'Blocks, floors & rooms' }))

    fireEvent.change(await screen.findByPlaceholderText('Block name'), { target: { value: 'Administration Block' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add block' }))

    const block = await waitFor(async () => {
      const row = await db.blocks.filter((candidate) => candidate.name === 'Administration Block').first()
      expect(row).toBeTruthy()
      return row!
    })

    fireEvent.change(screen.getByPlaceholderText('Block name'), { target: { value: 'Block B' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add block' }))
    const blockB = await waitFor(async () => {
      const row = await db.blocks.filter((candidate) => candidate.name === 'Block B').first()
      expect(row).toBeTruthy()
      return row!
    })
    const blockBSection = (await screen.findByDisplayValue('Block B')).closest('section') as HTMLElement
    fireEvent.change(within(blockBSection).getByPlaceholderText('Floor name'), { target: { value: 'Ground' } })
    fireEvent.click(within(blockBSection).getByRole('button', { name: 'Add floor' }))
    await waitFor(async () => {
      const floor = await db.floors.filter((candidate) => candidate.name === 'Ground').first()
      expect(floor?.blockId).toBe(blockB.id)
    })

    const floorHeading = await screen.findByText('1st Floor')
    fireEvent.click(floorHeading)
    const floorCard = floorHeading.closest('div.card') as HTMLElement
    const originalFloor = await db.floors.filter((candidate) => candidate.name === '1st Floor').first()
    const originalRoomCount = await db.rooms.where('floorId').equals(originalFloor!.id).count()
    const firstRoom = (await db.rooms.where('floorId').equals(originalFloor!.id).sortBy('sortOrder'))[0]
    fireEvent.change(within(floorCard).getAllByLabelText('Room block')[0], { target: { value: block.id } })

    await waitFor(async () => {
      const floor = await db.floors.filter((candidate) => candidate.name === '1st Floor').first()
      expect(floor?.blockId).toBe(originalFloor?.blockId)
      expect((await db.rooms.get(firstRoom.id))?.blockId).toBe(block.id)
      expect(await db.rooms.where('floorId').equals(floor!.id).count()).toBe(originalRoomCount)
    })

    fireEvent.click(screen.getByText('Inspect'))
    expect(await screen.findByText('Pick a block')).toBeTruthy()
    expect(screen.queryByText('1st Floor')).toBeNull()
    const blockBLink = (await screen.findByText('Block B')).closest('a') as HTMLAnchorElement
    fireEvent.click(blockBLink)
    expect(await screen.findByText('Ground')).toBeTruthy()
    fireEvent.click(screen.getByText('All blocks'))

    const adminLink = (await screen.findByText('Administration Block')).closest('a') as HTMLAnchorElement
    const mainLink = screen.getByText('Main Block').closest('a') as HTMLAnchorElement
    expect(adminLink.compareDocumentPosition(mainLink) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    fireEvent.click(adminLink)
    expect(await screen.findByText('1st Floor')).toBeTruthy()
  })
})

describe('sign in', () => {
  it('never shows the sample password on the sign-in page', async () => {
    renderApp()
    await screen.findByLabelText(/password/i)
    // The sample accounts are on this device, which is when it used to appear.
    expect(await db.inspectors.count()).toBeGreaterThan(0)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(document.body.textContent).not.toContain(SEED_PASSWORD)
  })

  it('refuses a wrong password and accepts the seeded one', async () => {
    renderApp()
    const email = await screen.findByLabelText(/email/i)
    fireEvent.change(email, { target: { value: 'admin@sufa.ac.tz' } })
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'nope' } })
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }))
    expect(await screen.findByText(/wrong email or password/i)).toBeTruthy()

    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: SEED_PASSWORD } })
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }))
    expect(await screen.findByText('Ground Floor')).toBeTruthy()
  })
})

describe('inspection walkthrough', () => {
  it('goes floor to room to checklist and records a missing item', async () => {
    await signIn()

    fireEvent.click(await screen.findByText('1st Floor'))
    const p3 = await screen.findByText('P3')
    fireEvent.click(p3)

    // The room checklist is pre-loaded with the whole catalog.
    expect(await screen.findByText('Student Chair')).toBeTruthy()
    expect(screen.getByText('Smart Board')).toBeTruthy()
    expect(await screen.findByText('0/16 items checked')).toBeTruthy()
    const roomHeading = screen.getByTestId('room-list-heading')
    expect(within(roomHeading).getByText('Current room')).toBeTruthy()
    expect(within(roomHeading).getByText('P3')).toBeTruthy()
    expect(within(roomHeading).getByText(/Main Block.*1st Floor/)).toBeTruthy()

    // One tap marks an asset type absent and advances the progress counter.
    const chairRow = screen.getByText('Student Chair').closest('div.card') as HTMLElement
    fireEvent.click(within(chairRow).getByRole('button', { name: /qty 0/i }))

    expect(await screen.findByText('1/16 items checked')).toBeTruthy()
    await waitFor(async () => {
      const entries = await db.entries.toArray()
      expect(entries).toHaveLength(1)
      expect(entries[0].notPresent).toBe(true)
      expect(entries[0].quantity).toBe(0)
      expect(entries[0].syncStatus).toBe('pending')
    })
  })

  it('records a counted item with auto-generated tags through the form', async () => {
    await signIn()

    fireEvent.click(await screen.findByText('1st Floor'))
    fireEvent.click(await screen.findByText('P3'))
    fireEvent.click(await screen.findByText('Student Chair'))

    // The tag preview reflects the quantity before anything is saved.
    const qty = await screen.findByDisplayValue('1')
    fireEvent.change(qty, { target: { value: '' } })
    expect((qty as HTMLInputElement).value).toBe('')
    fireEvent.change(qty, { target: { value: '3' } })
    expect((await screen.findAllByText('SC-MAIN-1F-P3-003')).length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))

    await waitFor(async () => {
      const entries = await db.entries.toArray()
      expect(entries).toHaveLength(1)
      expect(entries[0].quantity).toBe(3)
      expect(entries[0].tagNumbers).toEqual(['SC-MAIN-1F-P3-001', 'SC-MAIN-1F-P3-002', 'SC-MAIN-1F-P3-003'])
    })
  })
})

describe('searching long room and asset lists', () => {
  it('filters rooms by name or code without changing floor progress', async () => {
    await signIn()
    fireEvent.click(await screen.findByText('Ground Floor'))

    const search = await screen.findByLabelText('Search rooms')
    fireEvent.change(search, { target: { value: 'LBO' } })

    expect(await screen.findByText('Lab Biology Office')).toBeTruthy()
    expect(screen.queryByText('Staff Room Nursery')).toBeNull()
    expect(screen.getByText('0/17 rooms')).toBeTruthy()

    fireEvent.change(search, { target: { value: 'room-name-that-does-not-exist' } })
    expect(await screen.findByText('No matching results')).toBeTruthy()
  })

  it('filters asset types by English, Swahili, code or category while keeping total progress', async () => {
    await signIn()
    fireEvent.click(await screen.findByText('1st Floor'))
    fireEvent.click(await screen.findByText('P3'))

    const search = await screen.findByLabelText('Search asset types')
    fireEvent.change(search, { target: { value: 'mwanafunzi' } })

    expect(await screen.findByText('Student Chair')).toBeTruthy()
    expect(screen.getByText('Student Table')).toBeTruthy()
    expect(screen.queryByText('Smart Board')).toBeNull()
    expect(screen.getByText('Showing 2 of 16')).toBeTruthy()
    expect(screen.getByText('0/16 items checked')).toBeTruthy()

    fireEvent.change(search, { target: { value: 'WD' } })
    expect(await screen.findByText('Water Dispenser')).toBeTruthy()
    expect(screen.queryByText('Student Chair')).toBeNull()
  })
})

describe('more details', () => {
  async function openChairForm() {
    await signIn()
    fireEvent.click(await screen.findByText('1st Floor'))
    fireEvent.click(await screen.findByText('P3'))
    fireEvent.click(await screen.findByText('Student Chair'))
  }

  it('keeps the detail fields behind a collapsed section so the quick path stays short', async () => {
    await openChairForm()
    expect(await screen.findByText('More details')).toBeTruthy()
    // Collapsed by default: the inputs are not mounted.
    expect(screen.queryByLabelText('Material')).toBeNull()

    fireEvent.click(screen.getByText('More details'))
    expect(await screen.findByLabelText('Material')).toBeTruthy()
    expect(screen.getByLabelText('Colour')).toBeTruthy()
    expect(screen.getByLabelText('Item type')).toBeTruthy()
    expect(screen.getByLabelText('Additional features')).toBeTruthy()
    expect(screen.getByLabelText('Position in room')).toBeTruthy()
    expect(screen.getByLabelText('Description')).toBeTruthy()
  })

  it('saves the detail fields onto the entry', async () => {
    await openChairForm()
    fireEvent.click(await screen.findByText('More details'))

    fireEvent.change(await screen.findByLabelText('Material'), {
      target: { value: 'Wooden seat and backrest with metal frame' },
    })
    fireEvent.change(screen.getByLabelText('Colour'), { target: { value: 'Light Brown / Grey' } })
    fireEvent.change(screen.getByLabelText('Position in room'), { target: { value: 'Front left corner' } })
    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'Single-seater student chair with grey metal legs' },
    })
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))

    await waitFor(async () => {
      const [entry] = await db.entries.toArray()
      expect(entry.material).toBe('Wooden seat and backrest with metal frame')
      expect(entry.colour).toBe('Light Brown / Grey')
      expect(entry.specificPosition).toBe('Front left corner')
      expect(entry.description).toBe('Single-seater student chair with grey metal legs')
    })
  })

  it('reopens the section for an entry that already has details', async () => {
    await openChairForm()
    fireEvent.click(await screen.findByText('More details'))
    fireEvent.change(await screen.findByLabelText('Colour'), { target: { value: 'Grey' } })
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))

    // Wait for the room checklist to show the saved entry before reopening it,
    // so the assertion is not racing the save round-trip.
    await screen.findByText('1/16 items checked', undefined, { timeout: 5000 })
    fireEvent.click(screen.getByText('Student Chair'))
    expect(await screen.findByDisplayValue('Grey', undefined, { timeout: 5000 })).toBeTruthy()
  })
})

describe('photographing items of one type that do not look alike', () => {
  /**
   * Two school buses are one entry — same asset type, same room — but one is
   * a Toyota and the other an Eicher, so one picture cannot stand for both.
   * The shutter on each item's own card has to attach to that item.
   */
  it('attaches the shot to the item whose own camera button opened it', async () => {
    await signIn()
    fireEvent.click(await screen.findByText('1st Floor'))
    fireEvent.click(await screen.findByText('P3'))
    fireEvent.click(await screen.findByText('Student Chair'))

    const qty = await screen.findByDisplayValue('1')
    fireEvent.change(qty, { target: { value: '2' } })

    // Every item card carries its own shutter, named for the item it serves.
    expect(await screen.findByLabelText('Photo for item 1')).toBeTruthy()
    fireEvent.click(await screen.findByLabelText('Photo for item 2'))

    // It opens the page's single camera input: `multiple` tells it apart from
    // the one behind "Capture & identify".
    const camera = document.querySelector(
      'input[capture="environment"][multiple]',
    ) as HTMLInputElement
    fireEvent.change(camera, {
      target: { files: [new File([new Uint8Array([1, 2, 3])], 'eicher.jpg', { type: 'image/jpeg' })] },
    })

    // The count appears on the second card only, which is the visible proof
    // that the shot was filed against that item and not the first one.
    const secondCard = (await screen.findByLabelText('Photo for item 2')).closest('div') as HTMLElement
    expect(await within(secondCard).findByText('📷 1')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))

    await waitFor(async () => {
      const [entry] = await db.entries.toArray()
      expect(entry.itemDetails?.[0]?.photoIds).toEqual([])
      expect(entry.itemDetails?.[1]?.photoIds).toHaveLength(1)
      // It is the second item's own picture, not a shared one.
      expect(entry.itemDetails?.[1]?.representativePhotoIds).toEqual([])
    })
  })
})

describe('correcting an item quantity', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('removes a chosen item card and lowers the saved total without renumbering the others', async () => {
    await signIn()
    fireEvent.click(await screen.findByText('1st Floor'))
    fireEvent.click(await screen.findByText('P3'))
    fireEvent.click(await screen.findByText('Student Chair'))
    fireEvent.change(await screen.findByDisplayValue('1'), { target: { value: '3' } })
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))
    await screen.findByText('1/16 items checked', undefined, { timeout: 5000 })

    fireEvent.click(screen.getByText('Student Chair'))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove item 2' }))
    expect(screen.getByDisplayValue('2')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Remove item 3' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))

    await waitFor(async () => {
      const [entry] = await db.entries.toArray()
      expect(entry.quantity).toBe(2)
      expect(entry.tagNumbers).toEqual(['SC-MAIN-1F-P3-001', 'SC-MAIN-1F-P3-003'])
      expect(entry.itemDetails).toHaveLength(2)
    })
  }, 10_000)

  it('persists a lower total entered directly in the quantity field', async () => {
    await signIn()
    fireEvent.click(await screen.findByText('1st Floor'))
    fireEvent.click(await screen.findByText('P3'))
    fireEvent.click(await screen.findByText('Student Chair'))
    fireEvent.change(await screen.findByDisplayValue('1'), { target: { value: '4' } })
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))
    await screen.findByText('1/16 items checked', undefined, { timeout: 5000 })

    fireEvent.click(screen.getByText('Student Chair'))
    fireEvent.change(await screen.findByDisplayValue('4'), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))

    await waitFor(async () => {
      const [entry] = await db.entries.toArray()
      expect(entry.quantity).toBe(2)
      expect(entry.tagNumbers).toHaveLength(2)
      expect(entry.itemDetails).toHaveLength(2)
    })
  }, 10_000)

  it('downloads an existing entry photo when Inspect is opened on another device', async () => {
    await signIn()
    fireEvent.click(await screen.findByText('1st Floor'))
    fireEvent.click(await screen.findByText('P3'))
    fireEvent.click(await screen.findByText('Student Chair'))

    fireEvent.click(await screen.findByLabelText('Photo for item 1'))
    const camera = document.querySelector('input[capture="environment"][multiple]') as HTMLInputElement
    fireEvent.change(camera, {
      target: { files: [new File([new Uint8Array([1, 2, 3])], 'solar-panel.jpg', { type: 'image/jpeg' })] },
    })
    expect(await screen.findByText('📷 1')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))
    await screen.findByText('1/16 items checked', undefined, { timeout: 5000 })

    const [entry] = await db.entries.toArray()
    const photoId = entry.photoIds[0]
    await db.photos.delete(photoId)
    await setMeta('syncToken', 'computer-token')
    const fetchMock = vi.fn(async (_url: RequestInfo | URL) => new Response(
      new Uint8Array([9, 8, 7]),
      { status: 200, headers: { 'Content-Type': 'image/jpeg' } },
    ))
    vi.stubGlobal('fetch', fetchMock)

    fireEvent.click(screen.getByText('Student Chair'))
    await waitFor(async () => expect(await db.photos.get(photoId)).toBeTruthy())
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes(`/photos/${photoId}`))).toBe(true)
  }, 10_000)
})

describe('moving recorded items to the correct room', () => {
  it('moves one selected card and can then move all remaining cards', async () => {
    await signIn()
    fireEvent.click(await screen.findByText('1st Floor'))
    fireEvent.click(await screen.findByText('P3'))

    fireEvent.click(await screen.findByText('Student Chair'))
    fireEvent.change(await screen.findByDisplayValue('1'), { target: { value: '3' } })
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))
    await screen.findByText('1/16 items checked', undefined, { timeout: 5000 })

    fireEvent.click(screen.getByText('Student Table'))
    fireEvent.change(await screen.findByDisplayValue('1'), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))
    await screen.findByText('2/16 items checked', undefined, { timeout: 5000 })

    const p4 = await db.rooms.filter((room) => room.name === 'P4').first()
    expect(p4).toBeTruthy()
    const p4Floor = await db.floors.get(p4!.floorId)
    const p4Block = await db.blocks.get(p4!.blockId ?? p4Floor!.blockId!)
    const p3 = await db.rooms.filter((room) => room.name === 'P3').first()
    const lastDestinationRoom = (await db.rooms.where('floorId').equals(p4!.floorId).toArray())
      .filter((room) => room.id !== p3!.id && (room.blockId ?? p4Floor!.blockId) === p4Block!.id)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .at(-1)
    expect(p4Floor).toBeTruthy()
    expect(p4Block).toBeTruthy()
    expect(lastDestinationRoom).toBeTruthy()

    function chooseP4Destination(dialog: HTMLElement) {
      const blockSearch = within(dialog).getByPlaceholderText('Type or choose a block')
      fireEvent.focus(blockSearch)
      fireEvent.change(blockSearch, { target: { value: p4Block!.name.slice(0, 4) } })
      fireEvent.click(within(dialog).getByRole('button', { name: new RegExp(`${p4Block!.name}$`) }))
      const floorSearch = within(dialog).getByPlaceholderText('Type or choose a floor')
      fireEvent.focus(floorSearch)
      fireEvent.change(floorSearch, { target: { value: p4Floor!.name.slice(0, 3) } })
      fireEvent.click(within(dialog).getByRole('button', { name: new RegExp(`${p4Floor!.name}$`) }))
      const roomSearch = within(dialog).getByPlaceholderText('Type or choose a room')
      fireEvent.focus(roomSearch)
      expect(
        within(dialog).getByRole('button', { name: new RegExp(`${lastDestinationRoom!.name}$`) }),
      ).toBeTruthy()
      fireEvent.change(roomSearch, { target: { value: p4!.name } })
      fireEvent.click(within(dialog).getByRole('button', { name: new RegExp(`${p4!.name}$`) }))
    }

    fireEvent.click(screen.getByRole('button', { name: 'Move items' }))
    let dialog = await screen.findByRole('dialog', { name: 'Move items' })
    fireEvent.click(within(dialog).getByLabelText('Select Student Chair to move'))
    chooseP4Destination(dialog)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move 1 selected' }))

    await waitFor(async () => {
      const entries = (await db.entries.toArray()).filter((entry) => !entry.deleted)
      const chair = entries.find((entry) => entry.assetTypeId && entry.quantity === 3)
      const table = entries.find((entry) => entry.assetTypeId && entry.quantity === 2)
      expect(chair?.roomId).toBe(p4!.id)
      expect(table?.roomId).not.toBe(p4!.id)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Move items' }))
    dialog = await screen.findByRole('dialog', { name: 'Move items' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Select all' }))
    chooseP4Destination(dialog)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move all items' }))

    await waitFor(async () => {
      const source = await db.rooms.filter((room) => room.name === 'P3').first()
      const entries = (await db.entries.toArray()).filter((entry) => !entry.deleted)
      expect(entries.every((entry) => entry.roomId === p4!.id)).toBe(true)
      expect(entries.filter((entry) => entry.roomId === source!.id)).toHaveLength(0)
    })
    expect(await screen.findByText('0/16 items checked')).toBeTruthy()

    fireEvent.click(screen.getByRole('link', { name: /labels/i }))
    expect(await screen.findByText('SC-MAIN-1F-P3-001')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Edit tag names' }))
    const retagDialog = await screen.findByRole('dialog', { name: 'Edit tag names' })
    expect(within(retagDialog).getByText(/select only the products you want to update/i)).toBeTruthy()
    fireEvent.click(within(retagDialog).getByRole('button', { name: 'Clear selection' }))
    fireEvent.click(within(retagDialog).getByLabelText('Select SC-MAIN-1F-P3-001 to update'))
    fireEvent.change(within(retagDialog).getByLabelText('New tag name for SC-MAIN-1F-P3-001'), {
      target: { value: 'SC-MAIN-1F-P4-SCHOOL-001' },
    })
    fireEvent.click(within(retagDialog).getByRole('button', { name: 'Update 1 selected' }))

    expect(await screen.findByText('SC-MAIN-1F-P4-SCHOOL-001')).toBeTruthy()
    expect(screen.queryByText('SC-MAIN-1F-P3-001')).toBeNull()
    expect(screen.getByText('SC-MAIN-1F-P3-002')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Edit tag names' })).toBeTruthy()
    await waitFor(async () => {
      const movedChair = await db.entries.filter((entry) => entry.quantity === 3).first()
      expect(movedChair?.itemDetails?.map((detail) => detail.tagNumber)).toEqual(movedChair?.tagNumbers)
      expect(movedChair?.acceptedTagNumbers).toContain('SC-MAIN-1F-P4-SCHOOL-001')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Correct asset names' }))
    const assetNameDialog = await screen.findByRole('dialog', { name: 'Correct asset names' })
    expect(within(assetNameDialog).getByText('5 of 5 products selected')).toBeTruthy()
    fireEvent.click(within(assetNameDialog).getByRole('button', { name: 'Clear selection' }))
    const chairBeforeCorrection = (await db.entries.toArray()).find(
      (entry) => !entry.deleted && entry.quantity === 3,
    )!
    fireEvent.click(within(assetNameDialog).getByLabelText(
      `Select ${chairBeforeCorrection.tagNumbers[1]} for asset name correction`,
    ))
    fireEvent.click(within(assetNameDialog).getByLabelText(
      `Select ${chairBeforeCorrection.tagNumbers[2]} for asset name correction`,
    ))
    const assetNameSearch = within(assetNameDialog).getByPlaceholderText('Type or choose an asset name')
    fireEvent.focus(assetNameSearch)
    fireEvent.change(assetNameSearch, { target: { value: 'Student Table' } })
    fireEvent.click(within(assetNameDialog).getByRole('option', { name: /Student Table/ }))
    fireEvent.click(within(assetNameDialog).getByRole('button', { name: 'Change 2 selected' }))

    await waitFor(async () => {
      const live = (await db.entries.toArray()).filter((entry) => !entry.deleted)
      const chair = live.find((entry) => entry.assetTypeId === chairBeforeCorrection.assetTypeId)
      const tableType = (await db.assetTypes.toArray()).find((assetType) => assetType.name === 'Student Table')
      const table = live.find((entry) => entry.assetTypeId === tableType?.id)
      expect(chair?.quantity).toBe(1)
      expect(table?.quantity).toBe(4)
      expect(table?.tagNumbers).toEqual(expect.arrayContaining(chairBeforeCorrection.tagNumbers.slice(1)))
    })
  }, 20_000)
})

describe('capture & identify', () => {
  const photo = () => new File([new Uint8Array([1, 2, 3])], 'item.jpg', { type: 'image/jpeg' })

  async function openChairForm() {
    await signIn()
    fireEvent.click(await screen.findByText('1st Floor'))
    fireEvent.click(await screen.findByText('P3'))
    fireEvent.click(await screen.findByText('Student Chair'))
    return (await screen.findByText('Capture & identify')).closest('button') as HTMLElement
  }

  function fileInputFor(button: HTMLElement): HTMLInputElement {
    // The hidden camera input sits directly after its button.
    return button.nextElementSibling as HTMLInputElement
  }

  function stubVision(result: Record<string, unknown>, model = 'gpt-4o') {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ model, result }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    )
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('says so plainly when the device is not connected to the sync server', async () => {
    const button = await openChairForm()
    fireEvent.change(fileInputFor(button), { target: { files: [photo()] } })

    expect(await screen.findByText(/connect to the sync server/i)).toBeTruthy()
  })

  it('fills the form from the model response and can undo it', async () => {
    await setMeta('syncToken', 'test-token')
    stubVision({
      assetTypeCode: 'SC',
      itemName: 'Student Chair',
      itemType: 'Single-seater student chair',
      quantity: 4,
      condition: 'F',
      material: 'Wooden seat and backrest with metal frame',
      colour: 'Light Brown / Grey',
      brand: 'Furnico',
      model: 'Classic',
      serialNumber: 'SN-991',
      additionalFeatures: 'Pen groove under the seat',
      description: 'Single-seater student chair with grey metal legs',
      specificPosition: 'Front left corner',
      remarks: 'Scratches on the backrest',
      confidence: 0.82,
    })

    const button = await openChairForm()
    fireEvent.change(fileInputFor(button), { target: { files: [photo()] } })

    // Quantity, serial and the detail fields all arrive pre-filled.
    expect(await screen.findByDisplayValue('4')).toBeTruthy()
    expect(await screen.findByDisplayValue('SN-991')).toBeTruthy()
    expect(await screen.findByDisplayValue('Wooden seat and backrest with metal frame')).toBeTruthy()
    expect(screen.getByDisplayValue('Front left corner')).toBeTruthy()
    expect(screen.getByDisplayValue('Furnico')).toBeTruthy()

    // The inspector is told to check the values rather than trust them.
    expect(screen.getByText(/review every field/i)).toBeTruthy()

    fireEvent.click(screen.getByText('Undo AI fill'))
    await waitFor(() => expect(screen.queryByDisplayValue('SN-991')).toBeNull())
    expect(screen.queryByDisplayValue('Wooden seat and backrest with metal frame')).toBeNull()
    expect(screen.getByDisplayValue('1')).toBeTruthy() // quantity restored
  })

  it('marks the saved entry as AI assisted and keeps the photo', async () => {
    await setMeta('syncToken', 'test-token')
    stubVision(
      {
        assetTypeCode: 'SC',
        itemName: 'Student Chair',
        itemType: '',
        quantity: 2,
        condition: 'G',
        material: 'Plastic',
        colour: 'Blue',
        brand: '',
        model: '',
        serialNumber: '',
        additionalFeatures: '',
        description: 'Blue plastic student chair',
        specificPosition: '',
        remarks: '',
        confidence: 0.5,
      },
      'gpt-4o-mini',
    )

    const button = await openChairForm()
    fireEvent.change(fileInputFor(button), { target: { files: [photo()] } })
    await screen.findByDisplayValue('Blue plastic student chair')
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))

    await waitFor(async () => {
      const [entry] = await db.entries.toArray()
      expect(entry.aiAssisted).toBe(true)
      expect(entry.quantity).toBe(2)
      expect(entry.material).toBe('Plastic')
      expect(entry.photoIds).toHaveLength(1)
    })
  })
})

describe('adding an asset type from a photo', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('uses English as the default name and lets the admin edit every AI suggestion before saving', async () => {
    await signIn()
    fireEvent.click(await screen.findByText('Setup'))
    fireEvent.click(await screen.findByRole('button', { name: 'Asset types' }))
    await setMeta('syncToken', 'test-token')

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes('/vision/identify')) {
          return new Response(
            JSON.stringify({
              model: 'gpt-5.4-mini',
              result: {
                assetTypeCode: '',
                itemName: 'Compact Projector',
                itemNameSw: 'Projekta Ndogo',
                category: 'ICT Equipment',
                itemType: 'Portable projector',
                quantity: 1,
                condition: 'G',
                material: 'Plastic',
                colour: 'White',
                brand: '',
                model: '',
                serialNumber: '',
                additionalFeatures: '',
                description: 'A compact portable projector',
                specificPosition: '',
                remarks: '',
                confidence: 0.91,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return new Response('{}', { status: 401, headers: { 'Content-Type': 'application/json' } })
      }),
    )

    const upload = await screen.findByText('Choose a photo & identify')
    const input = upload.closest('label')?.querySelector('input[type="file"]') as HTMLInputElement
    const photo = new File([new Uint8Array([1, 2, 3])], 'unknown.jpg', { type: 'image/jpeg' })
    fireEvent.change(input, { target: { files: [photo] } })

    expect(await screen.findByDisplayValue('Compact Projector')).toBeTruthy()
    expect(screen.getByDisplayValue('Projekta Ndogo')).toBeTruthy()
    expect(screen.getByDisplayValue('ICT Equipment')).toBeTruthy()
    expect(screen.getByText(/confidence: 91%/i)).toBeTruthy()

    const englishName = screen.getByLabelText('English name (default)')
    fireEvent.change(englishName, { target: { value: 'Portable Projector' } })
    fireEvent.change(screen.getByLabelText('Swahili name'), { target: { value: 'Projekta Inayobebeka' } })
    fireEvent.click(screen.getByRole('button', { name: 'Accept and add asset type' }))

    await waitFor(async () => {
      const saved = (await db.assetTypes.toArray()).find((item) => item.name === 'Portable Projector')
      expect(saved?.nameSw).toBe('Projekta Inayobebeka')
      expect(saved?.category).toBe('ICT Equipment')
      expect(saved?.syncStatus).toBe('pending')
    })
  })
})

describe('edit history', () => {
  it('logs a change, flags the field and lists it in the history section', async () => {
    await signIn()
    fireEvent.click(await screen.findByText('1st Floor'))
    fireEvent.click(await screen.findByText('P3'))
    fireEvent.click(await screen.findByText('Student Chair'))

    // First save: recording an item is not an edit, so there is no history yet.
    await screen.findByDisplayValue('1')
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))
    await screen.findByText('1/16 items checked', undefined, { timeout: 5000 })

    fireEvent.click(screen.getByText('Student Chair'))
    const qty = await screen.findByDisplayValue('1', undefined, { timeout: 5000 })
    expect(screen.queryByText('Edit history')).toBeNull()

    fireEvent.change(qty, { target: { value: '3' } })
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))
    await screen.findByText('1/16 items checked', undefined, { timeout: 5000 })

    fireEvent.click(screen.getByText('Student Chair'))
    const heading = await screen.findByText('Edit history', undefined, { timeout: 5000 })
    const card = heading.closest('div.card') as HTMLElement

    // The quantity change is marked on the field itself, not only in the log.
    expect(screen.getAllByText('edited').length).toBeGreaterThan(0)

    fireEvent.click(heading)
    expect(await within(card).findByText('Quantity')).toBeTruthy()
    expect(within(card).getByText('1')).toBeTruthy() // old value
    expect(within(card).getByText('3')).toBeTruthy() // new value
  })
})

describe('dashboard', () => {
  it('rolls the exercise up across floors', async () => {
    await signIn()
    fireEvent.click(await screen.findByRole('link', { name: /dashboard/i }))

    expect(await screen.findByText(/live progress/i)).toBeTruthy()
    expect(await screen.findByText('Rooms done')).toBeTruthy()
    // 51 rooms seeded, none done yet.
    expect(await screen.findByText('/ 51')).toBeTruthy()
    expect(screen.getByText('Condition breakdown')).toBeTruthy()
  })
})

describe('bilingual UI', () => {
  it('switches the whole interface to Swahili and back', async () => {
    await signIn()
    await screen.findByText('Ground Floor')

    fireEvent.click(screen.getByRole('button', { name: /switch language/i }))
    expect(await screen.findByText('Chagua ghorofa')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /switch language/i }))
    expect(await screen.findByText('Pick a floor')).toBeTruthy()
  })
})

describe('starting fresh', () => {
  it('empties the device and keeps the sample exercise from coming back', async () => {
    expect(await db.rooms.count()).toBe(51)

    await startFresh()
    expect(await db.rooms.count()).toBe(0)
    expect(await db.organizations.count()).toBe(0)
    expect(await db.inspectors.count()).toBe(0)

    // The next app load must not re-seed, or "start fresh" would be a no-op.
    await seedIfEmpty()
    expect(await db.organizations.count()).toBe(0)
    expect(await db.rooms.count()).toBe(0)
  })
})

describe('signing in on a device with no accounts', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('falls back to the server, then works offline afterwards', async () => {
    // A phone that has never synced — or one that was just wiped.
    await startFresh()
    expect(await db.inspectors.count()).toBe(0)

    const fetchMock = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            token: 'server-token',
            inspector: { id: 'usr_1', name: 'Aman Wema', email: 'admin@sufa.ac.tz', role: 'admin' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    )
    vi.stubGlobal('fetch', fetchMock)

    renderApp()
    fireEvent.change(await screen.findByLabelText(/email/i), { target: { value: 'admin@sufa.ac.tz' } })
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'real-server-password' } })
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

    // The account now exists on the device, written from the server's answer.
    await waitFor(
      async () => {
        const [who] = await db.inspectors.toArray()
        expect(who?.email).toBe('admin@sufa.ac.tz')
        expect(who?.role).toBe('admin')
        expect(who?.passwordHash).toBeTruthy() // so the next sign-in needs no signal
      },
      { timeout: 5000 },
    )
    // ...and the sign-in form is gone. There is no exercise yet on a fresh
    // device, so the app lands on an empty state rather than a floor list.
    await waitFor(() => expect(screen.queryByRole('button', { name: /sign in/i })).toBeNull())

    // Exactly one round trip: the session's own sign-in. The page must not
    // then ask again for a token it already holds.
    const loginCalls = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/login'))
    expect(loginCalls).toHaveLength(1)
  })

  it('signs in from the device alone when the network is unreachable', async () => {
    // Every request fails, as it would in a classroom with no signal.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )

    await signIn() // seeded account, correct password
    expect(await screen.findByText('Ground Floor')).toBeTruthy()
  })

  it('still refuses a wrong password when the server refuses it too', async () => {
    await startFresh()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"invalid-credentials"}', { status: 401 })))

    renderApp()
    fireEvent.change(await screen.findByLabelText(/email/i), { target: { value: 'admin@sufa.ac.tz' } })
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'nope' } })
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

    expect(await screen.findByText(/wrong email or password/i)).toBeTruthy()
    expect(await db.inspectors.count()).toBe(0)
  })
})

describe('registering an institution', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('creates the organization, clears the sample data and signs the admin in', { timeout: 20000 }, async () => {
    const now = Date.now()
    const hash = await sha256('a-good-password')

    // Stands in for the serverless API: register, then the pull that brings
    // the new tenant's organization, exercise and admin down to the device.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: RequestInfo | URL) => {
        const target = String(url)
        if (target.includes('/register')) {
          return new Response(
            JSON.stringify({
              token: 'server-token',
              inspector: { id: 'usr_1', name: 'Asha Mushi', email: 'asha@mlimani.ac.tz', role: 'admin' },
              organization: { id: 'org_1', name: 'Mlimani Secondary' },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (target.includes('/sync')) {
          return new Response(
            JSON.stringify({
              serverTime: now,
              accepted: {},
              conflicts: [],
              changes: {
                organizations: [
                  { id: 'org_1', name: 'Mlimani Secondary', address: 'Dodoma', updatedAt: now },
                ],
                exercises: [
                  {
                    id: 'ex_1',
                    orgId: 'org_1',
                    name: 'Asset Verification 2026',
                    date: '2026-11-09',
                    status: 'active',
                    approvedBy: '',
                    teamLeaderId: 'usr_1',
                    updatedAt: now,
                  },
                ],
                inspectors: [
                  {
                    id: 'usr_1',
                    name: 'Asha Mushi',
                    email: 'asha@mlimani.ac.tz',
                    role: 'admin',
                    active: true,
                    passwordHash: hash,
                    updatedAt: now,
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
      }),
    )

    renderApp()
    fireEvent.click(await screen.findByRole('button', { name: /register an institution/i }))

    fireEvent.change(await screen.findByLabelText('Institution name'), {
      target: { value: 'Mlimani Secondary' },
    })
    fireEvent.change(screen.getByLabelText('Your name'), { target: { value: 'Asha Mushi' } })
    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'asha@mlimani.ac.tz' } })
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: 'a-good-password' } })
    fireEvent.change(screen.getByLabelText(/confirm password/i), { target: { value: 'a-good-password' } })
    fireEvent.click(screen.getByRole('button', { name: /create institution/i }))

    // The Sufa Schools sample is gone, replaced by the registered tenant.
    await waitFor(
      async () => {
        const orgs = await db.organizations.toArray()
        expect(orgs.map((o) => o.name)).toEqual(['Mlimani Secondary'])
      },
      { timeout: 8000 },
    )

    // ...and the admin is signed in, with the new institution in the header.
    expect(await screen.findByText('Mlimani Secondary', undefined, { timeout: 8000 })).toBeTruthy()
    expect(await db.rooms.count()).toBe(0)
    expect(await db.assetTypes.count()).toBe(0)
  })

  it('refuses a password that does not match its confirmation, without calling the server', async () => {
    const fetchMock = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit) => new Response('{}', { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    renderApp()
    fireEvent.click(await screen.findByRole('button', { name: /register an institution/i }))
    fireEvent.change(await screen.findByLabelText('Institution name'), { target: { value: 'X School' } })
    fireEvent.change(screen.getByLabelText('Your name'), { target: { value: 'Someone' } })
    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'a@b.tz' } })
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: 'a-good-password' } })
    fireEvent.change(screen.getByLabelText(/confirm password/i), { target: { value: 'different' } })
    fireEvent.click(screen.getByRole('button', { name: /create institution/i }))

    expect(await screen.findByText(/do not match/i)).toBeTruthy()
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/register'))).toEqual([])
  })
})

describe('a second device joining an exercise', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('pulls the exercise on first load, with nothing of its own to push', async () => {
    // A phone that has just signed in: empty, connected, nothing pending.
    await startFresh()
    await setMeta('syncToken', 'server-token')

    const now = Date.now()
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => {
      return new Response(
        JSON.stringify({
          serverTime: now,
          accepted: {},
          conflicts: [],
          changes: {
            organizations: [{ id: 'org_1', name: 'Loyola High School', address: '', updatedAt: now }],
            exercises: [
              {
                id: 'ex_1',
                orgId: 'org_1',
                name: 'Asset Verification 2026',
                date: '2026-11-09',
                status: 'active',
                approvedBy: '',
                teamLeaderId: 'usr_1',
                updatedAt: now,
              },
            ],
            inspectors: [
              {
                id: 'usr_1',
                name: 'Aman',
                email: 'aman@loyola.ac.tz',
                role: 'admin',
                active: true,
                passwordHash: await sha256('a-good-password'),
                updatedAt: now,
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    await db.inspectors.put({
      id: 'usr_1',
      name: 'Aman',
      email: 'aman@loyola.ac.tz',
      role: 'admin',
      active: true,
      passwordHash: await sha256('a-good-password'),
      updatedAt: now,
      syncStatus: 'synced',
    })

    renderApp()
    fireEvent.change(await screen.findByLabelText(/email/i), { target: { value: 'aman@loyola.ac.tz' } })
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'a-good-password' } })
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

    // The shell pulls without being asked, and the exercise appears.
    await waitFor(
      async () => expect(await db.exercises.count()).toBe(1),
      { timeout: 8000 },
    )
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/sync'))).toBe(true)
  })
})

describe('moving between items in a room', () => {
  it('does not carry one item form over to the next', async () => {
    await signIn()
    fireEvent.click(await screen.findByText('1st Floor'))
    fireEvent.click(await screen.findByText('P3'))

    // Fill in the chair without saving: quantity, and a detail field of the
    // kind photo recognition writes.
    fireEvent.click(await screen.findByText('Student Chair'))
    fireEvent.change(await screen.findByDisplayValue('1'), { target: { value: '7' } })
    fireEvent.click(await screen.findByText('More details'))
    fireEvent.change(await screen.findByLabelText('Material'), {
      target: { value: 'Folding chair, metal frame' },
    })

    // Walk back and open a different asset type.
    fireEvent.click(screen.getByRole('link', { name: /back/i }))
    fireEvent.click(await screen.findByText('Student Table'))

    // The table form must be its own: no quantity, no description from the chair.
    expect(await screen.findByDisplayValue('1')).toBeTruthy()
    expect(screen.queryByDisplayValue('7')).toBeNull()
    expect(screen.queryByDisplayValue('Folding chair, metal frame')).toBeNull()
    expect(screen.queryByLabelText('Material')).toBeNull() // details collapsed again
  })

  it('starts the next item clean after Save & next', async () => {
    await signIn()
    fireEvent.click(await screen.findByText('1st Floor'))
    fireEvent.click(await screen.findByText('P3'))
    fireEvent.click(await screen.findByText('Student Chair'))

    fireEvent.change(await screen.findByDisplayValue('1'), { target: { value: '9' } })
    fireEvent.click(screen.getByRole('button', { name: /save & next/i }))

    // Whatever type comes next, it starts at one rather than inheriting nine.
    expect(await screen.findByDisplayValue('1', undefined, { timeout: 5000 })).toBeTruthy()
    expect(screen.queryByDisplayValue('9')).toBeNull()
  })
})

describe('identifying a photo that was not just taken', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const photo = () => new File([new Uint8Array([1, 2, 3])], 'chair.jpg', { type: 'image/jpeg' })

  function stubVision() {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              model: 'gpt-5.4-mini',
              result: {
                assetTypeCode: 'SC',
                itemName: 'Student Chair',
                itemType: 'Folding chair',
                quantity: 2,
                condition: 'F',
                material: 'Plastic seat with metal frame',
                colour: 'Black',
                brand: '',
                model: '',
                serialNumber: '',
                additionalFeatures: '',
                description: 'A black folding chair',
                specificPosition: '',
                remarks: '',
                confidence: 0.8,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      ),
    )
  }

  async function openChairForm() {
    await signIn()
    fireEvent.click(await screen.findByText('1st Floor'))
    fireEvent.click(await screen.findByText('P3'))
    fireEvent.click(await screen.findByText('Student Chair'))
  }

  it('offers an upload route as well as the camera', async () => {
    await openChairForm()
    // A desktop has no camera, so a gallery/file route must exist for both
    // plain attaching and identification.
    expect(await screen.findByText('Upload')).toBeTruthy()
    expect(screen.getByText('Choose a photo & identify')).toBeTruthy()
  })

  it('identifies an uploaded photo and fills the form', async () => {
    await setMeta('syncToken', 'test-token')
    stubVision()
    await openChairForm()

    const button = (await screen.findByText('Choose a photo & identify')).closest('button') as HTMLElement
    fireEvent.change(button.nextElementSibling as HTMLInputElement, { target: { files: [photo()] } })

    expect(await screen.findByDisplayValue('Plastic seat with metal frame')).toBeTruthy()
    expect(await screen.findByDisplayValue('Folding chair')).toBeTruthy()
    expect(await screen.findByDisplayValue('2')).toBeTruthy()
  })

  it('can re-read a photo that is already attached', async () => {
    await setMeta('syncToken', 'test-token')
    await openChairForm()

    // Attach without identifying, the way an inspector working offline would.
    // The plain upload input is the one that takes several files and does not
    // force the camera.
    await screen.findByText('Upload')
    const uploadInput = Array.from(document.querySelectorAll('input[type="file"]')).find(
      (i) => i.hasAttribute('multiple') && !i.hasAttribute('capture'),
    ) as HTMLInputElement
    fireEvent.change(uploadInput, { target: { files: [photo()] } })

    // Only now is there a connection and a reason to ask.
    stubVision()
    fireEvent.click(await screen.findByText('Identify'))

    expect(await screen.findByDisplayValue('A black folding chair')).toBeTruthy()
    // The photo was not attached a second time.
    expect(screen.getAllByText('Identify')).toHaveLength(1)
  })
})

describe('viewing a report before exporting it', () => {
  it('opens the register on screen, and can be searched', async () => {
    await signIn()

    // Record something so there is a report to look at.
    fireEvent.click(await screen.findByText('1st Floor'))
    fireEvent.click(await screen.findByText('P3'))
    fireEvent.click(await screen.findByText('Student Chair'))
    fireEvent.change(await screen.findByDisplayValue('1'), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))
    await screen.findByText('1/16 items checked', undefined, { timeout: 5000 })

    fireEvent.click(screen.getByRole('link', { name: /reports/i }))
    fireEvent.click((await screen.findAllByRole('button', { name: /^view$/i }))[0])

    // The rows are on screen, with their column headings.
    expect(await screen.findByText('Tag Number', undefined, { timeout: 5000 })).toBeTruthy()
    expect(await screen.findByText('SC-MAIN-1F-P3-001')).toBeTruthy()
    expect(screen.getByText('SC-MAIN-1F-P3-002')).toBeTruthy()

    // Searching narrows it.
    fireEvent.change(screen.getByLabelText(/search/i), { target: { value: 'P3-002' } })
    await waitFor(() => expect(screen.queryByText('SC-MAIN-1F-P3-001')).toBeNull())
    expect(screen.getByText('SC-MAIN-1F-P3-002')).toBeTruthy()

    // A search that matches nothing says so rather than showing a blank table.
    fireEvent.change(screen.getByLabelText(/search/i), { target: { value: 'zzzz' } })
    expect(await screen.findByText(/nothing matches/i)).toBeTruthy()
  })
})

describe('finding labels before printing', () => {
  it('shows an asset photo in the label row without opening the label', async () => {
    await signIn()

    fireEvent.click(await screen.findByText('1st Floor'))
    fireEvent.click(await screen.findByText('P3'))
    fireEvent.click(await screen.findByText('Student Chair'))

    fireEvent.click(await screen.findByLabelText('Photo for item 1'))
    const camera = document.querySelector(
      'input[capture="environment"][multiple]',
    ) as HTMLInputElement
    fireEvent.change(camera, {
      target: {
        files: [
          new File([new Uint8Array([1, 2, 3])], 'chair-front.jpg', { type: 'image/jpeg' }),
          new File([new Uint8Array([4, 5, 6])], 'chair-back.jpg', { type: 'image/jpeg' }),
        ],
      },
    })
    expect(await screen.findByText('📷 2')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))
    await screen.findByText('1/16 items checked', undefined, { timeout: 5000 })
    fireEvent.click(screen.getByRole('link', { name: /labels/i }))

    expect(await screen.findAllByRole('img', { name: 'Student Chair photo' })).toHaveLength(2)
    expect(screen.getByText('1 / 2')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Next photo for Student Chair' }))
    expect(screen.getByText('2 / 2')).toBeTruthy()

    fireEvent.click(screen.getByText('SC-MAIN-1F-P3-001'))
    const zoomButtons = await screen.findAllByRole('button', { name: 'Zoom Student Chair photo' })
    fireEvent.click(zoomButtons[1])
    expect(screen.getByRole('dialog', { name: 'Enlarged Student Chair photo' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(screen.getByRole('button', { name: 'Reset zoom' }).textContent).toBe('150%')
  }, 10_000)

  it('searches and filters labels, grouped by their room', async () => {
    await signIn()

    fireEvent.click(await screen.findByText('1st Floor'))
    fireEvent.click(await screen.findByText('P3'))
    fireEvent.click(await screen.findByText('Student Chair'))
    fireEvent.change(await screen.findByDisplayValue('1'), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))
    await screen.findByText('1/16 items checked', undefined, { timeout: 5000 })

    fireEvent.click(screen.getByRole('link', { name: /labels/i }))

    expect(await screen.findAllByText('Showing 2 of 2', undefined, { timeout: 5000 })).toHaveLength(2)
    expect(screen.getByText('SC-MAIN-1F-P3-001')).toBeTruthy()
    expect(screen.getByText('SC-MAIN-1F-P3-002')).toBeTruthy()
    expect(screen.getByLabelText('Condition')).toBeTruthy()
    expect(screen.getByLabelText('Photos')).toBeTruthy()

    const search = screen.getByLabelText('Search')
    fireEvent.focus(search)
    expect(await screen.findByRole('option', { name: /room.*p3/i })).toBeTruthy()
    fireEvent.change(search, { target: { value: 'main' } })
    fireEvent.click(await screen.findByRole('option', { name: /block.*main block/i }))
    expect(screen.getByRole('button', { name: 'Remove Block: Main Block' })).toBeTruthy()

    fireEvent.change(search, { target: { value: 'p3' } })
    fireEvent.click(await screen.findByRole('option', { name: /room.*p3/i }))
    expect(screen.getByRole('button', { name: 'Remove Room: P3' })).toBeTruthy()
    expect((search as HTMLInputElement).value).toBe('')

    fireEvent.change(search, { target: { value: 'student' } })
    fireEvent.click(await screen.findByRole('option', { name: /asset.*student chair/i }))
    const removeAsset = screen.getByRole('button', { name: 'Remove Asset: Student Chair' })
    expect(removeAsset).toBeTruthy()
    expect(screen.getAllByText('Showing 2 of 2', undefined)).toHaveLength(2)

    fireEvent.click(removeAsset)
    expect(screen.queryByRole('button', { name: 'Remove Asset: Student Chair' })).toBeNull()

    fireEvent.change(search, { target: { value: 'P3-002' } })
    await waitFor(() => expect(screen.queryByText('SC-MAIN-1F-P3-001')).toBeNull())
    expect(screen.getAllByText('Showing 1 of 2')).toHaveLength(2)
    expect(screen.getByText('SC-MAIN-1F-P3-002')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Edit tag names' }))
    const editTags = await screen.findByRole('dialog', { name: 'Edit tag names' })
    expect(within(editTags).getByText(/1 matching tag name/i)).toBeTruthy()
    expect(within(editTags).getByText('SC-MAIN-1F-P3-002')).toBeTruthy()
    expect(within(editTags).queryByText('SC-MAIN-1F-P3-001')).toBeNull()
    fireEvent.click(within(editTags).getByRole('button', { name: 'Cancel' }))

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    fireEvent.change(screen.getByLabelText('Photos'), { target: { value: 'with' } })
    expect(await screen.findByText(/nothing matches/i)).toBeTruthy()
  }, 10_000)
})

describe('opening an asset from a printed QR label', () => {
  it('shows the tagged item, its location and its photo area', async () => {
    await signIn()

    fireEvent.click(await screen.findByText('1st Floor'))
    fireEvent.click(await screen.findByText('P3'))
    fireEvent.click(await screen.findByText('Student Chair'))
    fireEvent.click(await screen.findByRole('button', { name: /^save$/i }))
    await screen.findByText('1/16 items checked', undefined, { timeout: 5000 })

    const entry = (await db.entries.toArray())[0]
    window.history.pushState({}, '', `/asset/${entry.id}?tag=${entry.tagNumbers[0]}`)
    fireEvent.popState(window)

    expect(await screen.findByText(entry.tagNumbers[0], undefined, { timeout: 5000 })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Student Chair' })).toBeTruthy()
    expect(screen.getByText('Item history')).toBeTruthy()
    expect(screen.getByText('Recorded by')).toBeTruthy()
    expect(screen.getByText('Item photos')).toBeTruthy()
    expect(screen.getByText('No photo was taken for this item')).toBeTruthy()
  }, 10_000)
})

describe('bulk costing', () => {
  it('costs every tag of one asset type in a single pass', async () => {
    const exercise = (await db.exercises.toArray())[0]
    const room = (await db.rooms.toArray())[0]
    const floor = await db.floors.get(room.floorId)
    const assetType = (await db.assetTypes.toArray()).find((type) => type.active)
    const inspector = (await db.inspectors.toArray())[0]
    if (!floor || !assetType) throw new Error('seed data missing')

    // Two entries of the same type, five tags between them: exactly the shape
    // that makes tag-by-tag costing slow.
    await saveEntry({
      exerciseId: exercise.id, room, floor, assetType, isUnlistedItem: false, quantity: 3,
      serialNumbers: [], model: '', brand: '', condition: 'G', remarks: '',
      inspectorId: inspector.id, notPresent: false,
    })
    await saveEntry({
      exerciseId: exercise.id, room, floor, assetType, isUnlistedItem: false, quantity: 2,
      serialNumbers: [], model: '', brand: '', condition: 'G', remarks: '',
      inspectorId: inspector.id, notPresent: false,
    })

    await signIn()
    fireEvent.click(await screen.findByText('Reports'))
    fireEvent.click(await screen.findByRole('button', { name: 'Enter costs & depreciation details' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cost a whole asset type' }))

    // The type list is built from a live query, so wait for the type to
    // arrive before choosing it.
    fireEvent.click(await screen.findByRole('button', { name: /Choose an asset type/ }))
    fireEvent.click(await screen.findByRole('button', { name: /5 of 5 without a cost/ }))
    fireEvent.change(await screen.findByLabelText('Acquisition date'), { target: { value: '2024-01-01' } })
    fireEvent.change(screen.getByLabelText('Cost per item (TZS)'), { target: { value: '80000' } })
    fireEvent.change(screen.getByLabelText('Useful life (years)'), { target: { value: '5' } })

    fireEvent.click(await screen.findByRole('button', { name: 'Apply to 5 tags' }))

    await waitFor(async () => {
      const entries = (await db.entries.where('exerciseId').equals(exercise.id).toArray())
        .filter((entry) => !entry.deleted)
      const records = entries.flatMap((entry) => entry.financialRecords ?? [])
      expect(records).toHaveLength(5)
      // One record per tag, straight line by default, no rate carried along.
      expect(new Set(records.map((record) => record.tagNumber)).size).toBe(5)
      expect(records.every((record) => record.depreciationMethod === 'straight_line')).toBe(true)
      expect(records.every((record) => record.originalCost === 80_000)).toBe(true)
    })
  })
})

describe('costs by asset type with photos', () => {
  it('shows costed and uncosted types side by side and fills the missing cost in place', async () => {
    const exercise = (await db.exercises.toArray())[0]
    const room = (await db.rooms.toArray())[0]
    const floor = await db.floors.get(room.floorId)
    const [first, second] = (await db.assetTypes.toArray()).filter((type) => type.active)
    const inspector = (await db.inspectors.toArray())[0]
    if (!floor || !first || !second) throw new Error('seed data missing')

    const base = {
      exerciseId: exercise.id, room, floor, isUnlistedItem: false, serialNumbers: [], model: '', brand: '',
      condition: 'G' as const, remarks: '', inspectorId: inspector.id, notPresent: false,
    }
    const costed = await saveEntry({ ...base, assetType: first, quantity: 2 })
    await saveEntry({ ...base, assetType: second, quantity: 3 })
    await db.entries.update(costed.id, {
      financialRecords: costed.tagNumbers.map((tagNumber) => ({
        tagNumber, acquisitionDate: '2023-03-18', availableForUseDate: '2023-03-18', originalCost: 143_161,
        residualValue: 0, usefulLifeMonths: 120, depreciationMethod: 'straight_line' as const, annualDepreciationRate: 0,
        openingAccumulatedDepreciation: 0, openingBalanceDate: '', supplier: 'BLIM 573', invoiceNumber: 'ZNLR-23-1119679',
        fundingSource: '', notes: '', updatedAt: 1, updatedBy: inspector.id,
      })),
    })

    await signIn()
    fireEvent.click(await screen.findByText('Reports'))
    fireEvent.click(await screen.findByRole('button', { name: 'Enter costs & depreciation details' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Costs by asset type (with photos)' }))

    // Both types are listed: the costed one with its figures, the other
    // waiting for a cost. Neither was photographed.
    expect(await screen.findByText('Costed · 2 tags')).toBeTruthy()
    expect(screen.getByText('No cost · 3 tags')).toBeTruthy()
    expect(screen.getByText(/BLIM 573/)).toBeTruthy()
    expect(screen.getAllByText('No photo taken').length).toBeGreaterThanOrEqual(2)

    fireEvent.click(screen.getByRole('button', { name: 'Fill in the cost for 3 tags' }))
    fireEvent.change(await screen.findByLabelText('Acquisition date'), { target: { value: '2024-02-06' } })
    fireEvent.change(screen.getByLabelText('Cost per item (TZS)'), { target: { value: '9361' } })
    fireEvent.change(screen.getByLabelText('Useful life (years)'), { target: { value: '10' } })
    fireEvent.change(screen.getByLabelText('Supplier / container'), { target: { value: 'KRT · MRKU7609348' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save for 3 tags' }))

    await waitFor(async () => {
      const records = (await db.entries.where('exerciseId').equals(exercise.id).toArray())
        .flatMap((entry) => entry.financialRecords ?? [])
      expect(records).toHaveLength(5)
      expect(records.filter((record) => record.originalCost === 9_361 && record.supplier === 'KRT · MRKU7609348')).toHaveLength(3)
      // The type costed earlier keeps its own figures.
      expect(records.filter((record) => record.originalCost === 143_161)).toHaveLength(2)
    })
    expect(await screen.findByText('Costed · 3 tags')).toBeTruthy()
  })
})

describe('choosing the label size of an asset type', () => {
  it('keeps the size an administrator picks beside the label and queues it for sync', async () => {
    const exercise = (await db.exercises.toArray())[0]
    const room = (await db.rooms.toArray())[0]
    const floor = await db.floors.get(room.floorId)
    const type = (await db.assetTypes.toArray()).find((item) => item.active)
    const inspector = (await db.inspectors.toArray())[0]
    if (!floor || !type) throw new Error('seed data missing')
    await saveEntry({
      exerciseId: exercise.id, room, floor, assetType: type, isUnlistedItem: false, quantity: 1, serialNumbers: [],
      model: '', brand: '', condition: 'G', remarks: '', inspectorId: inspector.id, notPresent: false,
    })
    await signIn()
    await screen.findByText('Reports')
    window.history.pushState({}, '', '/finance/types')
    window.dispatchEvent(new PopStateEvent('popstate'))

    fireEvent.click(await screen.findByRole('button', { name: 'Show labels (1)' }))
    fireEvent.change(await screen.findByLabelText('Label size'), { target: { value: 'cable' } })
    await waitFor(() => expect(document.querySelectorAll('.av-label.cable')).toHaveLength(1))
    expect(await db.assetTypes.get(type.id)).toMatchObject({ labelSize: 'cable', syncStatus: 'pending' })
  })
})

describe('who may fill in costs by asset type', () => {
  async function signInWithRole(role: 'inspector' | 'viewer') {
    const exercise = (await db.exercises.toArray())[0]
    const room = (await db.rooms.toArray())[0]
    const floor = await db.floors.get(room.floorId)
    const [first, second] = (await db.assetTypes.toArray()).filter((type) => type.active)
    const admin = (await db.inspectors.toArray())[0]
    if (!floor || !first || !second) throw new Error('seed data missing')
    const base = {
      exerciseId: exercise.id, room, floor, isUnlistedItem: false, serialNumbers: [], model: '', brand: '',
      condition: 'G' as const, remarks: '', inspectorId: admin.id, notPresent: false,
    }
    const costed = await saveEntry({ ...base, assetType: first, quantity: 1 })
    await db.entries.update(costed.id, {
      financialRecords: [{
        tagNumber: costed.tagNumbers[0], acquisitionDate: '2023-03-18', availableForUseDate: '2023-03-18', originalCost: 50_000,
        residualValue: 0, usefulLifeMonths: 60, depreciationMethod: 'straight_line' as const, annualDepreciationRate: 0,
        openingAccumulatedDepreciation: 0, openingBalanceDate: '', supplier: '', invoiceNumber: '', fundingSource: '', notes: '',
        updatedAt: 1, updatedBy: admin.id,
      }],
    })
    await saveEntry({ ...base, assetType: second, quantity: 2 })
    await db.inspectors.add({
      id: `insp_${role}`, name: role === 'inspector' ? 'Bursar' : 'School Governor', role,
      email: `${role}@sufa.ac.tz`, active: true, passwordHash: await sha256(SEED_PASSWORD),
      updatedAt: Date.now(), syncStatus: 'synced',
    })

    renderApp()
    fireEvent.change(await screen.findByLabelText(/email/i), { target: { value: `${role}@sufa.ac.tz` } })
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: SEED_PASSWORD } })
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }))
    await screen.findByText('Reports')
    window.history.pushState({}, '', '/finance/types')
    window.dispatchEvent(new PopStateEvent('popstate'))
    await screen.findByText('No cost · 2 tags')
    return { exercise }
  }

  it('lets an inspector account fill a missing cost but not change a saved one', async () => {
    const { exercise } = await signInWithRole('inspector')

    expect(screen.queryByRole('button', { name: 'Change the cost' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Fill in the cost for 2 tags' }))
    fireEvent.change(await screen.findByLabelText('Acquisition date'), { target: { value: '2024-01-10' } })
    fireEvent.change(screen.getByLabelText('Cost per item (TZS)'), { target: { value: '120000' } })
    fireEvent.change(screen.getByLabelText('Useful life (years)'), { target: { value: '5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save for 2 tags' }))

    await waitFor(async () => {
      const records = (await db.entries.where('exerciseId').equals(exercise.id).toArray())
        .flatMap((entry) => entry.financialRecords ?? [])
      expect(records.filter((record) => record.originalCost === 120_000 && record.updatedBy === 'insp_inspector')).toHaveLength(2)
    })
  })

  it('shows a read-only account every type without a way to enter a cost', async () => {
    await signInWithRole('viewer')

    expect(screen.getByText(/can view costs but not enter them/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Fill in the cost/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Change the cost' })).toBeNull()
  })

  it('shows the labels of one asset type as they print, to any account', async () => {
    await signInWithRole('viewer')

    fireEvent.click(screen.getByRole('button', { name: 'Show labels (2)' }))
    // Only that type's two tags appear, not the other type's.
    await waitFor(() => {
      expect(document.querySelectorAll('.av-label-tag')).toHaveLength(2)
    })
    const [entry] = (await db.entries.toArray()).filter((item) => item.tagNumbers.length === 2)
    expect([...document.querySelectorAll('.av-label-tag')].map((node) => node.textContent).sort()).toEqual([...entry.tagNumbers].sort())

    fireEvent.click(screen.getByRole('button', { name: 'Hide labels' }))
    expect(document.querySelectorAll('.av-label')).toHaveLength(0)
  })

  it('opens the right item from the short address on a small label, in capitals', async () => {
    await signInWithRole('viewer')
    const [entry] = (await db.entries.toArray()).filter((item) => item.tagNumbers.length === 2)
    const path = shortLabelPath(entry, entry.tagNumbers[1])
    expect(path).toMatch(/^\/E\/[A-Z0-9]+\/2$/)

    window.history.pushState({}, '', path)
    window.dispatchEvent(new PopStateEvent('popstate'))
    // The page being left may show the tag too, so the address is what to wait for.
    await waitFor(() => expect(window.location.pathname).toBe(`/asset/${entry.id}`))
    expect((await screen.findAllByText(entry.tagNumbers[1])).length).toBeGreaterThan(0)
  })
})

describe('printing labels room by room', () => {
  it('offers every room its own print shortcut and sends only that room to the printer', async () => {
    const exercise = (await db.exercises.toArray())[0]
    const inspector = (await db.inspectors.toArray())[0]
    const floor = (await db.floors.toArray()).find((f) => f.name === '1st Floor')
    const assetType = (await db.assetTypes.toArray()).find((type) => type.active)
    if (!floor || !assetType) throw new Error('seed data missing')

    const [roomA, roomB] = (await db.rooms.toArray())
      .filter((room) => room.floorId === floor.id)
      .sort((a, b) => a.sortOrder - b.sortOrder)

    await saveEntry({
      exerciseId: exercise.id, room: roomA, floor, assetType, isUnlistedItem: false, quantity: 2,
      serialNumbers: [], model: '', brand: '', condition: 'G', remarks: '',
      inspectorId: inspector.id, notPresent: false,
    })
    await saveEntry({
      exerciseId: exercise.id, room: roomB, floor, assetType, isUnlistedItem: false, quantity: 3,
      serialNumbers: [], model: '', brand: '', condition: 'G', remarks: '',
      inspectorId: inspector.id, notPresent: false,
    })

    // The print sheet is written into a pop-up, so capture what it receives.
    let printed = ''
    const popup = {
      document: { open: () => {}, write: (html: string) => { printed = html }, close: () => {} },
    }
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)

    await signIn()
    fireEvent.click(await screen.findByText('Labels'))

    // The shortcut is collapsed until asked for, then lists both rooms.
    fireEvent.click(await screen.findByRole('button', { name: /Print one room at a time/ }))
    // One shortcut in the room list, one on the room's own preview heading.
    const printRoomA = await screen.findAllByRole('button', { name: `Print the 2 labels of ${roomA.name}` })
    expect(printRoomA).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: `Print the 3 labels of ${roomB.name}` })).toHaveLength(2)

    // Printing asks for the size first; nothing opens until one is tapped.
    fireEvent.click(printRoomA[0])
    expect(openSpy).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole('button', { name: /Automatic, by asset type/ }))
    await waitFor(() => expect(openSpy).toHaveBeenCalled())
    await waitFor(() => expect(printed).toContain('<h1>'))

    // Only the chosen room is on the sheet.
    const tagsOf = async (roomId: string) =>
      (await db.entries.toArray()).filter((e) => e.roomId === roomId).flatMap((e) => e.tagNumbers)
    for (const tag of await tagsOf(roomA.id)) expect(printed).toContain(tag)
    for (const tag of await tagsOf(roomB.id)) expect(printed).not.toContain(tag)
    expect(printed.match(/class="room-heading"/g)).toHaveLength(1)

    // Nothing counts as printed until someone says the paper came out.
    expect(await screen.findByText('Did the labels print well?')).toBeTruthy()
    expect(await db.labelPrints.count()).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findAllByText('All labels printed')).toHaveLength(1)

    // An item recorded afterwards is the only one offered for printing.
    const entryA = (await db.entries.toArray()).find((e) => e.roomId === roomA.id)!
    await saveEntry({
      id: entryA.id, exerciseId: exercise.id, room: roomA, floor, assetType, isUnlistedItem: false, quantity: 3,
      serialNumbers: [], model: '', brand: '', condition: 'G', remarks: '',
      inspectorId: inspector.id, notPresent: false,
    })
    fireEvent.click((await screen.findAllByRole('button', { name: `Print the 3 labels of ${roomA.name}` }))[0])
    expect(await screen.findByRole('button', { name: 'Not printed yet (1)' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Mini, 28 × 12 mm' }))
    await waitFor(() => expect(printed.match(/class="av-label mini"/g)).toHaveLength(1))
    fireEvent.click(await screen.findByRole('button', { name: 'No' }))

    // The size tapped applies to every label of the room.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click((await screen.findAllByRole('button', { name: `Print the 3 labels of ${roomA.name}` }))[0])
    fireEvent.click(await screen.findByRole('button', { name: 'All (3)' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Mini, 28 × 12 mm' }))
    await waitFor(() => expect(printed.match(/class="av-label mini"/g)).toHaveLength(3))
    expect(printed).not.toContain('class="av-label">')
    fireEvent.click(await screen.findByRole('button', { name: 'No' }))

    // The room's own page offers the same choice.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    window.history.pushState({}, '', `/room/${roomB.id}`)
    window.dispatchEvent(new PopStateEvent('popstate'))
    fireEvent.click(await screen.findByRole('button', { name: 'Print labels — This room' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cable, 72 × 12 mm' }))
    await waitFor(() => expect(printed.match(/class="av-label cable"/g)).toHaveLength(3))

    openSpy.mockRestore()
  }, 15_000)
})

describe('choosing what to print', () => {
  it('combines rooms and ticked labels, and says what will print', async () => {
    const exercise = (await db.exercises.toArray())[0]
    const inspector = (await db.inspectors.toArray())[0]
    const floor = (await db.floors.toArray()).find((f) => f.name === '1st Floor')!
    const assetType = (await db.assetTypes.toArray()).find((type) => type.active)!
    const rooms = (await db.rooms.toArray()).filter((r) => r.floorId === floor.id).slice(0, 3)
    for (const room of rooms) {
      await saveEntry({
        exerciseId: exercise.id, room, floor, assetType, isUnlistedItem: false, quantity: 2,
        serialNumbers: [], model: '', brand: '', condition: 'G', remarks: '',
        inspectorId: inspector.id, notPresent: false,
      })
    }
    await signIn()
    fireEvent.click(await screen.findByText('Labels'))
    const summary = await screen.findByTestId('print-summary')
    expect(await screen.findByRole('button', { name: 'Print labels — 6 labels' })).toBeTruthy()
    expect(summary.textContent).toBe('Whole exercise')

    fireEvent.click(screen.getByRole('button', { name: /All rooms/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Room' })
    const boxes = within(sheet).getAllByRole('checkbox')
    expect(boxes).toHaveLength(3)
    fireEvent.click(boxes[0])
    fireEvent.click(within(sheet).getAllByRole('checkbox')[1])
    fireEvent.click(within(sheet).getByRole('button', { name: 'Done' }))
    expect(screen.getByRole('button', { name: 'Print labels — 4 labels' })).toBeTruthy()

    // One ticked label prints alone, and stays ticked once the rooms change.
    fireEvent.click(screen.getByRole('button', { name: 'Tick labels one by one' }))
    fireEvent.click(screen.getAllByRole('checkbox', { name: /^Tick / })[0])
    expect(screen.getByRole('button', { name: 'Print labels — 1 labels' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(screen.getByRole('button', { name: 'Print labels — 1 labels' })).toBeTruthy()
    expect(summary.textContent).toBe('Labels ticked: 1')
    fireEvent.click(screen.getByRole('button', { name: 'Stop ticking' }))
    expect(screen.getByRole('button', { name: 'Print labels — 6 labels' })).toBeTruthy()
  }, 15_000)
})

describe('a read-only account', () => {
  async function signInAsViewer() {
    const exercise = (await db.exercises.toArray())[0]
    const inspector = (await db.inspectors.toArray())[0]
    const floor = (await db.floors.toArray()).find((f) => f.name === '1st Floor')
    const assetType = (await db.assetTypes.toArray()).find((type) => type.active)
    const room = (await db.rooms.toArray()).find((r) => r.floorId === floor?.id)
    if (!floor || !assetType || !room) throw new Error('seed data missing')

    // Something already recorded, so the viewer has a register to look at.
    await saveEntry({
      exerciseId: exercise.id, room, floor, assetType, isUnlistedItem: false, quantity: 2,
      serialNumbers: [], model: '', brand: '', condition: 'G', remarks: '',
      inspectorId: inspector.id, notPresent: false,
    })

    await db.inspectors.add({
      id: 'insp_viewer',
      name: 'School Governor',
      role: 'viewer',
      email: 'governor@sufa.ac.tz',
      active: true,
      passwordHash: await sha256(SEED_PASSWORD),
      updatedAt: Date.now(),
      syncStatus: 'synced',
    })

    renderApp()
    const email = await screen.findByLabelText(/email/i)
    fireEvent.change(email, { target: { value: 'governor@sufa.ac.tz' } })
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: SEED_PASSWORD } })
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }))
    return { room, assetType }
  }

  it('can read a room but is offered nothing that would change it', async () => {
    const { room, assetType } = await signInAsViewer()

    fireEvent.click(await screen.findByText('1st Floor'))
    fireEvent.click(await screen.findByText(room.name))

    // The room's contents are there to read...
    expect(await screen.findByText(assetType.name)).toBeTruthy()
    expect(screen.getByRole('button', { name: /print labels/i })).toBeTruthy()

    // ...but nothing that writes is offered.
    expect(screen.queryByText(/add unlisted item/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /^sign off/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /not present/i })).toBeNull()
  })

  it('opens an item without a way to save or delete it', async () => {
    const { room, assetType } = await signInAsViewer()

    fireEvent.click(await screen.findByText('1st Floor'))
    fireEvent.click(await screen.findByText(room.name))
    fireEvent.click(await screen.findByText(assetType.name))

    expect(await screen.findByText('Your account can view the register but not change it.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^save$/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /save & next/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /^delete$/i })).toBeNull()
  })
})

describe('inviting colleagues by link', () => {
  it('offers the admin a link to send, with the read-only role as the default', async () => {
    await signIn()
    fireEvent.click(await screen.findByText('Setup'))
    fireEvent.click(await screen.findByRole('button', { name: 'Team' }))

    expect(await screen.findByText('Invite links')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Create link and copy it' })).toBeTruthy()

    // Offline in the test environment, so there is nothing listed yet.
    expect(await screen.findByText('No links created yet')).toBeTruthy()

    // The link's role defaults to the safe one, and admin is not on offer.
    const roleSelect = screen.getByLabelText('Role') as HTMLSelectElement
    expect(roleSelect.value).toBe('viewer')
    expect([...roleSelect.options].map((o) => o.value)).toEqual(['viewer', 'inspector'])

    // The account form can still create any of the three directly.
    const addRole = screen.getAllByRole('combobox').find((s) => (s as HTMLSelectElement).value === 'inspector')
    expect([...(addRole as HTMLSelectElement).options].map((o) => o.value)).toContain('viewer')
  })
})
