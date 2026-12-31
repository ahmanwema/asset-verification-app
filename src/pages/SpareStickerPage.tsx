import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { RoomSelect } from '../components/AssetActionSheet'
import { PhotoThumb } from '../components/AssetPhotos'
import StickerScanner from '../components/StickerScanner'
import { Button, Card, EmptyState, Field, ReadOnlyNotice, Segmented, Select, TextInput } from '../components/ui'
import { db, getMeta, setMeta, uid } from '../db/db'
import { assetName, useI18n, useT } from '../i18n'
import type { StringKey } from '../i18n/strings'
import { today, type NewAsset } from '../lib/asset-events'
import { isBuildingType } from '../lib/categories'
import { blobToArrayBuffer, compressImage } from '../lib/photos'
import {
  STICKER_ROOM,
  StickerError,
  collectStickers,
  freeSpare,
  linkSpares,
  readSticker,
  registerWithSpares,
  spareStickers,
  stickerPath,
  type StickerLabel,
} from '../lib/stickers'
import { syncNow } from '../lib/sync'
import { assetTypeForCode, identifyPhoto, type VisionError } from '../lib/vision'
import { useSession } from '../state/session'
import { CONDITIONS } from '../types'
import type { Condition } from '../types'

type Way = 'new' | 'known'
interface Shot {
  id: string
  blob: Blob
  width: number
  height: number
  url: string
}

const UNLISTED = 'unlisted'
const EMPTY = { name: '', brand: '', model: '', serial: '' }
const AI_ERROR: Partial<Record<VisionError, StringKey>> = {
  offline: 'ai.offline',
  'not-connected': 'ai.notConnected',
  unauthorized: 'ai.notConnected',
  'vision-not-configured': 'ai.notConfigured',
  'vision-timeout': 'ai.timeout',
  'vision-unreachable': 'ai.unreachable',
  'vision-upstream': 'ai.upstream',
  'vision-bad-response': 'ai.badResponse',
}

export default function SpareStickerPage() {
  const { code = '' } = useParams()
  // Another number is another item: nothing filled in for the last one may stay.
  return <SpareSticker key={code} code={code.toUpperCase()} />
}

/** Adds an item missing from a room. The next spare number is its own, and is stuck on later. */
export function AddMissingItemPage() {
  const { roomId = '' } = useParams()
  return <SpareSticker key={roomId} code="" inRoom={roomId} />
}

/**
 * Gives a sticker printed without an asset its asset: one just found, or one
 * the register has. With `inRoom` no sticker is in hand yet, and the item gets
 * the next one of the sheet.
 */
