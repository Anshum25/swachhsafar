// Report exports. A report is described once as a grid — { title, subtitle, head: [[cell]], body: [[cell]],
// landscape } where a cell is a string/number or { content, rowSpan, colSpan, tone } (tone: 'bad' | 'mark') —
// and the same grid is drawn on screen, written to a real .xlsx workbook (merged cells, bold header, borders)
// and to a real PDF (jsPDF + autotable). Files are saved through the Android app's SwachhFiles plugin (into
// Downloads, then opened), or downloaded by the browser.
import { isNativeApp } from '../security/native.js';

export const cellOf = (c) => (c != null && typeof c === 'object' ? c : { content: c });
// The photos of a cell: `photo` (one media id) or `photos` (several, drawn side by side).
export const cellPhotos = (c) => {
  const x = cellOf(c);
  return x.photos?.filter(Boolean) ?? (x.photo ? [x.photo] : []);
};
const text = (c) => {
  const v = cellOf(c).content;
  return v == null ? '' : String(v);
};

// ---- placement: where every cell lands once row/col spans are taken into account ----------------------

export function place(rows) {
  const taken = new Set();
  const out = [];
  rows.forEach((row, r) => {
    let col = 0;
    row.forEach((raw) => {
      while (taken.has(`${r}:${col}`)) col += 1;
      const cell = cellOf(raw);
      const rs = cell.rowSpan ?? 1;
      const cs = cell.colSpan ?? 1;
      for (let i = 0; i < rs; i += 1) for (let j = 0; j < cs; j += 1) taken.add(`${r + i}:${col + j}`);
      out.push({ r, c: col, rs, cs, cell });
      col += cs;
    });
  });
  return out;
}

// ---- XLSX ------------------------------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// A stored (uncompressed) zip: every spreadsheet program reads it, and it needs no library.
export function zip(files) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBytes = enc.encode(name);
    const body = typeof data === 'string' ? enc.encode(data) : data;
    const crc = crc32(body);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, body.length, true);
    local.setUint32(22, body.length, true);
    local.setUint16(26, nameBytes.length, true);
    parts.push(new Uint8Array(local.buffer), nameBytes, body);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, body.length, true);
    cd.setUint32(24, body.length, true);
    cd.setUint16(28, nameBytes.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), nameBytes);
    offset += 30 + nameBytes.length + body.length;
  }
  const cdSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  // XML 1.0 forbids most control characters.
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const colName = (i) => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};
// Styles (cellXfs index): 0 plain, 1 title, 2 header, 3 bordered, 4 bordered red, 5 bordered highlighted.
const STYLE = { title: 1, head: 2, cell: 3, bad: 4, mark: 5 };
const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="4"><font><sz val="10"/><name val="Calibri"/></font><font><b/><sz val="12"/><name val="Calibri"/></font><font><b/><sz val="10"/><name val="Calibri"/></font><font><sz val="10"/><color rgb="FFDC2626"/><name val="Calibri"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFEF08A"/></patternFill></fill></fills>
<borders count="2"><border/><border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/></border></borders>
<cellStyleXfs count="1"><xf/></cellStyleXfs>
<cellXfs count="6"><xf/><xf fontId="1" applyFont="1"/><xf fontId="2" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf borderId="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf fontId="3" borderId="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf><xf fillId="3" borderId="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf></cellXfs>
</styleSheet>`;

// grid.header: the division's custom report header (Master Data > Report header), one row per line.
export const headerLines = (grid) => String(grid.header ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

function sheetXml(grid) {
  const header = [...headerLines(grid), grid.title, grid.subtitle].filter(Boolean);
  const top = header.length ? header.length + 1 : 0;
  const width = Math.max(1, ...place(grid.head).map((p) => p.c + p.cs), ...place(grid.body).map((p) => p.c + p.cs));
  const cells = new Map(); // "r:c" -> xml
  const merges = [];
  const widths = new Array(width).fill(8);
  const put = (r, c, cell, style) => {
    const ref = `${colName(c)}${r + 1}`;
    const v = cell.content;
    const st = cell.tone ? STYLE[cell.tone] : style;
    cells.set(`${r}:${c}`, typeof v === 'number' && Number.isFinite(v)
      ? `<c r="${ref}" s="${st}"><v>${v}</v></c>`
      : `<c r="${ref}" s="${st}" t="inlineStr"><is><t xml:space="preserve">${esc(v == null ? '' : String(v))}</t></is></c>`);
  };
  header.forEach((t, i) => {
    put(i, 0, { content: t }, STYLE.title);
    if (width > 1) merges.push(`A${i + 1}:${colName(width - 1)}${i + 1}`);
  });
  const block = (rows, at, style) => {
    for (const p of place(rows)) {
      const r = at + p.r;
      for (let i = 0; i < p.rs; i += 1) for (let j = 0; j < p.cs; j += 1) put(r + i, p.c + j, i || j ? { content: '' } : p.cell, style);
      if (p.rs > 1 || p.cs > 1) merges.push(`${colName(p.c)}${r + 1}:${colName(p.c + p.cs - 1)}${r + p.rs}`);
      if (p.cs === 1) widths[p.c] = Math.min(60, Math.max(widths[p.c], text(p.cell).length + 2));
    }
    return at + rows.length;
  };
  const afterHead = block(grid.head, top, STYLE.head);
  const last = block(grid.body, afterHead, STYLE.cell);
  const rowsXml = [];
  for (let r = 0; r < last; r += 1) {
    const row = [];
    for (let c = 0; c < width; c += 1) if (cells.has(`${r}:${c}`)) row.push(cells.get(`${r}:${c}`));
    if (row.length) rowsXml.push(`<row r="${r + 1}">${row.join('')}</row>`);
  }
  const freeze = afterHead > 0 ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${afterHead}" topLeftCell="A${afterHead + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` : '';
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${freeze}<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${rowsXml.join('')}</sheetData>${merges.length ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : ''}</worksheet>`;
  return sheet;
}

const sheetTitle = (grid, i, used) => {
  let name = (grid.sheet || 'Report').replace(/[[\]:*?/\\]/g, ' ').slice(0, 31);
  if (used.has(name)) name = `${name.slice(0, 27)} ${i + 1}`;
  used.add(name);
  return esc(name);
};

// One workbook, one sheet per grid (a combined report has several).
export function xlsxBook(grids) {
  const used = new Set();
  const names = grids.map((g, i) => sheetTitle(g, i, used));
  const n = grids.map((_, i) => i + 1);
  return zip([
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${n.map((k) => `<Override PartName="/xl/worksheets/sheet${k}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>` },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${n.map((k) => `<sheet name="${names[k - 1]}" sheetId="${k}" r:id="rId${k}"/>`).join('')}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${n.map((k) => `<Relationship Id="rId${k}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${k}.xml"/>`).join('')}<Relationship Id="rId${grids.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: STYLES_XML },
    ...grids.map((g, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(g) })),
  ]);
}

