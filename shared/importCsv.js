// Stock from a file (plan step 2): reading a supplier's bill saved as CSV, for the check screen and the server.
// Pure code, no network and no database: the browser reads the file with it, and the server checks every value again
// with the same rules. It never guesses. A cell it can't trust (a formula, a number Excel shortened, a part a photo
// didn't show, marked "?") is a problem with its row, and a problem stops the save until a person settles it.
import { GST_RATES_BP, formatPaise, formatRate, parseQty, parseRupees } from './gst.js';
import { financialYear, printDate } from './dates.js';

export const UNITS = ['No.', 'Pcs', 'Set', 'Box', 'Kg', 'g', 'Metre', 'Litre', 'Pair', 'Roll', 'Bag', 'Dozen'];
const COUNTED_UNITS = ['No.', 'Pcs', 'Set', 'Box', 'Pair', 'Roll', 'Bag', 'Dozen'];
export const IMPORT_LIMITS = Object.freeze({ rows: 500, lines: 200, pieces: 500, bytes: 256 * 1024 });
export const FIELDS = ['product', 'design', 'serial', 'qty', 'unit', 'hsn', 'gst', 'cost', 'salePrice'];

/**
 * A name with only capitals and spaces ignored: how names are matched and rows put together. "Motor 1.5 HP" and
 * "Motor 15 HP" stay two products; "DYNAMIC" and "DYNAMIC Talky" too.
 */
export const nameKey = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
/** A name with capitals, spaces and signs taken out: only for offering near names, and for a supplier's name. */
export const keyOf = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}\p{M}%]+/gu, '');
const tidy = (s) => String(s ?? '').normalize('NFC').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().replace(/\s+/g, ' ');

const HEADS = {
  supplier: ['Supplier', 'Supplier name', 'Party', 'Party name', 'Vendor'],
  billNo: ['Supplier bill no', "Supplier's bill no", 'Bill no', 'Bill number', 'Invoice no', 'Invoice number'],
  billDate: ['Bill date', 'Invoice date', 'Date', 'Dated'],
  product: ['Product', 'Product name', 'Item', 'Item name', 'Description', 'Description of goods', 'Particulars'],
  design: ['Design', 'Colour', 'Color', 'Design or colour', 'Model'],
  serial: ['Serial no', 'Serial number', 'Serial', 'Machine no'],
  qty: ['Qty', 'Quantity', 'Pieces'],
  unit: ['Unit', 'Per', 'UOM'],
  hsn: ['HSN', 'HSN code', 'HSN/SAC'],
  gst: ['GST %', 'GST', 'GST rate', 'Tax %'],
  cost: ['Cost per unit', 'Cost', 'Cost price', 'Rate', 'Purchase rate'],
  salePrice: ['Sale price', 'Selling price', 'Sale rate'],
};
const headOf = new Map(Object.entries(HEADS).flatMap(([f, l]) => l.map((h) => [keyOf(h), f])));
export const HEADINGS = ['Supplier', 'Supplier bill no', 'Bill date', 'Product', 'Design', 'Serial no', 'Qty', 'Unit', 'HSN', 'GST %', 'Cost per unit', 'Sale price'];
export const EMPTY_SHEET = `${HEADINGS.join(',')}\r\n`;

const UNIT_WORDS = {
  'No.': ['no', 'nos', 'number', 'numbers', 'each', 'ea'], Pcs: ['pcs', 'pc', 'piece', 'pieces'], Set: ['set', 'sets'], Box: ['box', 'boxes'],
  Kg: ['kg', 'kgs', 'kilogram', 'kilo'], g: ['g', 'gm', 'gms', 'gram', 'grams'], Metre: ['metre', 'metres', 'meter', 'meters', 'mtr', 'mtrs'],
  Litre: ['litre', 'litres', 'liter', 'ltr', 'ltrs'], Pair: ['pair', 'pairs', 'prs'], Roll: ['roll', 'rolls'], Bag: ['bag', 'bags'],
  Dozen: ['dozen', 'dozens', 'doz', 'dz'],
};
/** The app's unit for a word on a bill (Nos, PCS, Kgs, Mtr ...), or null. */
export const unitOf = (t) => UNITS.find((u) => UNIT_WORDS[u].includes(keyOf(t))) ?? null;
/** "18", "18%", "18.00" → 1800 basis points, when it is one of the app's rates; else null. */
export function rateOf(t) {
  const s = String(t ?? '').trim().replace(/\s*%$/, '');
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(s)) return null;
  const [w, d = ''] = s.split('.');
  const bp = Number(w) * 100 + Number(d.padEnd(2, '0'));
  return GST_RATES_BP.includes(bp) ? bp : null;
}

