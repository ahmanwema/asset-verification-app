import type { StickerLabel } from './stickers'

/*
 * The print file for the stickers: a PDF of whole sheets, everything drawn as
 * vectors. Written by hand because the page is only rectangles and two lines
 * of text, set in a font every PDF reader and printer already has.
 */

/** Millimetres. */
export const STICKER_SIZES = {
  '30x15': { width: 30, height: 15 },
  '30x10': { width: 30, height: 10 },
} as const
export type StickerSize = keyof typeof STICKER_SIZES

export const SHEETS = {
  metre: { width: 1000, height: 1000, margin: 10 },
  a3: { width: 297, height: 420, margin: 10 },
  a4: { width: 210, height: 297, margin: 10 },
} as const
export type SheetKind = keyof typeof SHEETS

const GAP = 2
/** A QR of ten characters is 21 modules a side and needs 4 blank ones around it. */
const QR_MODULES = 21
const QUIET = 4

export interface SheetGrid {
  columns: number
  rows: number
  perSheet: number
}

export function sheetGrid(kind: SheetKind, size: StickerSize): SheetGrid {
  const sheet = SHEETS[kind]
  const label = STICKER_SIZES[size]
  const fit = (room: number, each: number) => Math.floor((room - 2 * sheet.margin + GAP) / (each + GAP))
  const columns = fit(sheet.width, label.width)
  const rows = fit(sheet.height, label.height)
  return { columns, rows, perSheet: columns * rows }
}

export type SheetCell =
  | { kind: 'sticker'; code: string }
  /** Not for sticking: tells whoever sorts the sheet where a room begins. */
  | { kind: 'room'; title: string; place: string; range: string }

/** One cell per sticker, with a marker before each room. */
export function sheetCells(
  labels: StickerLabel[],
  opts: { nameRooms: boolean; spares?: { title: string; codes: string[] } },
): SheetCell[] {
  const cells: SheetCell[] = []
  const rooms = new Map<string, StickerLabel[]>()
  for (const label of labels) {
    if (!label.sticker) continue
    rooms.set(label.roomId, [...(rooms.get(label.roomId) ?? []), label])
  }
  const section = (codes: string[], title: string, place: string) => {
    cells.push({
      kind: 'room',
      title,
      place,
      range: `${codes.length}: ${codes[0]}${codes.length > 1 ? ` - ${codes[codes.length - 1].slice(-6)}` : ''}`,
    })
    for (const code of codes) cells.push({ kind: 'sticker', code })
  }
  for (const group of rooms.values()) {
    section(
      group.map((label) => label.sticker!.code).sort(),
      opts.nameRooms ? group[0].room : '',
      opts.nameRooms ? [group[0].block, group[0].floor].filter(Boolean).join(', ') : '',
    )
  }
  if (opts.spares?.codes.length) section(opts.spares.codes, opts.spares.title, '')
  return cells
}

/** Helvetica Bold advance widths from the space to the tilde, thousandths of the size. */
const WIDTHS = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
]
function textWidth(text: string): number {
  return [...text].reduce((sum, char) => sum + (WIDTHS[char.charCodeAt(0) - 32] ?? 611), 0) / 1000
}

const n = (value: number) => String(Math.round(value * 1000) / 1000)

/** Text at a baseline, in millimetres from the label's bottom left. */
function text(value: string, x: number, y: number, size: number): string {
  const safe = value.replace(/[^\x20-\x7e\xa0-\xff]/g, '?').replace(/[\\()]/g, '\\$&')
  return `BT /F1 ${n(size)} Tf ${n(x)} ${n(y)} Td (${safe}) Tj ET\n`
}

/** One line made smaller to fit, and cut only when it would become unreadable. */
function fitted(value: string, x: number, y: number, size: number, width: number): string {
  const fits = Math.max(1.4, Math.min(size, width / textWidth(value)))
  let out = value
  // The hair of slack keeps rounding from cutting a line that fits exactly.
  while (textWidth(out) * fits > width + 0.001) out = out.slice(0, -1)
  return text(out, x, y, fits)
}

/** Dark modules as horizontal runs, one unit a module, the origin at the bottom left. */
function qrPath(modules: { size: number; data: ArrayLike<number> }): string {
  let path = ''
  for (let row = 0; row < modules.size; row += 1) {
    for (let column = 0; column < modules.size; column += 1) {
      const start = column
      while (column < modules.size && modules.data[row * modules.size + column]) column += 1
      if (column > start) path += `${start} ${modules.size - 1 - row} ${column - start} 1 re\n`
    }
  }
  return `${path}f\n`
}

type Encoder = (code: string) => { size: number; data: ArrayLike<number> }

