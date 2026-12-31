import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { PhotoThumb, PhotoViewer } from '../components/AssetPhotos'
import StickerFind from '../components/StickerFind'
import StickerPrint from '../components/StickerPrint'
import { Button, Card, EmptyState } from '../components/ui'
import { setMeta } from '../db/db'
import { useT } from '../i18n'
import type { PlacedPhoto } from '../lib/depreciation'
import { roomListHtml } from '../lib/sticker-list'
import { STICKER_ROOM, collectStickers, setStickersAttached, type StickerLabel } from '../lib/stickers'
import { useSession } from '../state/session'

/** What to stick where in one room: each asset with its photo and its number. */
export default function StickerRoomPage() {
  const t = useT()
  const { roomId = '' } = useParams()
  const { exercise, inspector, canEdit } = useSession()
  const labels = useLiveQuery(
    async () => (exercise ? (await collectStickers(exercise.id)).filter((label) => label.roomId === roomId) : undefined),
    [exercise?.id, roomId],
  )
  // Whoever sticks numbers on here meets the items without one here as well.
  useEffect(() => {
    if (roomId) void setMeta(STICKER_ROOM, roomId)
  }, [roomId])
  const groups = useMemo(() => {
    const byEntry = new Map<string, StickerLabel[]>()
    for (const label of labels ?? []) byEntry.set(label.entryId, [...(byEntry.get(label.entryId) ?? []), label])
    return [...byEntry.values()].map((group) =>
      group.sort((a, b) => (a.sticker?.code ?? 'Z').localeCompare(b.sticker?.code ?? 'Z')),
    )
  }, [labels])

  if (!labels) return <p className="py-10 text-center text-sm text-slate-500">{t('common.loading')}</p>
  if (labels.length === 0) {
    return <EmptyState title={t('common.empty')} action={<Link to="/stickers" className="btn-secondary">{t('common.back')}</Link>} />
  }

  const [{ room, block, floor }] = labels
  const done = labels.filter((label) => label.sticker?.attachedAt).length
  const prefix = labels.find((label) => label.sticker)?.sticker!.code.slice(0, -6)

  function printList() {
    const win = window.open('', '_blank')
    if (!win) return
    win.document.write(
      roomListHtml(groups, {
        attached: t('stickers.stuckOn'),
        asset: t('common.name'),
        number: t('stickers.number'),
        tags: t('stickers.internalTags'),
        serial: 'Serial',
        progress: `${t('stickers.attached', { n: done, total: labels!.length })} · ${new Date().toLocaleDateString('en-GB')}`,
      }),
    )
    win.document.close()
  }

  return (
    <div className="space-y-4 pb-4">
      <div className="flex items-start gap-2">
        <Link to="/stickers" className="btn-ghost px-2" aria-label={t('common.back')}>‹</Link>
        <div>
          <h1 className="text-lg font-bold text-slate-900">{room || '—'}</h1>
          <p className="text-sm text-slate-600">
            {[block, floor].filter(Boolean).join(' · ')} — {t('stickers.attached', { n: done, total: labels.length })}
          </p>
        </div>
      </div>
      <p className="text-sm text-slate-600">{t('stickers.roomHint')}</p>
      {canEdit && exercise && prefix && <StickerFind exerciseId={exercise.id} prefix={prefix} scanLabel={t('spares.scan')} />}
      {groups.map((group) => (
        <StickerGroup
          key={group[0].entryId}
          labels={group}
          onAttach={canEdit && inspector ? (ids, attached) => void setStickersAttached(ids, attached, inspector.id) : undefined}
        />
      ))}
      {canEdit && prefix && <Link to={`/stickers/add/${roomId}`} className="btn-primary w-full">+ {t('spares.addItem')}</Link>}
      <Button full variant="secondary" onClick={printList}>{t('stickers.printList')}</Button>
      <details>
        <summary className="cursor-pointer py-2 text-sm font-bold text-brand-700">{t('stickers.roomPrint')}</summary>
        <p className="mb-2 text-sm text-slate-600">{t('stickers.reprintHint')}</p>
        <StickerPrint labels={labels} name={`stickers-${room}`} defaultSheet="a4" />
      </details>
    </div>
  )
}

