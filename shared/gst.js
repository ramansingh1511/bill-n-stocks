// Money and GST maths, shared by the server (the authority) and the browser (for the live preview).
// Money is always whole paise and quantities are whole thousandths of a unit, so no sum ever drifts by a fraction.

// No prototype, so a word like "constructor" is never taken for a state.
export const STATE_CODES = Object.freeze(Object.assign(Object.create(null), {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand',
  '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim',
  '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya',
  '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh',
  '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa',
  '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman and Nicobar Islands',
  '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory',
}));

export const GST_RATES_BP = Object.freeze([0, 25, 300, 500, 1200, 1800, 2800, 4000]); // 0%, 0.25%, 3%, 5%, 12%, 18%, 28%, 40%

/** "1,23,456.70": Indian digit grouping. */
export function formatPaise(paise, { symbol = false } = {}) {
  const neg = paise < 0;
  const abs = Math.abs(Math.round(paise));
  const rupees = Math.floor(abs / 100);
  const p = String(abs % 100).padStart(2, '0');
  const s = String(rupees);
  const grouped = s.length <= 3 ? s : `${s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${s.slice(-3)}`;
  return `${neg ? '−' : ''}${symbol ? '₹' : ''}${grouped}.${p}`;
}

/** "12.5" → 1250 paise; null when not a valid amount (at most 2 decimals, up to ₹1 crore a unit). */
export function parseRupees(text) {
  const s = String(text ?? '').replace(/[,₹\s]/g, '');
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(s)) return null;
  const [r, d = ''] = s.split('.');
  return Number(r) * 100 + Number(d.padEnd(2, '0'));
}

/**
 * A discount percent as basis points: "1.1" → 110, "" → 0. Read as text, never through floating point, so every
 * percent with up to 2 decimals from 0 to 100 is taken exactly. null when it isn't one.
 */
export function parseDiscount(text) {
  const s = String(text ?? '').trim().replace(/%$/, '').trim();
  if (s === '') return 0;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return null;
  const [w, d = ''] = s.split('.');
  const bp = Number(w) * 100 + Number(d.padEnd(2, '0'));
  return bp <= 10000 ? bp : null;
}

/** "2.5" → 2500 thousandths; null when not a valid quantity (at most 3 decimals, up to 1,00,000). */
export function parseQty(text) {
  const s = String(text ?? '').replace(/[,\s]/g, '');
  if (!/^\d{1,6}(\.\d{1,3})?$/.test(s)) return null;
  const [w, d = ''] = s.split('.');
  const v = Number(w) * 1000 + Number(d.padEnd(3, '0'));
  return v > 0 && v <= 100_000_000 ? v : null;
}

export const formatQty = (milli) => {
  const w = Math.trunc(milli / 1000); const f = Math.abs(milli % 1000);
  return f ? `${w}.${String(f).padStart(3, '0').replace(/0+$/, '')}` : String(w);
};

export const formatRate = (bp) => `${(bp / 100).toFixed(bp % 100 ? 2 : 0).replace(/\.?0+$/, (m) => (m.includes('.') ? '' : m))}%`;

const roundDiv = (num, den) => Math.round(num / den); // inputs are positive whole numbers

/**
 * Splits an amount that has GST inside it (paise) into the amount before GST and the tax. CGST and SGST are equal
 * halves, each rounded to the paisa; the amount before GST is what remains, so the parts always add up exactly.
 */
export function splitIncluded(amountPaise, rateBp, taxMode) {
  if (!rateBp || taxMode === 'none') return { taxable: amountPaise, cgst: 0, sgst: 0, igst: 0 };
  if (taxMode === 'inter') { const igst = roundDiv(amountPaise * rateBp, 10000 + rateBp); return { taxable: amountPaise - igst, cgst: 0, sgst: 0, igst }; }
  const half = roundDiv(amountPaise * rateBp, 2 * (10000 + rateBp));
  return { taxable: amountPaise - 2 * half, cgst: half, sgst: half, igst: 0 };
}

/** A price before GST shown with GST added (the price the customer pays for one unit). */
export const withGst = (paise, rateBp) => roundDiv(paise * (10000 + rateBp), 10000);

/**
 * Works out one invoice from its lines. `taxMode` is 'intra' (CGST + SGST), 'inter' (IGST) or 'none' (bill of supply).
 * Each line: { qtyMilli, ratePaise, discountBp, gstRateBp, rateIncludesTax }.
 */