export const xlsxBytes = (grid) => xlsxBook([grid]);

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

// ---- PDF -------------------------------------------------------------------------------------------------

const TONE_PDF = { bad: { textColor: [220, 38, 38] }, mark: { fillColor: [254, 240, 138] } };
// A cell's `pdf` changes it in the PDF only: its own `content` there, and autotable styles (font, fontStyle,
// halign, minCellHeight, ...), e.g. a tick drawn in ZapfDingbats, which the PDF's Helvetica cannot show.
// A cell with `below` and a photo (a geo-tagged attendance photo) prints only the photo and `below` under it; if the
// photo cannot be loaded, `below` is its text (drawGrid).
const pdfCell = (raw) => {
  const c = cellOf(raw);
  const { content: pdfText, ...pdfStyles } = c.pdf ?? {};
  const photos = cellPhotos(c);
  const below = c.below && photos.length && pdfText == null ? String(c.below) : undefined;
  const content = below != null ? '' : pdfText ?? c.content;
  const styles = c.tone || c.pdf ? { ...(c.tone ? TONE_PDF[c.tone] : {}), ...pdfStyles } : undefined;
  return { content: content == null ? '' : String(content), rowSpan: c.rowSpan, colSpan: c.colSpan,
    styles, photos, captions: c.captions, below };
};
const PHOTO_PT = 36; // size of the box an embedded photo is fitted into (grid.photos, see utils/reportPhotos.js)
// A grid may ask for its own PDF layout with `pdf`: { orientation: 'portrait' | 'landscape', fontSize,
// headFontSize, photoPt, photoPx (pixels kept of a photo, utils/reportPhotos.js), columnWidths: [pt | 'fill', ...] } -- 'fill' columns share what the fixed ones leave
// of the page width, and photos shrink to fit them. `follow`: in a book, start below the section before it when
// there is room, instead of on a new page. `photoRatio` (width / height): many photos per cell, as many side by side
// as the column (columnWidths in pt) takes, each photoPt high with its cell.captions[id] below it. Otherwise: landscape (or `landscape: false`).
const orientationOf = (grid) => grid.pdf?.orientation ?? (grid.landscape === false ? 'portrait' : 'landscape');
const PHOTOS_PER_ROW = 4; // a cell with more photos wraps them onto further rows

