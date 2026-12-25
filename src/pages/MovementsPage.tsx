import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/db'
import { activeDisposals, byTime, custodyFrom } from '../lib/asset-events'
import { useSession } from '../state/session'
import { assetName, useI18n, useT } from '../i18n'
import AssetActionSheet, { RoomSelect, type AssetAction } from '../components/AssetActionSheet'
import { EventRow, custodianText, describeEvent, type EventNames } from '../components/AssetTimeline'
import { Button, Card, EmptyState, Field, Segmented, Select, TextInput, Toast } from '../components/ui'

type View = 'assets' | 'events' | 'disposed'

/** A phone cannot scroll a whole register usefully; the search narrows it. */
const SHOWN = 100

/** Asset movement: pick assets to move, hand over or dispose, and see what happened. */
export default function MovementsPage() {
  const t = useT()
  const { lang } = useI18n()
  const { exercise, inspector, canEdit, isAdmin } = useSession()
  const [search] = useSearchParams()
  const [view, setView] = useState<View>('assets')
  const [query, setQuery] = useState('')
  const [roomId, setRoomId] = useState(search.get('room') ?? '')
  const [custody, setCustody] = useState<'all' | 'none'>('all')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [action, setAction] = useState<AssetAction | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  const data = useLiveQuery(async () => {
    if (!exercise) return undefined
    const [entries, events, rooms, types, people] = await Promise.all([
      db.entries.where('exerciseId').equals(exercise.id).toArray(),
      db.assetEvents.where('exerciseId').equals(exercise.id).toArray(),
      db.rooms.where('exerciseId').equals(exercise.id).toArray(),
      db.assetTypes.toArray(),
      db.inspectors.toArray(),
    ])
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
          room: roomById.get(entry.roomId) ?? '—',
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
  }, [exercise?.id, lang])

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
      (custody === 'all' || !asset.custodian) &&
      (!needle || `${asset.tag} ${asset.name} ${asset.room} ${asset.custodian}`.toLowerCase().includes(needle)),
  )
  const events = (view === 'disposed' ? data.disposed : data.events).filter((event) => {
    if (roomId && ![event.roomId, event.fromRoomId, event.toRoomId].includes(roomId)) return false
    if (!needle) return true
    const { title, details } = describeEvent(event, t, names)
    return [event.tagNumber, event.assetName, title, ...details].join(' ').toLowerCase().includes(needle)
  })
  // Only what is still on the list can be acted on: a filter or a sync may
  // have taken a chosen asset off it.
  const chosen = assets.filter((asset) => selected.has(asset.tag)).map((asset) => asset.tag)
  const allChosen = assets.length > 0 && chosen.length === assets.length

  return (
    <div className="space-y-4 pb-28">
      <div>
        <h1 className="text-lg font-bold text-slate-900">{t('ev.title')}</h1>
        <p className="text-xs text-slate-500">{t('ev.subtitle')}</p>
      </div>

      <Segmented<View>
        value={view}
        onChange={setView}
        options={[
          { value: 'assets', label: t('ev.tab.assets') },
          { value: 'events', label: t('ev.tab.events') },
          { value: 'disposed', label: `${t('ev.tab.disposed')} (${data.disposed.length})` },
        ]}
      />

      <Card className="space-y-3 p-4">
        <TextInput type="search" aria-label={t('common.search')} placeholder={t('ev.searchHint')} value={query} onChange={(event) => setQuery(event.target.value)} />
        <div className="grid grid-cols-2 gap-3">
          <RoomSelect exerciseId={exercise.id} value={roomId} onChange={setRoomId} blank={t('ev.allRooms')} label={t('common.room')} />
          {view === 'assets' && (
            <Field label={t('ev.custodian')}>
              <Select value={custody} onChange={(event) => setCustody(event.target.value as 'all' | 'none')}>
                <option value="all">{t('ev.anyCustodian')}</option>
                <option value="none">{t('ev.noCustodianOnly')}</option>
              </Select>
            </Field>
          )}
        </div>
      </Card>

      {view === 'assets' ? (
        assets.length === 0 ? (
          <EmptyState title={t('common.noResults')} />
        ) : (
          <>
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-500">{t('common.showingResults', { shown: Math.min(SHOWN, assets.length), total: assets.length })}</span>
              {canEdit && (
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
                  {canEdit && (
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

      {view === 'assets' && chosen.length > 0 && (
        <div className="fixed inset-x-0 bottom-[calc(4.5rem+var(--safe-bottom))] z-30 px-3">
          <div className="mx-auto max-w-lg rounded-2xl border border-slate-200 bg-white p-3 shadow-xl">
            <p className="mb-2 text-xs font-bold text-slate-600">{t('ev.selected', { n: chosen.length })}</p>
            <div className="grid grid-cols-2 gap-2">
              <Button className="px-2 text-sm" onClick={() => setAction('move')}>{t('ev.action.move')}</Button>
              <Button className="px-2 text-sm" variant="secondary" onClick={() => setAction('custodian')}>{t('ev.action.custodian')}</Button>
              <Button className="px-2 text-sm" variant="secondary" onClick={() => setAction('condition')}>{t('ev.action.condition')}</Button>
              {isAdmin && <Button className="px-2 text-sm" variant="danger" onClick={() => setAction('dispose')}>{t('ev.action.dispose')}</Button>}
            </div>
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
