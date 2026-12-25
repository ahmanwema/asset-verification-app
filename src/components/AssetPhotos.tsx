import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/db'
import { useT } from '../i18n'
import type { GroupPhoto, PlacedPhoto } from '../lib/depreciation'
import { photoBlob } from '../lib/photos'
import { ensurePhoto } from '../lib/sync'
import { Sheet } from './ui'

/** A photo's address on this device, fetched from the server once `wanted`. */
function usePhotoUrl(photo: GroupPhoto | undefined, wanted: boolean): { url: string | null; failed: boolean } {
  const [failed, setFailed] = useState(false)
  const photoId = photo?.photoId
  const entryId = photo?.entryId
  const stored = useLiveQuery(
    async () => (photoId && wanted ? (await db.photos.get(photoId)) ?? null : undefined),
    [photoId, wanted],
  )

  useEffect(() => {
    if (!photoId || !entryId || !wanted || stored !== null) return
    let cancelled = false
    setFailed(false)
    void ensurePhoto(photoId, entryId).then((ok) => {
      if (!cancelled && !ok) setFailed(true)
    })
    return () => {
      cancelled = true
    }
  }, [photoId, entryId, wanted, stored])

  const url = useMemo(() => (stored ? URL.createObjectURL(photoBlob(stored)) : null), [stored])
  useEffect(() => () => {
    if (url) URL.revokeObjectURL(url)
  }, [url])
  return { url, failed }
}

/**
 * One small photo, fetched only when it scrolls into view: a long list would
 * otherwise pull hundreds of images up front.
 */
export function PhotoThumb({ photo, alt, className, onOpen }: { photo?: GroupPhoto; alt: string; className: string; onOpen?: () => void }) {
  const t = useT()
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const photoId = photo?.photoId

  useEffect(() => {
    if (!photoId) return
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
  }, [photoId])

  const { url, failed } = usePhotoUrl(photo, visible)
  const box = `flex shrink-0 items-center justify-center overflow-hidden rounded-xl ${className}`
  if (!photo) {
    return (
      <div className={`${box} border-2 border-dashed border-slate-200 bg-slate-50 p-1 text-center text-[11px] font-semibold text-slate-400`}>
        {t('costTypes.noPhotoTaken')}
      </div>
    )
  }
  const image = url && <img src={url} alt={alt} className="h-full w-full object-contain" />
  return (
    <div ref={ref} className={`${box} bg-slate-100`}>
      {image ? (
        onOpen ? (
          <button type="button" onClick={onOpen} className="h-full w-full" aria-label={t('photos.view', { name: alt })}>{image}</button>
        ) : (
          image
        )
      ) : (
        <span className="p-1 text-center text-[11px] text-slate-400">{failed ? t('costTypes.photoUnavailable') : t('common.loading')}</span>
      )}
    </div>
  )
}

function Slide({ photo, alt, wanted, height, onOpen }: { photo: PlacedPhoto; alt: string; wanted: boolean; height: string; onOpen?: () => void }) {
  const t = useT()
  const { url, failed } = usePhotoUrl(photo, wanted)
  const image = url && <img src={url} alt={alt} className="h-full w-full object-contain" draggable={false} />
  return (
    <div className={`flex w-full shrink-0 snap-center items-center justify-center bg-slate-100 ${height}`}>
      {!image ? (
        <span className="p-4 text-center text-xs text-slate-500">{failed ? t('costTypes.photoUnavailable') : t('common.loading')}</span>
      ) : onOpen ? (
        <button type="button" onClick={onOpen} className="h-full w-full" aria-label={t('photos.view', { name: alt })}>{image}</button>
      ) : (
        // The browser's own viewer is where a serial number can be zoomed into.
        <a href={url} target="_blank" rel="noreferrer" className="h-full w-full" aria-label={t('photos.fullSize')}>{image}</a>
      )}
    </div>
  )
}

/**
 * Photos side by side: swiped on a phone, stepped with the arrows elsewhere.
 * Only the photo in view and its neighbours are fetched.
 */
export function PhotoCarousel({
  photos,
  alt,
  start = 0,
  height = 'h-64 sm:h-80',
  onOpen,
  footer,
}: {
  photos: PlacedPhoto[]
  alt: string
  start?: number
  height?: string
  onOpen?: (index: number) => void
  /** Drawn under the caption, for the photo in view. */
  footer?: (photo: PlacedPhoto) => ReactNode
}) {
  const t = useT()
  const strip = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState(start)
  const index = Math.min(at, photos.length - 1)

  useEffect(() => {
    if (strip.current) strip.current.scrollLeft = start * strip.current.clientWidth
  }, [start])

  if (photos.length === 0) return null

  function go(next: number) {
    setAt(next)
    strip.current?.scrollTo?.({ left: next * strip.current.clientWidth, behavior: 'smooth' })
  }

  const photo = photos[index]
  const arrow = 'absolute top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-2xl leading-none text-slate-800 shadow disabled:opacity-30'
  return (
    <div role="group" aria-label={t('photos.of', { name: alt })}>
      <div className="relative overflow-hidden rounded-xl">
        <div
          ref={strip}
          className="flex snap-x snap-mandatory overflow-x-auto"
          onScroll={(event) => {
            const { scrollLeft, clientWidth } = event.currentTarget
            if (clientWidth > 0) setAt(Math.round(scrollLeft / clientWidth))
          }}
        >
          {photos.map((item, i) => (
            <Slide
              key={item.photoId}
              photo={item}
              alt={`${alt}, ${item.room}`}
              wanted={Math.abs(i - index) <= 1}
              height={height}
              onOpen={onOpen && (() => onOpen(i))}
            />
          ))}
        </div>
        {photos.length > 1 && (
          <>
            <button type="button" className={`${arrow} left-2`} disabled={index === 0} onClick={() => go(index - 1)} aria-label={t('photos.previous')}>‹</button>
            <button type="button" className={`${arrow} right-2`} disabled={index === photos.length - 1} onClick={() => go(index + 1)} aria-label={t('photos.next')}>›</button>
          </>
        )}
        <span className="absolute bottom-2 right-2 rounded-full bg-slate-900/75 px-2 py-0.5 text-xs font-bold text-white" aria-live="polite">
          {index + 1} / {photos.length}
        </span>
      </div>
      <p className="mt-2 text-sm font-semibold text-slate-800">
        {[photo.room, photo.floor].filter(Boolean).join(' · ')}{' '}
        <span className="font-normal text-slate-500">({t('photos.itemsHere', { n: photo.count })})</span>
      </p>
      {footer?.(photo)}
    </div>
  )
}

/** The same photos over the whole page. */
export function PhotoViewer({ photos, alt, start, onClose }: { photos: PlacedPhoto[]; alt: string; start: number | null; onClose: () => void }) {
  const t = useT()
  return (
    <Sheet open={start !== null} onClose={onClose} title={alt}>
      <PhotoCarousel photos={photos} alt={alt} start={start ?? 0} height="h-[60vh]" />
      <p className="mt-1 text-xs text-slate-500">{t('photos.zoomHint')}</p>
    </Sheet>
  )
}
