import { useState } from 'react'
import { syncNow } from '../lib/sync'
import { sheetCells, sheetGrid, stickerPdf, type SheetKind, type StickerSize } from '../lib/sticker-sheet'
import type { StickerLabel } from '../lib/stickers'
import { useT } from '../i18n'
import { Button, Card, Field, Select } from './ui'

/** Makes the print file for these labels: whole sheets, one PDF page each. */
export default function StickerPrint({ labels, name, defaultSheet }: { labels: StickerLabel[]; name: string; defaultSheet: SheetKind }) {
  const t = useT()
  const [which, setWhich] = useState<'all' | 'left'>('all')
  const [size, setSize] = useState<StickerSize>('30x15')
  const [sheet, setSheet] = useState<SheetKind>(defaultSheet)
  const [nameRooms, setNameRooms] = useState(true)
  const [busy, setBusy] = useState(false)

  const chosen = labels.filter((label) => label.sticker && (which === 'all' || !label.sticker.attachedAt))
  // Until the server has a number, another device could still be given it.
  const unsent = chosen.filter((label) => label.sticker!.syncStatus === 'pending' && !label.sticker!.attachedAt).length
  const cells = sheetCells(chosen, { nameRooms })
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
          <Select value={which} onChange={(e) => setWhich(e.target.value as 'all' | 'left')}>
            <option value="all">{t('stickers.printAll')}</option>
            <option value="left">{t('stickers.printLeft')}</option>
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
        {chosen.length === 0
          ? t('stickers.nothing')
          : t('stickers.sheetCount', {
              n: chosen.length,
              rooms: cells.length - chosen.length,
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
        <Button full disabled={busy || chosen.length === 0} onClick={() => void run(download)}>
          {busy ? t('stickers.preparing') : t('stickers.download')}
        </Button>
      )}
    </Card>
  )
}
