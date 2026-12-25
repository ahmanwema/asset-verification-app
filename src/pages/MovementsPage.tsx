import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/db'
import { activeDisposals, byTime, custodyFrom } from '../lib/asset-events'
import { financialRecordFor, fullyDepreciated } from '../lib/depreciation'
import type { AssetEvent } from '../types'
import { useSession } from '../state/session'
import { assetName, useI18n, useT } from '../i18n'
import AssetActionSheet, { RoomSelect, type AssetAction } from '../components/AssetActionSheet'
import { EventRow, custodianText, describeEvent, type EventNames } from '../components/AssetTimeline'
import { Button, Card, EmptyState, Field, Segmented, Select, TextInput, Toast } from '../components/ui'

type View = 'assets' | 'events' | 'worth' | 'disposed'
type Way = 'all' | 'sold' | 'donated' | 'written_off'

const wayOf = (event: AssetEvent): Way =>
  event.method === 'sold' || event.method === 'donated' ? event.method : 'written_off'

/** A phone cannot scroll a whole register usefully; the search narrows it. */
const SHOWN = 100

/**
 * Two tabs over the same register. Movement: move assets, hand them over and
 * see what happened. Disposal: take them off, and see which are written down
 * to nothing or already gone.
 */
export default function MovementsPage({ section }: { section: 'movement' | 'disposal' }) {
  const disposing = section === 'disposal'
  const t = useT()
  const { lang } = useI18n()
  const { exercise, inspector, canEdit, isAdmin } = useSession()
  const [search] = useSearchParams()
  const [view, setView] = useState<View>('assets')
  const [query, setQuery] = useState('')
  const [roomId, setRoomId] = useState(search.get('room') ?? '')
  const [way, setWay] = useState<Way>('all')
  const [custody, setCustody] = useState<'all' | 'none'>('all')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [action, setAction] = useState<AssetAction | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  const data = useLiveQuery(async () => {
    if (!exercise) return undefined
    const [entries, events, rooms, types, people, blocks] = await Promise.all([
      db.entries.where('exerciseId').equals(exercise.id).toArray(),
      db.assetEvents.where('exerciseId').equals(exercise.id).toArray(),
      db.rooms.where('exerciseId').equals(exercise.id).toArray(),
      db.assetTypes.toArray(),
      db.inspectors.toArray(),
      db.blocks.where('exerciseId').equals(exercise.id).toArray(),
    ])
    const asOf = exercise.reportingDate || exercise.date
    const blockById = new Map(blocks.map((block) => [block.id, block.name]))
    const roomById = new Map(rooms.map((room) => [room.id, room.name]))
    const typeById = new Map(types.map((type) => [type.id, type]))
    const personById = new Map(people.map((person) => [person.id, person.name]))
    const custodians = custodyFrom(events)
    const assets = entries
      .filter((entry) => !entry.deleted && !entry.notPresent)
      .flatMap((entry) => {
        const type = typeById.get(entry.assetTypeId ?? '')
        const name = entry.isUnlistedItem ? (entry.unlistedItemName ?? '') : type ? assetName(lang, type.name, type.nameSw) : ''
        return entry.tagNumbers.map((tag) => ({
          tag,
          name,
          entryId: entry.id,
          roomId: entry.roomId,
          room: roomById.get(entry.roomId) ?? blockById.get(entry.blockId ?? '') ?? '—',
          worthless: fullyDepreciated(financialRecordFor(entry, tag), asOf),
          custodian: custodianText(custodians.of(tag, entry.roomId)),
        }))
      })
      .sort((a, b) => a.room.localeCompare(b.room, undefined, { numeric: true }) || a.tag.localeCompare(b.tag))
    return {
      assets,
      events: [...events].sort(byTime).reverse(),
      disposed: [...activeDisposals(events).values()].sort(byTime).reverse(),
      roomById,
      personById,
    }
  }, [exercise?.id, exercise?.reportingDate, exercise?.date, lang])

  const names: EventNames = useMemo(
    () => ({
      room: (id) => data?.roomById.get(id ?? '') ?? '—',
      person: (id) => data?.personById.get(id) ?? t('common.inspector'),
    }),
    [data, t],
  )

  if (!exercise || !inspector) return <EmptyState title={t('common.empty')} />
  if (!data) return <p className="text-sm text-slate-500">{t('common.loading')}</p>

  const needle = query.trim().toLowerCase()
  const assets = data.assets.filter(
    (asset) =>
      (!roomId || asset.roomId === roomId) &&
      (view !== 'worth' || asset.worthless) &&
      (custody === 'all' || !asset.custodian) &&
      (!needle || `${asset.tag} ${asset.name} ${asset.room} ${asset.custodian}`.toLowerCase().includes(needle)),
  )
  const events = (view === 'disposed' ? data.disposed : data.events).filter((event) => {
    if (view === 'disposed' && way !== 'all' && wayOf(event) !== way) return false
    if (roomId && ![event.roomId, event.fromRoomId, event.toRoomId].includes(roomId)) return false
    if (!needle) return true
    const { title, details } = describeEvent(event, t, names)
    return [event.tagNumber, event.assetName, title, ...details].join(' ').toLowerCase().includes(needle)
  })
  // Only what is still on the list can be acted on: a filter or a sync may
  // have taken a chosen asset off it.
  const chosen = assets.filter((asset) => selected.has(asset.tag)).map((asset) => asset.tag)
  const listing = view === 'assets' || view === 'worth'
  // Taking an asset off the register is an administrator's decision.
  const canPick = canEdit && (!disposing || isAdmin)
  const allChosen = assets.length > 0 && chosen.length === assets.length

  return (
    <div className="space-y-4 pb-28">
      <div>
        <h1 className="text-lg font-bold text-slate-900">{t(disposing ? 'assets.disposal' : 'assets.movement')}</h1>
        <p className="text-xs text-slate-500">{t(disposing ? 'ev.disposalSubtitle' : 'ev.subtitle')}</p>
      </div>

      <Segmented<View>
        value={view}
        onChange={setView}
        options={
          disposing
            ? [
                { value: 'assets', label: t('ev.tab.inRegister') },
                { value: 'worth', label: `${t('ev.tab.worth')} (${data.assets.filter((asset) => asset.worthless).length})` },
                { value: 'disposed', label: `${t('ev.tab.disposed')} (${data.disposed.length})` },
              ]
            : [
                { value: 'assets', label: t('ev.tab.assets') },
                { value: 'events', label: t('ev.tab.events') },
              ]
        }
      />

      {view === 'worth' && (
        <p className="text-xs text-slate-600">{t('ev.worthHint', { date: exercise.reportingDate || exercise.date })}</p>
      )}
      {disposing && listing && !isAdmin && <p className="text-xs font-semibold text-amber-700">{t('ev.adminDisposes')}</p>}

      <Card className="space-y-3 p-4">
        <TextInput type="search" aria-label={t('common.search')} placeholder={t('ev.searchHint')} value={query} onChange={(event) => setQuery(event.target.value)} />
        <div className="grid grid-cols-2 gap-3">
          <RoomSelect exerciseId={exercise.id} value={roomId} onChange={setRoomId} blank={t('ev.allRooms')} label={t('common.room')} />
          {view === 'disposed' && (
            <Field label={t('ev.howLeft')}>
              <Select value={way} onChange={(event) => setWay(event.target.value as Way)}>
                <option value="all">{t('ev.anyCustodian')}</option>
                <option value="sold">{t('ev.way.sold')}</option>
                <option value="donated">{t('ev.way.donated')}</option>
                <option value="written_off">{t('ev.way.written_off')}</option>
              </Select>
            </Field>
          )}
          {view === 'assets' && !disposing && (
            <Field label={t('ev.custodian')}>
              <Select value={custody} onChange={(event) => setCustody(event.target.value as 'all' | 'none')}>
                <option value="all">{t('ev.anyCustodian')}</option>
                <option value="none">{t('ev.noCustodianOnly')}</option>
              </Select>
            </Field>
          )}
        </div>
      </Card>

      {listing ? (
        assets.length === 0 ? (
          <EmptyState title={t(view === 'worth' ? 'ev.noWorth' : 'common.noResults')} />
        ) : (
          <>
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-500">{t('common.showingResults', { shown: Math.min(SHOWN, assets.length), total: assets.length })}</span>
              {canPick && (
                <button
                  type="button"
                  className="font-bold text-brand-700"
                  onClick={() => setSelected(allChosen ? new Set() : new Set(assets.map((asset) => asset.tag)))}
                >
                  {allChosen ? t('room.clearSelection') : t('ev.selectAll', { n: assets.length })}
                </button>
              )}
            </div>
            <Card className="divide-y divide-slate-100 p-0">
              {assets.slice(0, SHOWN).map((asset) => (
                <div key={asset.tag} className="flex items-center gap-3 px-4 py-3">
                  {canPick && (
                    <input
                      type="checkbox"
                      className="h-5 w-5 shrink-0 accent-brand-700"
                      aria-label={asset.tag}
                      checked={selected.has(asset.tag)}
                      onChange={() =>
                        setSelected((now) => {
                          const next = new Set(now)
                          if (!next.delete(asset.tag)) next.add(asset.tag)
                          return next
                        })
                      }
                    />
                  )}
                  <Link to={`/asset/${asset.entryId}?tag=${encodeURIComponent(asset.tag)}`} className="min-w-0 flex-1">
                    <p className="font-mono text-xs font-bold text-slate-900">{asset.tag}</p>
                    <p className="truncate text-sm font-semibold text-slate-800">{asset.name} · {asset.room}</p>
                    <p className={`truncate text-xs ${asset.custodian ? 'text-slate-500' : 'font-semibold text-amber-700'}`}>
                      {asset.custodian || t('ev.noCustodian')}
                    </p>
                  </Link>
                </div>
              ))}
            </Card>
          </>
        )
      ) : events.length === 0 ? (
        <EmptyState title={t(view === 'disposed' ? 'ev.noDisposed' : 'ev.noEvents')} />
      ) : (
        <Card className="p-4">
          <p className="mb-3 text-xs text-slate-500">
            {t('common.showingResults', { shown: Math.min(SHOWN, events.length), total: events.length })}
          </p>
          <ol className="space-y-4">
            {events.slice(0, SHOWN).map((event) => (
              <EventRow key={event.id} item={{ event }} names={names}>
                {event.tagNumber && (
                  <Link to={`/asset/${event.entryId}?tag=${encodeURIComponent(event.tagNumber)}`} className="text-xs font-bold text-brand-700">
                    {event.assetName} · <span className="font-mono">{event.tagNumber}</span>
                  </Link>
                )}
              </EventRow>
            ))}
          </ol>
        </Card>
      )}

      {listing && canPick && chosen.length > 0 && (
        <div className="fixed inset-x-0 bottom-[calc(4.5rem+var(--safe-bottom))] z-30 px-3">
          <div className="mx-auto max-w-lg rounded-2xl border border-slate-200 bg-white p-3 shadow-xl">
            <p className="mb-2 text-xs font-bold text-slate-600">{t('ev.selected', { n: chosen.length })}</p>
            {disposing ? (
              <Button full variant="danger" onClick={() => setAction('dispose')}>{t('ev.action.dispose')}</Button>
            ) : (
              <div className="grid grid-cols-3 gap-2">
                <Button className="px-2 text-sm" onClick={() => setAction('move')}>{t('ev.action.move')}</Button>
                <Button className="px-2 text-sm" variant="secondary" onClick={() => setAction('custodian')}>{t('ev.action.custodian')}</Button>
                <Button className="px-2 text-sm" variant="secondary" onClick={() => setAction('condition')}>{t('ev.action.condition')}</Button>
              </div>
            )}
          </div>
        </div>
      )}

      {action && chosen.length > 0 && (
        <AssetActionSheet
          action={action}
          exerciseId={exercise.id}
          actorId={inspector.id}
          tags={chosen}
          onClose={() => setAction(null)}
          onDone={() => {
            setAction(null)
            setSelected(new Set())
            setToast(t('ev.saved'))
            setTimeout(() => setToast(null), 1800)
          }}
        />
      )}
      <Toast message={toast} />
    </div>
  )
}
