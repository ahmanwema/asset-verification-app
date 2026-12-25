import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/db'
import {
  AssetEventError,
  disposeAssets,
  knownCustodians,
  moveAssets,
  recordCondition,
  setAssetCustodian,
  setRoomCustodian,
  today,
} from '../lib/asset-events'
import { useT } from '../i18n'
import { CONDITIONS } from '../types'
import type { Condition, ConditionCause, Custodian, DisposalMethod } from '../types'
import { Button, Field, Select, Sheet, TextArea, TextInput } from './ui'

export type AssetAction = 'move' | 'custodian' | 'condition' | 'dispose'

const CAUSES: ConditionCause[] = ['wear', 'damage', 'fire', 'repair', 'other']
type Way = 'sold' | 'donated' | 'written_off'
const WAYS: Way[] = ['sold', 'donated', 'written_off']
const REASONS: DisposalMethod[] = ['worn', 'burnt', 'lost', 'other']

/** Rooms of an exercise with their block and floor, in walking order. */
export function useRoomOptions(exerciseId: string) {
  return useLiveQuery(async () => {
    const [rooms, floors, blocks] = await Promise.all([
      db.rooms.where('exerciseId').equals(exerciseId).toArray(),
      db.floors.where('exerciseId').equals(exerciseId).toArray(),
      db.blocks.where('exerciseId').equals(exerciseId).toArray(),
    ])
    const floorById = new Map(floors.map((floor) => [floor.id, floor]))
    const blockById = new Map(blocks.map((block) => [block.id, block]))
    return rooms
      .filter((room) => !room.deleted)
      .map((room) => {
        const floor = floorById.get(room.floorId)
        const block = blockById.get(room.blockId ?? floor?.blockId ?? '')
        return {
          id: room.id,
          name: room.name,
          place: [block?.name, floor?.name].filter(Boolean).join(' · '),
          order: [block?.sortOrder ?? 999, floor?.sortOrder ?? 999, room.sortOrder] as const,
        }
      })
      .sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1] || a.order[2] - b.order[2])
  }, [exerciseId])
}

export function RoomSelect({
  exerciseId,
  value,
  onChange,
  blank,
  label,
}: {
  exerciseId: string
  value: string
  onChange: (roomId: string) => void
  blank: string
  label: string
}) {
  const rooms = useRoomOptions(exerciseId) ?? []
  const places = [...new Set(rooms.map((room) => room.place))]
  return (
    <Field label={label}>
      <Select value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{blank}</option>
        {places.map((place) => (
          <optgroup key={place} label={place || '—'}>
            {rooms.filter((room) => room.place === place).map((room) => (
              <option key={room.id} value={room.id}>{room.name}</option>
            ))}
          </optgroup>
        ))}
      </Select>
    </Field>
  )
}

