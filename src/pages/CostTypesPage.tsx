import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/db'
import { applyFinanceTemplate, costGroups, financeGroupKey, type CostGroup, type GroupPhoto } from '../lib/depreciation'
import { approvedPolicy, lifeYearsText, rateFields } from '../lib/categories'
import { collectLabels, labelCellHtml, labelCss, labelOrgName, labelQr, type LabelData } from '../lib/labels'
import { LABEL_SIZES } from '../lib/label-size'
import { photoBlob } from '../lib/photos'
import { ensurePhoto } from '../lib/sync'
import { useSession } from '../state/session'
import { useT } from '../i18n'
import type { CategoryPolicy, LabelSize } from '../types'
import { Button, Card, EmptyState, Field, Select, StatTile, TextArea, TextInput, Toast } from '../components/ui'

type PhotoFilter = 'all' | 'with' | 'without'
type StatusFilter = 'all' | 'missing' | 'complete'

interface Draft {
  acquisitionDate: string
  cost: string
  usefulYears: string
  supplier: string
  invoice: string
  notes: string
}

const EMPTY_DRAFT: Draft = { acquisitionDate: '', cost: '', usefulYears: '', supplier: '', invoice: '', notes: '' }

function numeric(value: string): number {
  const parsed = Number(value.replace(/,/g, ''))
  return Number.isFinite(parsed) ? parsed : 0
}

function money(value: number): string {
  return new Intl.NumberFormat('en-TZ', { maximumFractionDigits: 0 }).format(Math.round(value))
}

/*
 * Answers come in a few at a time — someone remembers the supplier today and
 * finds the receipt next week — so what has been typed is kept on this device
 * until the figures are complete enough to go into the register.
 */
function draftKey(exerciseId: string, groupKey: string): string {
  return `av.costDraft.${exerciseId}.${groupKey}`
}

function loadDraft(exerciseId: string, groupKey: string): Draft {
  try {
    const raw = localStorage.getItem(draftKey(exerciseId, groupKey))
    return raw ? { ...EMPTY_DRAFT, ...(JSON.parse(raw) as Partial<Draft>) } : EMPTY_DRAFT
  } catch {
    return EMPTY_DRAFT
  }
}

function storeDraft(exerciseId: string, groupKey: string, draft: Draft): void {
  try {
    const empty = Object.values(draft).every((value) => value.trim() === '')
    if (empty) localStorage.removeItem(draftKey(exerciseId, groupKey))
    else localStorage.setItem(draftKey(exerciseId, groupKey), JSON.stringify(draft))
  } catch {
    /* Private mode or a full quota: the form still works, it just forgets. */
  }
}

/**
 * Every asset type beside the photo the inspection took, with what is known of
 * its cost and a form to fill in what is not.
 *
 * Finding a price means asking a bursar, a storekeeper or a supplier who knows
 * the desk by sight, not by its register name. The picture makes the question
 * answerable; the form beside it puts the answer straight into the register.
 * Costed types stay on the same list so a figure can be checked, and corrected,
 * against the picture too.
 */