const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** Day first, always: 09-09-2026, 9/9/26, 9.9.2026, 9-Sep-26, 9 September 2026, or 2026-09-09. null when not a real date. */
export function dateOf(t) {
  const s = String(t ?? '').trim(); let y; let m; let d; let x;
  if ((x = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) [, y, m, d] = x;
  else if ((x = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4}|\d{2})$/.exec(s))) [, d, m, y] = x;
  else if ((x = /^(\d{1,2})[-/. ]([A-Za-z]{3,9})\.?[-/., ]+(\d{4}|\d{2})$/.exec(s))) {
    [, d, m, y] = x; m = MON.indexOf(m.slice(0, 3).toLowerCase()) + 1; if (!m) return null;
  } else return null;
  y = Number(y); if (y < 100) y += 2000;
  const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const t0 = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(t0.getTime()) && t0.toISOString().slice(0, 10) === iso ? iso : null;
}

/**
 * Bytes to text: UTF-8 with or without its mark, UTF-16 with a mark (Excel's "Unicode Text"), else Windows text.
 * { text } or { error: 'excel_file' | 'picture' | 'not_a_list' }.
 */
export function decodeFile(buf) {
  const b = new Uint8Array(buf);
  if (b[0] === 0x50 && b[1] === 0x4b) return { error: 'excel_file' }; // .xlsx is a zip
  if (b[0] === 0xd0 && b[1] === 0xcf) return { error: 'excel_file' }; // old .xls
  if ((b[0] === 0xff && b[1] === 0xd8) || (b[0] === 0x89 && b[1] === 0x50) || (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46)) return { error: 'picture' };
  if (b[0] === 0xff && b[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(b.subarray(2)) };
  if (b[0] === 0xfe && b[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(b.subarray(2)) };
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(b);
    return text.includes('\0') ? { error: 'not_a_list' } : { text };
  } catch { /* not UTF-8 */ }
  const text = new TextDecoder('windows-1252').decode(b);
  return text.includes('\0') ? { error: 'not_a_list' } : { text };
}

/** Text to cells: quotes, doubled quotes, line breaks inside quotes, any line ending. Keeps the file's own line numbers. */
function cells(text, sep) {
  const out = []; let row = []; let cell = ''; let q = false; let line = 1; let start = 1;
  const endRow = () => { row.push(cell); cell = ''; if (row.some((c) => c.trim())) out.push({ line: start, cells: row }); row = []; };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i += 1; } else q = false; } else { if (c === '\n') line += 1; cell += c; }
      continue;
    }
    if (c === '"' && cell.trim() === '') { q = true; cell = ''; } else if (c === sep) { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      endRow(); line += 1; start = line;
    } else cell += c;
  }
  endRow();
  return q ? { error: 'open_quote', rows: out } : { rows: out };
}

/**
 * The rows of a CSV text (or rows pasted from Excel, which come with tabs). { rows: [{ line, supplier, billNo, billDate,
 * product, ... }], ignored: ['Shelf'] }, or { error, field?, rows? } when the file as a whole can't be used.
 */
