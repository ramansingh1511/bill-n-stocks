// The bill as a PDF, for sending on WhatsApp. Laid out like the printed bill: seller, buyer, lines, tax and total.
// Hindi (Devanagari) text is drawn with Noto Sans Devanagari, which pdfkit shapes properly; everything else with
// Noto Sans, which has the rupee sign. Both fonts are under the SIL Open Font License (assets/fonts/OFL.txt).
// Long bills run onto more pages, with the table's heading repeated.
import PDFDocument from 'pdfkit';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dayOf } from '../../shared/dates.js';
import { STATE_CODES, billLines, billTitle, formatPaise, formatQty, printedRate, rupeesInWords } from '../../shared/gst.js';

const FONTS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'fonts');
const LATIN = { regular: path.join(FONTS, 'NotoSans-Regular.ttf'), bold: path.join(FONTS, 'NotoSans-Bold.ttf') };
const DEVA = { regular: path.join(FONTS, 'NotoSansDevanagari-Regular.ttf'), bold: path.join(FONTS, 'NotoSansDevanagari-Bold.ttf') };
const isDeva = (ch) => /[\u0900-\u097F\uA8E0-\uA8FF\u1CD0-\u1CFF]/u.test(ch);
const joiner = (ch) => /[\u200C\u200D\u0964\u0965]/u.test(ch); // stay with the run they are in

/** Splits text into runs of Devanagari and of everything else. */
export function scriptRuns(text) {
  const out = [];
  for (const ch of String(text ?? '')) {
    const deva = joiner(ch) && out.length ? out[out.length - 1].deva : isDeva(ch);
    if (out.length && out[out.length - 1].deva === deva) out[out.length - 1].text += ch;
    else out.push({ deva, text: ch });
  }
  return out;
}

const W = 595.28; const H = 841.89; const M = 36; // A4 in points, margin
const money = (p) => formatPaise(p);
const pct = (bp) => `${bp / 100}%`;

/**
 * The Item cell of a line in the PDF. No price line under the product (the owner asked, 27 Dec 2026); a discount still
 * shows, as the PDF has no discount column, so the amount can be followed.
 */
export const pdfItemText = (it) => [it.description, it.discountBp ? `(less ${pct(it.discountBp)})` : '', it.design ? `(${it.design})` : '',
  it.serials?.length ? `Serial: ${it.serials.map((x) => x.serial).join(', ')}` : ''].filter(Boolean).join(' ');

