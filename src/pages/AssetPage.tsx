import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/db'
import { assetTimeline, custodyFrom, locateAsset, restoreAsset, today } from '../lib/asset-events'
import { photoBlob, photosFor } from '../lib/photos'
import { releaseSpare } from '../lib/stickers'
import { entryConditionCounts } from '../lib/queries'
import { EDIT_FIELD_LABEL, itemDetailFor } from '../lib/entries'
import { ensureEntryPhotos, resyncEverything } from '../lib/sync'
import { calculateDepreciation, financialRecordFor } from '../lib/depreciation'
import { useOnline, useSession } from '../state/session'
import { useT } from '../i18n'
import { CONDITIONS } from '../types'
import AssetActionSheet, { type AssetAction } from '../components/AssetActionSheet'
import { EventRow, custodianText, describeEvent, type EventNames } from '../components/AssetTimeline'
import { Button, CONDITION_STYLE, Card, EmptyState, Toast } from '../components/ui'

export default function AssetPage() {
  const { entryId = '' } = useParams()
  const [search] = useSearchParams()
  const t = useT()
  const online = useOnline()
  const { exercise, inspector, selectExercise, isAdmin, canEdit } = useSession()
  const [action, setAction] = useState<AssetAction | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  // The smaller labels name the item by its number within the entry.
  const wantedTag = search.get('tag') ?? ''
  const wantedItem = search.get('item') ?? ''
  const repairAttempt = useRef('')
  const [repairing, setRepairing] = useState(false)

  const data = useLiveQuery(async () => {
    const found = await locateAsset(entryId, wantedTag, wantedItem)
    if (!found) return null
    const { entry, tag, disposal } = found
    const room = await db.rooms.get(entry.roomId)
    const [floor, assetType, entryExercise, inspectors, events, rooms, stickers] = await Promise.all([
      room ? db.floors.get(room.floorId) : undefined,
      entry.assetTypeId ? db.assetTypes.get(entry.assetTypeId) : undefined,
      db.exercises.get(entry.exerciseId),
      db.inspectors.toArray(),
      db.assetEvents.where('exerciseId').equals(entry.exerciseId).toArray(),
      db.rooms.where('exerciseId').equals(entry.exerciseId).toArray(),
      db.stickers.where('tagNumber').equals(tag).toArray(),
    ])
    const sticker = stickers.find((row) => row.exerciseId === entry.exerciseId && !row.retired)
    const block = entry.blockId ? await db.blocks.get(entry.blockId) : undefined
    const organization = entryExercise ? await db.organizations.get(entryExercise.orgId) : undefined
    return { entry, tag, disposal, room, floor, assetType, entryExercise, organization, inspectors, events, rooms, block, sticker }
  }, [entryId, wantedTag, wantedItem])

  // A phone opening a QR for the first time may not hold this entry yet. Pull
  // the authenticated organization's records once; the live query above will
  // rerun as soon as the entry lands locally.
  useEffect(() => {
    if (data !== null || repairAttempt.current === entryId || !online) return
    repairAttempt.current = entryId
    setRepairing(true)
    void resyncEverything().finally(() => setRepairing(false))
  }, [data, entryId, online])

  useEffect(() => {
    if (!data?.entry || exercise?.id === data.entry.exerciseId) return
    void selectExercise(data.entry.exerciseId)
  }, [data?.entry.exerciseId, exercise?.id, selectExercise])

  useEffect(() => {
    if (!data?.entry) return
    void ensureEntryPhotos(data.entry)
  }, [data?.entry.id])

  const photos = useLiveQuery(
    async () => (data?.entry ? photosFor(data.entry) : []),
    [data?.entry],
  )
  const photoUrls = useMemo(() => {
    const entry = data?.entry
    let visiblePhotos = photos ?? []
    if (entry?.itemDetails && entry.itemDetails.length > 0) {
      const tag = data?.tag
      const detail = tag ? itemDetailFor(entry, tag, entry.tagNumbers.indexOf(tag)) : undefined
      const allowed = new Set([...(detail?.photoIds ?? []), ...(detail?.representativePhotoIds ?? [])])
      visiblePhotos = visiblePhotos.filter((photo) => allowed.has(photo.id))
    }
    return visiblePhotos.map((photo) => ({ id: photo.id, url: URL.createObjectURL(photoBlob(photo)) }))
  }, [photos, data?.entry, data?.tag])
  useEffect(() => () => photoUrls.forEach((photo) => URL.revokeObjectURL(photo.url)), [photoUrls])

  if (data === undefined || repairing) {
    return <p className="py-10 text-center text-sm text-slate-500">{t('asset.loading')}</p>
  }

  if (data === null) {
    return (
      <EmptyState
        title={t('asset.notFound')}
        hint={online ? t('asset.notFoundHint') : t('sync.offlineHint')}
        action={<Link to="/labels" className="btn-secondary">{t('nav.labels')}</Link>}
      />
    )
  }

  const { entry, tag, disposal, room, floor, assetType, entryExercise, organization, inspectors, events, rooms, block, sticker } = data
  const whoById = new Map(inspectors.map((person) => [person.id, person.name]))
  const description = entry.isUnlistedItem
    ? (entry.unlistedItemName ?? t('entry.unlisted'))
    : (assetType?.name ?? t('asset.unknown'))
  const tagIndex = entry.tagNumbers.indexOf(tag)
  const itemDetail = itemDetailFor(entry, tag, tagIndex)
  const serial = itemDetail.serialNumber
  const conditionCounts = itemDetail.condition ? { [itemDetail.condition]: 1 } : entryConditionCounts(entry)
  const names: EventNames = {
    room: (id) => rooms.find((candidate) => candidate.id === id)?.name ?? '—',
    person: (id) => whoById.get(id) ?? t('common.inspector'),
  }
  const timeline = assetTimeline(tag, entry.roomId, events).reverse()
  const custody = custodyFrom(events)
  const ownCustodian = custody.own(tag)
  const custodian = custody.of(tag, entry.roomId)
  const canAct = canEdit && !disposal && entry.tagNumbers.includes(tag)

  function flash(message: string) {
    setToast(message)
    setTimeout(() => setToast(null), 1800)
  }

  async function restore() {
    if (!inspector || !window.confirm(t('ev.restoreConfirm'))) return
    try {
      await restoreAsset({ exerciseId: entry.exerciseId, tag, date: today(), actorId: inspector.id })
      flash(t('ev.saved'))
    } catch {
      flash(t('ev.error.failed'))
    }
  }
  const financialRecord = financialRecordFor(entry, tag)
  const financialDate = disposal?.date ?? entryExercise?.date ?? today()
  const financial = calculateDepreciation(financialRecord, financialDate)
  const details = [
    [t('entry.serial'), serial],
    [t('entry.brand'), itemDetail.brand],
    [t('entry.model'), itemDetail.model],
    [t('entry.specificPosition'), entry.specificPosition],
    [t('entry.description'), entry.description],
    [t('entry.remarks'), entry.remarks],
  ].filter((row): row is [string, string] => Boolean(row[1]))

  return (
    <div className="space-y-4 pb-4">
      <div className="flex items-center gap-2">
        <Link to="/labels" className="btn-ghost px-2" aria-label={t('common.back')}>
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M15 6l-6 6 6 6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </Link>
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold uppercase tracking-wide text-brand-700">
            {organization?.name}
          </p>
          <h1 className="truncate text-lg font-bold text-slate-900">{description}</h1>
          <p className="font-mono text-sm font-bold text-slate-700">{tag || t('entry.tag')}</p>
          {sticker && <p className="text-xs text-slate-500">{t('stickers.number')}: <span className="font-mono font-bold text-slate-700">{sticker.code}</span></p>}
          {sticker?.spare && canEdit && !disposal && (
            <button
              type="button"
              className="text-xs font-bold text-brand-700"
              onClick={() => {
                if (window.confirm(t('spares.releaseConfirm', { code: sticker.code }))) void releaseSpare(entry.exerciseId, tag)
              }}
            >
              {t('spares.release')}
            </button>
          )}
        </div>
      </div>

      {disposal && (
        <div className="space-y-2 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-900">
          <p className="font-bold">{t('ev.isDisposed', { how: describeEvent(disposal, t, names).title, date: disposal.date })}</p>
          <p className="text-xs">{t('ev.isDisposedHint')}</p>
          {isAdmin && canEdit && (
            <Button variant="secondary" onClick={() => void restore()}>{t('ev.restore')}</Button>
          )}
        </div>
      )}

      <Card className="space-y-3 p-4">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{t('ev.custodian')}</p>
          <p className={`mt-0.5 font-semibold ${custodian ? 'text-slate-900' : 'text-amber-700'}`}>
            {custodian ? custodianText(custodian) : t('ev.noCustodian')}
          </p>
          {custodian && !ownCustodian && <p className="text-xs text-slate-500">{t('ev.fromRoom')}</p>}
        </div>
        {canAct && (
          <div className="grid grid-cols-2 gap-2">
            {!block && <Button className="px-2 text-sm" onClick={() => setAction('move')}>{t('ev.action.move')}</Button>}
            <Button className="px-2 text-sm" variant="secondary" onClick={() => setAction('custodian')}>{t('ev.action.custodian')}</Button>
            <Button className="px-2 text-sm" variant="secondary" onClick={() => setAction('condition')}>{t('ev.action.condition')}</Button>
            {isAdmin && <Button className="px-2 text-sm" variant="danger" onClick={() => setAction('dispose')}>{t('ev.action.dispose')}</Button>}
          </div>
        )}
      </Card>

      <Card className="space-y-3 p-4">
        <div className="grid grid-cols-2 gap-3 text-sm">
          {block ? (
            <Info label={t('reg.block')} value={block.name} />
          ) : (
            <>
              <Info label={t('common.floor')} value={floor?.name ?? '—'} />
              <Info label={t('common.room')} value={room?.name ?? '—'} />
            </>
          )}
          <Info label={t('entry.quantity')} value={String(entry.quantity)} />
          <Info label={t('asset.verifiedOn')} value={new Date(entry.inspectedAt).toLocaleString()} />
        </div>

        <div className="border-t border-slate-100 pt-3">
          <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wide text-slate-500">
            {t('entry.condition')}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {CONDITIONS.filter((condition) => (conditionCounts[condition] ?? 0) > 0).map((condition) => (
              <span key={condition} className={`chip ${CONDITION_STYLE[condition].chip}`}>
                {t(`condition.${condition}`)} · {conditionCounts[condition]}
              </span>
            ))}
          </div>
        </div>
      </Card>

      <Card className="p-4">
        <h2 className="text-sm font-bold uppercase tracking-wide text-slate-600">{t('history.itemTitle')}</h2>
        {timeline.length > 0 && (
          <ol className="mt-3 space-y-4">
            {timeline.map((item) => <EventRow key={item.event.id} item={item} names={names} />)}
          </ol>
        )}
        <div className="mt-3 border-l-2 border-brand-100 pl-3">
          <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
            {t('history.recordedBy')}
          </p>
          <p className="mt-0.5 text-sm font-semibold text-slate-800">
            {whoById.get(entry.inspectorId) ?? t('common.inspector')}
          </p>
          <p className="text-xs text-slate-400">{new Date(entry.inspectedAt).toLocaleString()}</p>
        </div>

        {(entry.editHistory ?? []).length === 0 ? (
          <p className="mt-3 text-xs text-slate-400">{t('history.noEdits')}</p>
        ) : (
          <ol className="mt-3 space-y-3 border-t border-slate-100 pt-3">
            {[...(entry.editHistory ?? [])].reverse().map((change, index) => (
              <li key={`${change.editedAt}-${change.field}-${index}`} className="border-l-2 border-slate-200 pl-3 text-xs">
                <p className="font-bold text-slate-700">{EDIT_FIELD_LABEL[change.field] ?? change.field}</p>
                {/* Costs are logged as whole records, which only a program can read. */}
                {!/^[[{]/.test(change.newValue || change.oldValue) && (
                  <p className="mt-0.5 text-slate-600">
                    <span className="text-slate-400 line-through">{change.oldValue || '—'}</span>
                    <span aria-hidden="true"> → </span>
                    <span className="font-semibold text-slate-900">{change.newValue || '—'}</span>
                  </p>
                )}
                <p className="mt-0.5 text-[11px] text-slate-400">
                  {t('history.editedBy')}: {whoById.get(change.editedBy) ?? t('common.inspector')} ·{' '}
                  {new Date(change.editedAt).toLocaleString()}
                </p>
              </li>
            ))}
          </ol>
        )}
      </Card>

      {(isAdmin || financial.complete) && (
        <Card className="space-y-3 p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold uppercase tracking-wide text-slate-600">{t('finance.assetDetails')}</h2>
              <p className="text-xs text-slate-500">
                {financial.complete ? t('finance.asAt', { date: financialDate }) : t('finance.notCaptured')}
              </p>
            </div>
            {!disposal && (
              <Link to={`/asset/${entry.id}/finance?tag=${encodeURIComponent(tag)}`} className="btn-secondary shrink-0 px-3">
                {financial.complete ? t('reports.view') : t('finance.addDetails')}
              </Link>
            )}
          </div>
          {financial.complete && financialRecord && (
            <div className="grid grid-cols-2 gap-3 border-t border-slate-100 pt-3 text-sm sm:grid-cols-4">
              <Info label={t('finance.originalCost')} value={financialRecord.originalCost.toLocaleString('en-TZ')} />
              <Info label={t('finance.accumulatedDepreciation')} value={Math.round(financial.accumulatedDepreciation).toLocaleString('en-TZ')} />
              <Info label={t('finance.netBookValue')} value={Math.round(financial.carryingAmount).toLocaleString('en-TZ')} />
              <Info label={t('finance.availableDate')} value={financialRecord.availableForUseDate} />
            </div>
          )}
        </Card>
      )}

      <section>
        <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-slate-500">{t('asset.photos')}</h2>
        {photos === undefined ? (
          <p className="text-sm text-slate-500">{t('common.loading')}</p>
        ) : photoUrls.length === 0 ? (
          <Card className="p-5 text-center text-sm text-slate-500">{t('labels.noPhoto')}</Card>
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {photoUrls.map((photo) => (
              <a key={photo.id} href={photo.url} target="_blank" rel="noreferrer">
                <img src={photo.url} alt={description} className="aspect-square w-full rounded-2xl object-cover shadow-sm" />
              </a>
            ))}
          </div>
        )}
      </section>

      {details.length > 0 && (
        <Card className="divide-y divide-slate-100 p-0">
          {details.map(([label, value]) => (
            <div key={label} className="px-4 py-3">
              <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{label}</p>
              <p className="mt-0.5 text-sm text-slate-800">{value}</p>
            </div>
          ))}
        </Card>
      )}

      {entryExercise && <p className="text-center text-xs text-slate-400">{entryExercise.name}</p>}

      {action && inspector && (
        <AssetActionSheet
          action={action}
          exerciseId={entry.exerciseId}
          actorId={inspector.id}
          tags={[tag]}
          current={action === 'custodian' ? ownCustodian : undefined}
          onClose={() => setAction(null)}
          onDone={() => {
            setAction(null)
            flash(t('ev.saved'))
          }}
        />
      )}
      <Toast message={toast} />
    </div>
  )
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-0.5 font-semibold text-slate-800">{value}</p>
    </div>
  )
}