export function readRows(text0) {
  let text = String(text0 ?? '').replace(/^\uFEFF/, ''); let sep;
  const told = /^sep=(.)\r?\n/i.exec(text);
  if (told) { sep = told[1]; text = text.slice(told[0].length); }
  const first = text.split(/\r?\n|\r/).find((l) => l.trim()) || '';
  if (!sep) { const n = (c) => first.split(c).length; sep = ['\t', ',', ';'].sort((a, b) => n(b) - n(a))[0]; }
  const got = cells(text, sep);
  if (got.error) return { error: got.error };
  const [head, ...body] = got.rows;
  if (!head) return { error: 'no_rows' };
  const cols = head.cells.map((h) => headOf.get(keyOf(h)) ?? null);
  const twice = cols.find((c, i) => c && cols.indexOf(c) !== i);
  if (twice) return { error: 'heading_twice', field: twice };
  if (!cols.includes('product')) return { error: 'missing_heading', field: 'product' };
  if (!body.length) return { error: 'no_rows' };
  if (body.length > IMPORT_LIMITS.rows) return { error: 'too_many_rows', rows: body.length };
  const ignored = head.cells.map((h) => tidy(h)).filter((h, i) => h && !cols[i]);
  // A row with more filled cells than headings: a comma inside a number or a name moved its values. Never guessed.
  const rows = body.map((r) => ({ line: r.line, ...Object.fromEntries(cols.map((c, i) => [c, tidy(r.cells[i])]).filter(([c]) => c)),
    ...(r.cells.slice(cols.length).some((x) => String(x).trim()) ? { extra: true } : {}), ...(sep === ',' ? { comma: true } : {}) }));
  return { rows, ignored };
}

/** The words for a file that can't be used as a whole. */
export function fileErrorWords(e) {
  switch (e.error) {
    case 'excel_file': return 'This is an Excel file. Open it, copy the rows, and press Paste rows.';
    case 'picture': return 'Photos and PDFs can\'t be read here. Ask the administrator for a file made from it.';
    case 'not_a_list': case 'open_quote': return 'The app can\'t read this file. Choose one that ends in .csv.';
    case 'missing_heading': return 'The first row must have headings. Missing: Product.';
    case 'heading_twice': return `Two columns mean the same thing (${e.field === 'cost' ? 'cost' : e.field}). Keep one of them.`;
    case 'too_many_rows': return `This file has ${e.rows} rows. The most is ${IMPORT_LIMITS.rows}. Split it, and add the second as another part of the bill.`;
    case 'too_large': return 'This file is too large. Split it into two files.';
    default: return 'There are no products in this file.';
  }
}

/**
 * Commas in an amount are taken only as Indian (1,08,898.30) or thousands (108,898.30) grouping. Anything else, like 1,5
 * or 250,50 (a decimal comma?), could be read two ways, so it is asked, never chosen.
 */
export function amountOk(t) {
  const s = String(t ?? '').replace(/[₹\s]/g, '');
  if (!s.includes(',')) return true;
  return /^\d{1,2}(,\d{2})*,\d{3}(\.\d+)?$/.test(s) || /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s);
}

const FIELD_WORDS = { supplier: 'supplier', billNo: 'bill number', billDate: 'bill date', product: 'product', design: 'design', serial: 'serial number', qty: 'quantity', unit: 'unit', hsn: 'HSN', gst: 'GST %', cost: 'cost', salePrice: 'sale price' };
const FORMULA = /^[=@+]|^-[^\d.\s]/; // what a spreadsheet would run
const MAX = { supplier: 100, billNo: 40, product: 100, design: 60, serial: 40 };

/**
 * Everything about the rows that can be said without the shop's own products: problems that stop the save, warnings,
 * the bill's details, the lines (same product, design and cost together) and the totals. `today` is "2026-12-27".
 * Rows marked `out: true` were left out by the owner and are only counted.
 */
