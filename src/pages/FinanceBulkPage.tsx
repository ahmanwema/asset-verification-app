import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/db'
import {
  applyFinanceTemplate,
  calculateDepreciation,
  costGroups,
  residualAtEndOfLife,
  type CostGroup,
  type CostPlace,
  type FinanceTemplate,
} from '../lib/depreciation'
import { policyForType, lifeYearsText } from '../lib/categories'
import { useSession } from '../state/session'
import { useT } from '../i18n'
import { Button, Card, EmptyState, Field, Select, StatTile, TextArea, TextInput, Toast } from '../components/ui'
import { PhotoCarousel, PhotoThumb, PhotoViewer } from '../components/AssetPhotos'
import type { DepreciationMethod } from '../types'

type Scope = 'missing' | 'all' | 'rooms'

function numeric(value: string): number {
  const parsed = Number(value.replace(/,/g, ''))
  return Number.isFinite(parsed) ? parsed : 0
}

function money(value: number): string {
  return new Intl.NumberFormat('en-TZ', { maximumFractionDigits: 0 }).format(Math.round(value))
}

/**
 * Costing a whole asset type at once.
 *
 * A school buys 489 identical desks on one invoice. Entering that cost tag by
 * tag means hundreds of passes through the asset editor, which is why a
 * valuation stalls. Here the figures are entered once and written to every tag
 * of the chosen type, with the option to leave hand-entered figures alone.
 */
