import type { StickerLabel } from './stickers'

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** The room's list on paper: what is stuck on already, and what still has to be. */
export function roomListHtml(
  groups: StickerLabel[][],
  words: { attached: string; asset: string; number: string; tags: string; serial: string; progress: string },
): string {
  const [{ room, block, floor }] = groups[0]
  const place = [block, floor].filter(Boolean).join(' · ')
  const rows = groups.map((group) => {
    // Items told apart by a serial number need a line each; the rest share one.
    const lines = group.some((label) => label.serial) ? group.map((label) => [label]) : [group]
    return lines
      .map((line) => {
        const [first] = line
        const tags = line.length > 1 ? `${first.tag} … ${line[line.length - 1].tag}` : first.tag
        const done = line.filter((label) => label.sticker?.attachedAt).length
        // Where only some of a line are done, each number says which.
        const partly = done > 0 && done < line.length
        const codes = line
          .map((label) => `<span>${partly ? (label.sticker?.attachedAt ? '☑ ' : '☐ ') : ''}${escapeHtml(label.sticker?.code ?? '—')}</span>`)
          .join(' ')
        return `<tr${done === line.length ? ' class="done"' : ''}><td class="codes">${codes}</td><td><b>${escapeHtml(first.description)}</b> (${line.length})<br><small>${escapeHtml([first.brand, first.model].filter(Boolean).join(' '))}</small></td><td>${escapeHtml(first.serial)}</td><td><small>${escapeHtml(tags)}</small></td><td class="tick">${partly ? `${done}/${line.length}` : done ? '☑' : '☐'}</td></tr>`
      })
      .join('')
  })
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(room)}</title><style>
  @page { size: A4; margin: 12mm; }
  body { font: 10pt system-ui, "Segoe UI", sans-serif; color: #000; }
  h1 { font-size: 16pt; margin: 0; } p { margin: 1mm 0 4mm; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 0.2mm solid #888; padding: 1.5mm 2mm; text-align: left; vertical-align: top; }
  tr { break-inside: avoid; } thead { display: table-header-group; }
  .codes { width: 45%; font-family: ui-monospace, Consolas, monospace; font-weight: 700; }
  .codes span { display: inline-block; margin-right: 3mm; }
  .tick { text-align: center; font-size: 14pt; }
  .done td { background: #e3f4ea; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
</style></head><body><h1>${escapeHtml(room)}</h1><p>${escapeHtml(place)}<br><b>${escapeHtml(words.progress)}</b></p>
<table><thead><tr><th>${escapeHtml(words.number)}</th><th>${escapeHtml(words.asset)}</th><th>${escapeHtml(words.serial)}</th><th>${escapeHtml(words.tags)}</th><th>${escapeHtml(words.attached)}</th></tr></thead><tbody>${rows.join('')}</tbody></table>
<script>window.addEventListener('load', function () { window.print() })</script></body></html>`
}
