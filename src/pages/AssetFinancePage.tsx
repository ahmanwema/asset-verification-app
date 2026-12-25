import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/db'
import { approvedPolicy, lifeYearsText } from '../lib/categories'
import { calculateDepreciation, financialRecordComplete, financialRecordFor, residualAtEndOfLife, saveFinancialRecords } from '../lib/depreciation'
import { useSession } from '../state/session'
import { useT } from '../i18n'
import { Button, Card, EmptyState, Field, Select, StatTile, TextArea, TextInput, Toast } from '../components/ui'
import type { AssetFinancialRecord, DepreciationMethod } from '../types'

type ApplyScope = 'single' | 'selected'
type CostMode = 'per_item' | 'invoice_total'

function numeric(value: string): number {
  const parsed = Number(value.replace(/,/g, ''))
  return Number.isFinite(parsed) ? parsed : 0
}

function money(value: number): string {
  return new Intl.NumberFormat('en-TZ', { maximumFractionDigits: 0 }).format(Math.round(value))
}

export default function AssetFinancePage() {
  const { entryId = '' } = useParams()
  const [search] = useSearchParams()
  const requestedTag = search.get('tag') ?? ''
  const t = useT()
  const navigate = useNavigate()
  const { exercise, inspector, isAdmin } = useSession()
  const [loadedKey, setLoadedKey] = useState('')
  const [applyScope, setApplyScope] = useState<ApplyScope>('single')
  const [selectedTags, setSelectedTags] = useState<string[]>([])
  const [costMode, setCostMode] = useState<CostMode>('per_item')
  const [invoiceTotal, setInvoiceTotal] = useState('')
  const [acquisitionDate, setAcquisitionDate] = useState('')
  const [availableDate, setAvailableDate] = useState('')
  const [cost, setCost] = useState('')
  const [residual, setResidual] = useState('0')
  const [usefulYears, setUsefulYears] = useState('')
  const [method, setMethod] = useState<DepreciationMethod>('diminishing_balance')
  const [annualRate, setAnnualRate] = useState('')
  const [openingDepreciation, setOpeningDepreciation] = useState('0')
  const [openingDate, setOpeningDate] = useState('')
  const [supplier, setSupplier] = useState('')
  const [invoice, setInvoice] = useState('')
  const [funding, setFunding] = useState('')
  const [notes, setNotes] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<string | null>(null)

  const data = useLiveQuery(async () => {
    const entry = await db.entries.get(entryId)
    if (!entry || entry.deleted) return null
    const room = await db.rooms.get(entry.roomId)
    const [floor, type, org] = await Promise.all([
      room ? db.floors.get(room.floorId) : undefined,
      entry.assetTypeId ? db.assetTypes.get(entry.assetTypeId) : undefined,
      exercise ? db.organizations.get(exercise.orgId) : undefined,
    ])
    return { entry, room, floor, type, org }
  }, [entryId, exercise?.orgId])

  const tag = data?.entry.tagNumbers.includes(requestedTag)
    ? requestedTag
    : (data?.entry.tagNumbers[0] ?? requestedTag)
  const saved = data ? financialRecordFor(data.entry, tag) : undefined

  useEffect(() => {
    if (!data || !tag || loadedKey === `${entryId}|${tag}`) return
    // An asset without figures yet starts from its category's approved rate.
    const policy = saved ? undefined : approvedPolicy(data.org, data.type?.category)
    setAcquisitionDate(saved?.acquisitionDate ?? '')
    setAvailableDate(saved?.availableForUseDate ?? '')
    setCost(saved ? String(saved.originalCost) : '')
    setResidual(saved ? String(saved.residualValue) : '0')
    setUsefulYears(saved?.usefulLifeMonths ? String(saved.usefulLifeMonths / 12) : policy ? lifeYearsText(policy) : '')
    setMethod(saved?.depreciationMethod ?? policy?.method ?? 'diminishing_balance')
    setAnnualRate(saved?.annualDepreciationRate ? String(saved.annualDepreciationRate) : policy ? String(policy.annualRate) : '')
    setOpeningDepreciation(saved ? String(saved.openingAccumulatedDepreciation) : '0')
    setOpeningDate(saved?.openingBalanceDate ?? '')
    setSupplier(saved?.supplier ?? '')
    setInvoice(saved?.invoiceNumber ?? '')
    setFunding(saved?.fundingSource ?? '')
    setNotes(saved?.notes ?? '')
    setApplyScope('single')
    setSelectedTags([tag])
    setCostMode('per_item')
    setInvoiceTotal('')
    setLoadedKey(`${entryId}|${tag}`)
  }, [data, entryId, tag, saved, loadedKey])

  const targetTags = useMemo(
    () => applyScope === 'selected'
      ? (data?.entry.tagNumbers ?? []).filter((item) => selectedTags.includes(item))
      : tag ? [tag] : [],
    [applyScope, data?.entry.tagNumbers, selectedTags, tag],
  )
  const perItemCost = applyScope === 'selected' && costMode === 'invoice_total'
    ? numeric(invoiceTotal) / Math.max(1, targetTags.length)
    : numeric(cost)

  const draft = useMemo<AssetFinancialRecord>(() => ({
    tagNumber: tag,
    acquisitionDate,
    availableForUseDate: availableDate,
    originalCost: perItemCost,
    residualValue: numeric(residual),
    usefulLifeMonths: Math.round(numeric(usefulYears) * 12),
    depreciationMethod: method,
    // Straight line derives its charge from the life, so a stale rate from an
    // earlier method must not travel with the record.
    annualDepreciationRate: method === 'straight_line' ? 0 : numeric(annualRate),
    openingAccumulatedDepreciation: numeric(openingDepreciation),
    openingBalanceDate: openingDate,
    supplier: supplier.trim(),
    invoiceNumber: invoice.trim(),
    fundingSource: funding.trim(),
    notes: notes.trim(),
    updatedAt: Date.now(),
    updatedBy: inspector?.id ?? '',
  }), [tag, acquisitionDate, availableDate, perItemCost, residual, usefulYears, method, annualRate, openingDepreciation, openingDate, supplier, invoice, funding, notes, inspector?.id])
  const asOfDate = exercise?.reportingDate || exercise?.date || new Date().toISOString().slice(0, 10)
  const result = calculateDepreciation(draft, asOfDate, data?.org?.fiscalYearEndMonth ?? 12)
  const standingBalance = residualAtEndOfLife(draft)

  async function save(goNext = false) {
    if (!data || !inspector || !isAdmin) return
    const costWasEntered = applyScope === 'selected' && costMode === 'invoice_total'
      ? invoiceTotal.trim() !== ''
      : cost.trim() !== ''
    if (targetTags.length === 0) {
      setError(t('finance.selectTagError'))
      return
    }
    const baseFieldsMissing = !acquisitionDate || !availableDate || !costWasEntered || perItemCost < 0 || numeric(usefulYears) <= 0
    if (baseFieldsMissing || (method !== 'straight_line' && numeric(annualRate) <= 0)) {
      setError(t(method === 'straight_line' ? 'finance.requiredErrorLine' : 'finance.requiredError'))
      return
    }
    if (method !== 'straight_line' && numeric(annualRate) > 100) {
      setError(t('finance.rateError'))
      return
    }
    if (numeric(residual) > perItemCost) {
      setError(t('finance.residualError'))
      return
    }
    if (availableDate < acquisitionDate) {
      setError(t('finance.dateOrderError'))
      return
    }
    if (numeric(openingDepreciation) > 0 && !openingDate) {
      setError(t('finance.openingDateError'))
      return
    }
    if (numeric(openingDepreciation) > perItemCost - numeric(residual)) {
      setError(t('finance.openingAmountError'))
      return
    }
    if (openingDate && openingDate < availableDate) {
      setError(t('finance.openingBeforeAvailableError'))
      return
    }
    setBusy(true)
    setError('')
    try {
      const savedAt = Date.now()
      await saveFinancialRecords(
        data.entry,
        targetTags.map((targetTag) => ({
          ...draft,
          tagNumber: targetTag,
          originalCost: perItemCost,
          updatedAt: savedAt,
          updatedBy: inspector.id,
        })),
        inspector.id,
      )
      if (goNext && exercise) {
        const entries = await db.entries.where('exerciseId').equals(exercise.id).toArray()
        const next = entries
          .filter((entry) => !entry.deleted && !entry.notPresent)
          .flatMap((entry) => entry.tagNumbers.map((nextTag) => ({ entry, tag: nextTag })))
          .sort((a, b) => a.tag.localeCompare(b.tag))
          .find((item) =>
            !(item.entry.id === data.entry.id && item.tag === tag) &&
            !financialRecordComplete(financialRecordFor(item.entry, item.tag)),
          )
        navigate(next ? `/asset/${next.entry.id}/finance?tag=${encodeURIComponent(next.tag)}` : '/finance')
        return
      }
      setToast(t('finance.saved'))
      setTimeout(() => setToast(null), 1800)
    } finally {
      setBusy(false)
    }
  }

  if (data === undefined) return <p className="text-sm text-slate-500">{t('common.loading')}</p>
  if (data === null || !tag) return <EmptyState title={t('asset.notFound')} />
  const description = data.entry.isUnlistedItem ? (data.entry.unlistedItemName ?? t('entry.unlisted')) : (data.type?.name ?? t('asset.unknown'))
  const overwriteCount = targetTags.filter((targetTag) => financialRecordFor(data.entry, targetTag)).length

  return (
    <div className="space-y-4 pb-4">
      <div className="flex items-center gap-2">
        <button type="button" className="btn-ghost px-2" onClick={() => navigate(-1)} aria-label={t('common.back')}>
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2"><path d="M15 6l-6 6 6 6" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-bold text-slate-900">{t('finance.assetDetails')}</h1>
          <p className="truncate text-sm font-semibold text-slate-700">{description}</p>
          <p className="font-mono text-xs font-bold text-brand-700">{tag}</p>
        </div>
        <Link to={`/asset/${entryId}?tag=${encodeURIComponent(tag)}`} className="btn-secondary px-3">{t('finance.assetCard')}</Link>
      </div>

      {!isAdmin && <Card className="border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{t('finance.adminOnly')}</Card>}

      {isAdmin && data.entry.tagNumbers.length > 1 && (
        <Card className="space-y-4 border-brand-100 p-4">
          <div>
            <h2 className="text-sm font-bold uppercase tracking-wide text-slate-600">{t('finance.applyScope')}</h2>
            <p className="text-xs text-slate-500">{t('finance.applyScopeHint')}</p>
          </div>
          <Field label={t('finance.applyTo')}>
            <Select
              value={applyScope}
              onChange={(event) => {
                const next = event.target.value as ApplyScope
                setApplyScope(next)
                setCostMode('per_item')
                setInvoiceTotal('')
                setSelectedTags(next === 'selected' ? data.entry.tagNumbers : [tag])
              }}
            >
              <option value="single">{t('finance.thisTagOnly', { tag })}</option>
              <option value="selected">{t('finance.multipleTags')}</option>
            </Select>
          </Field>

          {applyScope === 'selected' && (
            <>
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-bold text-slate-700">{t('finance.tagsSelected', { n: targetTags.length })}</p>
                <div className="flex gap-3 text-xs font-bold text-brand-700">
                  <button type="button" onClick={() => setSelectedTags(data.entry.tagNumbers)}>{t('finance.selectAll')}</button>
                  <button type="button" onClick={() => setSelectedTags([tag])}>{t('finance.clearOthers')}</button>
                </div>
              </div>
              <div className="max-h-52 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 p-2">
                <div className="grid gap-1 sm:grid-cols-2">
                  {data.entry.tagNumbers.map((item) => (
                    <label key={item} className="flex items-center gap-2 rounded-lg bg-white px-3 py-2 text-xs">
                      <input
                        type="checkbox"
                        checked={selectedTags.includes(item)}
                        disabled={item === tag}
                        onChange={(event) => setSelectedTags((current) =>
                          event.target.checked
                            ? [...new Set([...current, item])]
                            : current.filter((value) => value !== item),
                        )}
                      />
                      <span className="font-mono font-bold text-slate-800">{item}</span>
                      {financialRecordFor(data.entry, item) && <span className="ml-auto text-[10px] text-amber-700">{t('finance.hasDetails')}</span>}
                    </label>
                  ))}
                </div>
              </div>
              <Field label={t('finance.costEntryMode')}>
                <Select value={costMode} onChange={(event) => setCostMode(event.target.value as CostMode)}>
                  <option value="per_item">{t('finance.costPerItem')}</option>
                  <option value="invoice_total">{t('finance.totalInvoiceCost')}</option>
                </Select>
              </Field>
              {overwriteCount > 0 && (
                <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
                  {t('finance.overwriteWarning', { n: overwriteCount })}
                </p>
              )}
            </>
          )}
        </Card>
      )}

      <p className="text-xs text-slate-500">{t('finance.asAt', { date: asOfDate })} · {t('finance.asAtHint')}</p>

      {result.complete && (
        <div className="grid grid-cols-3 gap-2">
          <StatTile label={t('finance.currentDepreciation')} value={money(result.currentPeriodDepreciation)} />
          <StatTile label={t('finance.accumulatedDepreciation')} value={money(result.accumulatedDepreciation)} />
          <StatTile label={t('finance.netBookValue')} value={money(result.carryingAmount)} tone="brand" />
        </div>
      )}

      <Card className="space-y-4 p-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('finance.acquisitionDate')}><TextInput type="date" value={acquisitionDate} onChange={(e) => { setAcquisitionDate(e.target.value); if (!availableDate) setAvailableDate(e.target.value) }} disabled={!isAdmin} /></Field>
          <Field label={t('finance.availableDate')} hint={t('finance.availableDateHint')}><TextInput type="date" value={availableDate} onChange={(e) => setAvailableDate(e.target.value)} disabled={!isAdmin} /></Field>
          {applyScope === 'selected' && costMode === 'invoice_total' ? (
            <Field label={t('finance.totalInvoiceCost')} hint={t('finance.unitCostCalculated', { amount: money(perItemCost), n: targetTags.length })}>
              <TextInput type="number" min="0" step="0.01" value={invoiceTotal} onChange={(e) => setInvoiceTotal(e.target.value)} disabled={!isAdmin} />
            </Field>
          ) : (
            <Field label={applyScope === 'selected' ? t('finance.costPerItem') : t('finance.originalCost')}>
              <TextInput type="number" min="0" step="0.01" value={cost} onChange={(e) => setCost(e.target.value)} disabled={!isAdmin} />
            </Field>
          )}
          <Field label={applyScope === 'selected' ? t('finance.residualPerItem') : t('finance.residualValue')}><TextInput type="number" min="0" step="0.01" value={residual} onChange={(e) => setResidual(e.target.value)} disabled={!isAdmin} /></Field>
          <Field label={t('finance.usefulLife')} hint={t('finance.usefulLifeHint')}><TextInput type="number" min="0.1" step="0.5" value={usefulYears} onChange={(e) => setUsefulYears(e.target.value)} disabled={!isAdmin} /></Field>
          <Field label={t('finance.method')} hint={t('finance.methodHint')}>
            <Select value={method} onChange={(e) => setMethod(e.target.value as DepreciationMethod)} disabled={!isAdmin}>
              <option value="straight_line">{t('finance.straightLine')}</option>
              <option value="diminishing_balance">{t('finance.diminishingBalance')}</option>
            </Select>
          </Field>
          {/* The rate only drives the reducing-balance method; under straight
              line the useful life sets the charge, so the field is not shown. */}
          {method !== 'straight_line' && (
            <Field label={t('finance.rate')} hint={t('finance.rateHint')}><TextInput type="number" min="0.01" max="100" step="0.01" value={annualRate} onChange={(e) => setAnnualRate(e.target.value)} disabled={!isAdmin} /></Field>
          )}
        </div>
        <p className="text-xs text-slate-500">{t('finance.lifeCapNote')}</p>
        {standingBalance !== null && standingBalance > numeric(residual) + 1 && (
          <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
            {t('finance.rateLeavesBalance', { amount: money(standingBalance), years: numeric(usefulYears) })}
          </p>
        )}
      </Card>

      <Card className="space-y-4 p-4">
        <div>
          <h2 className="text-sm font-bold uppercase tracking-wide text-slate-600">{t('finance.openingBalance')}</h2>
          <p className="text-xs text-slate-500">{t('finance.openingBalanceHint')}</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={applyScope === 'selected' ? t('finance.openingDepreciationPerItem') : t('finance.openingDepreciation')}><TextInput type="number" min="0" step="0.01" value={openingDepreciation} onChange={(e) => setOpeningDepreciation(e.target.value)} disabled={!isAdmin} /></Field>
          <Field label={t('finance.openingDate')}><TextInput type="date" value={openingDate} onChange={(e) => setOpeningDate(e.target.value)} disabled={!isAdmin} /></Field>
        </div>
      </Card>

      <Card className="grid gap-4 p-4 sm:grid-cols-2">
        <Field label={t('finance.supplier')}><TextInput value={supplier} onChange={(e) => setSupplier(e.target.value)} disabled={!isAdmin} /></Field>
        <Field label={t('finance.invoice')}><TextInput value={invoice} onChange={(e) => setInvoice(e.target.value)} disabled={!isAdmin} /></Field>
        <Field label={t('finance.funding')}><TextInput value={funding} onChange={(e) => setFunding(e.target.value)} disabled={!isAdmin} /></Field>
        <Field label={t('common.notes')}><TextArea value={notes} onChange={(e) => setNotes(e.target.value)} disabled={!isAdmin} /></Field>
      </Card>

      <p className="text-xs text-slate-500">{t('finance.policyNote')}</p>
      {error && <p className="rounded-xl bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">{error}</p>}
      {isAdmin && (
        <div className="flex gap-2">
          <Button variant="secondary" full onClick={() => void save(false)} disabled={busy}>
            {targetTags.length > 1 ? t('finance.saveSelected', { n: targetTags.length }) : t('common.save')}
          </Button>
          <Button full onClick={() => void save(true)} disabled={busy}>{busy ? t('common.loading') : t('finance.saveNext')}</Button>
        </div>
      )}
      <Toast message={toast} />
    </div>
  )
}
