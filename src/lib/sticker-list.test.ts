import { expect, it } from 'vitest'
import { roomListHtml } from './sticker-list'
import type { StickerLabel } from './stickers'

const label = (code: string, description: string, attachedAt?: number, serial = '') =>
  ({ tag: `T-${code}`, description, brand: '', model: '', serial, room: 'Office', block: 'A', floor: '1', sticker: { code, attachedAt } }) as unknown as StickerLabel
const words = { attached: 'Stuck on', asset: 'Name', number: 'Number', tags: 'Tags', serial: 'Serial', progress: '4 of 7 stuck on' }

it('prints which numbers are stuck on and which are not', () => {
  const html = roomListHtml([
    [label('S1', 'Fan', 1)],
    [label('S2', 'Mouse')],
    [label('S3', 'Chair', 1), label('S4', 'Chair')],
    [label('S5', 'Desk', 1), label('S6', 'Desk', 1)],
    [label('S7', 'Radio', undefined, 'X9')],
  ], words)
  const rows = html.split('<tbody>')[1].split('</tr>').slice(0, 5)
  expect(rows.map((row) => /class="tick">([^<]*)/.exec(row)![1])).toEqual(['☑', '☐', '1/2', '☑', '☐'])
  expect(rows.map((row) => row.includes('class="done"'))).toEqual([true, false, false, true, false])
  expect(rows[2]).toContain('☑ S3')
  expect(rows[2]).toContain('☐ S4')
  expect(html).toContain('4 of 7 stuck on')
})
