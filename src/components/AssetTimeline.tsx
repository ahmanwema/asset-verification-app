import type { ReactNode } from 'react'
import { useT } from '../i18n'
import type { StringKey } from '../i18n/strings'
import type { TimelineItem } from '../lib/asset-events'
import type { AssetEvent, Custodian } from '../types'

type T = (key: StringKey, vars?: Record<string, string | number>) => string

export interface EventNames {
  room: (id?: string) => string
  person: (id: string) => string
}

export function custodianText(custodian?: Custodian): string {
  return [custodian?.name, custodian?.title, custodian?.phone].filter(Boolean).join(' · ')
}

/** One event as a sentence, and the details that go under it. */
export function describeEvent(event: AssetEvent, t: T, names: EventNames): { title: string; details: string[] } {
  const details: string[] = []
  let title = ''
  if (event.kind === 'registered') {
    title = event.roomId ? t('ev.registeredIn', { room: names.room(event.roomId) }) : t('ev.registered')
  } else if (event.kind === 'moved') {
    title = t(event.correction ? 'ev.corrected' : 'ev.moved', {
      from: names.room(event.fromRoomId),
      to: names.room(event.toRoomId),
    })
  } else if (event.kind === 'custodian') {
    const room = names.room(event.roomId)
    title = event.custodian
      ? t(event.tagNumber ? 'ev.gotCustodian' : 'ev.roomGotCustodian', { name: custodianText(event.custodian), room })
      : t(event.tagNumber ? 'ev.lostCustodian' : 'ev.roomLostCustodian', { room })
  } else if (event.kind === 'condition') {
    title = t(`ev.cause.${event.cause ?? 'other'}`)
    const to = t(`condition.${event.toCondition ?? 'G'}`)
    details.push(
      event.fromCondition && event.fromCondition !== event.toCondition
        ? `${t(`condition.${event.fromCondition}`)} → ${to}`
        : to,
    )
  } else if (event.kind === 'disposed') {
    title = t(`ev.method.${event.method ?? 'other'}`)
    if (event.recipient) details.push(t('ev.toWhom', { name: event.recipient }))
    if (event.proceeds) details.push(`TZS ${event.proceeds.toLocaleString('en-TZ')}`)
    if (event.reference) details.push(t('ev.referenceIs', { ref: event.reference }))
  } else {
    title = event.roomId ? t('ev.restored', { room: names.room(event.roomId) }) : t('ev.restoredBuilding')
  }
  if (event.approvedBy) details.push(t('ev.approvedByIs', { name: event.approvedBy }))
  if (event.note) details.push(event.note)
  return { title, details }
}

const DOT: Record<AssetEvent['kind'], string> = {
  registered: 'border-slate-400',
  moved: 'border-sky-400',
  custodian: 'border-brand-500',
  condition: 'border-amber-400',
  disposed: 'border-red-500',
  restored: 'border-emerald-500',
}

export function EventRow({ item, names, children }: { item: TimelineItem; names: EventNames; children?: ReactNode }) {
  const t = useT()
  const { event, custodianThere } = item
  const { title, details } = describeEvent(event, t, names)
  return (
    <li className={`border-l-4 pl-3 ${DOT[event.kind]}`}>
      <p className="text-[11px] font-bold tabular-nums text-slate-500">{event.date}</p>
      {children}
      <p className="text-sm font-semibold text-slate-900">{title}</p>
      {custodianThere && (
        <p className="text-xs text-slate-600">{t('ev.nowUnder', { name: custodianText(custodianThere) })}</p>
      )}
      {details.map((detail, index) => (
        <p key={index} className="text-xs text-slate-600">{detail}</p>
      ))}
      <p className="text-[11px] text-slate-400">
        {t('ev.writtenBy', { name: names.person(event.actorId), when: new Date(event.createdAt).toLocaleString() })}
      </p>
    </li>
  )
}