export default function FinanceBulkPage() {
  const t = useT()
  const navigate = useNavigate()
  const { exercise, inspector, isAdmin } = useSession()

  const [groupKey, setGroupKey] = useState('')
  const [scope, setScope] = useState<Scope>('missing')
  const [picked, setPicked] = useState<string[]>([])
  const [replacing, setReplacing] = useState(false)
  const [viewing, setViewing] = useState<number | null>(null)
  const [acquisitionDate, setAcquisitionDate] = useState('')
  const [availableDate, setAvailableDate] = useState('')
  const [cost, setCost] = useState('')
  const [residual, setResidual] = useState('0')
  const [usefulYears, setUsefulYears] = useState('')
  const [method, setMethod] = useState<DepreciationMethod>('straight_line')
  const [annualRate, setAnnualRate] = useState('')
  const [supplier, setSupplier] = useState('')
  const [invoice, setInvoice] = useState('')
  const [funding, setFunding] = useState('')
  const [notes, setNotes] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<string | null>(null)

  const data = useLiveQuery(async () => {
    if (!exercise) return undefined
    const [types, org] = await Promise.all([db.assetTypes.toArray(), db.organizations.get(exercise.orgId)])
    const typeById = new Map(types.map((type) => [type.id, type]))
    return {
      groups: await costGroups(exercise.id, (entry) =>
        entry.isUnlistedItem
          ? (entry.unlistedItemName ?? t('entry.unlisted'))
          : (typeById.get(entry.assetTypeId ?? '')?.name ?? t('asset.unknown'))),
      fiscalYearEndMonth: org?.fiscalYearEndMonth ?? 12,
      policyByType: new Map(types.map((type) => [type.id, policyForType(org, type)])),
    }
  }, [exercise?.id, exercise?.orgId, t])

  /** Choosing a type brings its category's approved rate with it. */
  function chooseType(key: string) {
    setGroupKey(key)
    setScope('missing')
    setPicked([])
    setReplacing(false)
    setError('')
    const policy = data?.policyByType.get(key)
    if (!policy) return
    setMethod(policy.method)
    setAnnualRate(String(policy.annualRate))
    setUsefulYears(lifeYearsText(policy))
  }

  const group = data?.groups.find((item) => item.key === groupKey)
  const chosen: CostPlace[] = (group?.places ?? []).filter((place) => scope !== 'rooms' || picked.includes(place.entryId))
  const missing = chosen.reduce((n, place) => n + place.blank, 0)
  const costed = chosen.reduce((n, place) => n + place.count - place.blank, 0)
  const replaceCount = scope === 'all' || (scope === 'rooms' && replacing) ? costed : 0
  const targetCount = missing + replaceCount

  function togglePlace(entryId: string) {
    setPicked((now) => (now.includes(entryId) ? now.filter((id) => id !== entryId) : [...now, entryId]))
  }

  const template = useMemo<FinanceTemplate>(() => ({
    acquisitionDate,
    availableForUseDate: availableDate,
    originalCost: numeric(cost),
    residualValue: numeric(residual),
    usefulLifeMonths: Math.round(numeric(usefulYears) * 12),
    depreciationMethod: method,
    annualDepreciationRate: method === 'straight_line' ? 0 : numeric(annualRate),
    openingAccumulatedDepreciation: 0,
    openingBalanceDate: '',
    supplier: supplier.trim(),
    invoiceNumber: invoice.trim(),
    fundingSource: funding.trim(),
    notes: notes.trim(),
  }), [acquisitionDate, availableDate, cost, residual, usefulYears, method, annualRate, supplier, invoice, funding, notes])

  const asOfDate = exercise?.reportingDate || exercise?.date || new Date().toISOString().slice(0, 10)
  const preview = calculateDepreciation(
    { ...template, tagNumber: '', updatedAt: 0, updatedBy: '' },
    asOfDate,
    data?.fiscalYearEndMonth ?? 12,
  )
  const standingBalance = residualAtEndOfLife({ ...template, tagNumber: '', updatedAt: 0, updatedBy: '' })

  async function apply() {
    if (!exercise || !inspector || !isAdmin || !group) return
    if (!acquisitionDate || !availableDate || cost.trim() === '' || numeric(cost) < 0 || numeric(usefulYears) <= 0) {
      setError(t(method === 'straight_line' ? 'finance.requiredErrorLine' : 'finance.requiredError'))
      return
    }
    if (method !== 'straight_line' && (numeric(annualRate) <= 0 || numeric(annualRate) > 100)) {
      setError(t('finance.rateError'))
      return
    }
    if (numeric(residual) > numeric(cost)) {
      setError(t('finance.residualError'))
      return
    }
    if (availableDate < acquisitionDate) {
      setError(t('finance.dateOrderError'))
      return
    }
    if (targetCount === 0) {
      setError(t(scope === 'rooms' && picked.length === 0 ? 'finance.bulkChooseRooms' : 'finance.bulkNothing'))
      return
    }
    setBusy(true)
    setError('')
    try {
      const written = await applyFinanceTemplate(
        exercise.id,
        group.key,
        template,
        { onlyMissing: replaceCount === 0, entryIds: scope === 'rooms' ? picked : undefined },
        inspector.id,
      )
      setToast(t('finance.bulkDone', { n: written }))
      if (scope === 'rooms') {
        // The rest of the type is usually costed next, at another price.
        setPicked([])
        setReplacing(false)
        setCost('')
        setTimeout(() => setToast(null), 2000)
      } else {
        setTimeout(() => navigate('/finance'), 1200)
      }
    } finally {
      setBusy(false)
    }
  }

  if (!exercise) return <EmptyState title={t('common.empty')} />

  return (
    <div className="space-y-4 pb-4">
      <div className="flex items-center gap-2">
        <Link to="/finance" className="btn-ghost px-2" aria-label={t('common.back')}>
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M15 6l-6 6 6 6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </Link>
        <div>
          <h1 className="text-lg font-bold text-slate-900">{t('finance.bulkTitle')}</h1>
          <p className="text-xs text-slate-500">{t('finance.bulkHint')}</p>
        </div>
      </div>

      {!isAdmin && <Card className="border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{t('finance.adminOnly')}</Card>}

      <Card className="space-y-4 p-4">
        <div>
          <p className="field-label">{t('finance.bulkType')}</p>
          <TypePicker groups={data?.groups} chosen={group} onChoose={chooseType} disabled={!isAdmin} />
        </div>
        {group && (
          <Field label={t('finance.bulkScope')}>
            <Select value={scope} onChange={(e) => setScope(e.target.value as Scope)} disabled={!isAdmin}>
              <option value="missing">{t('finance.bulkMissingOnly', { n: blankIn(group) })}</option>
              <option value="all">{t('finance.bulkAll', { n: group.total })}</option>
              {group.places.length > 1 && <option value="rooms">{t('finance.bulkRooms')}</option>}
            </Select>
          </Field>
        )}
        {group && group.photos.length > 0 && (
          <PhotoCarousel
            key={group.key}
            photos={group.photos}
            alt={group.name}
            onOpen={setViewing}
            footer={scope === 'rooms' ? (photo) => (
              <label className="mt-2 flex items-center gap-2 text-sm font-semibold text-brand-800">
                <input type="checkbox" className="h-5 w-5" checked={picked.includes(photo.entryId)} onChange={() => togglePlace(photo.entryId)} />
                {t('finance.bulkPickRoom')}
              </label>
            ) : undefined}
          />
        )}
        {group && group.photos.length === 0 && <p className="text-xs text-slate-500">{t('costTypes.noPhotoTaken')}</p>}
        {group && <PhotoViewer photos={group.photos} alt={group.name} start={viewing} onClose={() => setViewing(null)} />}

        {group && scope === 'rooms' && (
          <div className="space-y-2">
            <p className="text-xs text-slate-600">{t('finance.bulkRoomsHint')}</p>
            <ul className="max-h-72 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200">
              {group.places.map((place) => (
                <li key={place.entryId}>
                  <label className="flex items-center gap-3 px-3 py-2 text-sm">
                    <input type="checkbox" className="h-5 w-5 shrink-0" checked={picked.includes(place.entryId)} onChange={() => togglePlace(place.entryId)} />
                    <span className="min-w-0 flex-1 text-slate-800">{[place.room || '—', place.floor].filter(Boolean).join(' · ')}</span>
                    <span className={`shrink-0 text-xs font-semibold ${place.blank ? 'text-amber-700' : 'text-emerald-700'}`}>
                      {place.blank ? t('finance.bulkWithout', { n: place.blank, total: place.count }) : t('finance.bulkCosted', { n: place.count })}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            {costed > 0 && (
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" className="h-5 w-5" checked={replacing} onChange={(e) => setReplacing(e.target.checked)} />
                {t('finance.bulkReplaceToo', { n: costed })}
              </label>
            )}
          </div>
        )}
        {replaceCount > 0 && (
          <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
            {t('finance.bulkReplaceWarning', { n: replaceCount })}
          </p>
        )}
      </Card>

      {group && (
        <>
          <Card className="space-y-4 p-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('finance.acquisitionDate')}>
                <TextInput type="date" value={acquisitionDate} onChange={(e) => { setAcquisitionDate(e.target.value); if (!availableDate) setAvailableDate(e.target.value) }} disabled={!isAdmin} />
              </Field>
              <Field label={t('finance.availableDate')} hint={t('finance.availableDateHint')}>
                <TextInput type="date" value={availableDate} onChange={(e) => setAvailableDate(e.target.value)} disabled={!isAdmin} />
              </Field>
              <Field label={t('finance.costPerItem')}>
                <TextInput type="number" min="0" step="0.01" value={cost} onChange={(e) => setCost(e.target.value)} disabled={!isAdmin} />
              </Field>
              <Field label={t('finance.residualPerItem')}>
                <TextInput type="number" min="0" step="0.01" value={residual} onChange={(e) => setResidual(e.target.value)} disabled={!isAdmin} />
              </Field>
              <Field label={t('finance.usefulLife')} hint={t('finance.usefulLifeHint')}>
                <TextInput type="number" min="0.1" step="0.5" value={usefulYears} onChange={(e) => setUsefulYears(e.target.value)} disabled={!isAdmin} />
              </Field>
              <Field label={t('finance.method')} hint={t('finance.methodHint')}>
                <Select value={method} onChange={(e) => setMethod(e.target.value as DepreciationMethod)} disabled={!isAdmin}>
                  <option value="straight_line">{t('finance.straightLine')}</option>
                  <option value="diminishing_balance">{t('finance.diminishingBalance')}</option>
                </Select>
              </Field>
              {method !== 'straight_line' && (
                <Field label={t('finance.rate')} hint={t('finance.rateHint')}>
                  <TextInput type="number" min="0.01" max="100" step="0.01" value={annualRate} onChange={(e) => setAnnualRate(e.target.value)} disabled={!isAdmin} />
                </Field>
              )}
            </div>
            <p className="text-xs text-slate-500">{t('finance.lifeCapNote')}</p>
            {standingBalance !== null && standingBalance > numeric(residual) + 1 && (
              <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
                {t('finance.rateLeavesBalance', { amount: money(standingBalance), years: numeric(usefulYears) })}
              </p>
            )}
          </Card>

          <Card className="grid gap-4 p-4 sm:grid-cols-2">
            <Field label={t('finance.supplier')}><TextInput value={supplier} onChange={(e) => setSupplier(e.target.value)} disabled={!isAdmin} /></Field>
            <Field label={t('finance.invoice')}><TextInput value={invoice} onChange={(e) => setInvoice(e.target.value)} disabled={!isAdmin} /></Field>
            <Field label={t('finance.funding')}><TextInput value={funding} onChange={(e) => setFunding(e.target.value)} disabled={!isAdmin} /></Field>
            <Field label={t('common.notes')}><TextArea value={notes} onChange={(e) => setNotes(e.target.value)} disabled={!isAdmin} /></Field>
          </Card>

          {preview.complete && (
            <div className="grid grid-cols-3 gap-2">
              <StatTile label={t('finance.currentDepreciation')} value={money(preview.currentPeriodDepreciation * targetCount)} />
              <StatTile label={t('finance.accumulatedDepreciation')} value={money(preview.accumulatedDepreciation * targetCount)} />
              <StatTile label={t('finance.netBookValue')} value={money(preview.carryingAmount * targetCount)} tone="brand" />
            </div>
          )}

          <p className="text-xs font-semibold text-slate-600">
            {t('finance.bulkTotal', { n: targetCount, amount: money(numeric(cost) * targetCount) })}
          </p>
          <p className="text-xs text-slate-500">{t('finance.asAt', { date: asOfDate })}</p>
          <p className="text-xs text-slate-500">{t('finance.policyNote')}</p>

          {error && <p className="rounded-xl bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">{error}</p>}
          {isAdmin && (
            <Button full onClick={() => void apply()} disabled={busy || targetCount === 0}>
              {busy ? t('common.loading') : t('finance.bulkApply', { n: targetCount })}
            </Button>
          )}
        </>
      )}

      <Toast message={toast} />
    </div>
  )
}

const blankIn = (group: CostGroup) => group.places.reduce((n, place) => n + place.blank, 0)

/** Asset types to choose from by sight: names such as "Office Chair 2" say little. */
function TypePicker({ groups, chosen, onChoose, disabled }: { groups: CostGroup[] | undefined; chosen?: CostGroup; onChoose: (key: string) => void; disabled: boolean }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const shown = (groups ?? []).filter((group) => !needle || `${group.name} ${group.brands.join(' ')}`.toLowerCase().includes(needle))

  return (
    <div className="space-y-2">
      <button
        type="button"
        disabled={disabled}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="field-input flex items-center justify-between gap-2 bg-white text-left"
      >
        <span className="min-w-0 truncate">
          {chosen ? `${chosen.name} — ${t('finance.bulkWithout', { n: blankIn(chosen), total: chosen.total })}` : t('finance.bulkSelectType')}
        </span>
        <span aria-hidden="true" className="text-slate-500">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div className="space-y-2 rounded-xl border border-slate-200 p-2">
          <TextInput type="search" value={query} placeholder={t('finance.bulkSearch')} aria-label={t('finance.bulkSearch')} onChange={(e) => setQuery(e.target.value)} />
          <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
            {shown.map((group) => (
              <li key={group.key}>
                <button
                  type="button"
                  onClick={() => {
                    onChoose(group.key)
                    setOpen(false)
                    setQuery('')
                  }}
                  className={`flex w-full items-center gap-3 p-2 text-left ${group.key === chosen?.key ? 'bg-brand-50' : 'hover:bg-slate-50'}`}
                >
                  <PhotoThumb photo={group.photo} alt="" className="h-16 w-16" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-slate-900">{group.name}</span>
                    <span className={`block text-xs font-semibold ${blankIn(group) ? 'text-amber-700' : 'text-emerald-700'}`}>
                      {blankIn(group) ? t('finance.bulkWithout', { n: blankIn(group), total: group.total }) : t('finance.bulkCosted', { n: group.total })}
                    </span>
                    {group.photoCount > 1 && <span className="block text-xs text-slate-500">{t('costTypes.photos', { n: group.photoCount })}</span>}
                  </span>
                </button>
              </li>
            ))}
            {groups && shown.length === 0 && <li className="p-3 text-sm text-slate-500">{t('common.noResults')}</li>}
          </ul>
        </div>
      )}
    </div>
  )
}