export function checkRows(allRows, today) {
  const problems = []; const warnings = [];
  const bad = (line, field, code, message) => problems.push({ line, field, code, message });
  const rows = allRows.filter((r) => !r.out);
  const bill = { supplier: '', billNo: '', billDate: '' };
  // Which bill each row belongs to, in the file's order: a row with bill details starts that bill, and the rows after it
  // without details belong to it too, also when the row that started it was left out. Rows kept from a second bill stop it.
  let at = null; let first = null; let other = null;
  for (const r of allRows) {
    const k = ['supplier', 'billNo', 'billDate'].map((f) => (tidy(r[f]) ? (f === 'billDate' ? (dateOf(tidy(r[f])) ?? tidy(r[f])) : keyOf(r[f])) : '')).join('|');
    if (k !== '||') {
      if (first === null) first = k;
      // A row that repeats only some of the details (like the supplier alone) is the same bill when they agree.
      else if (!k.split('|').every((x, i) => !x || x === first.split('|')[i])) at = k; else at = first;
      if (first === k || at === null) at = first;
    }
    if (!r.out && at !== null && at !== first && other === null) other = { line: r.line };
  }
  if (other) bad(other.line, 'billNo', 'two_bills', `Row ${other.line} is from another bill than row ${allRows.find((x) => ['supplier', 'billNo', 'billDate'].some((f) => tidy(x[f])))?.line}. Use one file for each bill, or leave out every row of the other bill.`);
  for (const f of ['supplier', 'billNo', 'billDate']) {
    const vals = [];
    // A row left out still tells the bill's details.
    for (const r of allRows) {
      const v = tidy(r[f]); if (!v) continue;
      const key = f === 'billDate' ? (dateOf(v) ?? v) : keyOf(v);
      if (!vals.some((x) => x.key === key)) vals.push({ key, v, line: r.line });
    }
    bill[f] = vals[0]?.v || '';
    if (bill[f].includes('?')) bad(vals[0].line, f, 'not_read', `Row ${vals[0].line}: the photo didn't show all of the ${FIELD_WORDS[f]}: ${bill[f]}. Type it from the paper.`);
    else if (f !== 'billDate' && [...bill[f]].length > MAX[f]) bad(vals[0].line, f, 'too_long', `Row ${vals[0].line}: the ${FIELD_WORDS[f]} is longer than ${MAX[f]} letters.`);
    else if (FORMULA.test(bill[f]) && f !== 'billDate') bad(vals[0].line, f, 'looks_like_formula', `Row ${vals[0].line} starts with ${bill[f][0]}, which can't be saved. Type the ${FIELD_WORDS[f]}.`);
  }
  if (bill.billDate) {
    const line = rows.find((r) => tidy(r.billDate))?.line;
    const d = dateOf(bill.billDate);
    if (!d) bad(line, 'billDate', 'bad_date', `Row ${line}: ${bill.billDate} is not a date. Like 09-09-2026.`);
    else if (today && d > today) bad(line, 'billDate', 'bad_date', `Row ${line}: the bill date ${printDate(d)} is after today.`);
    else bill.billDate = d;
  }
  if (bill.billNo && (!bill.supplier || !bill.billDate)) {
    bad(rows.find((r) => tidy(r.billNo))?.line ?? null, 'billNo', 'bill_details', 'Add the supplier and the date, so the same bill isn\'t added twice. For stock you already had, leave the bill number empty.');
  }
  if (bill.billNo && (dateOf(bill.billNo) || /^[A-Za-z]{3}-\d{2}$/.test(bill.billNo))) warnings.push({ line: null, code: 'looks_like_date', message: `Check: the bill number ${bill.billNo} looks like a date. Excel may have changed it.` });

  let costPaise = 0; let pieces = 0; const lines = new Map(); const seen = new Map(); const lens = new Map();
  if (!rows.length) bad(null, null, 'empty', 'Every row is left out, so there is nothing to save. Put a row back, or choose another file.');
  for (const r of rows) if (r.extra) bad(r.line, '', 'extra_cells', `Row ${r.line} has more values than there are headings: a comma inside a number or a name may have moved them. Put that value in quotes, or remove the comma, and choose the file again. Or leave this row out.`);
  const namesAsked = new Set(); // a product name the photo didn't show is asked once, for all its rows
  for (const r of rows) {
    const p = tidy(r.product);
    // In a file with commas, 10,338.98 not in quotes becomes a cost of 10 and a sale price of 338.98: asked, unless
    // the owner said the two are right.
    if (r.comma && !r.splitOk && /^\d{1,3}$/.test(tidy(r.cost)) && /^\d{3}\.\d{2}$/.test(tidy(r.salePrice))) {
      bad(r.line, 'cost', 'split_number', `Row ${r.line}: a cost of ${tidy(r.cost)} and a sale price of ${tidy(r.salePrice)} may be one number, ${tidy(r.cost)},${tidy(r.salePrice)}, split by its comma. Type the cost, or say the two are right.`);
    }
    for (const f of ['qty', 'cost', 'salePrice']) {
      if (tidy(r[f]) && !amountOk(r[f])) bad(r.line, f, 'two_ways', `Row ${r.line}: ${tidy(r[f])} could be read two ways. Type the ${FIELD_WORDS[f]} with a dot for the decimals, like 1.5 or 250.50.`);
    }
    if (!p) bad(r.line, 'product', 'missing_product', `Row ${r.line}: no product name.`);
    for (const f of ['product', 'design', 'serial']) {
      const v = tidy(r[f]);
      if (v.includes('?')) {
        if (f !== 'product') bad(r.line, f, 'not_read', `Row ${r.line}: the photo didn't show all of this: ${v}. Type it from the paper.`);
        else if (!namesAsked.has(v)) { namesAsked.add(v); bad(r.line, f, 'not_read', `The photo didn't show all of this product name: ${v}. Which product is it? Type it from the paper (it is used on every row with this name).`); }
      }
      else if (FORMULA.test(v)) bad(r.line, f, 'looks_like_formula', `Row ${r.line} starts with ${v[0]}, which can't be saved. Type the ${FIELD_WORDS[f]}.`);
      else if ([...v].length > MAX[f]) bad(r.line, f, 'too_long', `Row ${r.line}: the ${FIELD_WORDS[f]} is longer than ${MAX[f]} letters.`);
    }
    for (const f of ['qty', 'unit', 'hsn', 'gst', 'cost', 'salePrice']) {
      const v = tidy(r[f]);
      if (FORMULA.test(v)) bad(r.line, f, 'looks_like_formula', `Row ${r.line} starts with ${v[0]}, which can't be saved. Type the ${FIELD_WORDS[f]}.`);
    }
    const serial = tidy(r.serial);
    const label = p ? `${p}${tidy(r.design) ? ` (${tidy(r.design)})` : ''}` : 'this row';
    let q = null;
    if (serial) {
      if (/^\d+([.,]\d+)?E\+?\d+$/i.test(serial)) bad(r.line, 'serial', 'excel_number', `Row ${r.line}: Excel changed this serial to ${serial}. Type it from the paper.`);
      if (/^\d{16,}$/.test(serial) && /0$/.test(serial)) warnings.push({ line: r.line, code: 'excel_rounded', message: `Check row ${r.line}: Excel keeps only 15 digits of a long number, so ${serial} may have been changed. Compare it with the paper.` });
      if (tidy(r.qty) && parseQty(r.qty) !== 1000) bad(r.line, 'qty', 'serial_is_one_piece', `Row ${r.line}: a serial number is one piece, but the quantity says ${tidy(r.qty)}.`);
      q = 1000;
      const key = `${nameKey(p)}|${serial.toLowerCase()}`;
      if (seen.has(key)) bad(r.line, 'serial', 'serial_twice', `${serial} is on rows ${seen.get(key)} and ${r.line}.`); else seen.set(key, r.line);
      const l = lens.get(nameKey(p)) || { name: p, sizes: new Set() }; l.sizes.add([...serial].length); lens.set(nameKey(p), l);
    } else if (!tidy(r.qty)) bad(r.line, 'qty', 'missing_qty', `Row ${r.line}, ${label}: no quantity and no serial number.`);
    else { q = parseQty(r.qty); if (q === null) bad(r.line, 'qty', 'bad_number', `Row ${r.line}: ${tidy(r.qty)} is not a quantity. Like 10 or 2.5.`); }
    const cost = tidy(r.cost) ? parseRupees(r.cost) : null;
    if (tidy(r.cost) && cost === null) bad(r.line, 'cost', 'bad_number', `Row ${r.line}: ${tidy(r.cost)} is not an amount. Like 1250 or 1250.50.`);
    if (tidy(r.salePrice) && parseRupees(r.salePrice) === null) bad(r.line, 'salePrice', 'bad_number', `Row ${r.line}: ${tidy(r.salePrice)} is not an amount. Like 1250 or 1250.50.`);
    if (tidy(r.gst) && rateOf(r.gst) === null) bad(r.line, 'gst', 'bad_gst', `Row ${r.line}: ${tidy(r.gst)} is not a GST rate. Like 18.`);
    if (tidy(r.hsn) && !/^(\d{4}|\d{6}|\d{8})$/.test(tidy(r.hsn))) bad(r.line, 'hsn', 'bad_hsn', `Row ${r.line}: an HSN code has 4, 6 or 8 digits.`);
    if (q && p) {
      const unit = unitOf(r.unit);
      if (serial || COUNTED_UNITS.includes(unit ?? 'No.')) pieces += q / 1000;
      if (cost !== null) costPaise += Math.round((cost * q) / 1000);
      // Rows with and without a serial number never join, so a row missing its serial is asked, not lost.
      const lk = [nameKey(p), tidy(r.design).toLowerCase(), cost, serial ? 's' : 'q'].join('|');
      const l = lines.get(lk) || { productText: p, design: tidy(r.design), cost, qtyMilli: 0, serials: [], rows: [] };
      l.qtyMilli += q; if (serial) l.serials.push(serial); l.rows.push(r.line); lines.set(lk, l);
    }
  }
  for (const l of lens.values()) {
    if (l.sizes.size > 1) warnings.push({ line: null, product: l.name, code: 'serial_lengths_differ', message: `Check: the serial numbers of ${l.name} have different lengths. Zeros at the start may be lost.` });
  }
  if (lines.size > IMPORT_LIMITS.lines) bad(null, null, 'too_many_lines', `This file has ${lines.size} different products and designs. The most is ${IMPORT_LIMITS.lines}. Split it into two parts of the bill.`);
  const serials = [...lines.values()].reduce((n, l) => n + l.serials.length, 0);
  if (serials > IMPORT_LIMITS.pieces) bad(null, null, 'too_many_pieces', `This file has ${serials} serial numbers. The most is ${IMPORT_LIMITS.pieces}. Split it into two parts of the bill.`);
  return {
    bill, problems, warnings, lines: [...lines.values()],
    totals: { pieces, lines: lines.size, products: new Set(rows.map((r) => nameKey(r.product)).filter(Boolean)).size, costPaise, rows: rows.length, leftOut: allRows.length - rows.length },
  };
}

