import { useMemo, useState } from 'react'
import {
  SCOPE_FACETS,
  WHOLE_EXERCISE,
  changeScope,
  daysAgo,
  scopeOptions,
  type LabelScopeChoice,
  type ScopeFacet,
} from '../lib/label-scope'
import type { LabelData } from '../lib/labels'
import { useT } from '../i18n'
import { Button, Sheet, TextInput } from './ui'

/** Names what is chosen while that still fits a line, and counts it after. */
export function useScopeSummary(labels: LabelData[], scope: LabelScopeChoice) {
  const t = useT()
  return useMemo(() => {
    const facet = (name: ScopeFacet): string => {
      const chosen = scope[name]
      if (chosen.length === 0) return ''
      if (chosen.length > 2) return t(`scope.${name}.count`, { n: chosen.length })
      return scopeOptions(labels, scope, name)
        .filter((option) => chosen.includes(option.key))
        .map((option) => option.name)
        .join(', ')
    }
    const since = scope.since ? t('scope.sinceDate', { date: scope.since.split('-').reverse().join('/') }) : ''
    return { block: facet('block'), floor: facet('floor'), room: facet('room'), type: facet('type'), since }
  }, [labels, scope, t])
}

/**
 * Chooses which part of the register to print: any number of blocks, floors,
 * rooms and asset types, and how recently the items were recorded.
 */
export default function ScopePicker({
  labels,
  scope,
  onChange,
}: {
  /** Every label of the exercise; the options are taken from these. */
  labels: LabelData[]
  scope: LabelScopeChoice
  onChange: (scope: LabelScopeChoice) => void
}) {
  const t = useT()
  const [open, setOpen] = useState<ScopeFacet | 'since' | null>(null)
  const summary = useScopeSummary(labels, scope)
  const narrowed = Object.values(summary).some(Boolean)

  const choice = (facet: ScopeFacet | 'since') => (
    <button
      key={facet}
      type="button"
      onClick={() => setOpen(facet)}
      aria-haspopup="dialog"
      className={`min-w-0 rounded-xl border px-3 py-2 text-left ${
        summary[facet] ? 'border-brand-600 bg-brand-50' : 'border-slate-300 bg-white'
      }`}
    >
      <span className="block text-[11px] font-semibold text-slate-500">{t(`scope.${facet}`)}</span>
      <span className={`block truncate text-sm font-bold ${summary[facet] ? 'text-brand-800' : 'text-slate-800'}`}>
        {summary[facet] || t(`scope.${facet}.all`)}
      </span>
    </button>
  )

  return (
    <div role="group" aria-label={t('labels.scope')}>
      <div className="mb-1 flex items-center justify-between">
        <span className="field-label mb-0">{t('labels.scope')}</span>
        {narrowed && (
          <button type="button" className="text-xs font-bold text-brand-700" onClick={() => onChange(WHOLE_EXERCISE)}>
            {t('labels.exercise')}
          </button>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {SCOPE_FACETS.map(choice)}
        {choice('since')}
      </div>

      {open && open !== 'since' && (
        <FacetSheet
          key={open}
          facet={open}
          labels={labels}
          scope={scope}
          onChange={(keys) => onChange(changeScope(labels, scope, { [open]: keys }))}
          onClose={() => setOpen(null)}
        />
      )}
      <Sheet open={open === 'since'} onClose={() => setOpen(null)} title={t('scope.since')}>
        <div className="space-y-2">
          {[
            { label: t('scope.since.all'), value: '' },
            { label: t('scope.today'), value: daysAgo(0) },
            { label: t('scope.last7'), value: daysAgo(6) },
            { label: t('scope.last30'), value: daysAgo(29) },
          ].map(({ label, value }) => (
            <button
              key={value}
              type="button"
              aria-pressed={scope.since === value}
              onClick={() => {
                onChange(changeScope(labels, scope, { since: value }))
                setOpen(null)
              }}
              className={`w-full rounded-xl border px-3 py-3 text-left text-sm font-bold ${
                scope.since === value ? 'border-brand-600 bg-brand-50 text-brand-800' : 'border-slate-200 text-slate-800'
              }`}
            >
              {label}
            </button>
          ))}
          <label className="block pt-1">
            <span className="field-label">{t('scope.fromDate')}</span>
            <TextInput
              type="date"
              max={daysAgo(0)}
              value={scope.since}
              onChange={(event) => onChange(changeScope(labels, scope, { since: event.target.value }))}
            />
          </label>
        </div>
      </Sheet>
    </div>
  )
}

function FacetSheet({
  facet,
  labels,
  scope,
  onChange,
  onClose,
}: {
  facet: ScopeFacet
  labels: LabelData[]
  scope: LabelScopeChoice
  onChange: (keys: string[]) => void
  onClose: () => void
}) {
  const t = useT()
  const [query, setQuery] = useState('')
  const options = useMemo(() => scopeOptions(labels, scope, facet), [labels, scope, facet])
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const shown = options.filter((option) => {
    const text = `${option.name} ${option.context}`.toLocaleLowerCase()
    return words.every((word) => text.includes(word))
  })
  const chosen = new Set(scope[facet])

  return (
    <Sheet open onClose={onClose} title={t(`scope.${facet}`)}>
      <div className="space-y-3">
        {options.length > 8 && (
          <TextInput
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('common.search')}
            aria-label={t('common.search')}
          />
        )}
        <div className="flex items-center justify-between gap-3 text-xs">
          <span className="text-slate-500">{t('scope.pickHint')}</span>
          <button
            type="button"
            className="shrink-0 text-xs font-bold text-brand-700"
            onClick={() => onChange(chosen.size > 0 ? [] : shown.map((option) => option.key))}
          >
            {chosen.size > 0 ? t('labels.clearTagSelection') : t('labels.selectAllTags')}
          </button>
        </div>
        <div className="max-h-[50dvh] divide-y divide-slate-100 overflow-y-auto">
          {shown.map((option) => (
            <label key={option.key} className="flex cursor-pointer items-center gap-3 py-2.5">
              <input
                type="checkbox"
                checked={chosen.has(option.key)}
                onChange={() =>
                  onChange(
                    chosen.has(option.key)
                      ? scope[facet].filter((key) => key !== option.key)
                      : [...scope[facet], option.key],
                  )
                }
                className="h-5 w-5 shrink-0 accent-brand-700"
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-slate-800">{option.name}</span>
                {option.context && <span className="block truncate text-[11px] text-slate-500">{option.context}</span>}
              </span>
              <span className="chip shrink-0 bg-slate-100 text-slate-600">{option.count}</span>
            </label>
          ))}
          {shown.length === 0 && <p className="py-4 text-center text-sm text-slate-500">{t('common.noResults')}</p>}
        </div>
        <Button full onClick={onClose}>
          {t('common.done')}
        </Button>
      </div>
    </Sheet>
  )
}
