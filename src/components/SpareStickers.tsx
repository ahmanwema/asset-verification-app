import { useState } from 'react'
import { useT } from '../i18n'
import { Button, Card, Field, TextInput } from './ui'

const MOST = 2000

/** How many spares there are, and for an administrator the way to add more. */
export default function SpareStickers({
  free,
  used,
  room,
  busy,
  error,
  onAdd,
}: {
  free: number
  used: number
  /** Places left empty on the last 1 m sheet. */
  room: number
  busy: boolean
  error: string
  onAdd?: (count: number) => void
}) {
  const t = useT()
  const [typed, setTyped] = useState<string | null>(null)
  const first = free + used === 0
  const value = typed ?? (first && room > 0 ? String(room) : '')
  const count = Number(value)
  const valid = Number.isInteger(count) && count >= 1 && count <= MOST

  return (
    <Card className="space-y-3 p-4">
      <h2 className="font-bold text-slate-900">{t('spares.title')}</h2>
      <p className="text-sm text-slate-600">{t('spares.intro')}</p>
      {!first && <p className="text-sm font-semibold text-slate-900">{t('spares.count', { free, used })}</p>}
      {onAdd && (
        <>
          <Field label={t('spares.howMany')} hint={room > 0 ? t('spares.fill', { n: room }) : undefined} error={error}>
            <TextInput type="number" min="1" max={MOST} value={value} onChange={(e) => setTyped(e.target.value)} />
          </Field>
          <Button
            full
            variant="secondary"
            disabled={busy || !valid}
            onClick={() => {
              onAdd(count)
              setTyped('')
            }}
          >
            {busy ? t('stickers.assigning') : valid ? t('spares.add', { n: count }) : t('common.add')}
          </Button>
        </>
      )}
    </Card>
  )
}
