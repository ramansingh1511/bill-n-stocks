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
 * Works out one invoice from its lines. `taxMode` is 'intra' (CGST + SGST), 'inter' (IGST) or 'none' (bill of supply).
 * Each line: { qtyMilli, ratePaise, discountBp, gstRateBp, rateIncludesTax }.
 */
export function computeInvoice(lines, taxMode) {
  const out = lines.map((l) => {
    const gross = roundDiv(l.qtyMilli * l.ratePaise, 1000);
    const discount = roundDiv(gross * (l.discountBp || 0), 10000);
    const after = gross - discount;
    const rate = taxMode === 'none' ? 0 : l.gstRateBp;
    // A price that includes GST is split back into its taxable value and tax.
    const taxable = l.rateIncludesTax && rate ? roundDiv(after * 10000, 10000 + rate) : after;
    let cgst = 0; let sgst = 0; let igst = 0;
    if (taxMode === 'intra') { cgst = roundDiv(taxable * rate, 20000); sgst = cgst; }
    if (taxMode === 'inter') igst = roundDiv(taxable * rate, 10000);
    return { ...l, grossPaise: gross, discountPaise: discount, taxablePaise: taxable, cgstPaise: cgst, sgstPaise: sgst, igstPaise: igst,
      gstRateBp: rate, amountPaise: taxable + cgst + sgst + igst };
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
/** 128500 → "One Lakh Twenty Eight Thousand Five Hundred", in the Indian system. */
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