export function computeInvoice(lines, taxMode) {
  const out = lines.map((l) => {
    const gross = roundDiv(l.qtyMilli * l.ratePaise, 1000);
    const discount = roundDiv(gross * (l.discountBp || 0), 10000);
    const after = gross - discount;
    const rate = taxMode === 'none' ? 0 : l.gstRateBp;
    let taxable; let cgst = 0; let sgst = 0; let igst = 0; let rateBeforeTax = l.ratePaise;
    if (l.rateIncludesTax && rate) {
      // A price with GST inside is split exactly: the tax is worked out of the price, and the amount before GST is
      // what remains, so before GST + GST is always the price typed (less any discount), to the paisa.
      ({ taxable, cgst, sgst, igst } = splitIncluded(after, rate, taxMode));
      // The rate printed before GST: the same split of the price before discount, per unit, to the paisa.
      rateBeforeTax = l.qtyMilli ? roundDiv(splitIncluded(gross, rate, taxMode).taxable * 1000, l.qtyMilli) : 0;
    } else {
      taxable = after;
      if (taxMode === 'intra') { cgst = roundDiv(taxable * rate, 20000); sgst = cgst; }
      if (taxMode === 'inter') igst = roundDiv(taxable * rate, 10000);
    }
    return { ...l, grossPaise: gross, discountPaise: discount, taxablePaise: taxable, cgstPaise: cgst, sgstPaise: sgst, igstPaise: igst,
      gstRateBp: rate, amountPaise: taxable + cgst + sgst + igst, rateBeforeTaxPaise: rateBeforeTax };
  });
  const sum = (k) => out.reduce((t, l) => t + l[k], 0);
  const taxable = sum('taxablePaise'); const cgst = sum('cgstPaise'); const sgst = sum('sgstPaise'); const igst = sum('igstPaise');
  const exact = taxable + cgst + sgst + igst;
  const total = Math.round(exact / 100) * 100;
  // One row per HSN code and rate, as the HSN-wise tax summary on the invoice shows it.
  const hsn = new Map();
  for (const l of out) {
    const k = `${l.hsn || ''}|${l.gstRateBp}`;
    const h = hsn.get(k) || { hsn: l.hsn || '', gstRateBp: l.gstRateBp, qtyMilli: 0, taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
    h.qtyMilli += l.qtyMilli; h.taxablePaise += l.taxablePaise; h.cgstPaise += l.cgstPaise; h.sgstPaise += l.sgstPaise; h.igstPaise += l.igstPaise;
    hsn.set(k, h);
  }
  return {
    lines: out, taxablePaise: taxable, cgstPaise: cgst, sgstPaise: sgst, igstPaise: igst, taxPaise: cgst + sgst + igst,
    roundOffPaise: total - exact, totalPaise: total, totalQtyMilli: sum('qtyMilli'), hsnSummary: [...hsn.values()],
  };
}

/** 'intra', 'inter' or 'none' for an invoice. */
/**
 * How a bill is taxed. A GST-registered shop (one with a GSTIN) charges GST on every bill, to buyers with or
 * without a GSTIN, unless the owner has chosen bills of supply for the book without GSTIN (for exempt goods or a
 * composition dealer). A shop with no GSTIN is not registered, so it can't charge GST at all: its bills carry no tax.
 */
export function taxModeFor({ book, nonGstMode, shopHasGstin = true, shopStateCode, placeOfSupplyCode }) {
  if (!shopHasGstin) return 'none';
  if (book === 'ng' && nonGstMode === 'bill_of_supply') return 'none';
  return placeOfSupplyCode && shopStateCode && placeOfSupplyCode !== shopStateCode ? 'inter' : 'intra';
}

/** What the printed bill is called. */
export function billTitle({ taxMode, sellerGstin }) {
  if (taxMode !== 'none') return 'GST INVOICE'; // as on the sample invoice; a tax invoice
  return sellerGstin ? 'BILL OF SUPPLY' : 'BILL';
}

/** B2C large: an inter-state bill to a buyer without a GSTIN above this value is reported bill by bill (GSTR-1 Table 5). */
export const B2CL_LIMIT_PAISE = 100000 * 100;

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
function under100(n) { return n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`; }
function under1000(n) {
  const h = Math.floor(n / 100); const r = n % 100;
  return [h ? `${ONES[h]} Hundred` : '', r ? under100(r) : ''].filter(Boolean).join(' ');
}
/** 130390 → "One Lakh Thirty Thousand Three Hundred Ninety", in the Indian system. */
export function numberToWords(n) {
  n = Math.floor(Math.abs(n));
  if (n === 0) return 'Zero';
  const parts = [];
  const crore = Math.floor(n / 1e7); n %= 1e7;
  const lakh = Math.floor(n / 1e5); n %= 1e5;
  const thousand = Math.floor(n / 1000); n %= 1000;
  if (crore) parts.push(`${numberToWords(crore)} Crore`);
  if (lakh) parts.push(`${under100(lakh)} Lakh`);
  if (thousand) parts.push(`${under100(thousand)} Thousand`);
  if (n) parts.push(under1000(n));
  return parts.join(' ');
}
/** "Indian Rupees Nineteen Thousand Six Hundred One and Sixty Nine paise Only" */
export function rupeesInWords(paise) {
  const r = Math.floor(Math.abs(paise) / 100); const p = Math.abs(paise) % 100;
  return `Indian Rupees ${numberToWords(r)}${p ? ` and ${numberToWords(p)} paise` : ''} Only`;
}

/** The rate printed in the Rate column: before GST for lines saved since final price came in, else as saved. */
export const printedRate = (it) => (it.rateBeforeTaxPaise == null ? it.ratePaise : it.rateBeforeTaxPaise);

/**
 * The line under a product on the paper, so the bill can be followed by hand: "₹50,000.00 each, GST included, less 10%"
 * for a price with GST inside; with `discountToo` (the PDF, which has no discount column) "less 10%" on other lines.
 * Nothing for lines saved before this change, so old bills print exactly as before.
 */
export function priceLine(it, { discountToo = false } = {}) {
  if (it.rateBeforeTaxPaise == null) return '';
  const less = it.discountBp ? `less ${formatRate(it.discountBp)}` : '';
  if (it.rateIncludesTax && it.gstRateBp > 0) {
    const per = ['No.', 'Pcs'].includes(it.unit) || it.serials?.length ? 'each' : `per ${it.unit}`;
    return `${formatPaise(it.ratePaise, { symbol: true })} ${per}, GST included${less ? `, ${less}` : ''}`;
  }
  return discountToo ? less : '';
}

/**
 * Both rates of one printed line (rows of one product at one price), before discount: with GST, and without. A price
 * with GST inside is split row by row, never the line's whole amount again: 3 colours at ₹100 print 84.74 × 3 = 254.22.
 */
export function printedRates(rows, taxMode) {
  const f = rows[0];
  const qtyMilli = rows.reduce((t, r) => t + r.qtyMilli, 0);
  const inside = f.rateIncludesTax && f.gstRateBp > 0;
  const gross = (r) => Math.round(r.qtyMilli * r.ratePaise / 1000);
  const rateExcl = inside ? (qtyMilli ? Math.round(rows.reduce((t, r) => t + splitIncluded(gross(r), r.gstRateBp, taxMode).taxable, 0) * 1000 / qtyMilli) : 0) : f.ratePaise;
  return { rateIncl: inside ? f.ratePaise : withGst(f.ratePaise, f.gstRateBp), rateExcl };
}

/**
 * The bill's printed lines (30 Dec 2026): rows of one product at one price share a line, with each design and piece
 * listed below the name. null for a bill saved before this change (its rows have no billLine): it prints as before.
 * Per line: the rows' sums, both rates before discount (with GST, and without: worked out from the rows, never by
 * splitting the line's whole amount again) and the sub-lines.
 */
export function billLines(inv) {
  const items = inv.items || [];
  if (!items.length || items.some((it) => it.billLine == null)) return null;
  const by = new Map();
  for (const it of items) { if (!by.has(it.billLine)) by.set(it.billLine, []); by.get(it.billLine).push(it); }
  return [...by].sort((a, b) => a[0] - b[0]).map(([pos, rows]) => {
    const f = rows[0];
    const sum = (k) => rows.reduce((t, r) => t + r[k], 0);
    const qtyMilli = sum('qtyMilli');
    const { rateIncl, rateExcl } = printedRates(rows, inv.taxMode);
    const subs = [];
    const pieces = rows.flatMap((r) => r.serials.map((x) => ({ serial: x.serial, design: x.design ?? r.design })));
    if (pieces.length) {
      const designs = [];
      for (const p of pieces) if (!designs.includes(p.design)) designs.push(p.design);
      for (const d of designs) {
        const mine = pieces.filter((p) => p.design === d);
        if (pieces.length > 10) subs.push(`${mine.map((p) => p.serial).join(', ')}${d ? ` ${d}` : ''}`);
        else for (const p of mine) subs.push(`${p.serial}${d ? ` ${d}` : ''}`);
      }
    } else if (rows.length === 1) { if (f.design) subs.push(f.design); }
    // "2 x 12 Inch" when the colour's name starts with a number, so the count and the name don't run together.
    else for (const r of rows) { const name = r.design || 'Default'; subs.push(`${formatQty(r.qtyMilli)} ${/^\d/.test(name) ? 'x ' : ''}${name}`); }
    return {
      pos, description: f.description, hsn: f.hsn, unit: f.unit, gstRateBp: f.gstRateBp, discountBp: f.discountBp, ratePaise: f.ratePaise, rateIncludesTax: f.rateIncludesTax,
      qtyMilli, taxablePaise: sum('taxablePaise'), cgstPaise: sum('cgstPaise'), sgstPaise: sum('sgstPaise'), igstPaise: sum('igstPaise'), amountPaise: sum('amountPaise'),
      rateIncl, rateExcl, subs,
    };
  });
}
