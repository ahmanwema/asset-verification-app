import { Link } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { PhotoThumb } from '../components/AssetPhotos'
import { Card, EmptyState } from '../components/ui'
import { useT } from '../i18n'
import { collectStickers, setStickersAttached, type StickerLabel } from '../lib/stickers'
import { useSession } from '../state/session'

/** Items added without a sticker in hand: one round with the sheet of spares, room by room. */
export default function SparesToStickPage() {
  const t = useT()
  const { exercise, inspector, canEdit } = useSession()
  const labels = useLiveQuery(
    async () => (exercise ? (await collectStickers(exercise.id)).filter((label) => label.sticker?.spare && !label.sticker.attachedAt) : undefined),
    [exercise?.id],
  )
  if (!labels) return <p className="py-10 text-center text-sm text-slate-500">{t('common.loading')}</p>
  if (labels.length === 0) {
    return <EmptyState title={t('spares.allStuck')} action={<Link to="/stickers" className="btn-secondary">{t('common.back')}</Link>} />
  }

  const rooms = new Map<string, StickerLabel[]>()
  for (const label of labels) rooms.set(label.roomId, [...(rooms.get(label.roomId) ?? []), label])
  return (
    <div className="space-y-4 pb-4">
      <div className="flex items-start gap-2">
        <Link to="/stickers" className="btn-ghost px-2" aria-label={t('common.back')}>‹</Link>
        <div>
          <h1 className="text-lg font-bold text-slate-900">{t('spares.toStick', { n: labels.length })}</h1>
          <p className="text-sm text-slate-600">{t('spares.toStickHint')}</p>
        </div>
      </div>
      {[...rooms.entries()].map(([roomId, group]) => (
        <Card key={roomId} className="space-y-3 p-3">
          <h2>
            <Link to={`/stickers/${roomId}`} className="font-bold text-brand-800">{group[0].room || '—'} ›</Link>
            <span className="block text-xs text-slate-500">{[group[0].block, group[0].floor].filter(Boolean).join(' · ')}</span>
          </h2>
          <ul className="space-y-2">
            {group.map((label) => (
              <li key={label.tag} className="flex items-center gap-3">
                <PhotoThumb
                  photo={label.photoIds[0] ? { photoId: label.photoIds[0], entryId: label.entryId } : undefined}
                  alt={label.description}
                  className="h-16 w-16"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-slate-900">{label.description}</p>
                  <button
                    type="button"
                    disabled={!canEdit || !inspector}
                    onClick={() => void setStickersAttached([label.sticker!.id], true, inspector!.id)}
                    className="mt-1 flex w-full items-center gap-2 rounded-lg border border-slate-300 bg-white px-2 py-2 text-left font-mono text-sm font-bold text-slate-900"
                  >
                    <span aria-hidden="true">☐</span>{label.sticker!.code}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      ))}
    </div>
  )
}