function drawSticker(code: string, size: StickerSize, encode: Encoder): string {
  const { width, height } = STICKER_SIZES[size]
  const module = height / (QR_MODULES + 2 * QUIET)
  const quiet = module * QUIET
  const textLeft = height
  const room = width - textLeft - 1
  const letters = code.slice(0, -6)
  const digits = code.slice(-6)
  const fontSize = Math.min(room / textWidth(digits), height * 0.36)
  const centred = (value: string) => textLeft + (room - textWidth(value) * fontSize) / 2
  // Capitals are 0.72 of the size; two lines with a quarter of it between them.
  const cap = fontSize * 0.72
  const bottom = (height - 2 * cap - fontSize * 0.25) / 2
  return (
    `q ${n(module)} 0 0 ${n(module)} ${n(quiet)} ${n(quiet)} cm\n${qrPath(encode(code))}Q\n` +
    text(letters, centred(letters), bottom + cap + fontSize * 0.25, fontSize) +
    text(digits, centred(digits), bottom, fontSize)
  )
}

function drawRoom(cell: Extract<SheetCell, { kind: 'room' }>, size: StickerSize): string {
  const { width, height } = STICKER_SIZES[size]
  const line = (value: string, y: number, fontSize: number) => fitted(value, 1, y, fontSize, width - 2)
  return (
    `0.88 g 0 0 ${width} ${height} re f 0 g\n` +
    (cell.title ? line(cell.title.toUpperCase(), height * 0.66, 3) : '') +
    (cell.place ? line(cell.place, height * 0.4, 2.1) : '') +
    line(cell.range, height * 0.12, 2.1)
  )
}

/** The drawing of each sheet, in PDF operators. */
export async function drawSheets(cells: SheetCell[], kind: SheetKind, size: StickerSize): Promise<string[]> {
  const QRCode = (await import('qrcode')).default
  // Ten characters fit the smallest code even at the strongest error
  // correction, so a scratched sticker still reads.
  const encode: Encoder = (code) => QRCode.create(code, { errorCorrectionLevel: 'H' }).modules
  const sheet = SHEETS[kind]
  const label = STICKER_SIZES[size]
  const grid = sheetGrid(kind, size)
  const pages: string[] = []
  for (let from = 0; from < cells.length; from += grid.perSheet) {
    const parts = [`${n(72 / 25.4)} 0 0 ${n(72 / 25.4)} 0 0 cm\n`]
    cells.slice(from, from + grid.perSheet).forEach((cell, index) => {
      const x = sheet.margin + (index % grid.columns) * (label.width + GAP)
      const top = sheet.margin + Math.floor(index / grid.columns) * (label.height + GAP)
      parts.push(
        `q 1 0 0 1 ${n(x)} ${n(sheet.height - top - label.height)} cm\n`,
        cell.kind === 'sticker' ? drawSticker(cell.code, size, encode) : drawRoom(cell, size),
        // The line to cut along.
        `0.1 w 0.6 G 0 0 ${label.width} ${label.height} re S\nQ\n`,
      )
    })
    pages.push(parts.join(''))
  }
  return pages
}

async function deflate(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null
  const stream = new Response(bytes as unknown as BodyInit).body!.pipeThrough(new CompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** Every character is one byte: text was reduced to Latin-1 when drawn. */
function latin1(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length)
  for (let i = 0; i < value.length; i += 1) bytes[i] = value.charCodeAt(i)
  return bytes
}

export async function stickerPdf(cells: SheetCell[], kind: SheetKind, size: StickerSize): Promise<Blob> {
  const pages = await drawSheets(cells, kind, size)
  const chunks: Uint8Array[] = []
  const offsets: number[] = []
  let length = 0
  const write = (data: string | Uint8Array) => {
    const bytes = typeof data === 'string' ? latin1(data) : data
    chunks.push(bytes)
    length += bytes.length
  }
  const object = (body: string, stream?: Uint8Array) => {
    offsets.push(length)
    write(`${offsets.length} 0 obj\n${body}\n`)
    if (stream) {
      write('stream\n')
      write(stream)
      write('\nendstream\n')
    }
    write('endobj\n')
  }

  const box = `${n((SHEETS[kind].width * 72) / 25.4)} ${n((SHEETS[kind].height * 72) / 25.4)}`
  write('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')
  object('<< /Type /Catalog /Pages 2 0 R >>')
  object(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`)
  object('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
  for (const [i, page] of pages.entries()) {
    object(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${box}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
    )
    const raw = latin1(page)
    const packed = await deflate(raw)
    const data = packed ?? raw
    object(`<< /Length ${data.length}${packed ? ' /Filter /FlateDecode' : ''} >>`, data)
  }
  const xref = length
  write(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`)
  for (const offset of offsets) write(`${String(offset).padStart(10, '0')} 00000 n \n`)
  write(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
  return new Blob(chunks as BlobPart[], { type: 'application/pdf' })
}
