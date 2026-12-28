import { useState } from 'react'
import { syncNow } from '../lib/sync'
import { sheetCells, sheetGrid, stickerPdf, type SheetKind, type StickerSize } from '../lib/sticker-sheet'
import type { StickerLabel } from '../lib/stickers'
import type { Sticker } from '../types'
import { useT } from '../i18n'
import { Button, Card, Field, Select } from './ui'

/** Makes the print file for these labels: whole sheets, one PDF page each. */
export default function StickerPrint({
  labels,
  name,
  defaultSheet,
  spares = [],
}: {
  labels: StickerLabel[]
  name: string
  defaultSheet: SheetKind
  /** Numbers without an asset, printed after the rooms. */
  spares?: Sticker[]
}) {
  const t = useT()
  const [which, setWhich] = useState<'all' | 'left' | 'spares'>('all')
  const [size, setSize] = useState<StickerSize>('30x15')
  const [sheet, setSheet] = useState<SheetKind>(defaultSheet)
  const [nameRooms, setNameRooms] = useState(true)
  const [busy, setBusy] = useState(false)

  const chosen = which === 'spares' ? [] : labels.filter((label) => label.sticker && (which === 'all' || !label.sticker.attachedAt))
  // Reprinting what is not stuck on yet must not print the spares a second time.
  const extra = which === 'left' ? [] : spares
  const count = chosen.length + extra.length
  // Until the server has a number, another device could still be given it.
  const unsent = [...chosen.map((label) => label.sticker!), ...extra].filter((sticker) => sticker.syncStatus === 'pending' && !sticker.attachedAt).length
  const cells = sheetCells(chosen, { nameRooms, spares: { title: t('spares.title'), codes: extra.map((sticker) => sticker.code) } })
  const { perSheet } = sheetGrid(sheet, size)

  async function run(action: () => Promise<unknown>) {
    setBusy(true)
    try {
      await action()
    } finally {
      setBusy(false)
    }
  }

  async function download() {
    const url = URL.createObjectURL(await stickerPdf(cells, sheet, size))
    const link = document.createElement('a')
    link.href = url
    link.download = `${name.replace(/[^\w-]+/g, '-')}-${size}mm-${sheet === 'metre' ? '1m' : 'A4'}.pdf`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }

  return (
    <Card className="space-y-3 p-4">
      <h2 className="font-bold text-slate-900">{t('stickers.print')}</h2>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('stickers.what')}>
          <Select value={which} onChange={(e) => setWhich(e.target.value as typeof which)}>
            <option value="all">{t('stickers.printAll')}</option>
            <option value="left">{t('stickers.printLeft')}</option>
            {spares.length > 0 && <option value="spares">{t('spares.printOnly', { n: spares.length })}</option>}
          </Select>
        </Field>
        <Field label={t('stickers.size')}>
          <Select value={size} onChange={(e) => setSize(e.target.value as StickerSize)}>
            <option value="30x15">1.5 cm × 3 cm</option>
            <option value="30x10">1 cm × 3 cm</option>
          </Select>
        </Field>
        <Field label={t('stickers.sheet')}>
          <Select value={sheet} onChange={(e) => setSheet(e.target.value as SheetKind)}>
            <option value="metre">{t('stickers.sheet.metre')}</option>
            <option value="a3">{t('stickers.sheet.a3')}</option>
            <option value="a4">{t('stickers.sheet.a4')}</option>
          </Select>
        </Field>
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" className="h-5 w-5" checked={nameRooms} onChange={(e) => setNameRooms(e.target.checked)} />
        {t('stickers.nameRooms')}
      </label>
      {size === '30x10' && <p className="text-sm text-amber-700">{t('stickers.sizeWarning')}</p>}
      <p className="text-sm text-slate-600">
        {count === 0
          ? t('stickers.nothing')
          : t('stickers.sheetCount', {
              n: count,
              rooms: cells.length - count,
              sheets: Math.ceil(cells.length / perSheet),
              per: perSheet,
            })}
      </p>
      {unsent > 0 ? (
        <>
          <p className="text-sm font-semibold text-amber-700">{t('stickers.waitSync', { n: unsent })}</p>
          <Button full variant="secondary" disabled={busy} onClick={() => void run(syncNow)}>
            {busy ? t('common.loading') : t('stickers.syncNow')}
          </Button>
        </>
      ) : (
        <Button full disabled={busy || count === 0} onClick={() => void run(download)}>
          {busy ? t('stickers.preparing') : t('stickers.download')}
        </Button>
      )}
    </Card>
  )
}