/** The rows as read, without the bill's details: the same goods give the same key. SHA-256, in the browser and on the server. */
export async function rowsKey(rows) {
  const text = JSON.stringify(rows.map((r) => FIELDS.map((f) => tidy(r[f]))));
  const hash = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** supplier + bill number + financial year, ignoring capitals and spaces; '' without a bill number or supplier. */
export function billKey(supplier, billNo, billDate) {
  if (!keyOf(supplier) || !keyOf(billNo) || !billDate) return '';
  return `${keyOf(supplier)}|${keyOf(billNo)}|${financialYear(billDate)}`;
}

/** How alike two names are, 0 to 1, by pairs of letters. Only ever used to offer a name, never to take one. */
export function alike(a, b) {
  const pairs = (s) => { const t = keyOf(s); return Array.from({ length: Math.max(0, t.length - 1) }, (_, i) => t.slice(i, i + 2)); };
  const x = pairs(a); const y = pairs(b); const n = x.length + y.length;
  if (!n) return 0;
  let same = 0;
  for (const p of x) { const i = y.indexOf(p); if (i >= 0) { same += 1; y.splice(i, 1); } }
  return (2 * same) / n;
}
export const NEAR = Object.freeze({ product: 0.6, design: 0.75 });

export const moneyWords = (paise) => formatPaise(paise, { symbol: true });
export const rateWords = formatRate;