function StickerGroup({ labels, onAttach }: { labels: StickerLabel[]; onAttach?: (ids: string[], attached: boolean) => void }) {
  const t = useT()
  const [viewing, setViewing] = useState<number | null>(null)
  const [first] = labels
  const photos: PlacedPhoto[] = [...new Set(labels.flatMap((label) => label.photoIds))].map((photoId) => ({
    photoId,
    entryId: first.entryId,
    room: first.room,
    floor: first.floor,
    count: labels.length,
  }))
  const numbered = labels.filter((label) => label.sticker)
  const allDone = numbered.length > 0 && numbered.every((label) => label.sticker!.attachedAt)
  const serials = labels.some((label) => label.serial)
  const onSpareSheet = labels.filter((label) => label.sticker?.spare && !label.sticker.attachedAt).map((label) => label.sticker!.code)

  return (
    <Card className="space-y-3 p-3">
      <div className="flex gap-3">
        {photos.length < 2 && <PhotoThumb photo={photos[0]} alt={first.description} className="h-24 w-24" onOpen={() => setViewing(0)} />}
        <PhotoViewer photos={photos} alt={first.description} start={viewing} onClose={() => setViewing(null)} />
        <div className="min-w-0 flex-1">
          <h2 className="font-bold text-slate-900">
            {first.description} <span className="font-normal text-slate-500">({labels.length})</span>
          </h2>
          <p className="text-xs text-slate-500">{[first.brand, first.model].filter(Boolean).join(' · ')}</p>
          <p className="break-words font-mono text-xs text-slate-500">
            {first.tag}
            {labels.length > 1 && ` … ${labels[labels.length - 1].tag}`}
          </p>
          {serials && <p className="mt-1 text-xs font-semibold text-amber-700">{t('stickers.matchSerial')}</p>}
          {onSpareSheet.length > 0 && (
            <p className="mt-1 text-xs font-semibold text-amber-700">{t('spares.onSpareSheet', { codes: onSpareSheet.join(', ') })}</p>
          )}
          {photos.length > 0 && photos.length < labels.length && (
            <p className="mt-1 text-xs text-slate-600">{t('stickers.fewerPhotos', { photos: photos.length, n: labels.length })}</p>
          )}
        </div>
      </div>
      {photos.length > 1 && (
        <div role="group" aria-label={t('photos.of', { name: first.description })} className="flex gap-2 overflow-x-auto pb-1">
          {photos.map((photo, index) => (
            <PhotoThumb
              key={photo.photoId}
              photo={photo}
              alt={`${first.description}, ${index + 1} / ${photos.length}`}
              className="h-28 w-28"
              onOpen={() => setViewing(index)}
            />
          ))}
        </div>
      )}
      <ul className={serials ? 'space-y-1.5' : 'grid grid-cols-2 gap-1.5 sm:grid-cols-4'}>
        {labels.map(({ tag, serial, sticker }) => {
          const attached = Boolean(sticker?.attachedAt)
          return (
            <li key={tag}>
              <button
                type="button"
                disabled={!sticker || !onAttach}
                aria-pressed={attached}
                onClick={() => onAttach?.([sticker!.id], !attached)}
                className={`flex w-full items-center gap-2 rounded-lg border px-2 py-2 text-left text-sm ${
                  attached ? 'border-emerald-500 bg-emerald-50 text-emerald-900' : 'border-slate-300 bg-white text-slate-900'
                }`}
              >
                <span aria-hidden="true">{attached ? '☑' : '☐'}</span>
                <span className="font-mono font-bold">{sticker?.code ?? t('stickers.noNumber')}</span>
                {serial && <span className="ml-auto truncate font-mono text-xs text-slate-600">{serial}</span>}
              </button>
            </li>
          )
        })}
      </ul>
      {onAttach && numbered.length > 1 && (
        <Button full variant={allDone ? 'ghost' : 'primary'} onClick={() => onAttach(numbered.filter((label) => Boolean(label.sticker!.attachedAt) === allDone).map((label) => label.sticker!.id), !allDone)}>
          {t(allDone ? 'stickers.untickAll' : 'stickers.tickAll')}
        </Button>
      )}
    </Card>
  )
}
