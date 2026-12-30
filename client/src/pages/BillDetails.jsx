// "Transport and order details" on New bill: the optional header fields of a printed tax invoice, grouped in plain
// words. Closed, it is one clear row (with a summary once something is filled in); open, small named groups with a
// hint each. The printed bill keeps the standard invoice labels (INVOICE_META_FIELDS).
import { useState } from 'react';
import { Field, todayIso } from '../ui.jsx';

const GROUPS = [
  { title: 'Transport', fields: [
    ['vehicleNo', 'Vehicle number', 'Like MP07 AB 1234'],
    ['dispatchedThrough', 'Transporter or driver', 'Like a transport company or the driver\'s name'],
    ['destination', 'Destination town', 'Where the goods are going'],
    ['ewayBillNo', 'e-way bill number', 'Only if you made an e-way bill for this delivery'],
    ['dispatchDocNo', 'LR or dispatch document number', 'The transporter\'s receipt number, if any'],
  ] },
  { title: 'Buyer\'s order', fields: [
    ['buyerOrderNo', 'Order number', 'The number on the buyer\'s order or message'],
    ['buyerOrderDate', 'Order date', null, 'date'],
  ] },
  { title: 'Payment and delivery', fields: [
    ['paymentTerms', 'Payment terms', 'Like Cash, UPI, or 15 days credit'],
    ['termsOfDelivery', 'Delivery terms', 'Like Door delivery or Free delivery to Gwalior'],
    ['deliveryNote', 'Delivery note number', 'If you gave a separate delivery note'],
    ['deliveryNoteDate', 'Delivery note date', null, 'date'],
  ] },
];
const MORE = [
  ['referenceNo', 'Reference number and date', 'Any other reference the buyer asked for'],
  ['otherReferences', 'Other references', ''],
  ['irn', 'e-invoice IRN', 'Only if you generated an e-invoice for this bill on the government portal'],
];
const ALL = [...GROUPS.flatMap((g) => g.fields), ...MORE];
const SHORT = { vehicleNo: 'Vehicle', dispatchedThrough: 'Transporter', destination: 'To', ewayBillNo: 'e-way bill', dispatchDocNo: 'LR',
  buyerOrderNo: 'Order', buyerOrderDate: 'Order date', paymentTerms: 'Payment', termsOfDelivery: 'Delivery', deliveryNote: 'Delivery note',
  deliveryNoteDate: 'Delivery note date', referenceNo: 'Reference', otherReferences: 'Other ref.', irn: 'IRN' };

export default function BillDetails({ meta, setMeta, creditOn = false }) {
  const [open, setOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreFilled = MORE.some(([k]) => meta[k]);
  const filled = ALL.filter(([k]) => meta[k]);
  const summary = filled.map(([k]) => `${SHORT[k]}: ${meta[k]}`).join(' · ');
  const input = ([k, label, hint, type]) => (
    <Field key={k} label={label} id={`m-${k}`} hint={(k === 'paymentTerms' && creditOn ? 'Prints on the bill. Credit is kept in Payment below and never prints.' : hint) || undefined}>
      <input id={`m-${k}`} type={type || 'text'} maxLength={100} max={type === 'date' ? todayIso() : undefined} value={meta[k] || ''} onChange={(e) => setMeta((m) => ({ ...m, [k]: e.target.value }))} />
    </Field>
  );
  if (!open) {
    return (
      <button type="button" className="disclosure" aria-expanded="false" onClick={() => { setMoreOpen(moreFilled); setOpen(true); }}>
        <span className="disclosure-text">
          <b>Transport and order details</b> <span className="muted">(optional)</span>
          <span className="small muted">{filled.length ? summary : 'Only if you are sending goods by transport, or the buyer gave an order number.'}</span>
        </span>
        <span className="disclosure-sign" aria-hidden="true">{filled.length ? 'Edit' : 'Add'}</span>
      </button>
    );
  }
  return (
    <section className="details-panel" aria-label="Transport and order details">
      <div className="panel-head">
        <h3>Transport and order details <span className="muted small">(optional)</span></h3>
        <button type="button" className="btn small" onClick={() => setOpen(false)} aria-expanded="true">✓ Done</button>
      </div>
      <p className="hint">Fill in only what applies. Whatever you type is printed in the bill's header.</p>
      {GROUPS.map((g) => (
        <fieldset key={g.title} className="group"><legend>{g.title}</legend><div className="grid2">{g.fields.map(input)}</div></fieldset>
      ))}
      <div className="more">
        <button type="button" className="btn small" aria-expanded={moreOpen} aria-controls="bill-more-fields" onClick={() => setMoreOpen((o) => !o)}>
          {moreOpen ? 'Hide reference and e-invoice fields' : 'Show reference and e-invoice fields'}
        </button>
        {moreOpen && (
          <fieldset id="bill-more-fields" className="group"><legend>Reference and e-invoice</legend><div className="grid2">{MORE.map(input)}</div></fieldset>
        )}
      </div>
    </section>
  );
}
