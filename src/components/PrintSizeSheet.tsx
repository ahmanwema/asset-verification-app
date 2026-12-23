import { useState } from 'react'
import { LABEL_SIZES } from '../lib/label-size'
import { printLabels, type LabelSheet } from '../lib/labels'
import { useT } from '../i18n'
import type { LabelSize } from '../types'
import { Sheet } from './ui'

/** Outline of each label at a common scale, so the sizes compare at a glance. */
const OUTLINE: Record<LabelSize, string> = {
  large: 'h-[30px] w-[50px]',
  small: 'h-[15px] w-[40px]',
  mini: 'h-[12px] w-[28px]',
  cable: 'h-[12px] w-[72px]',
}

/**
 * Asks for the label size, then prints. Opened by every print button, so the
 * size is decided for the labels in hand: one size for all of them, or each
 * item in its own.
 */
export default function PrintSizeSheet({
  sheet,
  onClose,
  onBlocked,
}: {
  /** The labels waiting to be printed; null keeps the sheet closed. */
  sheet: LabelSheet | null
  onClose: () => void
  /** The browser refused the print window. */
  onBlocked: () => void
}) {
  const t = useT()
  const [busy, setBusy] = useState(false)

  async function print(size: LabelSize | null) {
    if (!sheet || busy) return
    setBusy(true)
    try {
      const labels = size ? sheet.labels.map((label) => ({ ...label, size })) : sheet.labels
      const ok = await printLabels({ ...sheet, labels })
      if (!ok) onBlocked()
      onClose()
    } finally {
      setBusy(false)
    }
  }

  const option = 'flex w-full items-center gap-3 rounded-xl border border-slate-200 px-3 py-3 text-left hover:bg-brand-50 active:bg-brand-100 disabled:opacity-50'

  return (
    <Sheet open={Boolean(sheet)} onClose={onClose} title={t('labels.chooseSize')}>
      <p className="mb-3 text-sm text-slate-600">
        {busy ? t('common.loading') : t('labels.chooseSizeHint', { n: sheet?.labels.length ?? 0 })}
      </p>
      <div className="space-y-2">
        {LABEL_SIZES.map((size) => (
          <button key={size} type="button" className={option} disabled={busy} onClick={() => void print(size)}>
            <span className="flex w-20 shrink-0 justify-center" aria-hidden="true">
              <span className={`${OUTLINE[size]} rounded-sm border-2 border-brand-700 bg-white`} />
            </span>
            <span className="text-sm font-bold text-slate-800">{t(`labels.size.${size}`)}</span>
          </button>
        ))}
        <button type="button" className={option} disabled={busy} onClick={() => void print(null)}>
          <span>
            <span className="block text-sm font-bold text-slate-800">{t('labels.sizeAuto')}</span>
            <span className="block text-xs text-slate-500">{t('labels.sizeAutoHint')}</span>
          </span>
        </button>
      </div>
    </Sheet>
  )
}
