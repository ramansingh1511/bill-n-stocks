import { badRequest } from '../lib/errors.js';
import { B2CL_LIMIT_PAISE, STATE_CODES } from '../../shared/gst.js';
import { checkDateRange } from '../../shared/dates.js';

// CSV files for the GST return, in the columns of the GST offline tool's B2B, B2CS and HSN sheets.

/** One CSV cell. Text that a spreadsheet would run as a formula (=, +, -, @) is made plain text first. */
export function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csv = (rows) => `${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
const rupees = (p) => (p / 100).toFixed(2);
const pos = (code) => `${code}-${STATE_CODES[code] || ''}`;
const gstDate = (iso) => {
  const [y, m, d] = iso.split('-');
  return `${d}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1]}-${y}`;
};

export function createExportService({ shopRepos, shopState, clock = { now: () => Date.now() } }) {
  return {
    async gstr1(user, kind, from, to) {
      const bad = checkDateRange(from, to, '9999-12-31'); // a range that runs past today is fine: no bills there yet
      if (bad) throw badRequest(bad.message);
      const { invoices } = await shopRepos(user.shopId);
      if (kind === 'b2b') {
        const rows = [['GSTIN/UIN of Recipient', 'Receiver Name', 'Invoice Number', 'Invoice date', 'Invoice Value', 'Place Of Supply',
          'Reverse Charge', 'Applicable % of Tax Rate', 'Invoice Type', 'E-Commerce GSTIN', 'Rate', 'Taxable Value', 'Cess Amount']];
        for (const inv of await invoices.forExport(user.shopId, 'gst', from, to)) {
          const byRate = new Map();
          for (const it of inv.items) byRate.set(it.gstRateBp, (byRate.get(it.gstRateBp) || 0) + it.taxablePaise);
          for (const [rate, taxable] of byRate) {
            rows.push([inv.buyer.gstin, inv.buyer.name, inv.number, gstDate(inv.date), rupees(inv.totalPaise), pos(inv.placeOfSupply), 'N', '',
              'Regular B2B', '', (rate / 100).toFixed(2), rupees(taxable), '0.00']);
          }
        }
        return csv(rows);
      }
      // Bills to buyers without a GSTIN that carry GST. Inter-state bills above B2CL_LIMIT_PAISE are listed one by one
      // (B2CL, GSTR-1 Table 5); everything else is summed by place of supply and rate (B2CS, Table 7).
      const isLarge = (inv, shopState) => inv.placeOfSupply !== shopState && inv.totalPaise > B2CL_LIMIT_PAISE;
      if (kind === 'b2cs' || kind === 'b2cl') {
        const shop = await shopState(user);
        const taxed = (await invoices.forExport(user.shopId, 'ng', from, to)).filter((inv) => inv.taxMode !== 'none');
        if (kind === 'b2cl') {
          const rows = [['Invoice Number', 'Invoice date', 'Invoice Value', 'Place Of Supply', 'Applicable % of Tax Rate', 'Rate', 'Taxable Value', 'Cess Amount', 'E-Commerce GSTIN']];
          for (const inv of taxed.filter((i) => isLarge(i, shop))) {
            const byRate = new Map();
            for (const it of inv.items) byRate.set(it.gstRateBp, (byRate.get(it.gstRateBp) || 0) + it.taxablePaise);
            for (const [rate, taxable] of byRate) rows.push([inv.number, gstDate(inv.date), rupees(inv.totalPaise), pos(inv.placeOfSupply), '', (rate / 100).toFixed(2), rupees(taxable), '0.00', '']);
          }
          return csv(rows);
        }
        const sums = new Map();
        for (const inv of taxed.filter((i) => !isLarge(i, shop))) {
          for (const it of inv.items) {
            const k = `${inv.placeOfSupply}|${it.gstRateBp}`;
            sums.set(k, (sums.get(k) || 0) + it.taxablePaise);
          }
        }
        return csv([['Type', 'Place Of Supply', 'Applicable % of Tax Rate', 'Rate', 'Taxable Value', 'Cess Amount', 'E-Commerce GSTIN'],
          ...[...sums].map(([k, v]) => { const [p, r] = k.split('|'); return ['OE', pos(p), '', (Number(r) / 100).toFixed(2), rupees(v), '0.00', '']; })]);
      }
      // GSTR-1 Table 12 is reported in two parts since the February 2025 return period: supplies to registered buyers
      // (B2B, the with-GSTIN list) and to unregistered buyers (B2C, the without-GSTIN list).
      if (kind === 'hsn_b2b' || kind === 'hsn_b2c') {
        const sums = new Map();
        for (const book of [kind === 'hsn_b2b' ? 'gst' : 'ng']) {
          for (const inv of await invoices.forExport(user.shopId, book, from, to)) {
            if (inv.taxMode === 'none') continue;
            for (const it of inv.items) {
              const k = `${it.hsn}|${it.unit}|${it.gstRateBp}`;
              const h = sums.get(k) || { qty: 0, value: 0, taxable: 0, igst: 0, cgst: 0, sgst: 0, desc: it.description };
              h.qty += it.qtyMilli; h.value += it.amountPaise; h.taxable += it.taxablePaise; h.igst += it.igstPaise; h.cgst += it.cgstPaise; h.sgst += it.sgstPaise;
              sums.set(k, h);
            }
          }
        }
        return csv([['HSN', 'Description', 'UQC', 'Total Quantity', 'Total Value', 'Rate', 'Taxable Value', 'Integrated Tax Amount',
          'Central Tax Amount', 'State/UT Tax Amount', 'Cess Amount'],
        ...[...sums].map(([k, h]) => { const [hsn, unit, r] = k.split('|'); return [hsn, h.desc, unit === 'No.' ? 'NOS-NUMBERS' : unit.toUpperCase(),
          (h.qty / 1000).toString(), rupees(h.value), (Number(r) / 100).toFixed(2), rupees(h.taxable), rupees(h.igst), rupees(h.cgst), rupees(h.sgst), '0.00']; })]);
      }
      throw badRequest('Pick b2b, b2cl, b2cs, hsn_b2b or hsn_b2c.');
    },
  };
}