export default function CostTypesPage() {
  const t = useT()
  const { exercise, inspector, isAdmin, canEdit } = useSession()
  const [query, setQuery] = useState('')
  const [photoFilter, setPhotoFilter] = useState<PhotoFilter>('all')
  const [status, setStatus] = useState<StatusFilter>('all')
  const [toast, setToast] = useState<string | null>(null)

  const groups = useLiveQuery(async () => {
    if (!exercise) return undefined
    const types = await db.assetTypes.toArray()
    const typeById = new Map(types.map((type) => [type.id, type]))
    return costGroups(exercise.id, (entry) =>
      entry.isUnlistedItem
        ? (entry.unlistedItemName ?? t('entry.unlisted'))
        : (typeById.get(entry.assetTypeId ?? '')?.name ?? t('asset.unknown')),
    )
  }, [exercise?.id, t])

  /** Approved depreciation rate per asset type id. */
  const policyByType = useLiveQuery(async () => {
    if (!exercise) return undefined
    const [org, types] = await Promise.all([db.organizations.get(exercise.orgId), db.assetTypes.toArray()])
    return new Map(types.map((type) => [type.id, approvedPolicy(org, type.category)]))
  }, [exercise?.orgId])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (groups ?? []).filter((group) => {
      if (status === 'missing' && group.missing === 0) return false
      if (status === 'complete' && group.missing > 0) return false
      if (photoFilter === 'with' && !group.photo) return false
      if (photoFilter === 'without' && group.photo) return false
      if (!q) return true
      return [group.name, ...group.brands, ...group.suppliers, ...group.invoices, ...group.rooms.map((room) => `${room.floor} ${room.name}`)]
        .some((value) => value.toLowerCase().includes(q))
    })
  }, [groups, query, photoFilter, status])

  if (!exercise) return <EmptyState title={t('common.empty')} />

  const all = groups ?? []
  const missingTypes = all.filter((group) => group.missing > 0).length
  const missingTags = all.reduce((sum, group) => sum + group.missing, 0)
  const totalTags = all.reduce((sum, group) => sum + group.total, 0)
  const costedTotal = all.reduce((sum, group) => sum + group.costedTotal, 0)
  const withoutPhoto = all.filter((group) => !group.photo).length

  return (
    <div className="space-y-4 pb-4">
      <div className="flex items-center gap-2">
        <Link to="/finance" className="btn-ghost px-2" aria-label={t('common.back')}>
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M15 6l-6 6 6 6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </Link>
        <div>
          <h1 className="text-lg font-bold text-slate-900">{t('costTypes.title')}</h1>
          <p className="text-xs text-slate-500">{t('costTypes.hint')}</p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <StatTile label={t('costTypes.typesMissing')} value={`${missingTypes}/${all.length}`} tone={missingTypes ? 'warn' : 'brand'} />
        <StatTile label={t('costTypes.tags')} value={`${missingTags}/${totalTags}`} />
        <StatTile label={t('finance.totalCost')} value={money(costedTotal)} tone="brand" />
        <StatTile label={t('costTypes.noPhoto')} value={String(withoutPhoto)} />
      </div>

      {!canEdit && <Card className="border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{t('costTypes.viewOnly')}</Card>}

      <Card className="grid gap-3 p-4 sm:grid-cols-3">
        <Field label={t('common.status')}>
          <Select value={status} onChange={(event) => setStatus(event.target.value as StatusFilter)}>
            <option value="all">{t('costTypes.statusAll', { n: all.length })}</option>
            <option value="missing">{t('costTypes.statusMissing', { n: missingTypes })}</option>
            <option value="complete">{t('costTypes.statusComplete', { n: all.length - missingTypes })}</option>
          </Select>
        </Field>
        <Field label={t('common.search')}>
          <TextInput type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('costTypes.searchHint')} />
        </Field>
        <Field label={t('costTypes.photoFilter')}>
          <Select value={photoFilter} onChange={(event) => setPhotoFilter(event.target.value as PhotoFilter)}>
            <option value="all">{t('costTypes.filterAll')}</option>
            <option value="with">{t('costTypes.filterWith')}</option>
            <option value="without">{t('costTypes.filterWithout')}</option>
          </Select>
        </Field>
      </Card>

      {groups === undefined ? (
        <p className="text-sm text-slate-500">{t('common.loading')}</p>
      ) : groups.length === 0 ? (
        <EmptyState title={t('costTypes.nothing')} />
      ) : filtered.length === 0 ? (
        <EmptyState title={t('reports.noMatch')} />
      ) : (
        <div className="space-y-3">
          <p className="text-xs font-semibold text-slate-500">{t('costTypes.showing', { n: filtered.length })}</p>
          {filtered.map((group, index) => (
            <CostTypeRow
              key={group.key}
              index={index + 1}
              group={group}
              policy={policyByType?.get(group.key)}
              exerciseId={exercise.id}
              // Whoever finds the price fills it in: the bursar on an
              // inspector account as much as the team that took the photos.
              // Changing a cost already saved stays with an administrator.
              canFill={canEdit && Boolean(inspector)}
              canChange={isAdmin && Boolean(inspector)}
              actorId={inspector?.id ?? ''}
              onSaved={(n) => {
                setToast(t('finance.bulkDone', { n }))
                setTimeout(() => setToast(null), 2200)
              }}
            />
          ))}
        </div>
      )}

      <Toast message={toast} />
    </div>
  )
}