export function renderBillPdf(inv, { compress = true } = {}) {
  const doc = new PDFDocument({ size: 'A4', margin: M, compress, info: { Title: `${inv.number}`, Author: inv.seller?.name || '' } });
  doc.registerFont('L', LATIN.regular); doc.registerFont('LB', LATIN.bold);
  doc.registerFont('D', DEVA.regular); doc.registerFont('DB', DEVA.bold);
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve, reject) => { doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });

  /** Writes mixed Hindi and English text at (x, y) in a box `width` wide; returns the height used. */
  function write(text, x, y, { width, size = 9, bold = false, align: wanted = 'left' } = {}) {
    const runs = scriptRuns(text);
    const align = runs.length > 1 ? 'left' : wanted; // a line mixing scripts is drawn in pieces, which only line up from the left
    if (!runs.length) return 0;
    doc.fontSize(size);
    const font = (r) => (r.deva ? (bold ? 'DB' : 'D') : (bold ? 'LB' : 'L'));
    const h = height(text, width, { size, bold });
    runs.forEach((r, k) => {
      doc.font(font(r));
      const opts = { width, align, continued: k < runs.length - 1, lineGap: 1 };
      if (k === 0) doc.text(r.text, x, y, opts); else doc.text(r.text, opts);
    });
    return h;
  }
  function height(text, width, { size = 9, bold = false } = {}) {
    const runs = scriptRuns(text);
    if (!runs.length) return 0;
    const deva = runs.some((r) => r.deva);
    doc.font(deva ? (bold ? 'DB' : 'D') : (bold ? 'LB' : 'L')).fontSize(size);
    return doc.heightOfString(String(text), { width, lineGap: 1 }) + (deva ? 2 : 0);
  }

  const s = inv.seller || {}; const b = inv.buyer || {};
  const taxed = inv.taxMode !== 'none';
  // Bills saved since 30 Dec 2026: one line per model with its designs and pieces below, both rates, the customer's
  // number. Older bills print as before.
  const lines = billLines(inv);
  const title = billTitle({ taxMode: inv.taxMode, sellerGstin: s.gstin });
  let y = M;

  // Heading: the kind of bill, then the shop.
  write(title, M, y, { width: W - 2 * M, size: 11, bold: true, align: 'center' }); y += 18;
  if (inv.status === 'cancelled') { write('CANCELLED', M, y, { width: W - 2 * M, size: 11, bold: true, align: 'center' }); y += 16; }
  y += write(s.name, M, y, { width: 330, size: 15, bold: true }) + 2;
  for (const line of [[s.address, s.city].filter(Boolean).join(', '), STATE_CODES[s.stateCode] ? `State: ${STATE_CODES[s.stateCode]} (${s.stateCode})` : '',
    s.gstin ? `GSTIN: ${s.gstin}` : '', [s.phone && `Phone: ${s.phone}`, s.email].filter(Boolean).join(' · ')].filter(Boolean)) {
    y += write(line, M, y, { width: 330 });
  }
  let ry = M + 18;
  for (const [k, v] of [['Bill no.', inv.number], ['Date', inv.date.split('-').reverse().join('-')], ...(inv.editedAt ? [['Revised on', dayOf(inv.editedAt).split('-').reverse().join('-')]] : []), ...Object.entries(inv.meta || {}).slice(0, 6).map(([mk, mv]) => [META[mk] || mk, mv])]) {
    write(`${k}: ${v}`, 380, ry, { width: W - M - 380 }); ry += 13;
  }
  y = Math.max(y, ry) + 8;
  doc.moveTo(M, y).lineTo(W - M, y).lineWidth(0.5).stroke('#94a3b8'); y += 6;

  // The buyer.
  write('Bill to', M, y, { size: 8, bold: true }); y += 12;
  y += write(b.name || 'Cash customer', M, y, { width: 330, size: 10, bold: true });
  for (const line of [[b.address, b.city].filter(Boolean).join(', '), lines && b.phone ? `Phone: ${b.phone}` : '', b.gstin ? `GSTIN: ${b.gstin}` : '',
    STATE_CODES[inv.placeOfSupply] ? `Place of supply: ${STATE_CODES[inv.placeOfSupply]} (${inv.placeOfSupply})` : ''].filter(Boolean)) {
    y += write(line, M, y, { width: W - 2 * M });
  }
  y += 8;

  // The lines.
  const cols = lines && taxed
    ? [['#', 16, 'left'], ['Item', 0, 'left'], ['HSN', 44, 'left'], ['Qty', 54, 'right'], ['Rate incl. GST', 64, 'right'], ['Rate', 64, 'right'], ['Taxable', 64, 'right'], ['GST', 28, 'right'], ['Amount', 70, 'right']]
    : taxed ? [['#', 18, 'left'], ['Item', 0, 'left'], ['HSN', 44, 'left'], ['Qty', 46, 'right'], ['Rate', 62, 'right'], ['Taxable', 66, 'right'], ['GST', 34, 'right'], ['Amount', 70, 'right']]
    : [['#', 18, 'left'], ['Item', 0, 'left'], ['HSN', 50, 'left'], ['Qty', 52, 'right'], ['Rate', 70, 'right'], ['Amount', 80, 'right']];
  const fixed = cols.reduce((a, c) => a + c[1], 0);
  cols[1][1] = W - 2 * M - fixed - 4 * (cols.length - 1);
  const xs = []; let cx = M;
  for (const c of cols) { xs.push(cx); cx += c[1] + 4; }
  const headH = Math.max(16, ...cols.map((c) => height(c[0], c[1], { size: 8, bold: true }) + 4));
  const head = () => {
    doc.rect(M, y - 2, W - 2 * M, headH).fill('#f1f5f9'); doc.fillColor('#0f172a');
    cols.forEach((c, k) => write(c[0], xs[k], y + 1, { width: c[1], size: 8, bold: true, align: c[2] }));
    y += headH + 2;
  };
  const bottom = H - M - 20;
  head();
  for (const l of lines || []) {
    // The name (and a discount, as the PDF has no discount column), then each design or piece on a line of its own.
    const name = [l.description, l.discountBp ? `(less ${pct(l.discountBp)})` : ''].filter(Boolean).join(' ');
    const cells = taxed
      ? [String(l.pos), '', l.hsn, `${formatQty(l.qtyMilli)} ${l.unit}`, money(l.rateIncl), money(l.rateExcl), money(l.taxablePaise), pct(l.gstRateBp), money(l.amountPaise)]
      : [String(l.pos), '', l.hsn, `${formatQty(l.qtyMilli)} ${l.unit}`, money(l.ratePaise), money(l.amountPaise)];
    const nameH = Math.max(12, height(name, cols[1][1]));
    const subH = l.subs.map((x) => height(x, cols[1][1] - 8, { size: 8 }));
    // The row is as tall as its tallest cell: a long HSN or quantity never runs into the next row.
    const cellH = Math.max(0, ...cells.map((v, k) => (k === 1 ? 0 : height(v, cols[k][1], { size: k > 1 ? 8.5 : 9 }))));
    const total = Math.max(cellH, nameH + subH.reduce((a, b2) => a + b2, 0));
    if (y + Math.min(total, bottom - M - 40) > bottom) { doc.addPage(); y = M; head(); }
    const rowTop = y;
    cells.forEach((v, k) => { if (k !== 1) write(v, xs[k], y, { width: cols[k][1], align: cols[k][2], size: k > 1 ? 8.5 : 9 }); }); // crores fit on one line
    write(name, xs[1], y, { width: cols[1][1] });
    y += nameH;
    l.subs.forEach((x, k) => {
      if (y + subH[k] > bottom) { doc.addPage(); y = M; head(); } // a very long line runs onto the next page
      write(x, xs[1] + 8, y, { width: cols[1][1] - 8, size: 8 }); y += subH[k];
    });
    if (y < rowTop + cellH) y = rowTop + cellH;
    y += 4;
    doc.moveTo(M, y - 2).lineTo(W - M, y - 2).lineWidth(0.3).stroke('#e2e8f0');
  }
  for (const it of lines ? [] : inv.items || []) {
    const item = pdfItemText(it);
    const cells = taxed
      ? [String(it.pos), item, it.hsn, `${formatQty(it.qtyMilli)} ${it.unit}`, money(printedRate(it)), money(it.taxablePaise), pct(it.gstRateBp), money(it.amountPaise)]
      : [String(it.pos), item, it.hsn, `${formatQty(it.qtyMilli)} ${it.unit}`, money(printedRate(it)), money(it.amountPaise)];
    const h = Math.max(12, height(item, cols[1][1]));
    if (y + h > bottom) { doc.addPage(); y = M; head(); }
    cells.forEach((v, k) => write(v, xs[k], y, { width: cols[k][1], align: cols[k][2] }));
    y += h + 4;
    doc.moveTo(M, y - 2).lineTo(W - M, y - 2).lineWidth(0.3).stroke('#e2e8f0');
  }

  // Totals, the amount in words, notes. Kept together on one page.
  const totals = [[taxed ? 'Taxable value' : 'Subtotal', inv.taxablePaise]];
  if (inv.taxMode === 'intra') totals.push(['CGST', inv.cgstPaise], ['SGST', inv.sgstPaise]);
  if (inv.taxMode === 'inter') totals.push(['IGST', inv.igstPaise]);
  if (inv.roundOffPaise) totals.push(['Round off', inv.roundOffPaise]);
  const words = `Amount in words: ${rupeesInWords(inv.totalPaise)}`;
  const tail = totals.length * 13 + 22 + height(words, W - 2 * M) + (inv.note ? height(inv.note, W - 2 * M) + 6 : 0) + (s.declaration ? height(s.declaration, W - 2 * M, { size: 7 }) + 6 : 0) + 40;
  if (y + tail > bottom) { doc.addPage(); y = M; }
  y += 6;
  for (const [k, v] of totals) {
    write(k, 330, y, { width: 140 }); write(money(v), 470, y, { width: W - M - 470, align: 'right' }); y += 13;
  }
  write('Total', 330, y + 2, { width: 140, size: 11, bold: true }); write(`₹${money(inv.totalPaise)}`, 430, y + 2, { width: W - M - 430, size: 11, bold: true, align: 'right' });
  y += 22;
  y += write(words, M, y, { width: W - 2 * M }) + 6;
  if (inv.note) y += write(inv.note, M, y, { width: W - 2 * M }) + 6;
  if (s.declaration) y += write(s.declaration, M, y, { width: W - 2 * M, size: 7 }) + 6;
  write(`For ${s.name || ''}`, 330, y + 8, { width: W - M - 330, bold: true }); // left-aligned: pdfkit can't right-align mixed scripts
  doc.end();
  return done;
}

const META = {
  vehicleNo: 'Vehicle', dispatchedThrough: 'Transporter', destination: 'Destination', ewayBillNo: 'e-way bill', dispatchDocNo: 'LR no.',
  buyerOrderNo: "Buyer's order", buyerOrderDate: 'Order date', paymentTerms: 'Payment', termsOfDelivery: 'Delivery', deliveryNote: 'Delivery note',
  deliveryNoteDate: 'Delivery note date', referenceNo: 'Reference', otherReferences: 'Other ref.', irn: 'IRN',
};
