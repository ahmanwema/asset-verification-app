import { useEffect, useRef, useState } from 'react'
import { useT } from '../i18n'
import { Button, Sheet } from './ui'

interface Detector {
  detect: (source: HTMLVideoElement) => Promise<Array<{ rawValue: string }>>
}

/** Reads one frame. Android's own reader is used where there is one; iPhones and computers have none. */
async function frameReader(): Promise<(video: HTMLVideoElement) => Promise<string | undefined>> {
  const Native = (window as unknown as { BarcodeDetector?: new (opts: { formats: string[] }) => Detector }).BarcodeDetector
  if (Native) {
    try {
      const detector = new Native({ formats: ['qr_code'] })
      return async (video) => (await detector.detect(video))[0]?.rawValue
    } catch {
      /* Present but without QR support: read the pixels instead. */
    }
  }
  const jsQR = (await import('jsqr')).default
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  return async (video) => {
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    context.drawImage(video, 0, 0)
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height)
    return jsQR(data, width, height, { inversionAttempts: 'dontInvert' })?.data
  }
}

/**
 * The camera, until it sees a QR that `onRead` accepts by returning null. Any
 * text it returns is shown as a complaint; an empty one just looks on, which is
 * how several are read in a row, with `note` telling how far that is.
 */
export default function StickerScanner({ onRead, onClose, note }: { onRead: (text: string) => Promise<string | null>; onClose: () => void; note?: string }) {
  const t = useT()
  const video = useRef<HTMLVideoElement>(null)
  const read = useRef(onRead)
  read.current = onRead
  const [message, setMessage] = useState('')

  useEffect(() => {
    let stopped = false
    let stream: MediaStream | undefined
    let timer = 0

    async function start() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
        })
        if (stopped || !video.current) {
          stream.getTracks().forEach((track) => track.stop())
          return
        }
        video.current.srcObject = stream
        await video.current.play()
        const readFrame = await frameReader()
        const look = async () => {
          if (stopped) return
          const text = video.current?.videoWidth ? await readFrame(video.current).catch(() => undefined) : undefined
          if (stopped) return
          if (text) {
            const complaint = await read.current(text)
            if (complaint === null || stopped) return
            setMessage(complaint)
          }
          timer = window.setTimeout(() => void look(), 150)
        }
        void look()
      } catch {
        if (!stopped) setMessage(t('stickers.noCamera'))
      }
    }
    void start()
    return () => {
      stopped = true
      window.clearTimeout(timer)
      stream?.getTracks().forEach((track) => track.stop())
    }
    // The camera starts once; a change of language must not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <Sheet open onClose={onClose} title={t('stickers.scan')}>
      <video ref={video} muted playsInline className="h-[50vh] w-full rounded-xl bg-slate-900 object-cover" />
      <p className="mt-2 text-sm text-slate-600">{t('stickers.scanHint')}</p>
      {note && <p className="mt-1 text-sm font-semibold text-emerald-700" role="status">{note}</p>}
      {message && <p className="mt-1 text-sm font-semibold text-red-600" role="alert">{message}</p>}
      {note && <Button full className="mt-3" onClick={onClose}>{t('spares.scanDone')}</Button>}
    </Sheet>
  )
}
