// Reads a spreadsheet the user picked into { headers, rows } (rows: arrays of strings, `line` = row number in
// the file). Understands CSV (any of , ; tab), gzip-compressed CSV (.csv.gz) and Excel .xlsx (first sheet).
// Everything happens in the browser: fflate for gzip and the xlsx zip, DOMParser for the sheet XML.
import { Gunzip, strFromU8, unzipSync } from 'fflate';

// Every member of a gzip file: exports written in chunks are several gzip members back to back, and
// gunzipSync would stop after the first (often empty) one.
function gunzipAll(bytes) {
  const parts = [];
  new Gunzip((chunk) => parts.push(chunk)).push(bytes, true);
  const out = new Uint8Array(parts.reduce((n, c) => n + c.length, 0));
  let at = 0;
  parts.forEach((c) => { out.set(c, at); at += c.length; });
  return out;
}

const isGzip = (b) => b[0] === 0x1f && b[1] === 0x8b;
const isZip = (b) => b[0] === 0x50 && b[1] === 0x4b;
const isOldExcel = (b) => b[0] === 0xd0 && b[1] === 0xcf;

export function parseCsv(text) {
  const src = text.replace(/^﻿/, '');
  const first = src.slice(0, src.search(/\r?\n|$/));
  const delim = [',', ';', '\t'].reduce((best, d) => (first.split(d).length > first.split(best).length ? d : best), ',');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === delim) { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i += 1;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const colIndex = (ref) => {
  let n = 0;
  for (const ch of ref.replace(/\d+$/, '')) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

function parseXlsx(bytes) {
  const files = unzipSync(bytes);
  const xml = (path) => (files[path] ? new DOMParser().parseFromString(strFromU8(files[path]), 'application/xml') : null);
  const tags = (doc, name) => (doc ? Array.from(doc.getElementsByTagNameNS('*', name)) : []);
  // The first sheet in workbook order, through the workbook's relationships.
  const book = xml('xl/workbook.xml');
  const rid = tags(book, 'sheet')[0]?.getAttribute('r:id') ?? tags(book, 'sheet')[0]?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
  const rel = tags(xml('xl/_rels/workbook.xml.rels'), 'Relationship').find((r) => r.getAttribute('Id') === rid);
  const target = rel?.getAttribute('Target')?.replace(/^\/?(xl\/)?/, '') ?? 'worksheets/sheet1.xml';
  const sheet = xml(`xl/${target}`);
  if (!sheet) throw new Error('This workbook has no readable sheet.');
  const shared = tags(xml('xl/sharedStrings.xml'), 'si').map((si) => tags(si, 't').map((t) => t.textContent).join(''));
  return tags(sheet, 'row').map((r) => {
    const out = [];
    tags(r, 'c').forEach((c, i) => {
      const at = c.getAttribute('r') ? colIndex(c.getAttribute('r')) : i;
      const type = c.getAttribute('t');
      const v = tags(c, 'v')[0]?.textContent ?? '';
      let value = v;
      if (type === 's') value = shared[Number(v)] ?? '';
      else if (type === 'inlineStr') value = tags(c, 't').map((t) => t.textContent).join('');
      else if (type === 'b') value = v === '1' ? 'TRUE' : 'FALSE';
      while (out.length < at) out.push('');
      out[at] = value;
    });
    return out;
  });
}

export async function readSheet(file) {
  let bytes = new Uint8Array(await file.arrayBuffer());
  if (isGzip(bytes)) bytes = gunzipAll(bytes);
  if (isOldExcel(bytes)) throw new Error('Old .xls files cannot be read. Save it as .xlsx or .csv and try again.');
  const grid = isZip(bytes) ? parseXlsx(bytes) : parseCsv(strFromU8(bytes));
  // The header is the first row with at least two filled cells (a title row above it is skipped).
  const start = grid.findIndex((r) => r.filter((c) => String(c).trim()).length >= 2);
  if (start < 0) throw new Error('No header row found in this file.');
  const headers = grid[start].map((h, i) => String(h).trim() || `Column ${i + 1}`);
  const rows = grid.slice(start + 1)
    .map((cells, i) => ({ line: start + i + 2, cells: headers.map((_, j) => String(cells[j] ?? '')) }))
    .filter((r) => r.cells.some((c) => c.trim()));
  return { headers, rows };
}

// CSV text from a header and body (with a BOM, so Excel opens Hindi names correctly).
export function toCsv(head, body) {
  const q = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `﻿${[head, ...body].map((r) => r.map(q).join(',')).join('\r\n')}\r\n`;
}
