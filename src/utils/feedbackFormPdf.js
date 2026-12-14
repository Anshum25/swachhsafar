// A paper feedback form drawn as a PDF page (Reports > Feedback forms, Masters > Feedback forms preview), laid out
// as the railway's own: the annexure top right, the title, the letter, the table (question bank rows, its faces as
// columns, the given face ticked with its remark under it, the blank office-use scores and PSI rows), the PSI note, the
// passenger / journey details on dotted lines, the signatures.
// The words come from the office's template (pages/ops/feedbackForms.js templateOf); the table from the feedback.
import { detailValue, placeholders } from '../pages/ops/feedbackForms.js';

const PAGE = { w: 595.28, h: 841.89 };
const M = { l: 56, r: 56, t: 54, b: 48 };
const WIDTH = PAGE.w - M.l - M.r;

// The standard PDF fonts write WinAnsi only: anything else (a name in Devanagari, say) is left out rather than
// failing the page.
const winAnsi = (s) => String(s ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
  .replace(/[^\x20-\x7E\xA0-\xFF\n√]/g, '');
const plain = (s) => winAnsi(s).replace(/√/g, 'v');

let libs = null;
const load = () => (libs ??= Promise.all([import('jspdf'), import('jspdf-autotable')])
  .then(([{ jsPDF }, { autoTable }]) => ({ jsPDF, autoTable })));

// Text with "√" in it: the tick is drawn in the Symbol font (its radical sign), the rest in Times.
function richText(doc, text, x, y, size, style = 'normal') {
  let at = x;
  for (const [i, part] of winAnsi(text).split('√').entries()) {
    if (i > 0) {
      doc.setFont('symbol', 'normal').setFontSize(size).setTextColor(0);
      doc.text(String.fromCharCode(0xD6), at, y);
      at += doc.getTextWidth(String.fromCharCode(0xD6));
    }
    doc.setFont('times', style).setFontSize(size).setTextColor(0);
    doc.text(part, at, y);
    at += doc.getTextWidth(part);
  }
}

function drawPage(doc, autoTable, it, railway) {
  const { form, filled } = it;
  let y = M.t;
  const ensure = (h) => {
    if (y + h > PAGE.h - M.b - 16) {
      doc.addPage();
      y = M.t;
    }
  };
  const lines = (text, size, style = 'normal', width = WIDTH) => {
    doc.setFont('times', style).setFontSize(size);
    return String(text).split('\n').flatMap((l) => (l.trim() ? doc.splitTextToSize(plain(l), width) : ['']));
  };
  const lh = (size) => size * 1.22;

  // Logo (top centre), annexure (top right).
  if (form.logo) {
    try {
      const props = doc.getImageProperties(form.logo);
      const h = 34;
      const w = Math.min(160, (props.width / props.height) * h);
      doc.addImage(form.logo, props.fileType || 'PNG', (PAGE.w - w) / 2, y - 8, w, (w / props.width) * props.height);
      y += 34;
    } catch { /* a logo that cannot be read is left out */ }
  }
  if (form.annexure) {
    doc.setFont('times', 'bold').setFontSize(11);
    doc.text(plain(form.annexure), PAGE.w - M.r, y, { align: 'right' });
    y += 22;
  }
  for (const l of lines(form.title, 10.5, 'bold', WIDTH)) {
    doc.setFont('times', 'bold').setFontSize(10.5);
    doc.text(l, PAGE.w / 2, y, { align: 'center' });
    y += lh(10.5);
  }
  if (form.subtitle) {
    y += 2;
    for (const l of lines(form.subtitle, 8.5)) {
      doc.setFont('times', 'normal').setFontSize(8.5);
      doc.text(l, PAGE.w / 2, y, { align: 'center' });
      y += lh(8.5);
    }
  }
  y += 10;
  // The letter: paragraphs (a blank line between them), justified as on the railway's page.
  doc.setFont('times', 'normal').setFontSize(10.5);
  for (const para of placeholders(form.intro, filled).split(/\n\s*\n/)) {
    const text = plain(para.replace(/\n/g, ' ').trim());
    if (!text) continue;
    const ls = doc.splitTextToSize(text, WIDTH);
    ensure(ls.length * lh(10.5));
    ls.forEach((l, i) => {
      doc.setFont('times', 'normal').setFontSize(10.5);
      doc.text(l, M.l, y, i < ls.length - 1 ? { align: 'justify', maxWidth: WIDTH } : undefined);
      y += lh(10.5);
    });
    y += 8;
  }

  // The table: question bank rows, the bank's faces as columns, the face given ticked with its remark (if any)
  // under the tick; then, joined under it, the office-use rows as on the railway's page: "For office use only"
  // under the numbers and the start of the questions, then the scores and the PSI rows, left blank for the office.
  const cols = filled.columns;
  const faceW = Math.max(40, Math.min(66, (WIDTH - 34 - 190) / Math.max(1, cols.length)));
  const qW = WIDTH - 34 - faceW * cols.length;
  const n = 2 + cols.length;
  const heading = form.table_heading || '';
  const rows = filled.rows;
  const ticked = (d, first) => d.section === 'body' && d.column.index >= first && rows[d.row.index]?.col === d.column.index - first;
  const styles = { font: 'times', fontSize: 10, textColor: 0, lineColor: 0, lineWidth: 0.6, cellPadding: { top: 2, bottom: 3, left: 4, right: 4 }, fillColor: false, valign: 'top' };
  const margin = { left: M.l, right: M.r, bottom: M.b + 16 };
  const faces = Object.fromEntries(cols.map((_, i) => [i + 2, { cellWidth: faceW, halign: 'center' }]));
  autoTable(doc, {
    startY: y,
    margin,
    theme: 'grid',
    styles,
    headStyles: { font: 'times', fontStyle: 'normal', textColor: 0, fillColor: false, lineColor: 0, lineWidth: 0.6 },
    columnStyles: { 0: { cellWidth: 34 }, 1: { cellWidth: qW }, ...faces },
    head: [
      ...(heading ? [[{ content: plain(heading), colSpan: n, styles: { fontStyle: 'bold', fontSize: 11 } }]] : []),
      ['Sl. No.', plain(form.items_heading), ...cols.map((c) => ({ content: plain(c.label), styles: { halign: 'left' } }))],
    ],
    body: rows.length
      ? rows.map((r) => [String(r.no), plain(r.question), ...cols.map((_, i) => (r.col === i && r.remark ? plain(r.remark) : ''))])
      : [[{ content: 'No rating questions in this feedback', colSpan: n }]],
    didParseCell: (d) => {
      // The heading is drawn again below with its tick sign; here it only sizes the row, invisibly.
      if (d.section === 'head' && heading && d.row.index === 0) d.cell.styles.textColor = 255;
      // A remark: small, under the tick drawn in its cell.
      if (ticked(d, 2) && rows[d.row.index].remark) Object.assign(d.cell.styles, { fontSize: 8, cellPadding: { top: 16, bottom: 3, left: 2, right: 2 } });
    },
    didDrawCell: (d) => {
      if (d.section === 'head' && heading && d.row.index === 0 && d.column.index === 0) {
        richText(doc, heading, d.cell.x + 4, d.cell.y + d.cell.height / 2 + 4, 11, 'bold');
      }
      if (ticked(d, 2)) {
        doc.setFont('zapfdingbats', 'normal').setFontSize(11);
        doc.text('4', d.cell.x + d.cell.width / 2, d.cell.y + 13, { align: 'center' }); // a tick
      }
    },
  });
  if (rows.length && cols.length) {
    // Left blank: the railway's staff write the scores and the PSI by hand on the printed form.
    autoTable(doc, {
      startY: doc.lastAutoTable.finalY,
      margin,
      theme: 'grid',
      styles,
      showHead: 'never',
      rowPageBreak: 'avoid',
      columnStyles: { 0: { cellWidth: 34 + qW * 0.4 }, 1: { cellWidth: qW * 0.6 }, ...faces },
      body: [
        [{ content: plain(form.office_label), rowSpan: 2 }, plain(form.scores_label), ...cols.map(() => '')],
        [plain(form.psi_label), ...cols.map(() => '')],
      ],
    });
  }
  y = doc.lastAutoTable.finalY + 26;

  // PSI note.
  if (form.psi_heading) {
    ensure(40);
    doc.setFont('times', 'bold').setFontSize(11);
    const h = plain(form.psi_heading);
    doc.text(h, M.l, y);
    doc.setLineWidth(0.7).line(M.l, y + 1.5, M.l + doc.getTextWidth(h), y + 1.5);
    y += 20;
  }
  for (const l of lines(placeholders(form.psi_note, filled), 10)) {
    ensure(lh(10));
    doc.setFont('times', 'normal').setFontSize(10);
    doc.text(l, M.l, y);
    y += lh(10) + 6;
  }
  y += 18;

  // Details on dotted lines: two columns when there are more than three, as on the S4 page.
  const details = form.details ?? [];
  const two = details.length > 3;
  const colW = two ? (WIDTH - 20) / 2 : WIDTH * 0.62;
  const rowsOf = two ? Math.ceil(details.length / 2) : details.length;
  for (let row = 0; row < rowsOf; row += 1) {
    ensure(28);
    const cells = two ? [details[row * 2], details[row * 2 + 1]] : [details[row]];
    cells.forEach((d, c) => {
      if (!d) return;
      const x = M.l + c * (colW + 20);
      doc.setFont('times', 'normal').setFontSize(10);
      const label = plain(d.label);
      doc.text(label, x, y);
      const from = x + doc.getTextWidth(label) + 3;
      const to = x + colW;
      doc.setLineDashPattern([1, 1.5], 0).setLineWidth(0.5).line(from, y + 1, to, y + 1);
      doc.setLineDashPattern([], 0);
      const value = plain(detailValue(d.field, it, railway));
      if (value) {
        doc.setFont('helvetica', 'normal').setFontSize(9.5);
        doc.text(doc.splitTextToSize(value, to - from - 4)[0], from + 4, y - 2);
      }
    });
    y += 28;
  }

  // Signatures: one line on the right, two side by side, more as a block on the right (the TS / TTE's).
  const sig = String(form.signature ?? '').split('\n').filter((l) => l.trim());
  if (sig.length) {
    y += 28;
    ensure(sig.length * 16 + 10);
    doc.setFont('times', 'normal').setFontSize(10);
    const fill = (l) => (railway && /^\s*name\s*:/i.test(l) && it.official_name
      ? `Name: ${String(it.official_name).toUpperCase()}` : l);
    if (sig.length === 2) {
      doc.text(plain(fill(sig[0])), M.l, y);
      doc.text(plain(fill(sig[1])), M.l + WIDTH / 2, y);
    } else {
      sig.forEach((l, i) => doc.text(plain(fill(l)), PAGE.w - M.r, y + i * 16, { align: 'right' }));
    }
  }

  // Footer, at the foot of the page.
  if (form.footer) {
    doc.setFont('times', 'normal').setFontSize(8.5);
    const fl = lines(form.footer, 8.5);
    fl.forEach((l, i) => doc.text(l, PAGE.w / 2, PAGE.h - M.b + i * lh(8.5) - (fl.length - 1) * lh(8.5), { align: 'center' }));
  }
}

// The PDF of some feedback forms, a page (or more, for a long bank) each.
export async function feedbackFormsPdf(items, railway) {
  const { jsPDF, autoTable } = await load();
  const doc = new jsPDF({ unit: 'pt', format: 'a4', orientation: 'portrait' });
  items.forEach((it, i) => {
    if (i > 0) doc.addPage();
    drawPage(doc, autoTable, it, railway === undefined ? it.railway === true : railway);
  });
  return new Uint8Array(doc.output('arraybuffer'));
}