const FOLLOW_ROOM = 220; // pt left on the page for a section to start there

const LINE = 0.4;
const BORDERS = {
  first: { top: LINE, right: LINE, bottom: 0, left: LINE },
  mid: { top: 0, right: LINE, bottom: 0, left: LINE },
  last: { top: 0, right: LINE, bottom: LINE, left: LINE },
};

// The PDF draws a body cell spanning rows (a journey's date beside its 20 staff) as one cell per row, joined by
// leaving out the borders between them. A real rowSpan cannot break across pages: the table jumped to a new page
// after its first row and the date stood only on the page the span began on. Each part keeps the text, so its row
// is tall enough to show it, but only the first part, and the first on each new page, prints it (drawGrid).
export function splitRowSpans(rows) {
  const open = new Map(); // column -> { cell, left }
  return rows.map((cells) => {
    const out = [];
    let col = 0;
    let i = 0;
    const pending = () => [...open.keys()].some((k) => k >= col);
    while (i < cells.length || pending()) {
      const held = open.get(col);
      if (held) {
        held.left -= 1;
        if (!held.left) open.delete(col);
        out.push({ ...held.cell, photos: [], below: undefined, span: held.left ? 'mid' : 'last',
          styles: { ...held.cell.styles, lineWidth: BORDERS[held.left ? 'mid' : 'last'] } });
        col += held.cell.colSpan ?? 1;
        continue;
      }
      if (i >= cells.length) { col += 1; continue; }
      const cell = cells[i];
      i += 1;
      const n = cell.rowSpan ?? 1;
      if (n > 1) {
        const first = { ...cell, rowSpan: undefined, span: 'first', styles: { ...cell.styles, lineWidth: BORDERS.first } };
        open.set(col, { cell: { ...first, span: undefined }, left: n - 1 });
        out.push(first);
      } else {
        out.push(cell);
      }
      col += cell.colSpan ?? 1;
    }
    return out;
  });
}

export const pdfBytes = (grid) => pdfBook([grid]);

// One PDF, each grid starting on a new page (a combined report has several) unless it may follow on (pdf.follow).
export async function pdfBook(grids) {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const doc = new jsPDF({ orientation: orientationOf(grids[0]), unit: 'pt', format: 'a4' });
  grids.forEach((grid, i) => {
    const below = i && grid.pdf?.follow ? doc.lastAutoTable.finalY + 30 : Infinity;
    const follows = below < doc.internal.pageSize.getHeight() - FOLLOW_ROOM;
    if (i && !follows) doc.addPage('a4', orientationOf(grid));
    drawGrid(doc, autoTable, grid, follows ? below : null);
  });
  const generated = `Swachh Safar · generated ${new Date().toLocaleString('en-IN')}`;
  const pages = doc.getNumberOfPages();
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(100);
  for (let p = 1; p <= pages; p += 1) {
    doc.setPage(p);
    const y = doc.internal.pageSize.getHeight() - 12;
    doc.text(generated, 20, y);
    doc.text(`Page ${p} of ${pages}`, doc.internal.pageSize.getWidth() - 20, y, { align: 'right' });
  }
  return new Uint8Array(doc.output('arraybuffer'));
}

const CAPTION_PT = 7;

// A cell's photos in their slots, at its top (below any text: at its foot), each with its caption. One that could not be read keeps its slot, so
// the record is not missing from the sheet.
function drawSlots(doc, cell, photos, { w, h, perRow, height }) {
  const top = cell.raw?.content ? cell.y + cell.height - height - 1 : cell.y + 2;
  (cell.raw?.photos ?? []).forEach((id, i) => {
    const x = cell.x + 2 + (i % perRow) * w;
    const y = top + Math.floor(i / perRow) * h;
    const boxW = w - 2;
    const boxH = h - CAPTION_PT - 2;
    const img = photos[id];
    if (img) {
      const k = Math.min(boxW / img.w, boxH / img.h);
      doc.addImage(img.data, 'JPEG', x + (boxW - img.w * k) / 2, y + (boxH - img.h * k) / 2, img.w * k, img.h * k);
    } else {
      doc.setFillColor(241, 245, 249);
      doc.rect(x, y, boxW, boxH, 'F');
    }
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(5);
    doc.setTextColor(15, 23, 42);
    doc.text(cell.raw.captions?.[id] ?? '', x + boxW / 2, y + boxH + 5, { align: 'center' });
  });
}