function CostTypeRow({
  index,
  group,
  policy,
  exerciseId,
  canFill,
  canChange,
  actorId,
  onSaved,
}: {
  index: number
  group: CostGroup
  policy?: CategoryPolicy
  exerciseId: string
  canFill: boolean
  canChange: boolean
  actorId: string
  onSaved: (written: number) => void
}) {
  const t = useT()
  // A fully costed type is edited from its saved figures; anything else from
  // what was typed so far on this device.
  const editing = group.missing === 0
  const canEdit = editing ? canChange : canFill
  const [draft, setDraft] = useState<Draft>(() => loadDraft(exerciseId, group.key))
  const [open, setOpen] = useState(() => Object.values(loadDraft(exerciseId, group.key)).some((value) => value !== ''))

  function toggle() {
    if (!open && editing && group.sampleRecord && Object.values(draft).every((value) => value === '')) {
      const record = group.sampleRecord
      setDraft({
        acquisitionDate: record.acquisitionDate,
        cost: String(record.originalCost),
        usefulYears: String(Math.round((record.usefulLifeMonths / 12) * 10) / 10),
        supplier: record.supplier,
        invoice: record.invoiceNumber,
        notes: record.notes,
      })
    }
    setOpen(!open)
  }
  const [labelsOpen, setLabelsOpen] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  function update(field: keyof Draft, value: string) {
    const next = { ...draft, [field]: value }
    setDraft(next)
    storeDraft(exerciseId, group.key, next)
  }

  // The category's life stands in until someone types another.
  const categoryYears = policy && !editing ? lifeYearsText(policy) : ''
  const years = numeric(draft.usefulYears.trim() || categoryYears)

  async function save() {
    if (!draft.acquisitionDate || draft.cost.trim() === '' || numeric(draft.cost) < 0 || years <= 0) {
      setError(t('costTypes.requiredError'))
      return
    }
    // A correction keeps the method the figures were saved under.
    const kept = editing ? group.sampleRecord : policy ? rateFields(policy) : undefined
    setBusy(true)
    setError('')
    try {
      const written = await applyFinanceTemplate(
        exerciseId,
        group.key,
        {
          acquisitionDate: draft.acquisitionDate,
          availableForUseDate: draft.acquisitionDate,
          originalCost: numeric(draft.cost),
          residualValue: 0,
          usefulLifeMonths: Math.round(years * 12),
          depreciationMethod: kept?.depreciationMethod ?? 'straight_line',
          annualDepreciationRate: kept?.annualDepreciationRate ?? 0,
          openingAccumulatedDepreciation: 0,
          openingBalanceDate: '',
          supplier: draft.supplier.trim(),
          invoiceNumber: draft.invoice.trim(),
          fundingSource: '',
          notes: draft.notes.trim(),
        },
        // Filling in never touches a figure already saved; correcting a fully
        // costed type rewrites all of its tags, which the form warns about.
        { onlyMissing: !editing, includeIncomplete: true },
        actorId,
      )
      storeDraft(exerciseId, group.key, EMPTY_DRAFT)
      setDraft(EMPTY_DRAFT)
      setOpen(false)
      onSaved(written)
    } finally {
      setBusy(false)
    }
  }

  const shownRooms = group.rooms.slice(0, 4)
  const targetCount = editing ? group.total : group.missing
  const total = numeric(draft.cost) * targetCount
  const costed = group.total - group.missing
  const chip = group.missing === 0
    ? { text: t('costTypes.complete', { n: group.total }), tone: 'bg-emerald-50 text-emerald-800' }
    : group.missing === group.total
      ? { text: t('costTypes.none', { n: group.total }), tone: 'bg-red-50 text-red-700' }
      : { text: t('costTypes.partial', { n: group.missing, total: group.total }), tone: 'bg-amber-50 text-amber-800' }
  const unitText = group.unitCosts.length === 0
    ? ''
    : group.unitCosts.length === 1
      ? money(group.unitCosts[0])
      : `${money(group.unitCosts[0])} – ${money(group.unitCosts[group.unitCosts.length - 1])}`

  return (
    <Card className="overflow-hidden p-0">
      <div className="flex gap-3 p-3">
        <GroupPhotoThumb photo={group.photo} alt={group.name} />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold text-slate-400">{index}.</span>
            <Link to={`/asset/${group.sampleEntryId}?tag=${encodeURIComponent(group.sampleTag)}`} className="font-semibold text-slate-900 underline-offset-2 hover:underline">
              {group.name}
            </Link>
          </div>
          <div className="flex flex-wrap gap-1">
            <span className={`chip ${chip.tone}`}>{chip.text}</span>
            {group.photoCount > 1 && <span className="chip bg-slate-100 text-slate-600">{t('costTypes.photos', { n: group.photoCount })}</span>}
          </div>
          {costed > 0 && (
            <div className="rounded-lg bg-emerald-50/60 px-2 py-1 text-xs text-slate-700">
              <p>
                <span className="font-semibold">{t('costTypes.unitCost')}:</span> TZS {unitText}
                {' · '}<span className="font-semibold">{t('costTypes.costedTotal', { n: costed })}:</span> TZS {money(group.costedTotal)}
              </p>
              {(group.suppliers.length > 0 || group.invoices.length > 0 || group.acquisitionDates.length > 0) && (
                <p className="truncate text-slate-500">
                  {[group.acquisitionDates.join(', '), group.suppliers.join(', '), group.invoices.join(', ')].filter(Boolean).join(' · ')}
                </p>
              )}
            </div>
          )}
          {group.brands.length > 0 && (
            <p className="truncate text-xs text-slate-600">{t('costTypes.brands')}: {group.brands.join(', ')}</p>
          )}
          <p className="text-xs text-slate-500">
            {shownRooms.map((room) => `${room.name} (${room.count})`).join(' · ')}
            {group.rooms.length > shownRooms.length ? ` · ${t('costTypes.moreRooms', { n: group.rooms.length - shownRooms.length })}` : ''}
          </p>
          <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1">
            {canEdit && (
              <button type="button" className="text-xs font-bold text-brand-700" onClick={toggle} aria-expanded={open}>
                {open ? t('costTypes.hideForm') : editing ? t('costTypes.edit') : t('costTypes.fill', { n: group.missing })}
              </button>
            )}
            <button type="button" className="text-xs font-bold text-brand-700" onClick={() => setLabelsOpen(!labelsOpen)} aria-expanded={labelsOpen}>
              {labelsOpen ? t('costTypes.hideLabels') : t('costTypes.showLabels', { n: group.total })}
            </button>
          </div>
        </div>
      </div>

      {canEdit && open && (
        <div className="space-y-3 border-t border-slate-100 bg-amber-50/40 p-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t('finance.acquisitionDate')}>
              <TextInput type="date" value={draft.acquisitionDate} onChange={(e) => update('acquisitionDate', e.target.value)} />
            </Field>
            <Field label={t('finance.costPerItem')}>
              <TextInput type="number" min="0" step="1" inputMode="decimal" value={draft.cost} onChange={(e) => update('cost', e.target.value)} />
            </Field>
            <Field label={t('finance.usefulLife')}>
              <TextInput type="number" min="0.5" step="0.5" value={draft.usefulYears} placeholder={categoryYears} onChange={(e) => update('usefulYears', e.target.value)} />
            </Field>
            <Field label={t('costTypes.supplier')}>
              <TextInput value={draft.supplier} onChange={(e) => update('supplier', e.target.value)} />
            </Field>
            <Field label={t('costTypes.invoice')}>
              <TextInput value={draft.invoice} onChange={(e) => update('invoice', e.target.value)} />
            </Field>
            <Field label={t('costTypes.notes')}>
              <TextArea rows={1} value={draft.notes} onChange={(e) => update('notes', e.target.value)} />
            </Field>
          </div>
          {policy && !editing && (
            <p className="text-xs font-semibold text-brand-800">
              {t('cat.usesRate', { category: policy.category, rate: policy.annualRate, method: t(policy.method === 'straight_line' ? 'finance.straightLine' : 'finance.diminishingBalance') })}
            </p>
          )}
          {draft.cost.trim() !== '' && (
            <p className="text-xs font-semibold text-slate-600">{t('finance.bulkTotal', { n: targetCount, amount: money(total) })}</p>
          )}
          {editing && (
            <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
              {t('finance.bulkReplaceWarning', { n: group.total })}
            </p>
          )}
          <p className="text-xs text-slate-500">{t('costTypes.draftNote')}</p>
          {error && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm font-semibold text-red-700">{error}</p>}
          <Button full onClick={() => void save()} disabled={busy}>
            {busy ? t('common.loading') : t('costTypes.save', { n: targetCount })}
          </Button>
        </div>
      )}

      {labelsOpen && <GroupLabels exerciseId={exerciseId} groupKey={group.key} canResize={canChange} />}
    </Card>
  )
}

const LABELS_PER_STEP = 12

/** The type's labels as they print, a dozen at a time: some types have hundreds. */
function GroupLabels({ exerciseId, groupKey, canResize }: { exerciseId: string; groupKey: string; canResize: boolean }) {
  const t = useT()
  const [limit, setLimit] = useState(LABELS_PER_STEP)
  const sheet = useLiveQuery(
    () => collectLabels({
      exerciseId,
      scope: 'exercise',
      include: (entry) => !entry.notPresent && financeGroupKey(entry) === groupKey,
    }),
    [exerciseId, groupKey],
  )

  if (!sheet) return <p className="border-t border-slate-100 p-3 text-sm text-slate-500">{t('common.loading')}</p>

  const orgName = labelOrgName(sheet.organization)
  const remaining = sheet.labels.length - limit
  return (
    <div className="space-y-3 border-t border-slate-100 bg-slate-50 p-3">
      <style>{labelCss(orgName)}</style>
      <p className="text-xs text-slate-500">{t('costTypes.labelsHint')}</p>
      {/* An item outside the catalog has no type to keep a size on; it follows its name. */}
      {canResize && !groupKey.startsWith('unlisted:') && sheet.labels.length > 0 && (
        <Field label={t('labels.size')}>
          <Select
            value={sheet.labels[0].size}
            onChange={(event) => void db.assetTypes.update(groupKey, {
              labelSize: event.target.value as LabelSize,
              updatedAt: Date.now(),
              syncStatus: 'pending',
            })}
          >
            {LABEL_SIZES.map((size) => (
              <option key={size} value={size}>{t(`labels.size.${size}`)}</option>
            ))}
          </Select>
        </Field>
      )}
      <div className="flex flex-wrap justify-center gap-3 sm:justify-start">
        {sheet.labels.slice(0, limit).map((label) => (
          <LabelPreview key={`${label.entryId}-${label.tag}`} label={label} orgName={orgName} verifiedOn={sheet.verifiedOn} />
        ))}
      </div>
      {remaining > 0 && (
        <Button full variant="secondary" onClick={() => setLimit(limit + LABELS_PER_STEP)}>
          {t('costTypes.moreLabels', { n: Math.min(remaining, LABELS_PER_STEP) })}
        </Button>
      )}
    </div>
  )
}

/** One label drawn from the print sheet's own markup, carrying its real QR code. */
function LabelPreview({ label, orgName, verifiedOn }: { label: LabelData; orgName: string; verifiedOn: string }) {
  const [qr, setQr] = useState('')

  useEffect(() => {
    let cancelled = false
    void labelQr(label, window.location.origin).then((url) => {
      if (!cancelled) setQr(url)
    })
    return () => { cancelled = true }
  }, [label])

  return (
    <Link
      to={`/asset/${label.entryId}?tag=${encodeURIComponent(label.tag)}`}
      aria-label={label.tag}
      // Labels are too small to read on a screen at their true size; the cable
      // one is already as wide as a phone.
      style={{ zoom: label.size === 'cable' ? 1.15 : 1.4 }}
      dangerouslySetInnerHTML={{ __html: qr ? labelCellHtml(label, orgName, verifiedOn, qr) : '<div class="av-label"></div>' }}
    />
  )
}

/**
 * The type's photo, fetched from the server only once its row scrolls into
 * view: a long list would otherwise pull hundreds of images up front.
 */
function GroupPhotoThumb({ photo, alt }: { photo?: GroupPhoto; alt: string }) {
  const t = useT()
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!photo) return
    const node = ref.current
    if (!node || typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver((items) => {
      if (items.some((item) => item.isIntersecting)) {
        setVisible(true)
        observer.disconnect()
      }
    }, { rootMargin: '300px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [photo])

  const stored = useLiveQuery(async () => (photo ? (await db.photos.get(photo.photoId)) ?? null : null), [photo?.photoId])

  useEffect(() => {
    if (!photo || !visible || stored !== null) return
    let cancelled = false
    setFailed(false)
    void ensurePhoto(photo.photoId, photo.entryId).then((ok) => {
      if (!cancelled && !ok) setFailed(true)
    })
    return () => { cancelled = true }
  }, [photo, visible, stored])

  const url = useMemo(() => (stored ? URL.createObjectURL(photoBlob(stored)) : null), [stored])
  useEffect(() => () => { if (url) URL.revokeObjectURL(url) }, [url])

  const box = 'flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-xl sm:h-32 sm:w-32'
  if (!photo) {
    return (
      <div className={`${box} border-2 border-dashed border-slate-200 bg-slate-50 p-2 text-center text-[11px] font-semibold text-slate-400`}>
        {t('costTypes.noPhotoTaken')}
      </div>
    )
  }
  return (
    <div ref={ref} className={`${box} bg-slate-100`}>
      {url ? (
        <a href={url} target="_blank" rel="noreferrer" className="h-full w-full">
          <img src={url} alt={alt} className="h-full w-full object-contain" />
        </a>
      ) : (
        <span className="p-2 text-center text-[11px] text-slate-400">
          {failed ? t('costTypes.photoUnavailable') : t('common.loading')}
        </span>
      )}
    </div>
  )
}
