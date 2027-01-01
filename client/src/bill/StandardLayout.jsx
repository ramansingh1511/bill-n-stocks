import { STATE_CODES, billLines, billTitle, formatPaise, formatQty, printedRate, rupeesInWords } from '../../../shared/gst.js';
import { dayOf, printDate } from '../../../shared/dates.js';
import { INVOICE_META_FIELDS } from '../../../shared/validate.js';

// The printed bill, laid out like a standard Indian tax invoice (the format the shop shared): header grid, lines with
// serial numbers under each product, tax lines, amount in words, HSN-wise tax summary, bank details and signature.
// Another layout can be added beside this file and picked per shop in Settings (invoice_layout).

const state = (code) => `${STATE_CODES[code] || ''}, Code : ${code}`;
const rate = (bp) => `${bp / 100}`;

export default function StandardLayout({ inv }) {
  const s = inv.seller;
  const b = inv.buyer;
  const isTax = inv.kind === 'tax_invoice';
  /** A date typed with the date picker prints like the bill date; anything else as typed. */
const showMeta = (v) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? printDate(v) : v || '');
  const metaCells = INVOICE_META_FIELDS.filter(([k]) => k !== 'irn');
  const hsn = new Map();
  for (const it of inv.items) {
    const k = `${it.hsn}|${it.gstRateBp}`;
    const h = hsn.get(k) || { hsn: it.hsn, rate: it.gstRateBp, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    h.taxable += it.taxablePaise; h.cgst += it.cgstPaise; h.sgst += it.sgstPaise; h.igst += it.igstPaise;
    hsn.set(k, h);
  }
  const taxTotal = inv.cgstPaise + inv.sgstPaise + inv.igstPaise;
  const unitOf = (it) => (it.unit === 'No.' ? 'No.' : it.unit);
  // Bills saved since 30 Dec 2026: one line per model, both rates, the customer's number. Older bills print as before.
  const lines = billLines(inv);
  const two = Boolean(lines) && inv.taxMode !== 'none';
  const pad = two ? <td /> : null; // one more column on every row after the lines
  return (
    <article className="bill">
      <div className="bill-top">
        <div className="bill-title">{billTitle({ taxMode: inv.taxMode, sellerGstin: inv.seller?.gstin })}</div>
        <div className="bill-copy">(ORIGINAL FOR RECIPIENT)</div>
      </div>
      {inv.meta.irn && <div className="bill-irn">IRN: {inv.meta.irn}</div>}
      {inv.status === 'cancelled' && <div className="bill-cancelled">CANCELLED: {inv.cancelReason}</div>}
      <table className="bill-grid">
        <tbody>
          <tr>
            <td rowSpan={4} className="party">
              <b>{s.name}</b><br />
              <span className="pre">{s.address}</span>{s.city ? <><br />{s.city}</> : null}<br />
              {s.phone && <>Phone: {s.phone}<br /></>}
              {s.gstin && <>GSTIN/UIN: {s.gstin}<br /></>}
              State Name : {state(s.stateCode)}<br />
              {s.email && <>E-Mail : {s.email}</>}
            </td>
            <td><small>Invoice No.</small><br /><b>{inv.number}</b></td>
            <td><small>Dated</small><br /><b>{printDate(inv.date)}</b>{inv.editedAt ? <><br /><small className="bill-revised">Revised on {printDate(dayOf(inv.editedAt))}</small></> : null}</td>
          </tr>
          {[0, 2, 4].map((n) => (
            <tr key={n}>{metaCells.slice(n, n + 2).map(([k, label]) => <td key={k}><small>{label}</small><br /><b>{showMeta(inv.meta[k])}</b></td>)}</tr>
          ))}
          <tr>
            <td rowSpan={4} className="party">
              <small>Buyer (Bill to)</small><br />
              <b>{b.name}</b><br />
              {b.address && <><span className="pre">{b.address}</span><br /></>}{b.city && <>{b.city}<br /></>}
              {lines && b.phone && <>Phone: {b.phone}<br /></>}
              {b.gstin && <>GSTIN/UIN : {b.gstin}<br /></>}
              State Name : {state(b.stateCode)}<br />
              Place of Supply : {STATE_CODES[inv.placeOfSupply]}
            </td>
            {metaCells.slice(6, 8).map(([k, label]) => <td key={k}><small>{label}</small><br /><b>{showMeta(inv.meta[k])}</b></td>)}
          </tr>
          {[8, 10].map((n) => (
            <tr key={n}>{metaCells.slice(n, n + 2).map(([k, label]) => <td key={k}><small>{label}</small><br /><b>{showMeta(inv.meta[k])}</b></td>)}</tr>
          ))}
          <tr><td colSpan={2}><small>Terms of Delivery</small><br /><b>{inv.meta.termsOfDelivery || ''}</b></td></tr>
        </tbody>
      </table>

      <table className="bill-lines">
        <thead><tr><th>Sl</th><th>Description of Goods</th><th>HSN/SAC</th><th className="num">Quantity</th>{two
          ? <><th className="num">Rate<br />(Incl. GST)</th><th className="num">Rate</th></> : <th className="num">Rate</th>}<th>per</th><th className="num">Disc. %</th><th className="num">Amount</th></tr></thead>
        <tbody>
          {lines && lines.map((l) => (
            <tr key={l.pos}>
              <td>{l.pos}</td>
              <td className="desc"><b>{l.description}</b>{l.subs.map((x, k) => <div key={k} className="sub">{x}</div>)}</td>
              <td>{l.hsn}</td>
              <td className="num"><b>{formatQty(l.qtyMilli)} {unitOf(l)}</b></td>
              {two ? <><td className="num">{formatPaise(l.rateIncl)}</td><td className="num">{formatPaise(l.rateExcl)}</td></> : <td className="num">{formatPaise(l.ratePaise)}</td>}
              <td>{unitOf(l)}</td>
              <td className="num">{l.discountBp ? rate(l.discountBp) : ''}</td>
              <td className="num"><b>{formatPaise(l.taxablePaise)}</b></td>
            </tr>
          ))}
          {!lines && inv.items.map((it) => (
            <tr key={it.pos}>
              <td>{it.pos}</td>
              <td className="desc"><b>{it.description}</b>{it.design && !it.serials.length ? <div className="sub">{it.design}</div> : null}
                {it.serials.map((s2) => <div key={s2.id} className="sub">{s2.serial} {s2.design}</div>)}</td>
              <td>{it.hsn}</td>
              <td className="num"><b>{formatQty(it.qtyMilli)} {unitOf(it)}</b></td>
              <td className="num">{formatPaise(printedRate(it))}</td>
              <td>{unitOf(it)}</td>
              <td className="num">{it.discountBp ? rate(it.discountBp) : ''}</td>
              <td className="num"><b>{formatPaise(it.taxablePaise)}</b></td>
            </tr>
          ))}
          <tr className="sum"><td /><td /><td /><td /><td />{pad}<td /><td /><td className="num">{formatPaise(inv.taxablePaise)}</td></tr>
          {inv.igstPaise > 0 && <tr><td /><td className="right"><b><i>IGST Collected on Sales</i></b></td><td /><td /><td />{pad}<td /><td /><td className="num">{formatPaise(inv.igstPaise)}</td></tr>}
          {inv.cgstPaise > 0 && <tr><td /><td className="right"><b><i>CGST</i></b></td><td /><td /><td />{pad}<td /><td /><td className="num">{formatPaise(inv.cgstPaise)}</td></tr>}
          {inv.sgstPaise > 0 && <tr><td /><td className="right"><b><i>SGST</i></b></td><td /><td /><td />{pad}<td /><td /><td className="num">{formatPaise(inv.sgstPaise)}</td></tr>}
          {inv.roundOffPaise !== 0 && <tr><td /><td className="right"><b><i>Round Off</i></b></td><td /><td /><td />{pad}<td /><td /><td className="num">{formatPaise(inv.roundOffPaise)}</td></tr>}
          <tr className="total"><td /><td className="right">Total</td><td /><td className="num"><b>{formatQty(inv.totalQtyMilli)}</b></td><td />{pad}<td /><td /><td className="num"><b>₹ {formatPaise(inv.totalPaise)}</b></td></tr>
        </tbody>
      </table>
      <div className="bill-words"><small>Amount Chargeable (in words)</small><div><b>{rupeesInWords(inv.totalPaise)}</b></div><small className="eoe">E. &amp; O.E</small></div>

      {isTax && (
        <table className="bill-hsn">
          <thead><tr><th>HSN/SAC</th><th className="num">Taxable Value</th>{inv.taxMode === 'inter'
            ? <><th className="num">IGST Rate</th><th className="num">IGST Amount</th></>
            : <><th className="num">CGST Rate</th><th className="num">CGST Amount</th><th className="num">SGST Rate</th><th className="num">SGST Amount</th></>}<th className="num">Total Tax Amount</th></tr></thead>
          <tbody>
            {[...hsn.values()].map((h) => (
              <tr key={`${h.hsn}${h.rate}`}><td>{h.hsn}</td><td className="num">{formatPaise(h.taxable)}</td>{inv.taxMode === 'inter'
                ? <><td className="num">{rate(h.rate)}%</td><td className="num">{formatPaise(h.igst)}</td></>
                : <><td className="num">{rate(h.rate / 2)}%</td><td className="num">{formatPaise(h.cgst)}</td><td className="num">{rate(h.rate / 2)}%</td><td className="num">{formatPaise(h.sgst)}</td></>}
              <td className="num">{formatPaise(h.cgst + h.sgst + h.igst)}</td></tr>
            ))}
            <tr className="total"><td className="right">Total</td><td className="num">{formatPaise(inv.taxablePaise)}</td>{inv.taxMode === 'inter'
              ? <><td /><td className="num">{formatPaise(inv.igstPaise)}</td></>
              : <><td /><td className="num">{formatPaise(inv.cgstPaise)}</td><td /><td className="num">{formatPaise(inv.sgstPaise)}</td></>}<td className="num">{formatPaise(taxTotal)}</td></tr>
          </tbody>
        </table>
      )}
      {isTax && <div className="bill-words">Tax Amount (in words) : <b>{rupeesInWords(taxTotal)}</b></div>}

      <div className="bill-foot">
        <div>
          {s.pan && <div>Company&apos;s PAN : <b>{s.pan}</b></div>}
          <div className="decl"><u>Declaration</u><br />{s.declaration}</div>
          {s.terms && <div className="decl pre">{s.terms}</div>}
          {inv.note && <div className="decl">Note: {inv.note}</div>}
        </div>
        <div>
          {(s.bankName || s.bankAccount) && (
            <div className="bank"><small>Company&apos;s Bank Details</small><br />
              A/c Holder&apos;s Name : <b>{s.name}</b><br />Bank Name : <b>{s.bankName}</b><br />A/c No. : <b>{s.bankAccount}</b><br />
              Branch &amp; IFS Code : <b>{[s.bankBranch, s.bankIfsc].filter(Boolean).join(' & ')}</b></div>
          )}
          <div className="sign">for {s.name}<br /><br /><br />Authorised Signatory</div>
        </div>
      </div>
      {s.jurisdiction && <div className="bill-juris">SUBJECT TO {s.jurisdiction.toUpperCase()} JURISDICTION</div>}
      <div className="bill-juris">This is a Computer Generated Invoice</div>
    </article>
  );
}
