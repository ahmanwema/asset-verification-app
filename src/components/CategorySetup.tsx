import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/db'
import type { StringKey } from '../i18n/strings'
import { useT } from '../i18n'
import {
  BUILDING,
  applyCategoryRates,
  categoryChoices,
  countStaleRates,
  defaultLifeYears,
  isBuildingType,
  mergeCategories,
  planCategoryMerge,
  policiesFor,
} from '../lib/categories'
import { classifyAssetTypes, type CategorySuggestion } from '../lib/classify'
import { checkVisionAvailability, type AiProvider } from '../lib/vision'
import type { AssetType, CategoryPolicy, DepreciationMethod, Organization } from '../types'
import { Button, Card, Select, TextInput } from './ui'

const PROVIDER_NAME: Record<AiProvider, string> = { openai: 'OpenAI', claude: 'Claude' }

export const AI_ERRORS: Record<string, StringKey> = {
  offline: 'ai.offline',
  'not-connected': 'ai.notConnected',
  'vision-not-configured': 'ai.notConfigured',
  'vision-timeout': 'ai.timeout',
  'vision-unreachable': 'ai.unreachable',
  'vision-upstream': 'ai.upstream',
  'vision-bad-response': 'ai.badResponse',
  unauthorized: 'ai.notConnected',
}

/** Below this the suggestion is marked for a closer look. */
const SURE = 0.7

/** Category options, keeping a value from before the list existed selectable. */
export function CategoryOptions({ choices, current }: { choices: string[]; current: string }) {
  return (
    <>
      {!choices.includes(current) && <option value={current}>{current || '—'}</option>}
      {choices.map((name) => <option key={name} value={name}>{name}</option>)}
    </>
  )
}

interface ReviewRow {
  type: AssetType
  answers: Partial<Record<AiProvider, CategorySuggestion>>
  chosen: string
}

/**
 * Sorts the catalog into categories with every AI service that is set up. With
 * two, their answers sit side by side and any disagreement is listed first.
 */