/** The form behind every action on an asset, on several, or on a room's custodian. */
export default function AssetActionSheet({
  action,
  exerciseId,
  actorId,
  tags = [],
  roomId,
  current,
  onClose,
  onDone,
}: {
  action: AssetAction
  exerciseId: string
  actorId: string
  tags?: string[]
  /** With the custodian action and no tags: the room to name one for. */
  roomId?: string
  current?: Custodian
  onClose: () => void
  onDone: () => void
}) {
  const t = useT()
  const [date, setDate] = useState(today())
  const [note, setNote] = useState('')
  const [approvedBy, setApprovedBy] = useState('')
  const [person, setPerson] = useState<Custodian>({
    name: current?.name ?? '',
    title: current?.title ?? '',
    phone: current?.phone ?? '',
  })
  const [toRoomId, setToRoomId] = useState('')
  const [cause, setCause] = useState<ConditionCause>('wear')
  const [condition, setCondition] = useState<Condition>('P')
  const [way, setWay] = useState<Way>('sold')
  const [reason, setReason] = useState<DisposalMethod>('worn')
  const [proceeds, setProceeds] = useState('')
  const [recipient, setRecipient] = useState('')
  const [reference, setReference] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const events = useLiveQuery(() => db.assetEvents.where('exerciseId').equals(exerciseId).toArray(), [exerciseId])
  const known = useMemo(() => knownCustodians(events ?? []), [events])

  function nameTyped(name: string) {
    const match = known.find((custodian) => custodian.name.toLowerCase() === name.trim().toLowerCase())
    setPerson((now) => (match ? { name, title: match.title, phone: match.phone } : { ...now, name }))
  }

  async function run(work: () => Promise<unknown>) {
    setBusy(true)
    setError(null)
    try {
      await work()
      onDone()
    } catch (err) {
      setError(t(err instanceof AssetEventError ? `ev.error.${err.code}` : 'ev.error.failed'))
    } finally {
      setBusy(false)
    }
  }

  const common = { exerciseId, actorId, date, note, approvedBy }

  function saveCustodian(custodian?: Custodian) {
    return run(() =>
      roomId && tags.length === 0
        ? setRoomCustodian({ ...common, roomId, custodian })
        : setAssetCustodian({ ...common, tags, custodian }),
    )
  }

  function submit() {
    if (action === 'custodian') {
      if (!person.name.trim()) return setError(t('ev.error.custodian-required'))
      return void saveCustodian(person)
    }
    if (action === 'move') {
      if (!toRoomId) return setError(t('ev.error.room-not-found'))
      return void run(() => moveAssets({ ...common, tags, toRoomId, custodian: person.name.trim() ? person : undefined }))
    }
    if (action === 'condition') return void run(() => recordCondition({ ...common, tags, cause, condition }))
    const sold = way === 'sold'
    return void run(() =>
      disposeAssets({
        ...common,
        tags,
        method: way === 'written_off' ? reason : way,
        proceeds: sold ? Number(proceeds.replace(/[^\d.]/g, '')) : 0,
        recipient: sold || way === 'donated' ? recipient : '',
        reference,
      }),
    )
  }

  const custodianFields = (
    <>
      <Field label={t(action === 'move' ? 'ev.newCustodian' : 'ev.custodianName')} hint={action === 'move' ? t('ev.newCustodianHint') : undefined}>
        <TextInput list="known-custodians" value={person.name} onChange={(event) => nameTyped(event.target.value)} autoComplete="off" />
      </Field>
      <datalist id="known-custodians">
        {known.map((custodian) => <option key={custodian.name} value={custodian.name}>{custodian.title}</option>)}
      </datalist>
      {(action === 'custodian' || person.name.trim()) && (
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('ev.custodianTitle')}>
            <TextInput value={person.title} onChange={(event) => setPerson({ ...person, title: event.target.value })} />
          </Field>
          <Field label={t('ev.custodianPhone')}>
            <TextInput type="tel" value={person.phone} onChange={(event) => setPerson({ ...person, phone: event.target.value })} />
          </Field>
        </div>
      )}
    </>
  )

  return (
    <Sheet open onClose={onClose} title={t(roomId && tags.length === 0 ? 'ev.roomCustodian' : `ev.action.${action}`)}>
      <form
        className="max-h-[calc(100dvh-7rem)] space-y-3 overflow-y-auto pr-1"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        {tags.length > 0 && (
          <p className="text-sm text-slate-600">
            {tags.length === 1 ? <span className="font-mono font-bold">{tags[0]}</span> : t('ev.selected', { n: tags.length })}
          </p>
        )}
        {roomId && tags.length === 0 && <p className="text-sm text-slate-600">{t('ev.roomCustodianHint')}</p>}

        {action === 'move' && (
          <RoomSelect exerciseId={exerciseId} value={toRoomId} onChange={setToRoomId} blank={t('ev.chooseRoom')} label={t('ev.toRoom')} />
        )}
        {(action === 'move' || action === 'custodian') && custodianFields}

        {action === 'condition' && (
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('ev.whatHappened')}>
              <Select value={cause} onChange={(event) => setCause(event.target.value as ConditionCause)}>
                {CAUSES.map((value) => <option key={value} value={value}>{t(`ev.cause.${value}`)}</option>)}
              </Select>
            </Field>
            <Field label={t('ev.conditionNow')}>
              <Select value={condition} onChange={(event) => setCondition(event.target.value as Condition)}>
                {CONDITIONS.map((value) => <option key={value} value={value}>{t(`condition.${value}`)}</option>)}
              </Select>
            </Field>
          </div>
        )}

        {action === 'dispose' && (
          <>
            <Field label={t('ev.howLeft')}>
              <Select value={way} onChange={(event) => setWay(event.target.value as Way)}>
                {WAYS.map((value) => <option key={value} value={value}>{t(`ev.way.${value}`)}</option>)}
              </Select>
            </Field>
            {way === 'written_off' && (
              <Field label={t('ev.whyWrittenOff')}>
                <Select value={reason} onChange={(event) => setReason(event.target.value as DisposalMethod)}>
                  {REASONS.map((value) => <option key={value} value={value}>{t(`ev.reason.${value as 'worn'}`)}</option>)}
                </Select>
              </Field>
            )}
            {(way === 'sold' || way === 'donated') && (
              <Field label={t(way === 'sold' ? 'ev.buyer' : 'ev.receiver')}>
                <TextInput value={recipient} onChange={(event) => setRecipient(event.target.value)} />
              </Field>
            )}
            {way === 'sold' && (
              <Field label={t('ev.proceeds')}>
                <TextInput inputMode="decimal" value={proceeds} onChange={(event) => setProceeds(event.target.value)} />
              </Field>
            )}
            <Field label={t('ev.reference')}>
              <TextInput value={reference} onChange={(event) => setReference(event.target.value)} />
            </Field>
          </>
        )}

        <Field label={t('ev.date')}>
          <TextInput type="date" max={today()} value={date} onChange={(event) => setDate(event.target.value)} />
        </Field>
        {(action === 'move' || action === 'dispose') && (
          <Field label={t('ev.approvedBy')}>
            <TextInput value={approvedBy} onChange={(event) => setApprovedBy(event.target.value)} />
          </Field>
        )}
        <Field label={t('ev.note')}>
          <TextArea rows={2} value={note} onChange={(event) => setNote(event.target.value)} />
        </Field>

        {action === 'dispose' && <p className="text-xs text-slate-500">{t('ev.disposeHint')}</p>}
        {error && <p className="text-sm font-semibold text-red-600" role="alert">{error}</p>}

        <Button type="submit" full variant={action === 'dispose' ? 'danger' : 'primary'} disabled={busy}>
          {t('common.save')}
        </Button>
        {action === 'custodian' && current && (
          <Button type="button" full variant="secondary" disabled={busy} onClick={() => void saveCustodian()}>
            {t(tags.length > 0 ? 'ev.clearCustodian' : 'ev.clearRoomCustodian')}
          </Button>
        )}
      </form>
    </Sheet>
  )
}