// `at`: where to start on the current page, below another section (the custom header is already on the page).
function drawGrid(doc, autoTable, grid, at = null) {
  let y = at ?? 32;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  const width = doc.internal.pageSize.getWidth();
  const custom = at == null ? headerLines(grid) : [];
  if (custom.length) {
    doc.setFontSize(12);
    for (const text of custom) {
      for (const line of doc.splitTextToSize(text, width - 48)) {
        doc.text(line, width / 2, y, { align: 'center' });
        y += 15;
      }
    }
    y += 4;
    doc.setFontSize(11);
  }
  for (const line of doc.splitTextToSize(grid.title, width - 48)) {
    doc.text(line, width / 2, y, { align: 'center' });
    y += 14;
  }
  if (grid.subtitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.text(grid.subtitle, width / 2, y, { align: 'center' });
    y += 10;
  }
  const widths = grid.pdf?.columnWidths ?? [];
  const fills = widths.filter((w) => w === 'fill').length;
  const fixed = widths.reduce((n, w) => n + (typeof w === 'number' ? w : 0), 0);
  const fillWidth = fills ? (width - 40 - fixed) / fills : 0;
  const photoPt = Math.min(grid.pdf?.photoPt ?? PHOTO_PT, fills ? fillWidth - 8 : Infinity);
  // Height of a cell's `below` text (pdfCell) under its photos.
  const belowHeight = (cell) => cell.raw.below.split('\n').length * cell.styles.fontSize * doc.getLineHeightFactor() + 2;
  const columnStyles = Object.fromEntries(widths.map((w, i) => [i, { cellWidth: w === 'fill' ? fillWidth : w }]));
  // Where a cell's photos go when the grid has a photoRatio: the slots, and their rows and height together.
  const ratio = grid.pdf?.photoRatio;
  const slotsIn = (n, cellWidth) => {
    const w = photoPt * ratio + 2;
    const h = photoPt + CAPTION_PT + 2;
    const perRow = Math.max(1, Math.min(n, Math.floor((cellWidth - 4) / w)));
    return { w, h, perRow, height: Math.ceil(n / perRow) * h };
  };
  let fresh = true; // the next body row drawn is the first on its page
  let topRow = -1;
  const open = new Map(); // column -> the joined cell last drawn on this page, while its span goes on
  autoTable(doc, {
    startY: y + 4,
    columnStyles,
    head: grid.head.map((r) => r.map(pdfCell)),
    body: splitRowSpans(grid.body.map((r) => r.map(pdfCell))),
    theme: 'grid',
    margin: { left: 20, right: 20, ...(ratio ? { top: 24, bottom: 24 } : {}) },
    styles: { fontSize: grid.pdf?.fontSize ?? 7, cellPadding: 2, lineColor: [0, 0, 0], lineWidth: 0.4, textColor: [15, 23, 42], valign: 'middle', overflow: 'linebreak',
      ...(grid.pdf?.halign ? { halign: grid.pdf.halign } : {}) },
    headStyles: { fillColor: [226, 232, 240], textColor: [15, 23, 42], fontStyle: 'bold', halign: 'center',
      ...(grid.pdf?.headFontSize ? { fontSize: grid.pdf.headFontSize } : {}) },
    rowPageBreak: 'avoid',
    // Joined cells (splitRowSpans): the part at the top of a new page prints the text again and closes its top
    // border; the part at the foot of a page closes its bottom border (didDrawPage).
    willDrawPage: () => { fresh = true; },
    willDrawCell: ({ cell, row, section, column }) => {
      if (section !== 'body') return;
      if (fresh) { topRow = row.index; fresh = false; }
      const part = cell.raw?.span;
      if (!part) return;
      if (part !== 'first') {
        if (row.index === topRow) cell.styles.lineWidth = { ...cell.styles.lineWidth, top: LINE };
        else cell.text = [];
      }
      if (part === 'last') open.delete(column.index);
      else open.set(column.index, cell);
    },
    didDrawPage: () => {
      doc.setDrawColor(0, 0, 0);
      doc.setLineWidth(LINE);
      for (const cell of open.values()) doc.line(cell.x, cell.y + cell.height, cell.x + cell.width, cell.y + cell.height);
      open.clear();
    },
    // A cell with photos gets room for them below its text (rows of up to PHOTOS_PER_ROW), and they are drawn there.
    didParseCell: ({ cell, section, column }) => {
      if (section !== 'body') return;
      // A hyphenated word wider than its column ("ACCA-CUM-Supervisor") wraps after a hyphen, not mid-letter.
      const room = typeof widths[column.index] === 'number' ? widths[column.index] - 4 : null;
      if (room) {
        const fits = (w) => doc.getStringUnitWidth(w) * cell.styles.fontSize <= room;
        cell.text = cell.text.map((line) => line.split(' ').map((w) => (w.includes('-') && !fits(w) ? w.replace(/-(?=.)/g, '- ') : w)).join(' '));
      }
      if (ratio) {
        const all = cell.raw?.photos?.length ?? 0;
        // Without text the photos start at the top: autotable still counts an empty line.
        const blank = cell.raw.content ? 0 : cell.styles.fontSize * doc.getLineHeightFactor();
        if (all) Object.assign(cell.styles, { cellPadding: { top: 2, left: 2, right: 2, bottom: slotsIn(all, widths[column.index]).height + 2 - blank }, valign: 'top' });
        return;
      }
      const n = (cell.raw?.photos ?? []).filter((id) => grid.photos?.[id]).length;
      const below = cell.raw?.below;
      if (!n) {
        if (below) cell.text = below.split('\n'); // its photo could not be loaded: the text stands in for it
        return;
      }
      const perRow = Math.min(n, PHOTOS_PER_ROW);
      const rows = Math.ceil(n / PHOTOS_PER_ROW);
      // Room under the photos for `below`, less the empty line autotable keeps for the cell's empty text.
      const extra = below ? belowHeight(cell) - cell.styles.fontSize * doc.getLineHeightFactor() : 0;
      Object.assign(cell.styles, {
        cellPadding: { top: 2, left: 2, right: 2, bottom: rows * (photoPt + 2) + 2 + extra }, valign: 'top', ...(widths.length ? {} : { minCellWidth: perRow * (photoPt + 2) + 4 }),
      });
    },
    didDrawCell: ({ cell, section }) => {
      if (section !== 'body') return;
      if (ratio) {
        drawSlots(doc, cell, grid.photos ?? {}, slotsIn(cell.raw?.photos?.length ?? 0, cell.width));
        return;
      }
      const imgs = (cell.raw?.photos ?? []).map((id) => grid.photos?.[id]).filter(Boolean);
      if (!imgs.length) return;
      const perRow = Math.min(imgs.length, PHOTOS_PER_ROW);
      const rows = Math.ceil(imgs.length / PHOTOS_PER_ROW);
      const below = cell.raw?.below;
      const under = below ? belowHeight(cell) : 0;
      // A narrower column than asked for (a very wide sheet) shrinks the photos rather than overlapping them.
      const box = Math.min(photoPt, (cell.width - 4) / perRow - 2);
      const top = cell.y + cell.height - rows * (box + 2) - 2 - under;
      const left = cell.x + (cell.width - perRow * (box + 2)) / 2;
      imgs.forEach((img, i) => {
        const ratio = img.w / img.h;
        const w = ratio >= 1 ? box : box * ratio;
        const h = ratio >= 1 ? box / ratio : box;
        const bx = left + (i % perRow) * (box + 2) + 1;
        const by = top + Math.floor(i / perRow) * (box + 2) + 1;
        doc.addImage(img.data, 'JPEG', bx + (box - w) / 2, by + (box - h) / 2, w, h);
      });
      if (below) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(cell.styles.fontSize);
        doc.setTextColor(15, 23, 42);
        const lineH = cell.styles.fontSize * doc.getLineHeightFactor();
        below.split('\n').forEach((line, i) => {
          doc.text(line, cell.x + cell.width / 2, top + rows * (box + 2) + 1 + lineH * (i + 1) - 1, { align: 'center' });
        });
      }
    },
  });
}

// ---- saving ----------------------------------------------------------------------------------------------

function base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// Saves `bytes` as `name`. In the Android app: into Downloads, then opened with an app that can show it.
// Returns a short message saying where it went.
export async function saveFile(bytes, name, mime) {
  const plugin = isNativeApp() ? globalThis.Capacitor?.Plugins?.SwachhFiles : null;
  if (plugin) {
    const res = await plugin.save({ name, mime, data: base64(bytes) });
    return res?.location ? `Saved to ${res.location}` : 'Saved to Downloads';
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return `Downloaded ${name}`;
}

export const safeName = (s) => s.replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');

export async function exportGrid(grid, kind, baseName) {
  const name = safeName(baseName);
  if (kind === 'pdf') return saveFile(await pdfBytes(grid), `${name}.pdf`, 'application/pdf');
  return saveFile(xlsxBytes(grid), `${name}.xlsx`, XLSX_MIME);
}

export async function exportGrids(grids, kind, baseName) {
  const name = safeName(baseName);
  if (kind === 'pdf') return saveFile(await pdfBook(grids), `${name}.pdf`, 'application/pdf');
  return saveFile(xlsxBook(grids), `${name}.xlsx`, XLSX_MIME);
}
