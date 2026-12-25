import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/db'
import { AssetEventError, byTime, knownCustodians, registerAssets, registerBuilding, today } from '../lib/asset-events'
import { isBuildingType, policyForType } from '../lib/categories'
import { useSession } from '../state/session'
import { assetName, useI18n, useT } from '../i18n'
import { RoomSelect } from '../components/AssetActionSheet'
import { CONDITIONS } from '../types'
import type { AssetType, Condition } from '../types'
import { Button, Card, EmptyState, Field, ReadOnlyNotice, Segmented, Select, TextArea, TextInput } from '../components/ui'

type Kind = 'item' | 'building'
const EMPTY = { quantity: '1', brand: '', model: '', serial: '', custodian: '', cost: '', note: '' }

/** Registers an asset that arrives after the count, or a building. */
export default function AssetRegistrationPage() {
  const t = useT()
  const { lang } = useI18n()
  const { exercise, inspector, canEdit, isAdmin } = useSession()
  const [kind, setKind] = useState<Kind>('item')
  const [typeId, setTypeId] = useState('')
  const [typeQuery, setTypeQuery] = useState('')
  const [roomId, setRoomId] = useState('')
  const [blockId, setBlockId] = useState('')
  const [condition, setCondition] = useState<Condition>('G')
  const [date, setDate] = useState(today())
  const [form, setForm] = useState(EMPTY)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<{ entryId: string; tags: string[]; building: boolean } | null>(null)

  const data = useLiveQuery(async () => {
    if (!exercise) return undefined
    const [types, blocks, events, org] = await Promise.all([
      db.assetTypes.where('orgId').equals(exercise.orgId).toArray(),
      db.blocks.where('exerciseId').equals(exercise.id).toArray(),
      db.assetEvents.where('exerciseId').equals(exercise.id).toArray(),
      db.organizations.get(exercise.orgId),
    ])
    return {
      org,
      types: types.filter((type) => type.active),
      blocks: blocks.filter((block) => !block.deleted).sort((a, b) => a.sortOrder - b.sortOrder),
      known: knownCustodians(events),
      recent: events.filter((event) => event.kind === 'registered').sort(byTime).reverse().slice(0, 10),
    }
  }, [exercise?.id, exercise?.orgId])

  const label = (type: AssetType) => assetName(lang, type.name, type.nameSw)
  const matches = useMemo(() => {
    const needle = typeQuery.trim().toLowerCase()
    return (data?.types ?? [])
      .filter((type) => !isBuildingType(type))
      .filter((type) => !needle || `${type.name} ${type.nameSw ?? ''} ${type.code} ${type.category}`.toLowerCase().includes(needle))
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [data?.types, typeQuery])

  if (!exercise || !inspector) return <EmptyState title={t('common.empty')} />
  if (!data) return <p className="text-sm text-slate-500">{t('common.loading')}</p>

  const building = kind === 'building'
  const type = data.types.find((candidate) => (building ? isBuildingType(candidate) : candidate.id === typeId))
  // The first building brings its own asset type, in the Building category.
  const policy = policyForType(data.org, building && !type ? ({ category: 'Building' } as AssetType) : type)
  const quantity = building ? 1 : Number(form.quantity)
  const set = (fields: Partial<typeof EMPTY>) => setForm((now) => ({ ...now, ...fields }))

  async function save() {
    if (!exercise || !inspector) return
    if (building ? !blockId : !roomId) return setError(t(building ? 'reg.chooseBlock' : 'ev.error.room-not-found'))
    if (!building && !type) return setError(t('reg.chooseType'))
    setBusy(true)
    setError(null)
    const known = data!.known.find((person) => person.name.toLowerCase() === form.custodian.trim().toLowerCase())
    const common = {
      exerciseId: exercise.id,
      actorId: inspector.id,
      date,
      note: form.note,
      condition,
      custodian: form.custodian.trim() ? (known ?? { name: form.custodian }) : undefined,
      cost: isAdmin && policy ? Number(form.cost.replace(/[^\d.]/g, '')) : undefined,
    }
    try {
      const saved = building
        ? await registerBuilding({ ...common, orgId: exercise.orgId, blockId })
        : await registerAssets({
            ...common,
            assetTypeId: type!.id,
            roomId,
            quantity,
            brand: form.brand,
            model: form.model,
            serialNumber: quantity === 1 ? form.serial : '',
          })
      setDone({ ...saved, building })
      setForm(EMPTY)
    } catch (err) {
      setError(t(err instanceof AssetEventError ? `ev.error.${err.code}` : 'ev.error.failed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4 pb-4">
      <div>
        <h1 className="text-lg font-bold text-slate-900">{t('assets.registration')}</h1>
        <p className="text-xs text-slate-500">{t('reg.subtitle')}</p>
      </div>

      {done && (
        <Card className="space-y-2 border-emerald-200 bg-emerald-50 p-4">
          <p className="text-sm font-bold text-emerald-900" role="status">{t('reg.done', { n: done.tags.length })}</p>
          <p className="font-mono text-xs font-bold text-emerald-900">
            {done.tags.length > 3 ? `${done.tags[0]} … ${done.tags[done.tags.length - 1]}` : done.tags.join(', ')}
          </p>
          <div className="flex gap-4 text-sm font-bold text-brand-700">
            <Link to={`/asset/${done.entryId}?tag=${encodeURIComponent(done.tags[0])}`}>{t('reg.open')}</Link>
            {!done.building && <Link to="/labels">{t('nav.labels')}</Link>}
          </div>
        </Card>
      )}

      {!canEdit ? (
        <ReadOnlyNotice message={t('reg.readOnly')} />
      ) : (
        <Card className="p-4">
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            <Segmented<Kind>
              value={kind}
              onChange={(next) => {
                setKind(next)
                setError(null)
              }}
              options={[
                { value: 'item', label: t('reg.item') },
                { value: 'building', label: t('reg.building') },
              ]}
            />

            {building ? (
              <Field label={t('reg.block')} hint={t('reg.buildingHint')}>
                <Select value={blockId} onChange={(event) => setBlockId(event.target.value)}>
                  <option value="">{t('reg.chooseBlock')}</option>
                  {data.blocks.map((block) => <option key={block.id} value={block.id}>{block.name}</option>)}
                </Select>
              </Field>
            ) : (
              <>
                <TextInput type="search" aria-label={t('entry.searchAsset')} placeholder={t('entry.searchAssetPlaceholder')} value={typeQuery} onChange={(event) => setTypeQuery(event.target.value)} />
                <Field label={t('entry.assetType')} hint={type ? type.category : t('reg.typeHint')}>
                  <Select value={typeId} onChange={(event) => setTypeId(event.target.value)}>
                    <option value="">{t('reg.chooseType')} ({matches.length})</option>
                    {/* A chosen type stays listed when the search moves on. */}
                    {type && !matches.includes(type) && <option value={type.id}>{label(type)}</option>}
                    {matches.map((item) => <option key={item.id} value={item.id}>{label(item)} · {item.code}</option>)}
                  </Select>
                </Field>
                <RoomSelect exerciseId={exercise.id} value={roomId} onChange={setRoomId} blank={t('ev.chooseRoom')} label={t('common.room')} />
              </>
            )}

            <div className="grid grid-cols-2 gap-3">
              {!building && (
                <Field label={t('entry.quantity')}>
                  <TextInput type="number" min="1" max="500" value={form.quantity} onChange={(event) => set({ quantity: event.target.value })} />
                </Field>
              )}
              <Field label={t('entry.condition')}>
                <Select value={condition} onChange={(event) => setCondition(event.target.value as Condition)}>
                  {CONDITIONS.map((value) => <option key={value} value={value}>{t(`condition.${value}`)}</option>)}
                </Select>
              </Field>
              <Field label={t('finance.acquisitionDate')}>
                <TextInput type="date" max={today()} value={date} onChange={(event) => setDate(event.target.value)} />
              </Field>
              {!building && (
                <>
                  <Field label={t('entry.brand')}>
                    <TextInput value={form.brand} onChange={(event) => set({ brand: event.target.value })} />
                  </Field>
                  <Field label={t('entry.model')}>
                    <TextInput value={form.model} onChange={(event) => set({ model: event.target.value })} />
                  </Field>
                  {quantity === 1 && (
                    <Field label={t('entry.serial')}>
                      <TextInput value={form.serial} onChange={(event) => set({ serial: event.target.value })} />
                    </Field>
                  )}
                </>
              )}
            </div>

            <Field label={t('ev.newCustodian')}>
              <TextInput list="registered-custodians" value={form.custodian} onChange={(event) => set({ custodian: event.target.value })} autoComplete="off" />
            </Field>
            <datalist id="registered-custodians">
              {data.known.map((person) => <option key={person.name} value={person.name}>{person.title}</option>)}
            </datalist>

            {isAdmin && (policy ? (
              <Field
                label={t(building ? 'reg.costBuilding' : 'reg.cost')}
                hint={t('cat.usesRate', {
                  category: policy.category,
                  rate: policy.annualRate,
                  method: t(policy.method === 'straight_line' ? 'finance.straightLine' : 'finance.diminishingBalance'),
                })}
              >
                <TextInput inputMode="decimal" value={form.cost} onChange={(event) => set({ cost: event.target.value })} />
              </Field>
            ) : (
              (building || type) && <p className="text-xs text-slate-500">{t('reg.noRate')}</p>
            ))}

            <Field label={t('ev.note')}>
              <TextArea rows={2} value={form.note} onChange={(event) => set({ note: event.target.value })} />
            </Field>
            {error && <p className="text-sm font-semibold text-red-600" role="alert">{error}</p>}
            <Button type="submit" full disabled={busy}>{t('reg.save')}</Button>
          </form>
        </Card>
      )}

      {data.recent.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-slate-500">{t('reg.recent')}</h2>
          <Card className="divide-y divide-slate-100 p-0">
            {data.recent.map((event) => (
              <Link key={event.id} to={`/asset/${event.entryId}?tag=${encodeURIComponent(event.tagNumber ?? '')}`} className="block px-4 py-3">
                <p className="font-mono text-xs font-bold text-slate-900">{event.tagNumber}</p>
                <p className="text-sm text-slate-700">{event.assetName} · {event.date}</p>
              </Link>
            ))}
          </Card>
        </section>
      )}
    </div>
  )
}