function SpareSticker({ code, inRoom }: { code: string; inRoom?: string }) {
  const t = useT()
  const { lang } = useI18n()
  const { exercise, inspector, canEdit } = useSession()
  const prefix = code.slice(0, -6)
  const later = inRoom !== undefined

  const [scanned, setCodes] = useState([code])
  const [count, setCount] = useState('1')
  const [scanning, setScanning] = useState(false)
  const [typed, setTyped] = useState('')
  const [typedError, setTypedError] = useState('')
  const [roomId, setRoomId] = useState(inRoom ?? '')
  const [way, setWay] = useState<Way>('new')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState<{ path: string; codes: string[] } | null>(null)

  const [shots, setShots] = useState<Shot[]>([])
  const [identifying, setIdentifying] = useState(false)
  const [aiMessage, setAiMessage] = useState('')
  const [typeId, setTypeId] = useState('')
  const [typeQuery, setTypeQuery] = useState('')
  const [condition, setCondition] = useState<Condition>('G')
  const [form, setForm] = useState(EMPTY)
  const [details, setDetails] = useState<NewAsset['details']>()
  const camera = useRef<HTMLInputElement>(null)
  const upload = useRef<HTMLInputElement>(null)

  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string[]>([])

  const exerciseId = exercise?.id ?? ''
  const data = useLiveQuery(async () => {
    if (!exercise) return undefined
    const [free, path, labels, types] = await Promise.all([
      later ? spareStickers(exercise.id).then((spares) => spares.free.map((row) => row.code)) : freeSpare(exercise.id, code).then((row) => (row ? [code] : [])),
      later ? null : stickerPath(exercise.id, code),
      collectStickers(exercise.id),
      db.assetTypes.where('orgId').equals(exercise.orgId).toArray(),
    ])
    return {
      free,
      path,
      labels,
      types: types.filter((type) => type.active && !isBuildingType(type)).sort((a, b) => a.name.localeCompare(b.name)),
    }
  }, [exercise?.id, exercise?.orgId, code, later])

  // Learns which spares other devices have used, when there is a connection.
  useEffect(() => {
    if (later) void syncNow()
  }, [later])

  // The room last worked in, so that it is chosen once and not for every item.
  useEffect(() => {
    if (!exerciseId) return
    void getMeta<string>(STICKER_ROOM, '').then(async (last) => {
      const room = last ? await db.rooms.get(last) : undefined
      if (room && !room.deleted && room.exerciseId === exerciseId) setRoomId((now) => now || room.id)
    })
  }, [exerciseId])

  const urls = useRef<string[]>([])
  useEffect(() => () => urls.current.forEach((url) => URL.revokeObjectURL(url)), [])

  const groups = useMemo(() => {
    const byEntry = new Map<string, StickerLabel[]>()
    for (const label of data?.labels ?? []) {
      if (label.roomId === roomId) byEntry.set(label.entryId, [...(byEntry.get(label.entryId) ?? []), label])
    }
    return [...byEntry.values()]
  }, [data?.labels, roomId])

  if (!exercise || !inspector || !data) return <p className="py-10 text-center text-sm text-slate-500">{t('common.loading')}</p>

  if (done) {
    return (
      <Card className="space-y-3 border-emerald-200 bg-emerald-50 p-4">
        <p className="font-bold text-emerald-900" role="status">{t(later ? 'spares.added' : 'spares.done', { n: done.codes.length })}</p>
        <p className="break-words font-mono text-sm font-bold text-emerald-900">{done.codes.join(', ')}</p>
        <div className="grid grid-cols-2 gap-2">
          <Link to={done.path} className="btn-secondary">{t('reg.open')}</Link>
          <Link to={roomId ? `/stickers/${roomId}` : '/stickers'} className="btn-primary">{t('spares.backToRoom')}</Link>
        </div>
      </Card>
    )
  }
  if (data.free.length === 0) {
    return later ? (
      <EmptyState title={t('spares.noneFree')} action={<Link to={`/stickers/${inRoom}`} className="btn-secondary">{t('common.back')}</Link>} />
    ) : (
      <EmptyState
        title={data.path ? t('spares.taken', { code }) : t('stickers.unknown', { code })}
        action={<Link to={data.path ?? '/stickers'} className="btn-secondary">{t(data.path ? 'reg.open' : 'common.back')}</Link>}
      />
    )
  }
  if (!canEdit) return <ReadOnlyNotice message={t(later ? 'reg.readOnly' : 'spares.readOnly', { code })} />

  const wantedCount = Number(count)
  const countOk = Number.isInteger(wantedCount) && wantedCount >= 1 && wantedCount <= data.free.length
  const codes = later ? data.free.slice(0, countOk ? wantedCount : 1) : scanned

  const typeName = (id: string) => {
    const type = data.types.find((candidate) => candidate.id === id)
    return type ? assetName(lang, type.name, type.nameSw) : ''
  }
  const needle = typeQuery.trim().toLowerCase()
  const matches = data.types.filter(
    (type) => type.id === typeId || !needle || `${type.name} ${type.nameSw ?? ''} ${type.code} ${type.category}`.toLowerCase().includes(needle),
  )
  // What still waits for its sticker here may be the very item in hand.
  const waiting = groups
    .map((group) => ({ first: group[0], count: group.filter((label) => !label.sticker?.attachedAt).length }))
    .filter((group) => group.count > 0)
  const wantedItem = query.trim().toLowerCase()
  const shownGroups = groups.filter((group) =>
    group.some((label) => `${label.description} ${label.brand} ${label.model} ${label.serial} ${label.tag}`.toLowerCase().includes(wantedItem)),
  )
  const set = (fields: Partial<typeof EMPTY>) => setForm((now) => ({ ...now, ...fields }))

  /** Adds another spare to the same kind of item; empty when it was taken in, or already is. */
  async function addCode(input: string): Promise<string> {
    const read = readSticker(input, prefix)
    if ('error' in read) return t(read.error === 'digit' ? 'stickers.badDigit' : 'stickers.badFormat')
    if (codes.includes(read.code)) return ''
    if (!(await freeSpare(exerciseId, read.code))) return t('spares.notFree', { code: read.code })
    setCodes((now) => (now.includes(read.code) ? now : [...now, read.code]))
    return ''
  }

  async function onPhotos(files: FileList | null) {
    if (!files?.length) return
    setIdentifying(true)
    setAiMessage('')
    try {
      const added: Shot[] = []
      for (const file of Array.from(files)) {
        const shot = await compressImage(file)
        const url = URL.createObjectURL(shot.blob)
        urls.current.push(url)
        added.push({ id: uid('ph_'), ...shot, url })
      }
      const all = [...shots, ...added]
      setShots(all)
      await identify(all)
    } catch {
      setAiMessage(t('ai.failed'))
    } finally {
      setIdentifying(false)
      if (camera.current) camera.current.value = ''
      if (upload.current) upload.current.value = ''
    }
  }

  /** Suggests what the photos show. What someone has already chosen or typed stays. */
  async function identify(all: Shot[]) {
    const outcome = await identifyPhoto(all.map((shot) => shot.blob), { roomId: roomId || undefined })
    if (!outcome.ok) {
      setAiMessage(t(AI_ERROR[outcome.error] ?? 'ai.failed'))
      return
    }
    const seen = outcome.result
    const type = await assetTypeForCode(seen.assetTypeCode)
    const listed = type && data!.types.some((candidate) => candidate.id === type.id)
    setTypeId((now) => now || (listed ? type.id : seen.itemName ? UNLISTED : ''))
    setForm((now) => ({
      name: now.name || seen.itemName,
      brand: now.brand || seen.brand,
      model: now.model || seen.model,
      serial: now.serial || seen.serialNumber,
    }))
    setCondition(seen.condition)
    setDetails({
      itemType: seen.itemType,
      material: seen.material,
      colour: seen.colour,
      additionalFeatures: seen.additionalFeatures,
      description: seen.description,
      aiAssisted: true,
    })
    setAiMessage(t('ai.reviewBanner'))
  }

  async function save(action: () => Promise<{ path: string; codes: string[] }>) {
    setBusy(true)
    setError('')
    try {
      const saved = await action()
      await setMeta(STICKER_ROOM, roomId)
      setDone(saved)
      if (later) void syncNow()
    } catch (reason) {
      setError(reason instanceof StickerError ? t('spares.usedMeanwhile') : t('ev.error.failed'))
    } finally {
      setBusy(false)
    }
  }

  function register() {
    const unlisted = typeId === UNLISTED
    if (later && !countOk) return setError(t('spares.badCount', { n: data!.free.length }))
    if (!roomId) return setError(t('ev.error.room-not-found'))
    if (!typeId) return setError(t('reg.chooseType'))
    if (unlisted && !form.name.trim()) return setError(t('entry.nameRequired'))
    void save(async () => {
      const photos = await Promise.all(
        shots.map(async ({ id, blob, width, height }) => ({
          id, width, height, data: await blobToArrayBuffer(blob), contentType: blob.type || 'image/jpeg',
        })),
      )
      const saved = await registerWithSpares(
        {
          exerciseId,
          actorId: inspector!.id,
          date: today(),
          assetTypeId: unlisted ? '' : typeId,
          name: unlisted ? form.name : undefined,
          roomId,
          condition,
          brand: form.brand,
          model: form.model,
          serialNumber: codes.length === 1 ? form.serial : '',
          details,
        },
        later ? wantedCount : codes,
        photos,
      )
      return { path: `/asset/${saved.entryId}?tag=${encodeURIComponent(saved.tags[0])}`, codes: saved.codes }
    })
  }

  function link() {
    const first = data!.labels.find((label) => label.tag === picked[0])!
    void save(async () => {
      await linkSpares(exerciseId, codes, picked, inspector!.id)
      return { path: `/asset/${first.entryId}?tag=${encodeURIComponent(first.tag)}`, codes }
    })
  }

  const toggle = (tag: string) =>
    setPicked((now) => {
      if (now.includes(tag)) return now.filter((item) => item !== tag)
      return codes.length === 1 ? [tag] : now.length < codes.length ? [...now, tag] : now
    })

  return (
    <div className="space-y-4 pb-4">
      <div className="flex items-start gap-2">
        <Link to={later ? `/stickers/${inRoom}` : '/stickers'} className="btn-ghost px-2" aria-label={t('common.back')}>‹</Link>
        <div>
          <h1 className="text-lg font-bold text-slate-900">{t(later ? 'spares.addItem' : 'spares.heading')}</h1>
          <p className="text-sm text-slate-600">{t(later ? 'spares.addHint' : 'spares.question')}</p>
        </div>
      </div>

      <Card className="space-y-3 p-4">
        <ul className="flex flex-wrap gap-2">
          {codes.map((item) => (
            <li key={item} className="flex items-center gap-1 rounded-lg border border-emerald-500 bg-emerald-50 px-2 py-1 font-mono text-sm font-bold text-emerald-900">
              {item}
              {!later && codes.length > 1 && (
                <button
                  type="button"
                  className="px-1 text-base leading-none"
                  aria-label={t('spares.remove', { code: item })}
                  onClick={() => {
                    setCodes((now) => now.filter((other) => other !== item))
                    setPicked([])
                  }}
                >
                  ×
                </button>
              )}
            </li>
          ))}
        </ul>
        {later ? (
          <Field label={t('spares.itemCount')}>
            <TextInput type="number" inputMode="numeric" min={1} max={data.free.length} value={count} onChange={(event) => setCount(event.target.value)} />
          </Field>
        ) : <details>
          <summary className="cursor-pointer text-sm font-bold text-brand-700">{t('spares.more')}</summary>
          <p className="my-2 text-sm text-slate-600">{t('spares.moreHint')}</p>
          <Button full variant="secondary" onClick={() => setScanning(true)}>{t('spares.scanMore')}</Button>
          <form
            className="mt-3 flex items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              void addCode(typed).then((complaint) => {
                setTypedError(complaint)
                if (!complaint) setTyped('')
              })
            }}
          >
            <Field label={t('stickers.number')} className="flex-1">
              <TextInput value={typed} inputMode="numeric" autoComplete="off" onChange={(event) => setTyped(event.target.value)} />
            </Field>
            <Button type="submit" variant="secondary">{t('common.add')}</Button>
          </form>
          {typedError && <p className="mt-1 text-xs font-semibold text-red-600" role="alert">{typedError}</p>}
        </details>}
      </Card>
      {scanning && (
        <StickerScanner
          onClose={() => setScanning(false)}
          onRead={async (text) => ('error' in readSticker(text, prefix) ? t('stickers.notOurs', { text: text.slice(0, 40) }) : addCode(text))}
          note={t('spares.soFar', { n: codes.length })}
        />
      )}

      <Card className="space-y-4 p-4">
        <RoomSelect
          exerciseId={exercise.id}
          value={roomId}
          onChange={(next) => {
            setRoomId(next)
            setPicked([])
          }}
          blank={t('ev.chooseRoom')}
          label={t('common.room')}
        />
        {!later && <Segmented<Way>
          value={way}
          onChange={(next) => {
            setWay(next)
            setError('')
          }}
          options={[
            { value: 'new', label: t('spares.new') },
            { value: 'known', label: t('spares.known') },
          ]}
        />}
      </Card>

      {way === 'new' ? (
        <>
          {waiting.length > 0 && (
            <div className="space-y-2 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
              <p className="font-bold">{t(later ? 'spares.waitingAdd' : 'spares.waiting')}</p>
              <p>
                {waiting.slice(0, 8).map(({ first, count }) => `${first.description} (${count})`).join(', ')}
                {waiting.length > 8 && ` … +${waiting.length - 8}`}
              </p>
              {later
                ? <Link to={`/stickers/${roomId}`} className="font-bold text-brand-700">{t('spares.seeKnown')}</Link>
                : <button type="button" className="font-bold text-brand-700" onClick={() => setWay('known')}>{t('spares.seeKnown')}</button>}
            </div>
          )}
          <Card className="space-y-4 p-4">
            <div className="grid grid-cols-2 gap-2">
              <Button disabled={identifying} onClick={() => camera.current?.click()}>{t('entry.takePhoto')}</Button>
              <Button variant="secondary" disabled={identifying} onClick={() => upload.current?.click()}>{t('entry.uploadPhoto')}</Button>
            </div>
            <input ref={camera} type="file" accept="image/*" capture="environment" className="hidden" aria-label={t('entry.takePhoto')} onChange={(event) => void onPhotos(event.target.files)} />
            <input ref={upload} type="file" accept="image/*" multiple className="hidden" aria-label={t('entry.uploadPhoto')} onChange={(event) => void onPhotos(event.target.files)} />
            {shots.length > 0 && (
              <ul className="flex flex-wrap gap-2">
                {shots.map((shot) => (
                  <li key={shot.id} className="relative">
                    <img src={shot.url} alt="" className="h-24 w-24 rounded-xl bg-slate-100 object-contain" />
                    <button
                      type="button"
                      className="absolute right-1 top-1 h-7 w-7 rounded-full bg-slate-900/70 font-bold text-white"
                      aria-label={t('entry.removePhoto')}
                      onClick={() => setShots((now) => now.filter((item) => item.id !== shot.id))}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {(identifying || aiMessage) && (
              <p className="text-sm font-semibold text-amber-700" role="status">{identifying ? t('ai.identifying') : aiMessage}</p>
            )}

            <TextInput type="search" aria-label={t('entry.searchAsset')} placeholder={t('entry.searchAssetPlaceholder')} value={typeQuery} onChange={(event) => setTypeQuery(event.target.value)} />
            <Field label={t('entry.assetType')}>
              <Select value={typeId} onChange={(event) => setTypeId(event.target.value)}>
                <option value="">{t('reg.chooseType')} ({matches.length})</option>
                <option value={UNLISTED}>{t('spares.unlisted')}</option>
                {matches.map((type) => <option key={type.id} value={type.id}>{typeName(type.id)} · {type.code}</option>)}
              </Select>
            </Field>
            {typeId === UNLISTED && (
              <Field label={t('entry.unlistedName')} hint={t('spares.unlistedHint')}>
                <TextInput value={form.name} onChange={(event) => set({ name: event.target.value })} />
              </Field>
            )}
            <div className="grid grid-cols-2 gap-3">
              <Field label={t('entry.condition')}>
                <Select value={condition} onChange={(event) => setCondition(event.target.value as Condition)}>
                  {CONDITIONS.map((value) => <option key={value} value={value}>{t(`condition.${value}`)}</option>)}
                </Select>
              </Field>
              <Field label={t('entry.brand')}>
                <TextInput value={form.brand} onChange={(event) => set({ brand: event.target.value })} />
              </Field>
              <Field label={t('entry.model')}>
                <TextInput value={form.model} onChange={(event) => set({ model: event.target.value })} />
              </Field>
              {codes.length === 1 && (
                <Field label={t('entry.serial')}>
                  <TextInput value={form.serial} onChange={(event) => set({ serial: event.target.value })} />
                </Field>
              )}
            </div>
            {error && <p className="text-sm font-semibold text-red-600" role="alert">{error}</p>}
            <Button full disabled={busy || identifying} onClick={register}>{t(later ? 'spares.addSave' : 'spares.register', { n: codes.length })}</Button>
          </Card>
        </>
      ) : (
        <Card className="space-y-3 p-4">
          <p className="text-sm text-slate-600">{t('spares.knownHint')}</p>
          <TextInput type="search" aria-label={t('common.search')} placeholder={t('common.search')} value={query} onChange={(event) => setQuery(event.target.value)} />
          {!roomId && <p className="text-sm text-slate-500">{t('ev.chooseRoom')}</p>}
          {roomId && shownGroups.length === 0 && <p className="text-sm text-slate-500">{t('common.noResults')}</p>}
          {shownGroups.map((group) => (
            <details key={group[0].entryId} className="rounded-xl border border-slate-200 p-2" open={group.length === 1 || undefined}>
              <summary className="flex cursor-pointer items-center gap-3">
                <PhotoThumb
                  photo={group[0].photoIds[0] ? { photoId: group[0].photoIds[0], entryId: group[0].entryId } : undefined}
                  alt={group[0].description}
                  className="h-16 w-16"
                />
                <span>
                  <span className="block font-bold text-slate-900">{group[0].description} ({group.length})</span>
                  <span className="block text-xs text-slate-500">{[group[0].brand, group[0].model].filter(Boolean).join(' · ')}</span>
                </span>
              </summary>
              <ul className="mt-2 space-y-1.5">
                {group.map((label) => {
                  const chosen = picked.includes(label.tag)
                  return (
                    <li key={label.tag}>
                      <button
                        type="button"
                        aria-pressed={chosen}
                        onClick={() => toggle(label.tag)}
                        className={`w-full rounded-lg border px-2 py-2 text-left text-sm ${chosen ? 'border-emerald-500 bg-emerald-50' : 'border-slate-300 bg-white'}`}
                      >
                        <span className="block font-mono text-xs text-slate-700">{label.tag}{label.serial && ` · ${label.serial}`}</span>
                        <span className={`text-xs font-semibold ${label.sticker ? 'text-slate-600' : 'text-amber-700'}`}>
                          {!label.sticker
                            ? t('stickers.noNumber')
                            : t(label.sticker.attachedAt ? 'spares.isStuck' : 'spares.isWaiting', { code: label.sticker.code })}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </details>
          ))}
          {error && <p className="text-sm font-semibold text-red-600" role="alert">{error}</p>}
          <Button full disabled={busy || picked.length !== codes.length} onClick={link}>
            {t('spares.link', { n: picked.length, total: codes.length })}
          </Button>
        </Card>
      )}
    </div>
  )
}
