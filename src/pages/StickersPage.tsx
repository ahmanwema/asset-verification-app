import { useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import StickerPrint from '../components/StickerPrint'
import StickerScanner from '../components/StickerScanner'
import { Button, Card, Field, ProgressBar, SectionTitle, TextInput, Toast } from '../components/ui'
import { useT } from '../i18n'
import {
  PREFIX_PATTERN,
  StickerError,
  assignStickers,
  collectStickers,
  readSticker,
  stickerPath,
  stickerPrefix,
  type StickerLabel,
} from '../lib/stickers'
import { syncNow } from '../lib/sync'
import { useSession } from '../state/session'

/** The short numbers stuck on assets: given out, printed, stuck on and looked up. */
export default function StickersPage() {
  const t = useT()
  const navigate = useNavigate()
  const { exercise, isAdmin, canEdit } = useSession()
  const [wanted, setWanted] = useState('')
  const [findError, setFindError] = useState('')
  const [scanning, setScanning] = useState(false)
  const [letters, setLetters] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [toast, setToast] = useState<string | null>(null)
  const [roomQuery, setRoomQuery] = useState('')

  const data = useLiveQuery(async () => {
    if (!exercise) return undefined
    const [labels, prefix] = await Promise.all([collectStickers(exercise.id), stickerPrefix(exercise.orgId)])
    return { labels, prefix }
  }, [exercise?.id])

  const rooms = useMemo(() => {
    const byRoom = new Map<string, StickerLabel[]>()
    for (const label of data?.labels ?? []) byRoom.set(label.roomId, [...(byRoom.get(label.roomId) ?? []), label])
    return [...byRoom.values()]
  }, [data])

  if (!exercise || !data) return <p className="py-10 text-center text-sm text-slate-500">{t('common.loading')}</p>
  const { labels, prefix } = data
  const missing = labels.filter((label) => !label.sticker).length
  const attached = labels.filter((label) => label.sticker?.attachedAt).length
  const needle = roomQuery.trim().toLowerCase()
  const shown = rooms.filter(([first]) => `${first.block} ${first.floor} ${first.room}`.toLowerCase().includes(needle))

  /** Opens the asset, or says why not. */
  async function find(input: string): Promise<string | null> {
    const read = readSticker(input, prefix)
    if ('error' in read) return t(read.error === 'digit' ? 'stickers.badDigit' : 'stickers.badFormat')
    const path = await stickerPath(exercise!.id, read.code)
    if (!path) return t('stickers.unknown', { code: read.code })
    navigate(path)
    return null
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setFindError((await find(wanted)) ?? '')
  }

  async function assign() {
    const chosen = prefix || letters.trim().toUpperCase()
    if (!PREFIX_PATTERN.test(chosen)) {
      setError(t('stickers.prefixHint'))
      return
    }
    if (!window.confirm(t('stickers.assignConfirm', { n: missing, prefix: chosen }))) return
    setBusy(true)
    setError('')
    try {
      if (!(await syncNow()).ok) {
        setError(t('stickers.needSync'))
        return
      }
      const count = await assignStickers(exercise!.id, exercise!.orgId, chosen)
      setToast(t('stickers.assigned', { n: count }))
      setTimeout(() => setToast(null), 2500)
      void syncNow()
    } catch (reason) {
      if (!(reason instanceof StickerError)) throw reason
      setError(t(reason.code === 'full' ? 'stickers.full' : 'stickers.prefixHint'))
    } finally {
      setBusy(false)
    }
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

      {prefix && (
        <Card className="p-4">
          <form onSubmit={(event) => void submit(event)} className="space-y-3">
            <Field label={t('stickers.find')} error={findError}>
              <TextInput
                value={wanted}
                inputMode="numeric"
                autoComplete="off"
                placeholder={`${prefix}123456`}
                onChange={(e) => {
                  setWanted(e.target.value)
                  setFindError('')
                }}
              />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Button type="submit">{t('stickers.show')}</Button>
              <Button type="button" variant="secondary" onClick={() => setScanning(true)}>{t('stickers.scan')}</Button>
            </div>
          </form>
        </Card>
      )}
      {scanning && (
        <StickerScanner
          onClose={() => setScanning(false)}
          onRead={async (text) => ('error' in readSticker(text, prefix) ? t('stickers.notOurs', { text: text.slice(0, 40) }) : find(text))}
        />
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
          <StickerPrint labels={labels} name={`${prefix}-stickers`} defaultSheet="metre" />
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
