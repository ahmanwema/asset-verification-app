import { useState } from 'react'
import { setLabelsPrinted } from '../lib/label-prints'
import { LABEL_SIZES } from '../lib/label-size'
import { printLabels, type LabelData, type LabelSheet } from '../lib/labels'
import { useT } from '../i18n'
import { useSession } from '../state/session'
import type { LabelSize } from '../types'
import { Button, Sheet } from './ui'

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
 *
 * A browser never says whether paper came out, so afterwards it asks, and only
 * a yes marks the labels as printed.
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
  const { canEdit } = useSession()
  const [busy, setBusy] = useState(false)
  /** Chosen while some labels are printed and some are not: print every one. */
  const [everyLabel, setEveryLabel] = useState(false)
  /** Labels sent to the printer, waiting to hear whether they came out. */
  const [sent, setSent] = useState<LabelData[] | null>(null)

  const all = sheet?.labels ?? []
  const unprinted = all.filter((label) => !label.printedAt)
  const mixed = unprinted.length > 0 && unprinted.length < all.length
  const chosen = mixed && !everyLabel ? unprinted : all
  const oneRoom = all.length > 0 && all.every((label) => label.roomId === all[0].roomId)

  function close() {
    setSent(null)
    setEveryLabel(false)
    onClose()
  }

  async function mark(labels: LabelData[], printed: boolean) {
    if (busy) return
    setBusy(true)
    try {
      await setLabelsPrinted(labels, printed)
      close()
    } finally {
      setBusy(false)
    }
  }

  async function print(size: LabelSize | null) {
    if (!sheet || busy) return
    setBusy(true)
    try {
      const labels = size ? chosen.map((label) => ({ ...label, size })) : chosen
      const ok = await printLabels({ ...sheet, labels })
      if (!ok) onBlocked()
      // Read-only accounts cannot save the answer, so they are not asked.
      if (ok && canEdit) setSent(chosen)
      else close()
    } finally {
      setBusy(false)
    }
  }

  const option = 'flex w-full items-center gap-3 rounded-xl border border-slate-200 px-3 py-3 text-left hover:bg-brand-50 active:bg-brand-100 disabled:opacity-50'

  if (sheet && sent) {
    return (
      <Sheet open onClose={close} title={t('labels.cameOutTitle')}>
        <p className="mb-4 text-sm text-slate-600">{t('labels.cameOutHint', { n: sent.length })}</p>
        <div className="flex gap-2">
          <Button variant="secondary" full onClick={close} disabled={busy}>
            {t('common.no')}
          </Button>
          <Button full onClick={() => void mark(sent, true)} disabled={busy}>
            {t('common.yes')}
          </Button>
        </div>
      </Sheet>
    )
  }

  return (
    <Sheet open={Boolean(sheet)} onClose={close} title={t('labels.chooseSize')}>
      {mixed && (
        <div className="mb-3 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
          {[false, true].map((every) => (
            <button
              key={String(every)}
              type="button"
              aria-pressed={everyLabel === every}
              onClick={() => setEveryLabel(every)}
              disabled={busy}
              className={`rounded-lg px-2 py-2 text-sm font-bold ${
                everyLabel === every ? 'bg-white text-brand-800 shadow-sm' : 'text-slate-500'
              }`}
            >
              {every ? t('labels.everyLabel', { n: all.length }) : t('labels.onlyUnprinted', { n: unprinted.length })}
            </button>
          ))}
        </div>
      )}
      <p className="mb-3 text-sm text-slate-600">
        {busy ? t('common.loading') : t('labels.chooseSizeHint', { n: chosen.length })}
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
      {canEdit && oneRoom && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void mark(all, unprinted.length > 0)}
          className="mt-3 w-full border-t border-slate-200 px-3 pb-1 pt-3 text-left disabled:opacity-50"
        >
          <span className="block text-sm font-bold text-brand-700">
            {unprinted.length > 0 ? t('labels.roomAlreadyPrinted') : t('labels.roomNotPrinted')}
          </span>
          <span className="block text-xs text-slate-500">
            {t(unprinted.length > 0 ? 'labels.roomAlreadyPrintedHint' : 'labels.roomNotPrintedHint', { n: all.length })}
          </span>
        </button>
      )}
    </Sheet>
  )
}