export function ClassifyCard({
  org,
  assetTypes,
  flash,
}: {
  org: Organization | undefined
  assetTypes: AssetType[]
  flash: (message: string) => void
}) {
  const t = useT()
  const [providers, setProviders] = useState<AiProvider[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [rows, setRows] = useState<ReviewRow[] | null>(null)
  const [asked, setAsked] = useState<AiProvider[]>([])

  useEffect(() => {
    let cancelled = false
    void checkVisionAvailability().then((status) => {
      if (!cancelled) setProviders(status?.providers ?? [])
    })
    return () => {
      cancelled = true
    }
  }, [])

  // A type under Building leaves every room's checklist, so only a person puts one there.
  const choices = categoryChoices(org).filter((choice) => choice.name !== BUILDING)
  const names = choices.map((choice) => choice.name)
  const active = assetTypes.filter((type) => type.active && !isBuildingType(type))
  // Those the merge can place by itself need no AI.
  const mergeable = new Set(planCategoryMerge(active).map((move) => move.type.id))
  const unsorted = active.filter((type) => !mergeable.has(type.id) && (type.category === 'Other' || !names.includes(type.category)))

  async function run(types: AssetType[]) {
    if (!providers?.length) return
    setBusy(true)
    setRows(null)
    try {
      const outcomes = await Promise.all(
        providers.map(async (provider) => ({ provider, outcome: await classifyAssetTypes(types, choices, provider) })),
      )
      const answered: AiProvider[] = []
      const failures: string[] = []
      for (const { provider, outcome } of outcomes) {
        if (outcome.ok) answered.push(provider)
        else failures.push(`${PROVIDER_NAME[provider]}: ${t(AI_ERRORS[outcome.error] ?? 'cat.failed')}`)
      }
      if (failures.length > 0) flash(failures.join(' · '))
      if (answered.length === 0) return

      const review = types.map((type): ReviewRow => {
        const answers: ReviewRow['answers'] = {}
        for (const { provider, outcome } of outcomes) {
          const suggestion = outcome.ok ? outcome.suggestions.get(type.id) : undefined
          if (suggestion) answers[provider] = suggestion
        }
        const best = Object.values(answers).sort((a, b) => b.confidence - a.confidence)[0]
        return { type, answers, chosen: best?.category ?? type.category }
      })
      const weight = (row: ReviewRow) => (disagrees(row) ? 0 : unsure(row) ? 1 : row.chosen !== row.type.category ? 2 : 3)
      setAsked(answered)
      setRows(review.sort((a, b) => weight(a) - weight(b) || a.type.name.localeCompare(b.type.name)))
    } finally {
      setBusy(false)
    }
  }

  const changes = (rows ?? []).filter((row) => row.chosen !== row.type.category)

  async function save() {
    await db.transaction('rw', db.assetTypes, async () => {
      for (const { type, chosen } of changes) {
        const current = await db.assetTypes.get(type.id)
        if (current) await db.assetTypes.put({ ...current, category: chosen, updatedAt: Date.now(), syncStatus: 'pending' })
      }
    })
    flash(t('cat.saved', { n: changes.length }))
    setRows(null)
  }

  return (
    <Card className="order-first space-y-3 p-3">
      <div>
        <p className="text-sm font-bold text-slate-800">{t('cat.classifyTitle')}</p>
        <p className="mt-0.5 text-xs text-slate-500">{t('cat.classifyHint')}</p>
      </div>
      {providers !== null && (
        <p className="text-xs font-semibold text-slate-600">
          {providers.length > 0 ? `AI: ${providers.map((p) => PROVIDER_NAME[p]).join(' + ')}` : t('cat.noProvider')}
        </p>
      )}
      <div className="grid grid-cols-2 gap-2">
        <Button variant="secondary" disabled={busy || !providers?.length || unsorted.length === 0} onClick={() => void run(unsorted)}>
          {busy ? t('cat.classifying') : t('cat.classifyUnsorted', { n: unsorted.length })}
        </Button>
        <Button variant="secondary" disabled={busy || !providers?.length || active.length === 0} onClick={() => void run(active)}>
          {busy ? t('cat.classifying') : t('cat.classifyAll', { n: active.length })}
        </Button>
      </div>

      {rows && (
        <div className="space-y-2">
          {asked.length > 1 && (
            <p className="text-xs text-slate-600">
              {t('cat.agreement', { same: rows.filter((row) => !disagrees(row)).length, total: rows.length })}
            </p>
          )}
          <ul className="max-h-[28rem] divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200">
            {rows.map((row) => (
              <li key={row.type.id} className={`space-y-1 p-2 ${disagrees(row) || unsure(row) ? 'bg-amber-50' : ''}`}>
                <p className="text-sm font-semibold text-slate-900">
                  {row.type.name} <span className="text-xs font-normal text-slate-500">({row.type.category || '—'})</span>
                </p>
                <div className="flex flex-wrap gap-1">
                  {asked.map((provider) => {
                    const answer = row.answers[provider]
                    return (
                      <button
                        key={provider}
                        type="button"
                        disabled={!answer}
                        onClick={() => answer && setRows(rows.map((r) => (r === row ? { ...r, chosen: answer.category } : r)))}
                        className={`chip ${answer?.category === row.chosen ? 'bg-brand-50 text-brand-800' : 'bg-slate-100 text-slate-600'}`}
                      >
                        {PROVIDER_NAME[provider]}: {answer ? `${answer.category} ${Math.round(answer.confidence * 100)}%` : '—'}
                      </button>
                    )
                  })}
                </div>
                <Select
                  value={row.chosen}
                  aria-label={`${t('common.category')}: ${row.type.name}`}
                  onChange={(e) => setRows(rows.map((r) => (r === row ? { ...r, chosen: e.target.value } : r)))}
                  className="py-1.5 text-sm"
                >
                  <CategoryOptions choices={names} current={row.type.category} />
                </Select>
              </li>
            ))}
          </ul>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" onClick={() => setRows(null)}>{t('common.cancel')}</Button>
            <Button disabled={changes.length === 0} onClick={() => void save()}>{t('cat.saveChanges', { n: changes.length })}</Button>
          </div>
        </div>
      )}
    </Card>
  )
}

/** Offered while asset types still sit in a category from the older, longer list. */
export function MergeCategoriesCard({ orgId, assetTypes, flash }: { orgId: string; assetTypes: AssetType[]; flash: (message: string) => void }) {
  const t = useT()
  const [confirming, setConfirming] = useState(false)
  const moves = planCategoryMerge(assetTypes)
  if (moves.length === 0) return null
  const into = new Map<string, Map<string, number>>()
  for (const { type, to } of moves) {
    const from = into.get(to) ?? new Map<string, number>()
    from.set(type.category, (from.get(type.category) ?? 0) + 1)
    into.set(to, from)
  }
  return (
    <Card className="order-first space-y-3 border-amber-200 bg-amber-50 p-3">
      <div>
        <p className="text-sm font-bold text-amber-900">{t('cat.mergeTitle')}</p>
        <p className="mt-0.5 text-xs text-amber-900">{t('cat.mergeHint')}</p>
      </div>
      <ul className="space-y-1 text-xs text-slate-700">
        {[...into].map(([to, from]) => (
          <li key={to}>
            <span className="font-bold">{to}</span> ← {[...from].map(([name, n]) => `${name} (${n})`).join(', ')}
          </li>
        ))}
      </ul>
      {confirming ? (
        <div className="grid grid-cols-2 gap-2">
          <Button variant="secondary" onClick={() => setConfirming(false)}>{t('common.cancel')}</Button>
          <Button onClick={() => void mergeCategories(orgId).then((n) => flash(t('cat.saved', { n })))}>
            {t('cat.mergeConfirm', { n: moves.length })}
          </Button>
        </div>
      ) : (
        <Button variant="secondary" full onClick={() => setConfirming(true)}>{t('cat.merge')}</Button>
      )}
    </Card>
  )
}

/** Asset types depreciated at another rate than the rest of their category. */
function OwnRates({ assetTypes, canEdit }: { assetTypes: AssetType[]; canEdit: boolean }) {
  const t = useT()
  const own = assetTypes.filter((type) => type.annualRate)

  async function setRate(id: string, annualRate: number | undefined) {
    const type = await db.assetTypes.get(id)
    if (type) await db.assetTypes.put({ ...type, annualRate, updatedAt: Date.now(), syncStatus: 'pending' })
  }

  return (
    <div className="space-y-2 rounded-xl border border-slate-200 p-3">
      <p className="text-xs font-bold text-slate-700">{t('cat.ownRates')}</p>
      <p className="text-xs text-slate-500">{t('cat.ownRatesHint')}</p>
      {own.map((type) => (
        <div key={type.id} className="grid grid-cols-[1fr_5rem_auto] items-center gap-2">
          <p className="truncate text-sm text-slate-900">{type.name} <span className="text-xs text-slate-500">({type.category})</span></p>
          <TextInput
            type="number" min="0.01" max="100" step="0.5"
            defaultValue={type.annualRate}
            disabled={!canEdit}
            aria-label={`${t('finance.rate')}: ${type.name}`}
            onBlur={(e) => {
              const rate = Number(e.target.value)
              if (rate > 0 && rate <= 100 && rate !== type.annualRate) void setRate(type.id, rate)
            }}
            className="py-1.5 text-sm"
          />
          {canEdit && (
            <button type="button" className="text-xs font-semibold text-red-600" onClick={() => void setRate(type.id, undefined)}>
              {t('common.delete')}
            </button>
          )}
        </div>
      ))}
      {canEdit && (
        <Select value="" aria-label={t('cat.addOwnRate')} className="py-1.5 text-sm" onChange={(e) => void setRate(e.target.value, 25)}>
          <option value="">{t('cat.addOwnRate')}</option>
          {assetTypes.filter((type) => type.active && !type.annualRate).map((type) => (
            <option key={type.id} value={type.id}>{type.name}</option>
          ))}
        </Select>
      )}
    </div>
  )
}

function disagrees(row: ReviewRow): boolean {
  return new Set(Object.values(row.answers).map((answer) => answer.category)).size > 1
}

function unsure(row: ReviewRow): boolean {
  const answers = Object.values(row.answers)
  return answers.length === 0 || answers.some((answer) => answer.confidence < SURE)
}

/** The depreciation rate of each category, and the button that applies them. */
export function CategoryRatesCard({
  org,
  assetTypes,
  exerciseId,
  actorId,
  canEdit,
  flash,
}: {
  org: Organization
  assetTypes: AssetType[]
  exerciseId?: string
  actorId: string
  canEdit: boolean
  flash: (message: string) => void
}) {
  const t = useT()
  const [draft, setDraft] = useState<CategoryPolicy[] | null>(null)
  const [newName, setNewName] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [open, setOpen] = useState(!org.categoryPolicies?.length)
  const stale = useLiveQuery(async () => (exerciseId ? countStaleRates(exerciseId) : 0), [exerciseId])

  const approved = Boolean(org.categoryPolicies?.length)
  const policies = draft ?? policiesFor(org)
  const valid = policies.every((p) => p.annualRate > 0 && p.annualRate <= 100 && p.usefulLifeYears > 0)
  const count = (category: string) => assetTypes.filter((type) => type.category.toLowerCase() === category.toLowerCase()).length

  function patch(index: number, fields: Partial<CategoryPolicy>) {
    setDraft(policies.map((policy, i) => {
      if (i !== index) return policy
      const next = { ...policy, ...fields }
      // A new rate or method brings its own life; it can still be edited after.
      if (!('usefulLifeYears' in fields)) next.usefulLifeYears = defaultLifeYears(next.method, next.annualRate)
      return next
    }))
  }

  async function save() {
    const current = await db.organizations.get(org.id)
    if (!current) return
    await db.organizations.put({ ...current, categoryPolicies: policies, updatedAt: Date.now(), syncStatus: 'pending' })
    setDraft(null)
    flash(t('cat.ratesSaved'))
  }

  function add() {
    const category = newName.trim()
    if (!category || policies.some((p) => p.category.toLowerCase() === category.toLowerCase())) return
    setDraft([...policies, { category, method: 'diminishing_balance', annualRate: 12.5, usefulLifeYears: defaultLifeYears('diminishing_balance', 12.5) }])
    setNewName('')
  }

  return (
    <Card className="order-first p-3">
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary className="cursor-pointer text-sm font-bold text-slate-800">{t('cat.ratesTitle')}</summary>
        <div className="mt-2 space-y-3">
          <p className="text-xs text-slate-500">{t('cat.ratesHint')}</p>
          {!approved && <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">{t('cat.ratesSuggested')}</p>}
          <ul className="divide-y divide-slate-100">
            {policies.map((policy, index) => (
              <li key={policy.category} className="space-y-1 py-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-slate-900">
                    {policy.category} <span className="text-xs font-normal text-slate-500">({count(policy.category)})</span>
                  </p>
                  {canEdit && count(policy.category) === 0 && policy.category !== 'Other' && (
                    <button type="button" className="text-xs font-semibold text-red-600" onClick={() => setDraft(policies.filter((_, i) => i !== index))}>
                      {t('common.delete')}
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-[1fr_5rem_5rem] items-center gap-2">
                  <Select
                    value={policy.method}
                    disabled={!canEdit}
                    aria-label={`${t('finance.method')}: ${policy.category}`}
                    onChange={(e) => patch(index, { method: e.target.value as DepreciationMethod })}
                    className="py-1.5 text-sm"
                  >
                    <option value="diminishing_balance">{t('finance.diminishingBalance')}</option>
                    <option value="straight_line">{t('finance.straightLine')}</option>
                  </Select>
                  <TextInput
                    type="number" min="0.01" max="100" step="0.5"
                    value={policy.annualRate || ''}
                    disabled={!canEdit}
                    aria-label={`${t('finance.rate')}: ${policy.category}`}
                    onChange={(e) => patch(index, { annualRate: Number(e.target.value) })}
                    className="py-1.5 text-sm"
                  />
                  <TextInput
                    type="number" min="0.5" step="0.5"
                    value={policy.usefulLifeYears ? Math.round(policy.usefulLifeYears * 100) / 100 : ''}
                    // Straight line fixes the life: it is the rate read the other way.
                    disabled={!canEdit || policy.method === 'straight_line'}
                    aria-label={`${t('finance.usefulLife')}: ${policy.category}`}
                    onChange={(e) => patch(index, { usefulLifeYears: Number(e.target.value) })}
                    className="py-1.5 text-sm"
                  />
                </div>
              </li>
            ))}
          </ul>
          <p className="text-right text-[11px] text-slate-500">{t('cat.columns')}</p>
          <OwnRates assetTypes={assetTypes} canEdit={canEdit} />
          {canEdit && (
            <>
              <div className="grid grid-cols-[1fr_auto] gap-2">
                <TextInput value={newName} placeholder={t('cat.newCategory')} onChange={(e) => setNewName(e.target.value)} />
                <Button variant="secondary" onClick={add} disabled={!newName.trim()}>{t('common.add')}</Button>
              </div>
              <Button full disabled={!valid || (approved && !draft)} onClick={() => void save()}>{t('cat.saveRates')}</Button>
              {approved && !draft && (stale ?? 0) > 0 && exerciseId && (
                <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3">
                  <p className="text-xs font-semibold text-amber-900">{t('cat.staleRates', { n: stale ?? 0 })}</p>
                  {confirming ? (
                    <div className="grid grid-cols-2 gap-2">
                      <Button variant="secondary" onClick={() => setConfirming(false)}>{t('common.cancel')}</Button>
                      <Button
                        onClick={() => {
                          setConfirming(false)
                          void applyCategoryRates(exerciseId, actorId).then((n) => flash(t('cat.ratesApplied', { n })))
                        }}
                      >
                        {t('cat.confirmApply', { n: stale ?? 0 })}
                      </Button>
                    </div>
                  ) : (
                    <Button variant="secondary" full onClick={() => setConfirming(true)}>{t('cat.applyRates')}</Button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </details>
    </Card>
  )
}
