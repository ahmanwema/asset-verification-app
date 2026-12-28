import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { useT } from '../i18n'
import { readSticker, stickerPath } from '../lib/stickers'
import StickerScanner from './StickerScanner'
import { Button, Card, Field, TextInput } from './ui'

/** Opens what a sticker number stands for, typed or scanned; `scanLabel` leaves only the scan button. */
export default function StickerFind({ exerciseId, prefix, scanLabel }: { exerciseId: string; prefix: string; scanLabel?: string }) {
  const t = useT()
  const navigate = useNavigate()
  const [wanted, setWanted] = useState('')
  const [error, setError] = useState('')
  const [scanning, setScanning] = useState(false)

  /** Opens the page, or says why not. */
  async function find(input: string): Promise<string | null> {
    const read = readSticker(input, prefix)
    if ('error' in read) return t(read.error === 'digit' ? 'stickers.badDigit' : 'stickers.badFormat')
    const path = await stickerPath(exerciseId, read.code)
    if (!path) return t('stickers.unknown', { code: read.code })
    navigate(path)
    return null
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError((await find(wanted)) ?? '')
  }

  return (
    <>
      {scanLabel ? (
        <Button full variant="secondary" onClick={() => setScanning(true)}>{scanLabel}</Button>
      ) : (
        <Card className="p-4">
          <form onSubmit={(event) => void submit(event)} className="space-y-3">
            <Field label={t('stickers.find')} error={error}>
              <TextInput
                value={wanted}
                inputMode="numeric"
                autoComplete="off"
                placeholder={`${prefix}123456`}
                onChange={(e) => {
                  setWanted(e.target.value)
                  setError('')
                }}
              />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Button type="submit">{t('stickers.show')}</Button>
              <Button type="button" variant="secondary" onClick={() => setScanning(true)}>{t('stickers.scan')}</Button>
            </div>
          </form>
        </Card>
      )}
      {scanning && (
        <StickerScanner
          onClose={() => setScanning(false)}
          onRead={async (text) => ('error' in readSticker(text, prefix) ? t('stickers.notOurs', { text: text.slice(0, 40) }) : find(text))}
        />
      )}
    </>
  )
}
