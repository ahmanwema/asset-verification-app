import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import SpareStickers from '../components/SpareStickers'
import StickerFind from '../components/StickerFind'
import StickerPrint from '../components/StickerPrint'
import { Button, Card, Field, ProgressBar, SectionTitle, TextInput, Toast } from '../components/ui'
import { useT } from '../i18n'
import {
  PREFIX_PATTERN,
  StickerError,
  addSpareStickers,
  assignStickers,
  collectStickers,
  spareStickers,
  stickerPrefix,
  type StickerLabel,
} from '../lib/stickers'
import { sheetCells, sheetGrid } from '../lib/sticker-sheet'
import { syncNow } from '../lib/sync'
import { useSession } from '../state/session'

/** The short numbers stuck on assets: given out, printed, stuck on and looked up. */
export default function StickersPage() {
  const t = useT()
  const { exercise, isAdmin, canEdit } = useSession()
  const [letters, setLetters] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [spareError, setSpareError] = useState('')
  const [toast, setToast] = useState<string | null>(null)
  const [roomQuery, setRoomQuery] = useState('')

  const data = useLiveQuery(async () => {
    if (!exercise) return undefined
    const [labels, prefix, spares] = await Promise.all([
      collectStickers(exercise.id),
      stickerPrefix(exercise.orgId),
      spareStickers(exercise.id),
    ])
    return { labels, prefix, spares }
  }, [exercise?.id])

  const rooms = useMemo(() => {
    const byRoom = new Map<string, StickerLabel[]>()
    for (const label of data?.labels ?? []) byRoom.set(label.roomId, [...(byRoom.get(label.roomId) ?? []), label])
    return [...byRoom.values()]
  }, [data])

  if (!exercise || !data) return <p className="py-10 text-center text-sm text-slate-500">{t('common.loading')}</p>
  const { labels, prefix, spares } = data
  const missing = labels.filter((label) => !label.sticker).length
  const attached = labels.filter((label) => label.sticker?.attachedAt).length
  const sparesToStick = labels.filter((label) => label.sticker?.spare && !label.sticker.attachedAt).length
  // One place goes to the marker in front of the spares.
  const { perSheet } = sheetGrid('metre', '30x15')
  const emptyPlaces = (perSheet - (sheetCells(labels, { nameRooms: true }).length % perSheet)) % perSheet - 1
  const needle = roomQuery.trim().toLowerCase()
  const shown = rooms.filter(([first]) => `${first.block} ${first.floor} ${first.room}`.toLowerCase().includes(needle))

  /** Gives numbers out once this device knows every number already given. */
  async function giveNumbers(give: () => Promise<number>, complain: (message: string) => void) {
    setBusy(true)
    complain('')
    try {
      if (!(await syncNow()).ok) {
        complain(t('stickers.needSync'))
        return
      }
      setToast(t('stickers.assigned', { n: await give() }))
      setTimeout(() => setToast(null), 2500)
      void syncNow()
    } catch (reason) {
      if (!(reason instanceof StickerError)) throw reason
      complain(t(reason.code === 'full' ? 'stickers.full' : 'stickers.prefixHint'))
    } finally {
      setBusy(false)
    }
  }

  async function assign() {
    const chosen = prefix || letters.trim().toUpperCase()
    if (!PREFIX_PATTERN.test(chosen)) {
      setError(t('stickers.prefixHint'))
      return
    }
    if (!window.confirm(t('stickers.assignConfirm', { n: missing, prefix: chosen }))) return
    await giveNumbers(() => assignStickers(exercise!.id, exercise!.orgId, chosen), setError)
  }

  async function addSpares(count: number) {
    if (!window.confirm(t('spares.confirm', { n: count }))) return
    await giveNumbers(async () => {
      await addSpareStickers(exercise!.id, exercise!.orgId, count)
      return count
    }, setSpareError)
  }

  return (
    <div className="space-y-4 pb-4">
      <div className="flex items-start gap-2">
        <Link to="/labels" className="btn-ghost px-2" aria-label={t('common.back')}>‹</Link>
        <div>
          <h1 className="text-lg font-bold text-slate-900">{t('stickers.title')}</h1>
          <p className="text-sm text-slate-600">{t('stickers.intro')}</p>
        </div>
      </div>

      {prefix && <StickerFind exerciseId={exercise.id} prefix={prefix} />}

      {sparesToStick > 0 && (
        <Link to="/stickers/waiting" className="card flex items-center justify-between gap-2 border-amber-300 p-4 text-sm font-bold text-brand-800">
          {t('spares.toStick', { n: sparesToStick })}<span aria-hidden="true">›</span>
        </Link>
      )}

      {missing > 0 && (
        <Card className="space-y-3 border-amber-300 p-4">
          <p className="font-bold text-slate-900">{t('stickers.without', { n: missing })}</p>
          {isAdmin && canEdit ? (
            <>
              <p className="text-sm text-slate-600">{t('stickers.assignHint')}</p>
              {!prefix && (
                <Field label={t('stickers.prefix')} hint={t('stickers.prefixHint')}>
                  <TextInput value={letters} maxLength={4} placeholder="SNPS" onChange={(e) => setLetters(e.target.value.toUpperCase())} />
                </Field>
              )}
              {error && <p className="text-sm font-semibold text-red-600" role="alert">{error}</p>}
              <Button full disabled={busy} onClick={() => void assign()}>
                {busy ? t('stickers.assigning') : t('stickers.assign', { n: missing })}
              </Button>
            </>
          ) : (
            <p className="text-sm text-slate-600">{t('stickers.askAdmin')}</p>
          )}
        </Card>
      )}

      {prefix && (
        <>
          <StickerPrint labels={labels} name={`${prefix}-stickers`} defaultSheet="metre" spares={spares.free} />
          <SpareStickers
            free={spares.free.length}
            used={spares.used}
            room={spares.free.length + spares.used === 0 ? emptyPlaces : 0}
            busy={busy}
            error={spareError}
            onAdd={isAdmin && canEdit ? (count) => void addSpares(count) : undefined}
          />
          <div>
            <SectionTitle action={<span className="text-xs font-semibold text-slate-500">{t('stickers.attached', { n: attached, total: labels.length })}</span>}>
              {t('common.rooms')}
            </SectionTitle>
            <TextInput type="search" value={roomQuery} aria-label={t('stickers.roomSearch')} placeholder={t('stickers.roomSearch')} onChange={(e) => setRoomQuery(e.target.value)} />
            <ul className="mt-2 space-y-2">
              {shown.map((group) => {
                const done = group.filter((label) => label.sticker?.attachedAt).length
                return (
                  <li key={group[0].roomId}>
                    <Link to={`/stickers/${group[0].roomId}`} className="card block space-y-1.5 p-3">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="font-semibold text-slate-900">{group[0].room || '—'}</span>
                        <span className={`shrink-0 text-xs font-semibold ${done === group.length ? 'text-emerald-700' : 'text-slate-600'}`}>
                          {done === group.length ? t('stickers.allAttached', { n: done }) : t('stickers.attached', { n: done, total: group.length })}
                        </span>
                      </span>
                      <span className="block text-xs text-slate-500">{[group[0].block, group[0].floor].filter(Boolean).join(' · ')}</span>
                      <ProgressBar value={done} total={group.length} />
                    </Link>
                  </li>
                )
              })}
              {shown.length === 0 && <li className="p-3 text-sm text-slate-500">{t('common.noResults')}</li>}
            </ul>
          </div>
        </>
      )}
      <Toast message={toast} />
    </div>
  )
}
