// Official paper forms, filled in on the railway's own page (Reports > Feedback forms).
// A form is the original one-page PDF, never redrawn, and a layout: where each answer column and item row is (a tick
// goes where they cross), where each detail is written, and the white boxes that blank out print not wanted (a page
// number of the tender document, say). Positions are PDF points from the page's top-left corner.
//
// pdf-lib writes on the original page, so lines, fonts and spacing are the PDF's own; pdf.js (loaded only when a
// page is shown) draws it on screen for the layout editor.

const libs = {};
const pdfLib = () => (libs.pdfLib ??= import('pdf-lib'));

export async function pdfJs() {
  if (!libs.pdfJs) {
    // The worker is bundled by Vite (?worker) into a .js file. Loaded by URL it was the package's .mjs, which the
    // server sends as application/octet-stream with nosniff, so the browser refused it ("Setting up fake worker
    // failed: Failed to fetch dynamically imported module"). One worker serves every document.
    libs.pdfJs = Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?worker')]).then(([pdfjs, worker]) => {
      pdfjs.GlobalWorkerOptions.workerPort ??= new worker.default();
      return pdfjs;
    });
  }
  return libs.pdfJs;
}

export const base64ToBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
export function bytesToBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// One page of an uploaded PDF as a PDF of its own (the form keeps only that page), with its size in points.
export async function singlePage(bytes, pageNo = 1) {
  const { PDFDocument } = await pdfLib();
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const count = src.getPageCount();
  if (pageNo < 1 || pageNo > count) throw new Error(`The PDF has ${count} page${count === 1 ? '' : 's'}.`);
  const out = await PDFDocument.create();
  const [page] = await out.copyPages(src, [pageNo - 1]);
  out.addPage(page);
  const { width, height } = page.getSize();
  return { bytes: await out.save(), width, height, pages: count };
}

// Draws a PDF's first page into a canvas, `scale` canvas pixels per PDF point.
export async function renderPage(bytes, canvas, scale) {
  const pdfjs = await pdfJs();
  const task = pdfjs.getDocument({ data: bytes.slice() }); // pdf.js 6: only the loading task has destroy()
  try {
    const doc = await task.promise;
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale });
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport }).promise;
    return { width: viewport.width / scale, height: viewport.height / scale };
  } finally {
    task.destroy();
  }
}

// The standard PDF fonts write WinAnsi only: anything else (a name typed in Devanagari, say) is left out rather than
// failing the whole page.
const winAnsi = (s) => String(s ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
  .replace(/[^\x20-\x7E\xA0-\xFF]/g, '');

// Text broken into lines that fit `width` at `size`, at most `max` of them; what does not fit ends in "...".
function wrap(text, font, size, width, max) {
  const fits = (t) => font.widthOfTextAtSize(t, size) <= width;
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (fits(next)) { line = next; continue; }
    if (line) lines.push(line);
    line = word;
    while (!fits(line) && line.length > 1) { // a word longer than the line
      let k = line.length - 1;
      while (k > 1 && !fits(line.slice(0, k))) k -= 1;
      lines.push(line.slice(0, k));
      line = line.slice(k);
    }
  }
  if (line) lines.push(line);
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, max);
  let last = kept[max - 1];
  while (last.length && !fits(`${last}...`)) last = last.slice(0, -1);
  kept[max - 1] = `${last.trimEnd()}...`;
  return kept;
}

// A form page filled in, appended to `out` (a pdf-lib document). `fill`: { ticks: [{ row, col }], fields: { key: text } }.
async function addFilledPage(out, form, fill, fonts) {
  const { PDFDocument, rgb } = await pdfLib();
  const src = await PDFDocument.load(form.bytes, { ignoreEncryption: true });
  const [page] = await out.copyPages(src, [0]);
  out.addPage(page);
  const H = page.getSize().height;
  const L = form.layout ?? {};
  for (const b of L.blanks ?? []) {
    page.drawRectangle({ x: b.x, y: H - b.y - b.h, width: b.w, height: b.h, color: rgb(1, 1, 1) });
  }
  const tick = L.tick_size ?? 12;
  for (const { row, col } of fill.ticks ?? []) {
    const x = L.columns?.[col]?.x;
    const y = L.rows?.[row]?.y;
    if (x == null || y == null) continue;
    // Drawn as two strokes, not a font character: pdf-lib's ZapfDingbats refuses "4" ("cannot encode"), which made
    // every download on a railway page fail.
    const cx = x;
    const cy = H - y; // PDF y runs up from the bottom
    const k = tick / 2;
    const line = { thickness: Math.max(1, tick * 0.13), color: rgb(0, 0, 0) };
    page.drawLine({ start: { x: cx - k * 0.75, y: cy + k * 0.05 }, end: { x: cx - k * 0.2, y: cy - k * 0.55 }, ...line });
    page.drawLine({ start: { x: cx - k * 0.2, y: cy - k * 0.55 }, end: { x: cx + k * 0.8, y: cy + k * 0.65 }, ...line });
  }
  for (const f of L.fields ?? []) {
    let text = winAnsi(fill.fields?.[f.key]);
    if (!text) continue;
    let size = f.size ?? 10;
    const font = f.bold ? fonts.bold : fonts.text;
    const room = f.w ?? 200;
    if ((f.lines ?? 1) > 1) { // a block of text: wrapped at its width, `lines` at most, the rest cut with "..."
      const lines = wrap(text, font, size, room, f.lines);
      lines.forEach((t, k) => page.drawText(t, { x: f.x, y: H - f.y - size * 0.8 - k * size * 1.25, size, font, color: rgb(0, 0, 0) }));
      continue;
    }
    while (size > 5 && font.widthOfTextAtSize(text, size) > room) size -= 0.5; // shrink to fit its box
    while (text.length > 1 && font.widthOfTextAtSize(text, size) > room) text = text.slice(0, -1);
    const width = font.widthOfTextAtSize(text, size);
    const x = f.align === 'center' ? f.x + (room - width) / 2 : f.align === 'right' ? f.x + room - width : f.x;
    page.drawText(text, { x, y: H - f.y - size * 0.8, size, font, color: rgb(0, 0, 0) });
  }
}

// Every filled form in one PDF, a page each: [{ form, fill }]. Returns the PDF's bytes.
export async function stampForms(pages) {
  const { PDFDocument, StandardFonts } = await pdfLib();
  const out = await PDFDocument.create();
  const fonts = {
    text: await out.embedFont(StandardFonts.Helvetica),
    bold: await out.embedFont(StandardFonts.HelveticaBold),
  };
  for (const { form, fill } of pages) await addFilledPage(out, form, fill, fonts);
  return out.save();
}

// Several PDFs, one after another, in one file.
export async function mergePdfs(parts) {
  const { PDFDocument } = await pdfLib();
  if (parts.length === 1) return parts[0];
  const out = await PDFDocument.create();
  for (const bytes of parts) {
    const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
    for (const page of await out.copyPages(src, src.getPageIndices())) out.addPage(page);
  }
  return out.save();
}
