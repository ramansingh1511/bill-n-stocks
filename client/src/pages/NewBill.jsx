import { useEffect, useMemo, useRef, useState } from 'react';
import { get, newClientKey, post } from '../api.js';
import { go, hashQuery } from '../App.jsx';
import { CancelQuestions } from './Credit.jsx';
import { ErrorBox, Field, PaidAhead, Segmented, money, qty, selectOnTap, todayIso, useLoad } from '../ui.jsx';
import { checkPastDate } from '../../../shared/dates.js';
import { clearLeaveGuard, useConfirm, useLeaveGuard } from '../dialog.jsx';
import { STATE_CODES, computeInvoice, formatPaise, parseDiscount, parseQty, parseRupees, printedRates, splitIncluded, taxModeFor, withGst } from '../../../shared/gst.js';
import { EXAMPLES, whatsappNumber } from '../../../shared/validate.js';
import BillDetails from './BillDetails.jsx';
import ProductPicker from '../ProductPicker.jsx';
import { PlacePick, usualOf } from '../places.jsx';
import { editBlock } from './BillView.jsx';

// typedRate: a person typed the price in the box. A price nobody typed is never sent: the server uses the product's
// stored price with its own GST setting, and the box only shows it the way the bill's prices are.
const emptyLine = () => ({ key: Math.random().toString(36).slice(2), productId: '', designId: '', qty: '1', rate: '', typedRate: false, discountPct: '', unitIds: [], typed: null, placeId: '' });
// A line kept on the device before this change has its price filled in and was always sent: it counts as typed.
const isTyped = (l) => (l.typedRate ?? l.rate !== '') && l.rate !== '';
const asBox = (paise) => formatPaise(paise).replace(/,/g, '');
/**
 * The product's price as it was when it was picked on this line (keptPaise, keptIncl), so an open bill never changes
 * its total when the owner changes the price meanwhile. Lines kept before this was added follow the product.
 */
// A line of a saved bill being edited also keeps the GST rate and HSN printed on it (keptRate, keptHsn): the server keeps them.
const basis = (l, p) => ({ ...p, pricePaise: l.keptPaise ?? p.pricePaise, priceIncludesTax: l.keptIncl ?? p.priceIncludesTax, gstRateBp: l.keptRate ?? p.gstRateBp, hsn: l.keptHsn ?? p.hsn });

/**
 * One line on the screen is one product (30 Dec 2026); its parts are the designs on it, each saved as a row of its own,
 * as before: [{ designId, qtyText, milli, unitIds, placeId }]. Pieces with serial numbers of any design go on one line
 * (unitDesign says which design each is); a counted product with designs has a quantity per design (qtyBy). A line
 * kept on the device in the shape before (one designId with qty or unitIds) reads the same way.
 */
export function partsOf(l, p) {
  if (!p) return [];
  if (p.trackSerials) {
    const by = new Map();
    for (const u of l.unitIds || []) {
      const d = l.unitDesign?.[u] || l.designId;
      if (!d) continue;
      if (!by.has(d)) by.set(d, []);
      by.get(d).push(u);
    }
    return [...by].map(([designId, unitIds]) => ({ designId, qtyText: '', milli: unitIds.length * 1000, unitIds, placeId: '' }));
  }
  if (p.designs.length > 1) {
    const qtys = l.qtyBy || (l.designId ? { [l.designId]: l.qty } : {});
    const places = l.placeBy || (l.designId && l.placeId ? { [l.designId]: l.placeId } : {});
    return p.designs.filter((d) => String(qtys[d.id] ?? '').trim() !== '')
      .map((d) => ({ designId: d.id, qtyText: String(qtys[d.id]), milli: parseQty(String(qtys[d.id])) || 0, unitIds: [], placeId: places[d.id] || '', bad: badQty(qtys[d.id]) }));
  }
  const d = l.designId || p.designs[0]?.id;
  // Typed per colour and now one colour left (the others switched off): the quantity typed for that colour.
  const text = l.qtyBy && !l.designId ? String(l.qtyBy[d] ?? '') : l.qty;
  const place = l.placeBy && !l.designId ? (l.placeBy[d] || '') : (l.placeId || '');
  return d ? [{ designId: d, qtyText: text, milli: parseQty(text) || 0, unitIds: [], placeId: place }] : [];
}

/** Something typed in a quantity box that is neither a quantity nor a plain 0 ("2.", ".5", "2x"): never read as nothing. */
export const badQty = (t) => {
  const s = String(t ?? '').replace(/[,\s]/g, '');
  return s !== '' && parseQty(s) === null && !/^(0+(\.0*)?|\.0+)$/.test(s);
};

/** A quantity typed for a colour the product no longer has (switched off while the bill was open). */
export function goneQty(l, p) {
  if (!p || p.trackSerials) return false;
  const listed = new Set(p.designs.map((d) => d.id));
  if (l.qtyBy && !l.designId) return Object.entries(l.qtyBy).some(([id, t]) => !listed.has(id) && String(t ?? '').trim() !== '' && (badQty(t) || parseQty(String(t)) !== null));
  return Boolean(l.designId && !listed.has(l.designId));
}

/**
 * The price shown in the box for a price nobody typed: the product's stored price, turned the way the bill's prices
 * are (with GST inside, or GST extra) when the bill has the "Prices are" choice. `want` is true, false, or null (no choice).
 */
export function shownPrice(p, want, taxMode) {
  if (p.pricePaise == null) return null; // no price yet: the box stays empty and asks for one
  if (want === null || taxMode === 'none' || !p.gstRateBp || want === Boolean(p.priceIncludesTax)) return p.pricePaise;
  return want ? withGst(p.pricePaise, p.gstRateBp) : splitIncluded(p.pricePaise, p.gstRateBp, taxMode).taxable;
}

// A bill being made is kept on this device (this tab) until it is saved, so going to Stock to add a delivery and
// coming back doesn't lose it.
const draftKey = (me) => `new-bill-${me.shop?.id || me.shop?.code || ''}-${me.user?.id || ''}`;
const readDraft = (me) => { try { return JSON.parse(window.sessionStorage.getItem(draftKey(me)) || 'null'); } catch { return null; } };

/**
 * A saved bill's rows as lines on the screen (Edit): rows of one product at the same price, GST setting and discount
 * make one line, as on the printed bill. Each keeps its price as it was on the bill, never today's price.
 */
export function linesOfBill(items, placeBy = null) {
  const by = new Map();
  for (const it of items) {
    const k = [it.productId, it.ratePaise, it.rateIncludesTax ? 1 : 0, it.discountBp].join('|');
    if (!by.has(k)) by.set(k, { ...emptyLine(), productId: it.productId, productName: it.description, designId: '', qty: '', qtyBy: {}, unitIds: [], unitDesign: {},
      keptPaise: it.ratePaise, keptIncl: Boolean(it.rateIncludesTax), keptRate: it.gstRateBp, keptHsn: it.hsn, placeBy: {}, discountPct: it.discountBp ? String(it.discountBp / 100) : '' });
    const l = by.get(k);
    if (it.serials?.length) for (const x of it.serials) { l.unitIds.push(x.id); l.unitDesign[x.id] = it.designId; }
    else l.qtyBy[it.designId] = String((Number(l.qtyBy[it.designId] || 0) * 1000 + it.qtyMilli) / 1000);
    if (placeBy?.[it.designId]) l.placeBy[it.designId] = placeBy[it.designId];
  }
  // One design on the line: its quantity is also the line's own, so the box shows it before the products have loaded.
  return [...by.values()].map((l) => {
    if (l.unitIds.length) return { ...l, qtyBy: null, placeBy: null };
    const ds = Object.keys(l.qtyBy);
    return ds.length === 1 ? { ...l, designId: ds[0], qty: l.qtyBy[ds[0]], placeId: l.placeBy[ds[0]] || '' } : l;
  });
}

export default function NewBill({ ctx, edit = null }) {
  const { shop, flags } = ctx.me;
  // Edit: the saved bill, as GET /invoices/:id/edit gives it. Nothing of it is kept on the device: it is on the server.
  const editing = Boolean(edit);
  // A shop without a GSTIN can't charge GST, so all its bills are to customers without GSTIN.
  const canGst = Boolean(shop.gstin);
  const canNg = Boolean(flags.non_gst_billing);
  const [draft] = useState(() => {
    if (edit) return null;
    const d = readDraft(ctx.me);
    // A bill that waits for an answer always comes back, even if its book was switched off meanwhile (it may be saved).
    return d && (d.sent || (d.book === 'gst' ? canGst : canNg)) && Array.isArray(d.lines) && d.lines.length ? d : null;
  });
  const [book, setBook] = useState(edit ? edit.book : draft?.book || (!canGst || (hashQuery().get('book') === 'ng' && canNg) ? 'ng' : 'gst'));
  const products = useLoad(() => get('/products'), [], { pollMs: 20000 });
  // Dealers' New supply: the dealer comes with the address, unless a bill kept on this device opens first.
  const [dealerWaits] = useState(() => { try { const d = hashQuery().get('dealer') ? JSON.parse(window.sessionStorage.getItem('new-bill-dealer') || 'null') : null; window.sessionStorage.removeItem('new-bill-dealer'); return d; } catch { return null; } });
  const editCustomer = edit?.customerId ? { id: edit.customerId, name: edit.buyer.name, gstin: edit.buyer.gstin, stateCode: edit.buyer.stateCode, address: edit.buyer.address, city: edit.buyer.city, phone: edit.buyer.phone } : null;
  const [customer, setCustomer] = useState(edit ? editCustomer : draft?.customer || (dealerWaits && !draft ? dealerWaits : null));
  const [buyerName, setBuyerName] = useState(edit && !edit.customerId ? edit.buyer.name : draft?.buyerName ?? 'Cash customer');
  const [placeOfSupply, setPlaceOfSupply] = useState(edit ? edit.placeOfSupply : draft?.placeOfSupply || (!draft && dealerWaits?.stateCode) || shop.stateCode);
  const [lines, setLines] = useState(() => (edit ? linesOfBill(edit.items, edit.placeBy) : draft ? draft.lines.map((l) => ({ ...emptyLine(), ...l, typed: null,
    // A line kept before typed prices were told apart had its price filled in and always sent: it counts as typed.
    typedRate: l.typedRate ?? (typeof l.rate === 'string' && l.rate !== '') })) : [emptyLine()]));
  const [meta, setMeta] = useState(edit ? { ...edit.meta } : draft?.meta || {});
  const [note, setNote] = useState(edit ? edit.note || '' : draft?.note || '');
  const [reason, setReason] = useState(''); // Edit: why the bill is changed, kept with the copy of the bill as it was
  const [doneEdit, setDoneEdit] = useState(false);
  const editKey = useRef(newClientKey()); // Edit: the same key for every retry of this change
  const [restored, setRestored] = useState(Boolean(draft));
  // Final price: a bill keeps the way it was started. A bill begun before the owner switched it on goes on without
  // the choice; one begun with it keeps it, even if it is switched off meanwhile.
  const fpOn = Boolean(flags.final_price_billing && shop.gstin);
  // Edit: each line keeps its price as it was on the bill, with its own GST setting, so the choice is not shown.
  const [fpRow, setFpRow] = useState(() => (edit ? false : draft ? Boolean(draft.fpRow) : fpOn));
  const [priceMode, setPriceMode] = useState(draft?.priceMode || 'final');
  const [modeNote, setModeNote] = useState('');
  const introKey = `final-price-intro-${ctx.me.user?.id || ''}`;
  const [introSeen, setIntroSeen] = useState(() => { try { return Boolean(window.localStorage.getItem(introKey)); } catch { return true; } });
  // Words typed in a customer box but not picked or saved: the bill is not saved for "Cash customer" over them.
  const [customerPending, setCustomerPending] = useState({ search: '', adding: false });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const clientKey = useRef(draft?.clientKey || newClientKey()); // the same key for every retry of this bill
  const running = useRef(false); // a second press before the page redraws sends nothing more
  // A Save waiting for its answer. The exact bill as sent, with its key, is kept on this device before it goes. While it
  // waits, the bill is locked: nothing on it can change, and Save bill sends exactly that bill again, which the server
  // answers with the saved bill or saves once, however late the first Save arrives. Only a definite answer to that Save
  // ends the wait: saved, or refused with a reason. An answer touches only its own bill, and only while this page is open.
  const sent = useRef(draft?.sent || null);
  const [waiting, setWaiting] = useState(Boolean(draft?.sent));
  // A bill kept by an older version of the app, whose Save got no answer: asked about once, by its key.
  const legacy = useRef(Boolean(draft?.unanswered && !draft?.sent));
  const [noAnswers, setNoAnswers] = useState(0);
  const [savedBefore, setSavedBefore] = useState(null); // "already saved, before your change": open it, or a new bill // Saves in a row with no answer, to say plainly when it lasts
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  // The last bill was saved while this page was closed (its answer came late): said once, so it isn't typed again.
  const [lateSaved] = useState(() => { try { const k = `saved-note-${draftKey(ctx.me)}`; const v = JSON.parse(window.sessionStorage.getItem(k) || 'null'); window.sessionStorage.removeItem(k); return v; } catch { return null; } });
  const waReady = Boolean(ctx.me.whatsapp?.ready);
  const waConnected = Boolean(ctx.me.whatsapp?.connected);
  // Who started this bill: if someone else signs in on this device (another tab) before it is saved, it isn't saved as theirs.
  const startedBy = useRef(draft?.startedBy || ctx.me.user?.id || '');
  // "Send on WhatsApp" starts ticked (when the owner chose that) only for a customer with a saved mobile number.
  const tickFor = (c) => Boolean(ctx.me.whatsapp?.sendByDefault && c?.phone && !whatsappNumber(c.phone).error);
  const [wa, setWa] = useState(draft?.wa || { send: false, phone: '' });
  // Warehouses (only while the administrator has them on, and from the second open one): "Goods from", for the owner's
  // own record. Never on the bill. It starts on the usual warehouse on every new bill; it is not remembered from the last.
  // Edit: the place the bill's goods left, when they all left one place.
  const [billPlace, setBillPlace] = useState(() => { if (edit) { const v = [...new Set(Object.values(edit.placeBy || {}))]; return v.length === 1 ? v[0] : ''; } return draft?.placeId || ''; });
  const firstBillPlace = useRef(billPlace);
  // The customer's number, printed on the bill: from the picked customer, changed or cleared for this bill only.
  const [buyerPhone, setBuyerPhone] = useState(edit ? edit.buyer.phone || '' : draft ? (draft.buyerPhone ?? draft.customer?.phone ?? '') : (dealerWaits?.phone || ''));
  // Credit: how this bill is paid (never printed). Nothing picked to start with, so credit is never forgotten. Kept with
  // the half-made bill and sent with it even when credit was switched off meanwhile, so that the server can refuse it.
  const noChoice = { mode: '', paid: '', how: 'cash', newMoney: false, cancelLater: false };
  const [pay, setPay] = useState(draft?.pay || noChoice);
  const creditOn = Boolean(ctx.me.credit);
  // Typed by hand (not taken from a customer): kept when a customer with no number is picked.
  const [phoneTyped, setPhoneTyped] = useState(Boolean(draft?.buyerPhoneTyped));
  const [placeNote, setPlaceNote] = useState('');

  // These follow the customer, but not on the first draw, so a bill kept from before comes back as it was.
  const firstDraw = useRef(true);
  useEffect(() => { if (!firstDraw.current) setCustomer(null); }, [book]);
  useEffect(() => { if (!firstDraw.current) setPlaceOfSupply(customer?.stateCode || shop.stateCode); }, [customer, shop.stateCode]);
  // The WhatsApp number is the customer's: another customer (or none) never keeps the one before's number.
  // A customer with a number brings it. A number typed while no customer was on the bill stays when a customer without a
  // number is picked or added. Once a number belongs to one customer, any change of customer (another one, a new one,
  // taken off, a typed name, another book) clears it, and the WhatsApp number with it: it is never sent to someone else.
  const prevCustomer = useRef(edit ? editCustomer : draft ? draft.customer || null : dealerWaits || null);
  useEffect(() => {
    if (firstDraw.current) return;
    const prev = prevCustomer.current;
    prevCustomer.current = customer;
    if ((prev?.id ?? null) === (customer?.id ?? null)) return;
    const keep = !prev && customer && !customer.phone && phoneTyped ? buyerPhone : '';
    if (!keep) setPhoneTyped(false);
    setPay(noChoice); // another customer clears the choice, as it clears the WhatsApp number
    setWa({ send: tickFor(customer), phone: customer?.phone || keep });
    setBuyerPhone(customer?.phone || keep);
    if (customer?.phone) setPhoneTyped(false);
  }, [customer]); // eslint-disable-line react-hooks/exhaustive-deps
  // The WhatsApp number starts as the mobile number and follows it until someone types in the WhatsApp box.
  // Clearing the mobile number doesn't clear the WhatsApp number: the bill can still be sent there.
  useEffect(() => { if (!firstDraw.current) setWa((w) => (w.typed || !buyerPhone.trim() ? w : { ...w, phone: buyerPhone })); }, [buyerPhone]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { firstDraw.current = false; }, []);

  // Edit: what this bill already took is free for it again, so its own stock and pieces count as available.
  const own = useMemo(() => {
    const milli = new Map(); const units = new Map();
    for (const it of edit?.items || []) {
      if (!it.designId) continue;
      milli.set(it.designId, (milli.get(it.designId) || 0) + it.qtyMilli);
      for (const x of it.serials || []) units.set(it.productId, [...(units.get(it.productId) || []), { id: x.id, serial: x.serial, variantId: it.designId, design: x.design }]);
    }
    return { milli, units };
  }, [edit]);
  const billRate = useMemo(() => new Map((edit?.items || []).map((it) => [it.productId, { gstRateBp: it.gstRateBp, hsn: it.hsn }])), [edit]);
  const list = useMemo(() => (products.data?.products || []).map((p) => (!edit || !billRate.has(p.id) ? p : { ...p, ...billRate.get(p.id) })).map((p) => (!edit || !p.designs.some((d) => own.milli.has(d.id)) ? p
    : { ...p, stockMilli: p.stockMilli + p.designs.reduce((n, d) => n + (own.milli.get(d.id) || 0), 0), designs: p.designs.map((d) => ({ ...d, stockMilli: d.stockMilli + (own.milli.get(d.id) || 0) })) })), [products.data, own, edit, billRate]);
  const byId = useMemo(() => new Map(list.map((p) => [p.id, p])), [list]);
  const openPlaces = (ctx.me.warehouses && products.data?.places) || [];
  const whOn = openPlaces.length >= 2;
  const usualPlace = usualOf(openPlaces);
  const fromId = openPlaces.some((x) => x.id === billPlace) ? billPlace : usualPlace?.id || '';
  // The chosen warehouse was closed (while the bill is open, or kept on the device): the usual one is chosen, and said.
  // Never on a locked bill: nothing on it changes, and the server records it under the first warehouse.
  useEffect(() => {
    if (!whOn || waiting) return;
    const gone = billPlace && !openPlaces.some((x) => x.id === billPlace);
    const isGone = (id) => id && !openPlaces.some((x) => x.id === id);
    const goneLines = lines.some((l) => isGone(l.placeId) || Object.values(l.placeBy || {}).some(isGone));
    if (gone || goneLines) {
      if (gone) setPlaceNote(`That warehouse is closed now, so this bill goes from ${usualPlace?.name || 'the usual one'}.`);
      if (gone) setBillPlace('');
      if (goneLines) setLines((ls) => ls.map((l) => ({ ...l, placeId: isGone(l.placeId) ? '' : l.placeId,
        ...(l.placeBy ? { placeBy: Object.fromEntries(Object.entries(l.placeBy).filter(([, v]) => !isGone(v))) } : {}) })));
    }
  }, [whOn, waiting, openPlaces.map((x) => x.id).join(','), billPlace]); // eslint-disable-line react-hooks/exhaustive-deps
  const placeName = (id) => openPlaces.find((x) => x.id === id)?.name || '';
  const partFrom = (x) => (x.placeId && openPlaces.some((o) => o.id === x.placeId) ? x.placeId : fromId);
  const taxMode = taxModeFor({ book, nonGstMode: shop.nonGstMode, shopHasGstin: Boolean(shop.gstin), shopStateCode: shop.stateCode, placeOfSupplyCode: placeOfSupply });
  const rowActive = fpRow && taxMode !== 'none'; // the "Prices are" choice is on this bill
  const want = rowActive ? priceMode === 'final' : null;

  // The live preview uses the same maths as the server, which works the bill out again when it is saved.
  // As the server works it out: a typed price with the bill's choice (or the product's own setting), a price nobody
  // typed as the product keeps it.
  // A line with designs is worked out on the same rows the server saves (one per design), so the total shown is the
  // total saved, to the paisa.
  const work = (ls, w) => {
    const ready = ls.map((l) => {
      const p0 = byId.get(l.productId);
      if (!p0) return null;
      const p = basis(l, p0);
      const typed = isTyped(l);
      const r = typed ? parseRupees(l.rate) : p.pricePaise;
      const discountBp = flags.line_discounts ? parseDiscount(l.discountPct) : 0;
      const rows = partsOf(l, p0).filter((x) => x.milli > 0);
      if (!rows.length || r === null || discountBp === null) return null; // a wrong discount shows its message at the box, never an odd total
      return rows.map((x) => ({ qtyMilli: x.milli, ratePaise: r, discountBp, gstRateBp: p.gstRateBp, rateIncludesTax: typed && w !== null ? w : p.priceIncludesTax, hsn: p.hsn, design: '', serials: [] }));
    });
    const ok = ready.filter(Boolean).flat();
    const one = (rows) => { const c = computeInvoice(rows, taxMode); return { amount: c.totalPaise - c.roundOffPaise, rates: printedRates(c.lines, taxMode) }; };
    const each = ready.map((x) => (x ? one(x) : null));
    return { sums: computeInvoice(ok, taxMode), perLine: each.map((x) => (x ? x.amount : null)), rates: each.map((x) => (x ? x.rates : null)) };
  };
  const preview = useMemo(() => work(lines, want), [lines, byId, taxMode, want]); // eslint-disable-line react-hooks/exhaustive-deps
  const choosePrices = (mode) => {
    if (mode === priceMode) return;
    const before = preview.sums.totalPaise;
    const after = work(lines, mode === 'final').sums.totalPaise;
    setPriceMode(mode);
    setModeNote(after !== before ? `Total is now ${money(after)}. It was ${money(before)}.`
      : `Prices now show ${mode === 'final' ? 'GST included' : 'GST extra'}. The total is the same.`);
  };

  const started = lines.some((l) => l.productId) || Boolean(customer) || Object.values(meta).some(Boolean) || Boolean(note);
  // Moving to another page keeps the bill (below), so it doesn't ask; closing the tab still warns.
  // Edit: warns only when something on the screen differs from the bill as it opened.
  const editShape = JSON.stringify([lines.map(({ typed, key: _k, ...l }) => l), customer?.id ?? buyerName, placeOfSupply, meta, note, buyerPhone, billPlace]);
  const firstShape = useRef(null);
  if (editing && firstShape.current === null && products.data) firstShape.current = editShape;
  useLeaveGuard(editing ? !doneEdit && firstShape.current !== null && (editShape !== firstShape.current || Boolean(reason.trim())) : started, editing ? 'Your changes to this bill are not saved.' : 'This bill is not saved yet.', { kept: !editing });
  const finished = useRef(false); // saved (or found saved): nothing of it is kept any more, even by a last redraw
  useEffect(() => { // keep the bill on this device until it is saved
    if (finished.current || editing) return;
    try {
      if (started) window.sessionStorage.setItem(draftKey(ctx.me), JSON.stringify({ book, customer, buyerName, buyerPhone, buyerPhoneTyped: phoneTyped, pay, placeOfSupply, meta, note, wa, fpRow, priceMode, placeId: billPlace,
        lines: lines.map(({ typed, ...l }) => l), clientKey: clientKey.current, sent: sent.current, unanswered: legacy.current, startedBy: startedBy.current }));
      else window.sessionStorage.removeItem(draftKey(ctx.me));
    } catch { /* a full or blocked storage: the bill only isn't kept */ }
  }, [started, book, customer, buyerName, buyerPhone, phoneTyped, pay, placeOfSupply, meta, note, wa, lines, waiting, fpRow, priceMode, billPlace]); // eslint-disable-line react-hooks/exhaustive-deps
  const confirm = useConfirm();
  // "Start a new bill" clears everything on this bill: it asks first when there is something to lose.
  const startAgain = async () => {
    const open = Boolean(sent.current) || running.current || legacy.current;
    if (started || open) {
      const ok = await confirm({
        title: 'Start a new bill?',
        body: open
          ? 'This bill is still waiting for an answer from the server, so it may already be saved. If it was, it is in Bills. If it wasn\'t, it must be typed again: check Bills first, so it isn\'t billed twice.'
          : 'The lines, customer and details of this bill are deleted.',
        confirmLabel: 'Start a new bill', cancelLabel: 'Keep this bill', danger: true,
      });
      if (!ok) return;
    }
    try { window.sessionStorage.removeItem(draftKey(ctx.me)); } catch { /* nothing kept */ }
    // The old bill's answer, if it still comes, finds another key here and touches nothing; its Save no longer holds
    // the button.
    running.current = false; setBusy(false); setSavedBefore(null);
    clientKey.current = newClientKey(); sent.current = null; legacy.current = false; setWaiting(false); setNoAnswers(0); startedBy.current = ctx.me.user?.id || '';
    // The next bill is of a type that is switched on, and starts at the shop's own state (no IGST carried over).
    if (book === 'ng' ? !canNg : !canGst) setBook(canGst ? 'gst' : 'ng');
    setPlaceOfSupply(shop.stateCode);
    setLines([emptyLine()]); setCustomer(null); setBuyerName('Cash customer'); setMeta({}); setNote(''); setError(null); setRestored(false);
    setFpRow(fpOn); setPriceMode('final'); setModeNote('');
    setWa({ send: false, phone: '' });
    setBillPlace(''); setPlaceNote(''); setBuyerPhone(''); setPhoneTyped(false); setPay(noChoice);
  };

  // "Total is now …" is about one tap: anything else that changes the bill takes it away (F2).
  useEffect(() => { setModeNote(''); }, [lines.length, customer, placeOfSupply, book]);
  // The box Save stopped at, marked as wrong until the line changes.
  const [mark, setMark] = useState(null);
  useEffect(() => { setMark(null); }, [lines]);
  const update = (i, patch) => { setModeNote(''); setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l))); };
  const [stockRound, setStockRound] = useState(0); // reloads the serial lists after a refused save
  /**
   * A serial typed on line i whose product is already on another line at the price it came with: the piece is ticked
   * there and line i stays free. False when there is no such line (or the piece is already on one).
   */
  const pieceElsewhere = (i, productId, serial) => {
    // The piece is already on a line: say so and change nothing (it is billed once).
    const on = lines.findIndex((l, k) => k !== i && l.unitIds.includes(serial.unitId));
    if (on >= 0) {
      setLines((ls) => ls.map((l, k) => (k === i ? { ...l, typed: null, joined: `${serial.serial} is already on line ${on + 1}.` } : l)));
      return true;
    }
    const discounted = (l) => Boolean(flags.line_discounts && parseDiscount(l.discountPct));
    const j = lines.findIndex((l, k) => k !== i && l.productId === productId && !isTyped(l) && !discounted(l));
    if (j < 0) return false;
    setLines((ls) => ls.map((l, k) => {
      // The line it was typed on is emptied (no other product stays on the bill from it), and says where the piece went.
      if (k === i) return { ...emptyLine(), key: l.key, joined: `${serial.serial} added to line ${j + 1}, with the other pieces of ${l.productName && l.productId === productId ? l.productName : (byId.get(productId)?.name || 'this product')}.` };
      if (k !== j || l.unitIds.includes(serial.unitId) || ls.some((x, m) => m !== j && x.unitIds.includes(serial.unitId))) return l;
      return { ...l, unitIds: [...l.unitIds, serial.unitId], unitDesign: { ...(l.unitDesign || {}), [serial.unitId]: serial.designId } };
    }));
    return true;
  };

  // What each line takes, so every other line shows only what is left and offers no piece twice.
  const taken = useMemo(() => lines.map((l) => {
    const p = byId.get(l.productId);
    if (!p) return null;
    return { productId: p.id, parts: partsOf(l, p) };
  }), [lines, byId]);
  const elsewhere = (i) => {
    const product = new Map(); const design = new Map(); const units = new Map(); const linesOf = new Map();
    taken.forEach((t, j) => {
      if (!t || j === i) return;
      for (const x of t.parts) {
        product.set(t.productId, (product.get(t.productId) || 0) + x.milli);
        design.set(x.designId, (design.get(x.designId) || 0) + x.milli);
        for (const u of x.unitIds) units.set(u, j + 1);
      }
      linesOf.set(t.productId, [...(linesOf.get(t.productId) || []), j + 1]);
    });
    return { product, design, units, linesOf };
  };

  // What the other lines of this bill take from each warehouse, per design (counted products only).
  const roomTaken = (i, skipDesign) => {
    const m = new Map();
    lines.forEach((l, j) => {
      const p = byId.get(l.productId);
      if (!p || p.trackSerials) return;
      for (const x of partsOf(l, p)) {
        if (j === i && x.designId === skipDesign) continue;
        const k = `${x.designId}|${partFrom(x)}`;
        m.set(k, (m.get(k) || 0) + x.milli);
      }
    });
    return m;
  };

  // Rows together may not take more than the stock (unless the owner allows negative stock).
  function shortage() {
    if (flags.allow_negative_stock) return null;
    const need = new Map();
    taken.forEach((t, j) => {
      if (!t) return;
      for (const x of t.parts) {
        const n = need.get(x.designId) || { milli: 0, lines: [], productId: t.productId };
        n.milli += x.milli; if (!n.lines.includes(j + 1)) n.lines.push(j + 1); need.set(x.designId, n);
      }
    });
    for (const [designId, n] of need) {
      const p = byId.get(n.productId); const d = p?.designs.find((x) => x.id === designId);
      if (d && n.milli > d.stockMilli) {
        const name = `${p.name}${p.designs.length > 1 ? ` (${d.design || 'Default'})` : ''}`;
        const where = n.lines.length > 1 ? `lines ${n.lines.join(' and ')} together ask for ${qty(n.milli)}` : `line ${n.lines[0]} asks for ${qty(n.milli)}`;
        return `${name}: ${where}, but only ${qty(d.stockMilli)} is in stock. Lower the quantity, or add the stock you received first. This bill stays here while you do.`;
      }
    }
    return null;
  }

  /** Keeps the bill on this device now, not at the next redraw: before a Save goes, and when its answer comes. */
  const keepNow = () => {
    if (editing) return;
    try {
      window.sessionStorage.setItem(draftKey(ctx.me), JSON.stringify({ book, customer, buyerName, buyerPhone, buyerPhoneTyped: phoneTyped, pay, placeOfSupply, meta, note, wa, fpRow, priceMode, placeId: billPlace,
        lines: lines.map(({ typed, ...l }) => l), clientKey: clientKey.current, sent: sent.current, unanswered: legacy.current, startedBy: startedBy.current }));
    } catch { /* storage blocked */ }
  };
  /** The bill with key `key` is saved: it opens, if this page is still open with that very bill. */
  function opened(invoice, key, whatsapp) {
    const k = draftKey(ctx.me);
    if (!alive.current || clientKey.current !== key) {
      // The page was left, or another bill started: nothing on the screen changes. The kept copy of that bill goes,
      // and New bill says once that it was saved, so it isn't typed again.
      try {
        const d = JSON.parse(window.sessionStorage.getItem(k) || 'null');
        if (d?.clientKey === key) window.sessionStorage.removeItem(k);
        if (!alive.current) window.sessionStorage.setItem(`saved-note-${k}`, JSON.stringify({ id: invoice.id, number: invoice.number }));
      } catch { /* storage blocked */ }
      return;
    }
    finished.current = true; sent.current = null; legacy.current = false; setWaiting(false);
    try { window.sessionStorage.removeItem(k); } catch { /* nothing kept */ }
    if (whatsapp?.error) window.sessionStorage.setItem(`wa-note-${invoice.id}`, whatsapp.error);
    clientKey.current = newClientKey();
    clearLeaveGuard();
    go(`bill/${invoice.id}?saved=1`);
  }
  // Coming back to a bill that waits (a reload, another page, the app updated, the tab shown again): the server is
  // asked whether it was saved. Saved: it opens. Not saved yet: it stays locked, because the first Save may still
  // arrive; Save bill sends the same bill, which is saved once.
  async function lookUp() {
    const key = clientKey.current;
    if (!sent.current && !legacy.current) return 'none';
    let found;
    try { found = (await get(`/invoices/by-key/${key}`)).invoice; } catch { return 'unknown'; }
    if (found) { opened(found, key); return 'saved'; }
    if (legacy.current && clientKey.current === key && alive.current) {
      legacy.current = false; keepNow();
      setError({ message: 'This bill\'s last Save got no answer, and the server has no bill from it. Check it, then press Save bill.' });
    }
    return 'none';
  }
  useEffect(() => {
    if (editing) return undefined;
    const look = () => { if (window.document.visibilityState === 'visible') lookUp(); };
    look();
    window.document.addEventListener('visibilitychange', look);
    return () => window.document.removeEventListener('visibilitychange', look);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** Sends the bill as kept, and acts on the answer only for that bill. */
  async function send(body) {
    const key = body.clientKey;
    if (running.current) return;
    running.current = key; setBusy(true);
    try {
      const { invoice, whatsapp } = await post('/invoices', body, { timeoutMs: 60_000 });
      opened(invoice, key, whatsapp);
    } catch (e) {
      if (clientKey.current !== key || !alive.current) {
        // Not this page's bill any more. A refusal unlocks the kept copy, if it is still that bill.
        if (e.status >= 400 && e.status < 500 && ![408, 429].includes(e.status)) {
          try { const k = draftKey(ctx.me); const d = JSON.parse(window.sessionStorage.getItem(k) || 'null'); if (d?.clientKey === key) window.sessionStorage.setItem(k, JSON.stringify({ ...d, sent: null })); } catch { /* storage blocked */ }
        }
        return;
      }
      // Only a refusal about this bill's own contents is definite. Signed out, a switch or a permission (401, 403),
      // or any other refusal leaves the bill locked: it may already be saved, and the next Save asks the server again.
      const definite = (e.status === 400 && e.code !== 'bad_json') || ['unit_not_available', 'insufficient_stock', 'total_changed', 'price_missing'].includes(e.code);
      if (e.code === 'repeat_changed') {
        // Saved before, with other contents: that bill stands. It opens on the owner's choice; a new bill only on theirs.
        setSavedBefore({ id: e.extra?.invoiceId, number: e.extra?.number, message: e.message });
        return;
      }
      if (!definite && e.status && e.status < 500 && ![408, 429].includes(e.status)) {
        setError({ message: `${e.message} The bill stays here, locked, because it may already be saved.${e.status === 401 ? ' After signing in, press Save bill again.' : ' Press Save bill again later, or Start a new bill: if this one was saved, it is in Bills.'}` });
        return;
      }
      if (!definite) {
        // No definite answer: the bill stays locked as it was sent.
        const n = noAnswers + 1; setNoAnswers(n);
        const why = e.status === 429 ? e.message
            : e.status >= 500 ? 'The server had a problem and gave no clear answer.'
              : e.code === 'timeout' ? 'No answer came from the server within a minute.' : 'No connection to the server.';
        setError({ message: `${why} The bill may already be saved. Press Save bill again: the same bill is sent, and it is never saved twice.${n >= 3
          ? ' No internet for a while? This bill stays here, locked, until an answer comes. For the next customer meanwhile, press Start a new bill: this one is in Bills if it was saved; if it wasn\'t, it must be typed again.' : ''}` });
        return;
      }
      // A definite refusal: nothing was saved. The bill can be changed again.
      sent.current = null; setWaiting(false); setNoAnswers(0); keepNow();
      // "Line 3" from the server counts the rows sent (one per design): said as the line on the screen.
      const rowLine = lines.filter((l) => l.productId).flatMap((l) => partsOf(l, byId.get(l.productId)).filter((x) => x.milli > 0).map(() => lines.indexOf(l) + 1));
      if (e.message) e.message = e.message.replace(/\bLine (\d+)/g, (m, n) => (rowLine[Number(n) - 1] ? `Line ${rowLine[Number(n) - 1]}` : m));
      // A piece sold meanwhile on another device comes off this bill, so what is left on screen can be saved.
      const sold = e.extra?.soldUnitIds || [];
      if (sold.length) setLines((ls) => ls.map((l) => ({ ...l, unitIds: l.unitIds.filter((u) => !sold.includes(u)) })));
      if (e.code === 'account_changed') setPay((p) => ({ ...p, newMoney: false, cancelLater: false })); // read again: answers were for the figures as they were
      setError(e); products.reload(); setStockRound((r) => r + 1);
    } finally { if (running.current === key) { running.current = false; setBusy(false); } }
  }

  /** Edit: sends the change as kept, and acts on the answer. A Save with no answer sends exactly the same change again. */
  async function sendEdit(body) {
    if (running.current) return;
    running.current = body.editKey; setBusy(true);
    let again = null;
    try {
      const r = await post(`/invoices/${edit.id}/edit`, body, { timeoutMs: 60_000 });
      finished.current = true; sent.current = null; setWaiting(false); setDoneEdit(true); clearLeaveGuard();
      go(`bill/${edit.id}?${r.unchanged ? 'unchanged' : 'edited'}=1`);
    } catch (e) {
      if (!alive.current) return;
      if (e.code === 'edit_paid_now') {
        // More than before on a customer's account: paid now (all or part), or on credit. Recorded with the change.
        const more = e.extra?.morePaise || 0;
        const a = await confirm({ title: `${money(more)} more: paid now, or on credit?`, body: 'The bill\'s new total is more than before. Type what the customer pays now; the rest goes on their account.',
          input: { label: 'Paid now (₹)', value: asBox(more), check: (v) => { const p = parseRupees(String(v).trim() || '0'); return p === null || p < 0 || p > more ? `Type an amount from 0 to ${money(more)}.` : null; },
            choices: [['cash', 'Cash'], ['upi', 'UPI'], ['bank', 'Bank']], choiceLabel: 'Paid by' },
          confirmLabel: 'Paid now', also: { label: 'All on credit', value: 'credit' }, cancelLabel: 'Go back to the bill' });
        if (a === null || a === false) { sent.current = null; setWaiting(false); } else { again = { ...body, paidNow: a === 'credit' ? '0' : String(a.text).trim() || '0', paidHow: a === 'credit' ? 'cash' : a.choice || 'cash' }; sent.current = again; }
      } else if (e.code === 'edit_asks') {
        const asks = e.extra?.asks || [];
        const ok = await confirm({ title: 'Before you save this change', body: asks.join('\n\n'), confirmLabel: 'Save the change', cancelLabel: 'Go back to the bill' });
        if (ok) { again = { ...body, okAsks: asks.join('\n') }; sent.current = again; } else { sent.current = null; setWaiting(false); }
      } else {
      const definite = e.code !== 'bad_json' && [400, 403, 404, 409].includes(e.status);
      if (!definite) {
        const n = noAnswers + 1; setNoAnswers(n);
        const why = e.status === 401 ? e.message : e.status === 429 ? e.message : e.status >= 500 ? 'The server had a problem and gave no clear answer.'
          : e.code === 'timeout' ? 'No answer came from the server within a minute.' : 'No connection to the server.';
        setError({ message: `${why} The change may already be saved. Press Save changes again: the same change is sent, and it is never saved twice.` });
        return;
      }
      sent.current = null; setWaiting(false); setNoAnswers(0);
      const rowLine = lines.filter((l) => l.productId).flatMap((l) => partsOf(l, byId.get(l.productId)).filter((x) => x.milli > 0).map(() => lines.indexOf(l) + 1));
      if (e.message) e.message = e.message.replace(/\bLine (\d+)/g, (m, n) => (rowLine[Number(n) - 1] ? `Line ${rowLine[Number(n) - 1]}` : m));
      const sold = e.extra?.soldUnitIds || [];
      if (sold.length) setLines((ls) => ls.map((l) => ({ ...l, unitIds: l.unitIds.filter((u) => !sold.includes(u)) })));
      setError(e.code === 'bill_changed' ? { message: e.message, code: e.code, fields: e.fields, reopen: true } : e); products.reload(); setStockRound((r) => r + 1);
      }
    } finally {
      if (running.current === body.editKey) { running.current = false; setBusy(false); }
    }
    if (again) await sendEdit(again);
  }

  /** The payment as the server takes it, or null (credit off and nothing kept, or "Save without recording the payment"). */
  function paymentBody() {
    if (pay.dropped) return null;
    if (!customer && (creditOn || pay.mode)) return { mode: 'full', how: pay.how || 'cash', ...(pay.newMoney ? { newMoney: true } : {}) };
    if (!pay.mode) return null;
    return { mode: pay.mode, how: pay.how || 'cash', ...(pay.mode === 'credit' ? { paid: pay.paid } : {}), ...(pay.newMoney ? { newMoney: true } : {}), ...(pay.cancelLater ? { cancelLater: true } : {}) };
  }
  async function save() {
    // This bill was found saved and is opening: a press in the moment before the page changes sends nothing.
    if (finished.current) return;
    setError(null);
    if (sent.current) { await (editing ? sendEdit(sent.current) : send(sent.current)); return; } // exactly the bill that was sent, with its key
    if (legacy.current) {
      // A bill kept by the version before, whose Save got no answer: saved only after the server clearly said it has no
      // bill with this key, and only while it is still the same bill.
      const key = clientKey.current;
      const was = await lookUp();
      if (was !== 'none' || !alive.current || legacy.current || clientKey.current !== key) {
        if (was === 'unknown') setError({ message: 'No connection to the server, so it is not known whether this bill was saved. Press Save bill again when the connection is back.' });
        return;
      }
    }
    // A bill kept on the device opens before the product list has loaded: its total can't be shown yet, so wait.
    const gone = products.data ? lines.findIndex((l) => l.productId && !byId.has(l.productId)) : -1;
    if (gone >= 0) { // switched off in Products, or removed, while the bill was open (F1)
      setError({ message: `Line ${gone + 1}${lines[gone].productName ? ` (${lines[gone].productName})` : ''}: this product is no longer on sale, so it can't be billed. Remove the line, or ask the owner to switch the product on again in Products.` });
      return;
    }
    if (lines.some((l) => l.productId && !byId.has(l.productId))) {
      setError({ message: products.error ? `The products could not be loaded, so the total can't be worked out. ${products.error.message || ''} Press Save bill again in a moment.`
        : 'The products are still loading, so the total isn\'t ready yet. Press Save bill again in a moment.' });
      products.reload();
      return;
    }
    // Words typed and never picked: the bill is not saved without them (or with the product picked before).
    const loose = lines.findIndex((l) => l.typed);
    if (loose >= 0) {
      setError({ message: `Line ${loose + 1}: "${lines[loose].typed.trim()}" is not picked. Pick a product from the list, or remove this line.` });
      window.document.querySelector(`[aria-label="Line ${loose + 1} product"]`)?.focus();
      return;
    }
    // A product with no price yet: the price is typed on the line, never taken as 0.
    const noPrice = lines.findIndex((l) => l.productId && !isTyped(l) && byId.get(l.productId) && basis(l, byId.get(l.productId)).pricePaise == null);
    if (noPrice >= 0) {
      setError({ message: `Line ${noPrice + 1}: ${byId.get(lines[noPrice].productId).name} has no price yet. Type the price for this bill.` });
      window.document.querySelector(`[aria-label="Line ${noPrice + 1} rate"]`)?.focus();
      return;
    }
    // A quantity box with something that is not a quantity: Save stops and names the colour (never left off the bill).
    for (let n = 0; n < lines.length; n += 1) {
      const p = byId.get(lines[n].productId);
      const badPart = p ? partsOf(lines[n], p).find((x) => x.bad) : null;
      if (badPart) {
        const d = p.designs.find((x) => x.id === badPart.designId);
        setMark({ line: n, designId: badPart.designId });
        setError({ message: `Line ${n + 1}: check the quantity of ${d?.design || p.name}. "${badPart.qtyText.trim()}" is not a quantity. Like 2 or 2.5.` });
        window.document.querySelector(`[aria-label="Line ${n + 1} ${d?.design || 'Default'} quantity"]`)?.focus();
        return;
      }
      if (p && goneQty(lines[n], p)) {
        setError({ message: `Line ${n + 1}: a colour of ${p.name} with a quantity typed is no longer offered (it was switched off). Remove this line and pick ${p.name} again.` });
        window.document.querySelector(`[aria-label^="Line ${n + 1} "]`)?.focus();
        return;
      }
    }
    // Nothing to bill on a line: no pieces ticked, or no quantity in any design.
    const empty = lines.findIndex((l) => l.productId && byId.get(l.productId) && !partsOf(l, byId.get(l.productId)).some((x) => x.milli > 0));
    if (empty >= 0) {
      const p = byId.get(lines[empty].productId);
      setMark({ line: empty, designId: null });
      setError({ message: p.trackSerials ? `Line ${empty + 1}: tick the pieces of ${p.name} sold.` : p.designs.length > 1 ? `Line ${empty + 1}: type how many of each design of ${p.name}.` : `Line ${empty + 1}: enter a quantity above zero.` });
      const first = p.designs.length > 1 && !p.trackSerials ? `[aria-label="Line ${empty + 1} ${p.designs[0].design || 'Default'} quantity"]` : p.trackSerials ? `.line-row:nth-child(${empty + 1}) .pieces input` : `[aria-label="Line ${empty + 1} quantity"]`;
      window.document.querySelector(first)?.focus();
      return;
    }
    const rowCount = lines.reduce((a, l) => a + partsOf(l, byId.get(l.productId)).length, 0);
    if (rowCount > 100) {
      setError({ message: `This bill has ${rowCount} designs in all, and a bill can have at most 100 (each design or colour of a product counts as one). Put the rest on a second bill.` });
      return;
    }
    if (!customer && customerPending.adding) { setError({ message: 'The new customer is not saved yet. Press Save customer, or Cancel to make the bill without them.' }); return; }
    if (!customer && customerPending.search.trim()) {
      setError({ message: `"${customerPending.search.trim()}" in the customer search is not picked. Pick the customer from the list, or clear the search box.` });
      return;
    }
    if (book === 'gst' && !customer) { setError({ message: 'Pick or add the customer with GSTIN for this bill.' }); return; }
    const short = shortage();
    if (short) { setError({ message: short }); return; }
    for (const [k, label] of [['buyerOrderDate', "buyer's order date"], ['deliveryNoteDate', 'delivery note date']]) {
      const why = checkPastDate(meta[k], todayIso(), label);
      if (why) { setError({ message: `${why} It is under Transport and order details.` }); return; }
    }
    // Edit: only "Goods from" at the top changed, and nothing else: that isn't a change to the bill (third check, point 1).
    if (editing && whOn && billPlace !== firstBillPlace.current && firstShape.current !== null
      && JSON.stringify([lines.map(({ typed, key: _k, ...l }) => l), customer?.id ?? buyerName, placeOfSupply, meta, note, buyerPhone, firstBillPlace.current]) === firstShape.current) {
      setError({ message: 'Only the warehouse is different, and that isn\'t a change to the bill. To put the warehouse right, use Wrong warehouse? on the bill.' });
      return;
    }
    if (editing && !reason.trim()) {
      setError({ message: 'Write why this bill is changed. It is kept with the bill as it was.', fields: { reason: 'Write the reason.' } });
      window.document.getElementById('edit-reason')?.focus();
      return;
    }
    // Credit: a saved customer needs Paid in full or Some on credit picked; a typed name is paid in full by itself.
    // An edit asks nothing here: the bill's money stays as it was recorded, and the server says what changes.
    const payment = editing ? null : paymentBody();
    if (!editing && creditOn && customer && !pay.mode && !pay.dropped) {
      setError({ message: 'Is this bill paid in full, or is some on credit?', fields: { payment: 'Pick one.' } });
      window.document.querySelector('[aria-label="Payment"] button')?.focus();
      return;
    }
    if (payment && payment.mode === 'credit' && String(payment.paid).trim() === '') {
      setError({ message: 'Type how much is paid now. Type 0 if nothing is paid.', fields: { payment: 'Type the amount paid now.' } });
      window.document.getElementById('pay-now')?.focus();
      return;
    }
    const sendWa = !editing && wa.send; // ticked, also when WhatsApp stopped or was disconnected meanwhile: the server keeps why it didn't go
    if (sendWa) {
      const n = whatsappNumber(wa.phone);
      if (n.error) { setError({ message: `WhatsApp number: ${n.error} Or untick "Send on WhatsApp" to save the bill without sending it.` }); return; }
    }
    // Edit: a place is sent only where the person picked another one than the bill's record (or for goods new on the bill),
    // so goods that stay keep the places they left, however many (second check, point 2).
    const placeSent = (x) => {
      const chosen = x.placeId && openPlaces.some((o) => o.id === x.placeId) ? x.placeId : '';
      if (!editing) return chosen;
      const opened = edit.placeBy?.[x.designId];
      if (opened === undefined) return partFrom(x);
      const now = partFrom(x);
      return now !== opened ? now : '';
    };
    const body = {
      book, clientKey: clientKey.current, placeOfSupply, meta, note, startedBy: startedBy.current,
      // The total on the screen: the server refuses a bill that would come to another amount.
      expectedTotalPaise: preview.sums.totalPaise,
      ...(customer ? { customerId: customer.id } : { buyer: { name: buyerName, stateCode: placeOfSupply } }),
      ...(sendWa ? { whatsapp: { send: true, phone: wa.phone } } : {}),
      lines: lines.filter((l) => l.productId).map((l) => {
        // Discounts switched off (maybe on another device while this bill was typed): none is sent, as the total shows.
        const discountPct = flags.line_discounts ? l.discountPct : '';
        // A typed price with the bill's choice; a price nobody typed as it was when the product was picked, with that
        // product's own GST setting then; nothing for a line kept before that was recorded (the server's price).
        // A typed price goes with the GST setting it was typed under: the bill's choice, or the product's when picked.
        const price = isTyped(l) ? { rate: l.rate, ...(rowActive ? { rateIncludesTax: priceMode === 'final' } : l.keptIncl != null ? { rateIncludesTax: Boolean(l.keptIncl) } : {}) }
          : l.keptPaise != null ? { rate: asBox(l.keptPaise), rateIncludesTax: Boolean(l.keptIncl) } : {};
        // One row per design, as the server keeps them; the server prints them as one line.
        return partsOf(l, byId.get(l.productId)).filter((x) => x.milli > 0).map((x) => (x.unitIds.length ? { designId: x.designId, unitIds: x.unitIds, ...price, discountPct }
          : { designId: x.designId, qty: x.qtyText, ...price, discountPct, ...(whOn && placeSent(x) ? { placeId: placeSent(x) } : {}) }));
      }).flat(),
      // The customer's number on this bill ('' for none). It prints on the bill; the saved customer never changes.
      buyerPhone: buyerPhone.trim(),
      // How it is paid: the shop's own record, never printed. Not sent: "not recorded".
      ...(payment ? { payment } : {}),
      // Warehouses: for the owner's own record only. The server never puts it on the bill or refuses a bill for it.
      // Edit: the one at the top is never sent, so it never moves goods that stay on the bill; new goods send their own.
      ...(whOn && fromId && !editing ? { placeId: fromId } : {}),
    };
    if (running.current) return;
    if (editing) {
      const { clientKey: _k, startedBy: _s, book: _b, ...rest } = body;
      const change = { ...rest, version: edit.version, editKey: editKey.current, reason: reason.trim() };
      sent.current = change; setWaiting(true); setNoAnswers(0);
      await sendEdit(change);
      return;
    }
    // Kept, with its key and the waiting mark, before it goes: a reload or another page while "Saving…" shows finds it.
    sent.current = body; setWaiting(true); setNoAnswers(0); keepNow();
    await send(body);
  }

  if (!canGst && !canNg) {
    return (
      <div className="page">
        <h1>New bill</h1>
        <div className="card">
          <p><b>No bill can be made in this shop yet.</b></p>
          <p className="muted">The shop has no GSTIN, so it can't charge GST, and bills to customers without GSTIN are switched off.
            {ctx.isOwner ? ' Switch on "Bills to customers without GSTIN" in Settings, or ask the administrator to add the shop\'s GSTIN.'
              : ' Ask the shop owner to switch on "Bills to customers without GSTIN" in Settings.'}</p>
          {ctx.isOwner && <div className="actions"><a className="btn primary" href="#settings">Open Settings</a></div>}
        </div>
      </div>
    );
  }
  return (
    <div className="page">
      <div className="head">
        <h1>{editing ? `Edit bill ${edit.number}` : 'New bill'}</h1>
        {editing && <a className="btn" href={`#bill/${edit.id}`}>Keep the bill as it is</a>}
        {!editing && canGst && canNg && !waiting && (
          <Segmented label="Bill type" value={book} onChange={setBook}
            options={[['gst', 'Customer with GSTIN', 'gst-text'], ['ng', 'Customer without GSTIN', 'ng-text']]} />
        )}
        {!editing && !canGst && <span className="muted">No GST: the shop has no GSTIN</span>}
      </div>
      {editing && <p className="notice" role="note">The bill keeps its number {edit.number} and its date. Stock follows the change when you save, and the bill as it was is kept with who changed it and why.</p>}
      {editing && edit.date.slice(0, 7) !== todayIso().slice(0, 7) && (
        <p className="notice warn" role="note">This bill is dated in an earlier month. If that month's GSTR-1 is already filed, changing the bill here doesn't change the return: ask your accountant about an amendment or a credit or debit note.</p>
      )}
      {!editing && lateSaved && !started && (
        <div className="ok" role="status">Your last bill{lateSaved.number ? `, ${lateSaved.number},` : ''} was saved after you left the page. <a href={`#bill/${lateSaved.id}`}>Open it</a></div>
      )}
      {savedBefore && (
        <div className="ok warn-box" role="alert">{savedBefore.message}
          <div className="actions">
            <a className="btn primary" href={`#bill/${savedBefore.id}`} onClick={() => { try { window.sessionStorage.removeItem(draftKey(ctx.me)); } catch { /* nothing kept */ } finished.current = true; clearLeaveGuard(); }}>Open bill {savedBefore.number}</a>
            <button type="button" className="btn" onClick={() => { clientKey.current = newClientKey(); sent.current = null; legacy.current = false; setWaiting(false); setSavedBefore(null); setPay((p) => ({ ...p, newMoney: false, cancelLater: false })); keepNow(); }}>Make a new bill with this</button>
          </div>
        </div>
      )}
      {editing ? (waiting && <div className={busy ? 'ok' : 'ok warn-box'} role="status">{busy ? 'Saving the change…' : 'This change is waiting for an answer from the server, so the bill is locked: it is never changed twice. Press Save changes again.'}</div>)
      : waiting ? (
        <div className={busy ? 'ok' : 'ok warn-box'} role="status">{busy ? 'Saving this bill…' : 'This bill is waiting for an answer from the server, so it is locked: it is never billed twice. Press Save bill again.'}
          {' '}<button type="button" className="link-btn" onClick={startAgain}>Start a new bill</button></div>
      ) : restored && (
        <div className="ok" role="status">This is the bill you started earlier on this device. It is not saved yet.
          {' '}<button type="button" className="link-btn" onClick={startAgain}>Start a new bill</button></div>
      )}
      {dealerWaits && draft && <p className="notice warn">Finish the bill you started first. Then press New supply for {dealerWaits.name} again.</p>}
      <ErrorBox error={error} />
      {editing && error?.reopen && <div className="actions"><a className="btn" href={`#bill/${edit.id}`} onClick={() => clearLeaveGuard()}>Open the bill as it is now</a></div>}
      <fieldset disabled={waiting} className="plain bill-form">
      <div className="card grid3">
        <div>
          <CustomerPicker credit={creditOn} shopState={shop.stateCode} book={book} customer={customer} setCustomer={setCustomer} buyerName={buyerName} setBuyerName={setBuyerName}
            setPending={setCustomerPending} />
          <Field label="Mobile number (optional)" id="buyer-phone" hint="Prints on the bill." error={error?.fields?.buyerPhone}>
            <input id="buyer-phone" type="tel" inputMode="tel" autoComplete="off" placeholder={EXAMPLES.mobile} value={buyerPhone} onChange={(e) => { setBuyerPhone(e.target.value); setPhoneTyped(true); }} />
          </Field>
        </div>
        <Field label="Place of supply" id="pos" hint={taxMode === 'inter' ? 'Another state: IGST' : taxMode === 'intra' ? 'Same state: CGST + SGST' : (shop.gstin ? 'Bill of supply: no GST (set in Settings)' : 'No GST: the shop has no GSTIN')}>
          <select id="pos" value={placeOfSupply} onChange={(e) => setPlaceOfSupply(e.target.value)}>
            {Object.entries(STATE_CODES).map(([c, n]) => <option key={c} value={c}>{n} ({c})</option>)}
          </select>
        </Field>
        {editing ? (
          <Field label="Bill number" id="no" hint="Stays the same, with the bill's date.">
            <input id="no" readOnly value={edit.number} />
          </Field>
        ) : (
          <Field label="Bill number" id="no" hint="Given automatically when you save, in the next free number.">
            <input id="no" readOnly value={shop.billLetters ? `${shop.billLetters}/…` : book === 'gst' ? 'GST/…' : 'NG/…'} />
          </Field>
        )}
      </div>

      <section className="card scroll-x lines-card">
        {rowActive && (
          <div className="prices-are">
            <div className="field">
              <span className="small"><b>Prices are</b></span>
              <Segmented label="Prices are" value={priceMode} onChange={choosePrices} options={[['final', 'Final price'], ['extra', 'GST extra']]} />
              <span className="small muted">{priceMode === 'final' ? 'What the customer pays, GST included.' : 'GST is added on top.'}</span>
              {modeNote && <span className="small" role="status">{modeNote}</span>}
            </div>
            {!introSeen && (
              <div className="ok" role="note">New: the price you type is now what the customer pays, GST included. For the old way, tap GST extra.
                {' '}<button type="button" className="btn small" onClick={() => { try { window.localStorage.setItem(introKey, '1'); } catch { /* not kept */ } setIntroSeen(true); }}>OK</button></div>
            )}
          </div>
        )}
        {whOn && (() => {
          const used = lines.filter((l) => byId.get(l.productId));
          const allPieces = used.length > 0 && used.every((l) => byId.get(l.productId).trackSerials);
          return allPieces ? <p className="small muted goods-from">Goods from: each piece leaves the warehouse it is in.</p> : (
            <div className="goods-from">
              <PlacePick id="goods-from" label="Goods from" places={openPlaces} value={fromId}
                onChange={(id) => { setBillPlace(id); setPlaceNote(''); }} hint="For your own record. Not on the bill." />
              {placeNote && <p className="small" role="status">{placeNote}</p>}
            </div>
          );
        })()}
        {!fpRow && fpOn && taxMode !== 'none' && <p className="small muted">Final price starts with your next bill.{' '}
          <button type="button" className="link-btn" onClick={startAgain}>Start a new bill</button></p>}
        <table className="lines">
          <thead><tr><th style={{ width: '34%' }}>Product and pieces</th><th>Qty</th>{taxMode !== 'none' ? <><th>Rate incl. GST (₹)</th><th>Rate excl. GST (₹)</th></> : <th>Rate (₹)</th>}{flags.line_discounts && <th>Disc %</th>}{taxMode !== 'none' && <th>GST</th>}<th className="num">Amount (₹)</th><th /></tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <BillLine key={l.key} line={l} i={i} products={list} product={byId.get(l.productId)} update={update} flags={flags} taxMode={taxMode}
                others={elsewhere(i)} stockRound={stockRound} canAdd={ctx.isOwner} waiting={waiting} want={want}
                productsLoading={products.loading && !products.data} productsError={products.data ? null : products.error} retryProducts={products.reload}
                amount={preview.perLine[i]} rates={preview.rates[i]} mark={mark?.line === i ? mark : null} remove={() => setLines((ls) => (ls.length > 1 ? ls.filter((_, j) => j !== i) : [emptyLine()]))}
                pieceElsewhere={pieceElsewhere} ownUnits={own.units.get(l.productId)} editing={editing}
                wh={whOn ? { places: openPlaces, fromOf: (pl) => partFrom({ placeId: pl }), billFrom: fromId, usual: usualPlace, takenFor: (designId) => roomTaken(i, designId), owner: ctx.isOwner, name: placeName,
                  many: lines.filter((x) => x.productId).length >= 2 } : null} />
            ))}
          </tbody>
        </table>
        <button type="button" className="btn soft add-line" onClick={() => setLines((ls) => [...ls, emptyLine()])}>Add product line</button>
        {products.data && !list.length && <div className="empty"><p className="muted">No products yet, so there is nothing to bill. {ctx.isOwner ? 'Add a product and its stock first.' : 'Ask the owner to add products first.'}</p>{ctx.isOwner && <a className="btn primary" href="#products?do=add">Add product</a>}</div>}
      </section>

      </fieldset>
      {!editing && (creditOn || pay.mode) && <PaymentCard mayCancel={Boolean(ctx.isOwner || flags.staff_can_cancel)} customer={customer} pay={pay} setPay={setPay} total={preview.sums.totalPaise} creditOn={creditOn} error={error} disabled={waiting} />}
      <div className="row">
        <div className="card grow1"><fieldset disabled={waiting} className="plain">
          <BillDetails meta={meta} setMeta={setMeta} creditOn={creditOn} />
          {!editing && !waConnected && wa.send && (
            <p className="bad small" role="status">WhatsApp was disconnected for this shop, so this bill will be saved but not sent on WhatsApp. The bill page will say so.</p>
          )}
          {!editing && waConnected && !waReady && (
            <p className={wa.send ? 'bad small' : 'small muted'} role="status">{wa.send
              ? 'WhatsApp is waiting for the shop owner, so this bill will be saved but not sent on WhatsApp. The bill page will say so, and the owner sees it.'
              : 'Bills aren\'t sent on WhatsApp right now: it is waiting for the shop owner.'}</p>
          )}
          {!editing && (waReady || wa.send) && (
            <div className="wa-choice">
              <label className="check"><input type="checkbox" checked={wa.send} onChange={(e) => setWa({ ...wa, send: e.target.checked })} /> Send on WhatsApp</label>
              {wa.send && (
                <Field label="Customer's WhatsApp number" id="wa-phone" hint="Send only to customers who agreed to get their bill on WhatsApp. The bill is saved first; sending follows.">
                  <input id="wa-phone" inputMode="tel" autoComplete="off" placeholder={EXAMPLES.mobile} value={wa.phone} onChange={(e) => setWa({ ...wa, phone: e.target.value, typed: true })} />
                </Field>
              )}
            </div>
          )}
          <Field label="Note on the bill (optional)" id="note" hint="Printed at the bottom of the bill, like a guarantee period or a thank-you."><input id="note" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          {editing && (
            <Field label="Why is it changed?" id="edit-reason" hint="Kept with the bill as it was. Not printed." error={error?.fields?.reason}>
              <input id="edit-reason" maxLength={200} value={reason} placeholder="For example: the customer added one more." onChange={(e) => setReason(e.target.value)} />
            </Field>
          )}
        </fieldset></div>
        <div className="card grow1 totals">
          <div className="t-row"><span>{taxMode === 'none' ? 'Subtotal' : 'Taxable value'}</span><span>{money(preview.sums.taxablePaise)}</span></div>
          {taxMode === 'intra' && <><div className="t-row muted"><span>CGST</span><span>{money(preview.sums.cgstPaise)}</span></div><div className="t-row muted"><span>SGST</span><span>{money(preview.sums.sgstPaise)}</span></div></>}
          {taxMode === 'inter' && <div className="t-row muted"><span>IGST</span><span>{money(preview.sums.igstPaise)}</span></div>}
          <div className="t-row muted"><span>Round off</span><span>{formatPaise(preview.sums.roundOffPaise)}</span></div>
          <div className="t-row total"><span>Total</span><span>{money(preview.sums.totalPaise)}</span></div>
          <button type="button" className={`btn ${book === 'gst' ? 'gst' : 'ng'}`} disabled={busy} onClick={save}>{busy ? 'Saving…' : editing ? (waiting ? 'Save changes again' : 'Save changes') : waiting ? 'Save bill again' : 'Save bill'}</button>
          <p className="hint">{editing ? 'Saving changes the stock to match the bill. You can print the bill again on the next screen.' : 'Saving takes these items off stock. You can print the bill on the next screen.'}</p>
        </div>
      </div>
      <div className="phone-bar no-print" aria-hidden="false">
        <div><div className="small muted">Total</div><b>{money(preview.sums.totalPaise)}</b>
          {creditOn && customer && pay.mode === 'credit' && (() => { const p = parseRupees(String(pay.paid ?? '').trim()); const c = p == null ? null : preview.sums.totalPaise - p; return c != null && c > 0 ? <div className="small on-credit-bar">{money(c)} on credit</div> : null; })()}</div>
        <button type="button" className={`btn ${book === 'gst' ? 'gst' : 'ng'}`} disabled={busy} onClick={save}>{busy ? 'Saving…' : editing ? (waiting ? 'Save changes again' : 'Save changes') : waiting ? 'Save bill again' : 'Save bill'}</button>
      </div>
    </div>
  );
}

function CustomerPicker({ credit = false, shopState, book, customer, setCustomer, buyerName, setBuyerName, setPending }) {
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [addingText, setAddingText] = useState(false); // something typed in "Add new customer"
  useEffect(() => { setPending({ search: customer ? '' : q, adding: !customer && adding && addingText }); }, [q, adding, addingText, customer]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (c) => { setCustomer(c); setQ(''); setAdding(false); setAddingText(false); };
  const found = useLoad(() => get(`/customers?book=${book}&q=${encodeURIComponent(q)}`), [book, q]);
  if (customer) {
    return (
      <Field label={book === 'gst' ? 'Customer with GSTIN' : 'Customer without GSTIN'} id="cust">
        <div className="picked"><b>{customer.name}</b>{customer.gstin && <span className="muted"> · {customer.gstin}</span>}
          <button type="button" className="link-btn" onClick={() => setCustomer(null)}>Change</button></div>
      </Field>
    );
  }
  return (
    <div className="field">
      <label htmlFor="cust">{book === 'gst' ? 'Customer with GSTIN' : 'Customer (optional)'}</label>
      {book === 'ng' && <input aria-label="Buyer name" value={buyerName} {...selectOnTap} onChange={(e) => setBuyerName(e.target.value)} placeholder="Cash customer" />}
      <input id="cust" placeholder={book === 'gst' ? 'Search name or GSTIN' : 'Or search saved customers'} value={q} onChange={(e) => setQ(e.target.value)} />
      {q && found.data && (
        <ul className="pick-list">
          {found.data.customers.slice(0, 8).map((c) => <li key={c.id}><button type="button" onClick={() => pick(c)}>{c.name}{c.gstin ? ` · ${c.gstin}` : ''}{credit && (c.phone || c.city) ? <span className="muted">{` · ${[c.phone, c.city].filter(Boolean).join(' · ')}`}</span> : null}</button></li>)}
          {!found.data.customers.length && <li className="muted">No match.</li>}
        </ul>
      )}
      {!adding ? <button type="button" className="link-btn" onClick={() => setAdding(true)}>Add new customer</button>
        : <QuickCustomer shopState={shopState} book={book} onTyped={setAddingText} onSaved={pick} onCancel={() => { setAdding(false); setAddingText(false); }} />}
    </div>
  );
}

function QuickCustomer({ shopState, book, onSaved, onCancel, onTyped }) {
  const [v, setV] = useState({ name: '', gstin: '', stateCode: shopState, address: '', city: '', phone: '' });
  useEffect(() => { onTyped(Boolean(v.name || v.gstin || v.address || v.city || v.phone)); }, [v]); // eslint-disable-line react-hooks/exhaustive-deps
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const requestKey = useRef(newClientKey()); // a double press adds the customer once
  const save = async () => {
    if (running.current) return; // a second press before the page redraws
    running.current = true; setBusy(true);
    try { onSaved(await post('/customers', { book, ...v, requestKey: requestKey.current })); } catch (e) { if (e.code === 'repeat_changed') requestKey.current = newClientKey(); setErr(e); } finally { running.current = false; setBusy(false); }
  };
  return (
    <div className="quick">
      <ErrorBox error={err} showFields />
      <input aria-label="Name" placeholder="Name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
      {book === 'gst' ? <input aria-label="GSTIN" placeholder={`GSTIN, like ${EXAMPLES.gstin}`} autoCapitalize="characters" spellCheck={false} maxLength={20} value={v.gstin} onChange={(e) => setV({ ...v, gstin: e.target.value.toUpperCase() })} />
        : <select aria-label="State" value={v.stateCode} onChange={(e) => setV({ ...v, stateCode: e.target.value })}>{Object.entries(STATE_CODES).map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select>}
      <input aria-label="Address" placeholder="Address" value={v.address} onChange={(e) => setV({ ...v, address: e.target.value })} />
      <input aria-label="City" placeholder="City" value={v.city} onChange={(e) => setV({ ...v, city: e.target.value })} />
      <input aria-label="Phone" placeholder={`Phone (optional), like ${EXAMPLES.mobile}`} inputMode="tel" autoComplete="off" value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} />
      <div className="actions"><button type="button" className="btn primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save customer'}</button><button type="button" className="btn" onClick={onCancel}>Cancel</button></div>
    </div>
  );
}

/**
 * What the rate is: per which unit, and whether GST comes on top of it or is inside it. `want` is the bill's choice
 * (true: GST included, false: GST extra, null: no choice, the product's own way); `filled`: the app filled the box in.
 */
export const rateNote = (p, taxMode, want = null, filled = false) => {
  const per = p.trackSerials ? 'per piece' : `per ${p.unit || 'unit'}`;
  if (taxMode === 'none') return `${per}, no GST on this bill`;
  if (!p.gstRateBp) return `${per}, no GST on this item`;
  const incl = want === null ? p.priceIncludesTax : want;
  const words = incl ? `${per}, GST included` : `${per}, ${p.gstRateBp / 100}% GST extra`;
  // The box shows a rounded price turned the other way: say how the product is really kept.
  const kept = filled && want !== null && want !== Boolean(p.priceIncludesTax)
    ? ` Kept as ${formatPaise(p.pricePaise, { symbol: true })}, ${p.priceIncludesTax ? 'GST included' : 'GST extra'}.` : '';
  return `${words}.${kept}`.replace(/\.\./, '.');
};

// Every product that has this serial in stock: two suppliers may use the same numbers, so none is taken silently.
const findSerial = async (serial) => { const r = await get(`/units/find?serial=${encodeURIComponent(serial)}`); return r.units || (r.unit ? [r.unit] : []); };

function BillLine({ line, i, products, product, update, flags, taxMode, amount, rates, remove, others, stockRound, canAdd, waiting, productsLoading, productsError, retryProducts, want, wh, pieceElsewhere, mark, ownUnits = null, editing = false }) {
  // Edit: the pieces already on this bill are offered too, as they can stay on it.
  const units = useLoad(async () => {
    if (!product?.trackSerials) return { forProduct: product?.id, units: [] };
    const got = await get(`/products/${product.id}/units`);
    const mine = (ownUnits || []).filter((u) => !got.units.some((x) => x.id === u.id));
    return { forProduct: product.id, ...got, units: [...mine, ...got.units] };
  }, [product?.id, stockRound]);
  // Only a list loaded for this very product may take pieces off the line (not the list of the product picked before).
  const inStockIds = units.data && !units.loading && product?.trackSerials && units.data.forProduct === product.id ? units.data.units.map((u) => u.id) : null;
  useEffect(() => { // a ticked piece that is no longer in stock comes off this line
    // Not while a Save has no answer: the piece may be sold by this very bill (the next Save asks the server first).
    if (inStockIds && !waiting && line.unitIds.some((u) => !inStockIds.includes(u))) update(i, { unitIds: line.unitIds.filter((u) => inStockIds.includes(u)) });
  }, [inStockIds?.join(','), waiting]); // eslint-disable-line react-hooks/exhaustive-deps
  const [find, setFind] = useState('');
  const negativeOk = Boolean(flags.allow_negative_stock);
  const productLeft = (p) => p.stockMilli - (others.product.get(p.id) || 0);
  const designLeft = (d) => d.stockMilli - (others.design.get(d.id) || 0);
  const stockNote = (left, onBill, whole) => {
    if (!onBill) return whole <= 0 ? 'out of stock' : `${qty(whole)} ${editing ? 'free for this bill' : 'in stock'}`;
    if (left <= 0) return 'none left, the rest is on this bill';
    return `${qty(left)} left after this bill's other lines`;
  };
  const designs = product?.designs || [];
  const parts = partsOf(line, product);
  const multi = Boolean(product && !product.trackSerials && designs.length > 1);
  const qtyBy = line.qtyBy || (line.designId ? { [line.designId]: line.qty } : {});
  const placeBy = line.placeBy || (line.designId && line.placeId ? { [line.designId]: line.placeId } : {});
  // The price as it stands now is kept on the line: the bill doesn't change if the owner changes it meanwhile.
  // A product not in the page's list yet (added a moment ago): nothing of the line's earlier product stays (check B).
  // The GST setting is kept only together with a price: a product with no price yet follows its price once added.
  const keep = (p) => (p ? { keptPaise: p.pricePaise ?? null, keptIncl: p.pricePaise == null ? null : Boolean(p.priceIncludesTax), keptRate: null, keptHsn: null, productName: p.name } : { keptPaise: null, keptIncl: null, keptRate: null, keptHsn: null, productName: '' });
  const fresh = { qty: '1', qtyBy: null, placeBy: null, unitDesign: {}, placeId: '' };
  const pickProduct = (id, serial) => {
    const p = products.find((x) => x.id === id);
    if (serial) { // a serial number typed in full: that very piece, unless another line already has it
      // The same product already on the bill, at the price it came with: the piece is ticked there.
      if (id !== line.productId && pieceElsewhere(i, id, serial)) return;
      const elsewhereLine = others.units.get(serial.unitId);
      if (id === line.productId) {
        if (!elsewhereLine && !line.unitIds.includes(serial.unitId)) update(i, { typed: null, unitIds: [...line.unitIds, serial.unitId], unitDesign: { ...(line.unitDesign || {}), [serial.unitId]: serial.designId } });
        else update(i, { typed: null });
        return;
      }
      update(i, { typed: null, joined: null, productId: id, designId: serial.designId, rate: '', typedRate: false, ...fresh, unitIds: elsewhereLine ? [] : [serial.unitId], unitDesign: elsewhereLine ? {} : { [serial.unitId]: serial.designId }, ...keep(p) });
      return;
    }
    if (id === line.productId) { update(i, { typed: null }); return; }
    update(i, { typed: null, joined: null, productId: id, designId: p?.designs.length === 1 ? p.designs[0].id : '', rate: '', typedRate: false, unitIds: [], ...fresh, ...keep(p) });
  };
  const tick = (u, on) => update(i, on
    ? { unitIds: [...line.unitIds, u.id], unitDesign: { ...(line.unitDesign || {}), [u.id]: u.variantId } }
    : { unitIds: line.unitIds.filter((x) => x !== u.id) });
  const all = units.data?.units || [];
  useEffect(() => { setFind(''); }, [product?.id]);
  const k = (units.data?.units || []).length > 12 ? find.trim().toLowerCase() : '';
  const shown = k ? all.filter((u) => u.serial.toLowerCase().includes(k) || line.unitIds.includes(u.id)) : all;
  const byDesign = designs.map((d) => ({ d, pieces: shown.filter((u) => u.variantId === d.id) })).filter((x) => x.pieces.length);
  const totalMilli = parts.reduce((a, x) => a + x.milli, 0);
  // Which rate is typed: the "Prices are" choice where it shows, else the product's own way. No GST: one Rate.
  const twoRates = taxMode !== 'none';
  const typesIncl = want !== null ? want : product ? Boolean(basis(line, product).priceIncludesTax && product.gstRateBp) : true;
  const rateBox = (
    <>
      <input aria-label={`Line ${i + 1} rate`} inputMode="decimal" {...selectOnTap}
        placeholder={product && basis(line, product).pricePaise == null ? 'Type the price' : undefined}
        aria-invalid={product && basis(line, product).pricePaise == null && !isTyped(line) ? true : undefined}
        value={(line.typedRate ?? line.rate !== '') || !product || basis(line, product).pricePaise == null ? line.rate : asBox(shownPrice(basis(line, product), want, taxMode))}
        onChange={(e) => update(i, { rate: e.target.value, typedRate: true })}
        onBlur={() => { if (line.rate.trim() === '' && line.typedRate) update(i, { rate: '', typedRate: false }); }} />
      {product && (basis(line, product).pricePaise == null && !isTyped(line)
        ? <div className="bad small rate-note">{product.name} has no price yet. Type the price for this bill.</div>
        : <div className="small muted rate-note">{rateNote(basis(line, product), taxMode, want, !isTyped(line))}</div>)}
    </>
  );
  const worked = (paise) => <><span className="rate-worked">{paise == null ? '—' : formatPaise(paise)}</span><div className="small muted">worked out for you</div></>;
  return (
    <tr className="line-row">
      <td className="c-product" data-label={`Product ${i + 1}`}>
        <ProductPicker label={`Line ${i + 1} product`} products={products} value={line.productId} onPick={pickProduct}
          findSerial={findSerial} addHref={canAdd ? '#products?do=add' : undefined} placeholder="Type a name, design or serial"
          onTyped={(t) => { if (t !== line.typed) update(i, { typed: t }); }} unsettled="Pick a product from the list, or remove this line."
          loading={productsLoading} loadError={productsError} onRetry={retryProducts}
          describe={(p) => {
            const left = productLeft(p);
            const disabled = !negativeOk && left <= 0 && p.id !== line.productId;
            const why = !disabled ? undefined : others.product.has(p.id)
              ? `All of ${p.name} in stock is already on this bill (line ${(others.linesOf.get(p.id) || []).join(' and ')}). Raise the quantity there.`
              : `${p.name} is out of stock, so it can't go on a bill. Add the stock you received first; this bill stays here while you do.`;
            // With the "Prices are" choice, the list shows the price that will land in the box, and which kind it is.
            const price = p.pricePaise == null ? 'No price yet' : want === null || !p.gstRateBp ? undefined : `${money(shownPrice(p, want, taxMode))} ${want ? 'GST included' : 'GST extra'}`;
            return { note: stockNote(left, others.product.has(p.id), p.stockMilli), disabled, why, price };
          }} />
        {line.joined && <div className="small muted" role="status">{line.joined}</div>}
        {product?.trackSerials && (
          <fieldset className="serials pieces"><legend>{designs.length > 1 ? 'Tick the pieces sold, in any colour' : 'Serial numbers sold'}</legend>
            {all.length > 12 && <input aria-label={`Line ${i + 1} find a serial`} placeholder="Find a serial" value={find} onChange={(e) => setFind(e.target.value)} />}
            {byDesign.map(({ d, pieces }) => (
              <div key={d.id} className="piece-row">
                {designs.length > 1 && <b className="piece-design">{d.design || 'Default'}</b>}
                <div className="piece-boxes">{pieces.map((u) => {
                  const onLine = others.units.get(u.id);
                  return (
                    <label key={u.id} className={onLine ? 'muted' : ''}><input type="checkbox" checked={line.unitIds.includes(u.id)} disabled={Boolean(onLine)}
                      onChange={(e) => tick(u, e.target.checked)} /> {u.serial}{wh && u.placeName ? ` · ${u.placeName}` : ''}{onLine ? ` (already on line ${onLine})` : ''}</label>
                  );
                })}</div>
              </div>
            ))}
            {units.loading && !units.data && <span className="muted">Loading the serial numbers…</span>}
            {units.error && <span className="bad">Could not load the serial numbers. {units.error.message} <button type="button" className="btn small" onClick={units.reload}>Try again</button></span>}
            {!all.length && units.data && !units.error && units.data.forProduct === product.id && <span className="bad">None in stock.</span>}
            {k && !shown.length && <span className="small muted">No serial matches "{find}".</span>}
            {all.length > 0 && all.every((u) => others.units.has(u.id)) && <span className="bad small">Every piece of this product is already on this bill.</span>}
          </fieldset>
        )}
        {multi && (
          <fieldset className="serials designs-qty"><legend>How many of each design</legend>
            {designs.map((d) => {
              const left = designLeft(d);
              const asked = parseQty(String(qtyBy[d.id] ?? '')) || 0;
              return (
                <div key={d.id} className="design-qty">
                  <label htmlFor={`l${i}-d-${d.id}`}><b>{d.design || 'Default'}</b> <span className="small muted">{stockNote(left, others.design.has(d.id), d.stockMilli)}</span></label>
                  <input id={`l${i}-d-${d.id}`} aria-label={`Line ${i + 1} ${d.design || 'Default'} quantity`} inputMode="decimal" value={qtyBy[d.id] ?? ''}
                    aria-invalid={badQty(qtyBy[d.id]) || (mark && (mark.designId === d.id || (!mark.designId && d === designs[0]))) || undefined}
                    onChange={(e) => update(i, { qtyBy: { ...qtyBy, [d.id]: e.target.value }, placeBy, designId: '' })} />
                  {badQty(qtyBy[d.id]) && <div className="bad small">Check this quantity. Like 2 or 2.5.</div>}
                  {!waiting && asked > left && <div className="bad small">{others.design.has(d.id) ? `Only ${qty(Math.max(0, left))} left after the bill's other lines.` : `Only ${qty(d.stockMilli)} ${editing ? 'free for this bill' : 'in stock'}.`} {negativeOk ? 'Stock will go below zero.' : 'Lower the quantity, or add the stock you received first.'}</div>}
                  {wh && asked > 0 && <RoomLine i={i} label={d.design || 'Default'} designId={d.id} design={d} asked={asked} wh={{ ...wh, from: wh.fromOf(placeBy[d.id]), taken: wh.takenFor(d.id) }} placeId={placeBy[d.id] || ''}
                    setPlace={(id) => update(i, { placeBy: { ...placeBy, [d.id]: id }, qtyBy, designId: '' })} />}
                </div>
              );
            })}
          </fieldset>
        )}
        {product && !product.trackSerials && !multi && parts[0] && (() => {
          const d = designs.find((x) => x.id === parts[0].designId);
          const asked = parts[0].milli;
          return (
            <>
              {d && !waiting && asked > designLeft(d) && (
                <div className="bad small">{others.design.has(d.id)
                  ? `Only ${qty(Math.max(0, designLeft(d)))} left after line ${(others.linesOf.get(product.id) || []).join(' and ')}.`
                  : `Only ${qty(d.stockMilli)} ${editing ? 'free for this bill' : 'in stock'}.`} {negativeOk ? 'Stock will go below zero.' : 'Lower the quantity, or add the stock you received first. This bill stays here while you do.'}</div>
              )}
              {wh && d && <RoomLine i={i} designId={d.id} design={d} asked={asked} wh={{ ...wh, from: wh.fromOf(line.placeId), taken: wh.takenFor(d.id) }} placeId={line.placeId || ''} setPlace={(id) => update(i, { placeId: id })} />}
            </>
          );
        })()}
        {product && !product.trackSerials && others.linesOf.has(product.id) && <div className="small muted">Also on line {others.linesOf.get(product.id).join(' and ')} of this bill.</div>}
      </td>
      <td className="c-qty" data-label="Qty">{product?.trackSerials || multi ? <span className="qty-fixed">{qty(totalMilli)}</span>
        : <input aria-label={`Line ${i + 1} quantity`} inputMode="decimal" value={parts[0] ? parts[0].qtyText : line.qty} {...selectOnTap}
          aria-invalid={(mark && !mark.designId) || undefined}
          onChange={(e) => update(i, parts[0] && line.qtyBy && !line.designId ? { qty: e.target.value, designId: parts[0].designId, placeId: parts[0].placeId, qtyBy: null, placeBy: null } : { qty: e.target.value })} />}</td>
      {twoRates ? (
        <>
          <td className="c-rate c-incl" data-label="Rate incl. GST (₹)">{typesIncl ? rateBox : worked(rates?.rateIncl)}</td>
          <td className="c-rate c-excl" data-label="Rate excl. GST (₹)">{typesIncl ? worked(rates?.rateExcl) : rateBox}</td>
        </>
      ) : <td className="c-rate" data-label="Rate (₹)">{rateBox}</td>}
      {flags.line_discounts && <td className="c-disc" data-label="Discount %"><input aria-label={`Line ${i + 1} discount`} inputMode="decimal" {...selectOnTap} aria-invalid={parseDiscount(line.discountPct) === null || undefined} value={line.discountPct} onChange={(e) => update(i, { discountPct: e.target.value })} />
        {parseDiscount(line.discountPct) === null && <div className="bad small">A percent from 0 to 100, like 2.5.</div>}</td>}
      {taxMode !== 'none' && <td className="pad c-gst" data-label="GST">{product ? `${basis(line, product).gstRateBp / 100}%` : "—"}</td>}
      <td className="num pad c-amt" data-label="Amount (₹)">{amount == null ? '—' : formatPaise(amount)}</td>
      <td className="c-remove"><button type="button" className="icon-btn" aria-label={`Remove line ${i + 1}`} onClick={remove}><span aria-hidden="true">×</span><span className="only-phone"> Remove this line</span></button></td>
    </tr>
  );
}

/**
 * Warehouses on a counted design of a line, for the owner's own record (never on the bill, never stopping it). Too few
 * in the room it goes from: one button for a room that has enough. Otherwise, once the bill has two or more products, a
 * button to take it from another room. After a tap: "✓ From Godown. [Undo]", with the focus on Undo.
 */
function RoomLine({ i, label = '', design, asked, wh, placeId, setPlace }) {
  const undoRef = useRef(null);
  const tapped = useRef(false);
  const [said, setSaid] = useState('');
  const [choosing, setChoosing] = useState(false);
  useEffect(() => { if (tapped.current && placeId) { tapped.current = false; undoRef.current?.focus(); } }, [placeId]);
  const take = (id) => { tapped.current = true; setChoosing(false); setSaid(`From ${wh.name(id)}.`); setPlace(id); };
  const room = (id) => (design.places?.find((x) => x.placeId === id)?.stockMilli ?? 0) - (wh.taken.get(`${design.id}|${id}`) || 0);
  const short = (id) => (wh.owner ? room(id) < (asked || 0) : (design.short || []).includes(id));
  const pre = label ? `${label}: ` : '';
  if (placeId) {
    return (
      <div className="place-note">{pre}✓ From {wh.name(placeId)}.{' '}
        <button type="button" ref={undoRef} className="link-btn" aria-label={`Line ${i + 1}, ${label ? `${label}, ` : ''}undo ${wh.name(placeId)}`} onClick={() => { setSaid(''); setPlace(''); }}>Undo</button>
        <span className="visually-hidden" role="status">{said}</span>
      </div>
    );
  }
  const from = wh.from;
  const others = wh.places.filter((p) => p.id !== from);
  let offer = null;
  if (asked > 0 && short(from)) {
    if (wh.owner) {
      const enough = others.filter((p) => room(p.id) >= asked);
      offer = enough.find((p) => p.isUsual) || enough.sort((a, b) => room(b.id) - room(a.id))[0] || null;
    } else {
      const notShort = others.filter((p) => !short(p.id));
      offer = notShort.find((p) => p.isUsual) || notShort.sort((a, b) => a.name.localeCompare(b.name))[0] || null;
    }
  }
  if (offer) {
    return (
      <div className="place-note">
        {pre}{wh.owner ? `${wh.name(from)} shows ${qty(room(from))}.` : `${wh.name(from)} may not have enough.`}{' '}
        <button type="button" className="btn small" onClick={() => take(offer.id)}>Take from {offer.name}</button>{wh.owner ? ` it shows ${qty(room(offer.id))}` : ''}
      </div>
    );
  }
  if (!wh.many) return null;
  if (others.length === 1) {
    return <div className="place-note">{pre}<button type="button" className="btn small" onClick={() => take(others[0].id)}>Take from {others[0].name}</button></div>;
  }
  return (
    <div className="place-note">
      {pre}{!choosing ? <button type="button" className="btn small" aria-expanded={false} onClick={() => setChoosing(true)}>Take from another warehouse</button> : (
        <div role="group" aria-label={`Line ${i + 1}, take from`}>
          {others.map((p) => <button key={p.id} type="button" className="btn small" onClick={() => take(p.id)}>{p.name}</button>)}
          <button type="button" className="link-btn" onClick={() => setChoosing(false)}>Cancel</button>
        </div>
      )}
    </div>
  );
}

/**
 * Credit's Payment card (CREDIT.md section 8): Paid in full or Some on credit, what is paid now and how. Not printed on
 * the bill. The server's questions come back as the bill's error, and are answered here before Save is pressed again.
 */
function PaymentCard({ mayCancel = false, customer, pay, setPay, total, creditOn, error, disabled }) {
  const info = useLoad(async () => (customer && creditOn ? get(`/credit/customer/${customer.id}`) : null), [customer?.id, creditOn]);
  const paid = parseRupees(String(pay.paid ?? '').trim());
  const onCredit = pay.mode === 'credit' && paid != null ? total - paid : null;
  const set = (patch) => setPay({ ...pay, newMoney: false, cancelLater: false, dropped: false, ...patch });
  // An answer belongs to the figure it was given for: a new total forgets "new money" and "ask the owner later" (agency fix 4).
  const answeredFor = useRef(total);
  useEffect(() => {
    if (answeredFor.current === total) return;
    answeredFor.current = total;
    if (pay.newMoney || pay.cancelLater) setPay({ ...pay, newMoney: false, cancelLater: false });
  }, [total]); // eslint-disable-line react-hooks/exhaustive-deps
  const ask = error && ['has_extra', 'cancel_unanswered', 'credit_off'].includes(error.code) ? error : null;
  const howBox = (
    <div className="field"><span className="small"><b>How</b></span>
      <Segmented label="How paid" value={pay.how || 'cash'} onChange={(how) => setPay({ ...pay, how })} options={[['cash', 'Cash'], ['upi', 'UPI'], ['bank', 'Bank']]} /></div>
  );
  return (
    <section className="card payment-card no-print"><fieldset disabled={disabled} className="plain">
      <h2>Payment</h2>
      {!creditOn && pay.mode && <p className="bad small">Credit was switched off for this shop. This bill was kept as {pay.mode === 'full' ? 'Paid in full' : `Some on credit, ${money(parseRupees(pay.paid || '0') || 0)} paid now`}.</p>}
      {!customer ? (
        <>
          <p className="small">Paid in full. Credit needs a saved customer: pick or add the customer.</p>
          {howBox}
        </>
      ) : (
        <>
          {info.data?.owedPaise > 0 && <p className="small">{customer.name} already owes <b>{money(info.data.owedPaise)}</b>.</p>}
          {info.data?.extraPaise > 0 && <p className="small">{money(info.data.extraPaise)} of theirs is with you.</p>}
          {info.data?.recent?.length > 0 && <p className="small muted">Paid lately under Add payment: {info.data.recent.map((r) => `${money(r.amountPaise)} on ${r.day.slice(8)}/${r.day.slice(5, 7)}${r.by ? ` (${r.by})` : ''}`).join(', ')}.</p>}
          <div aria-label="Payment" role="group" className={error?.fields?.payment && !pay.mode ? 'invalid' : ''}>
            <Segmented label="Payment choice" value={pay.mode} onChange={(mode) => set({ mode, paid: mode === 'credit' ? pay.paid : '' })} options={[['full', 'Paid in full'], ['credit', 'Some on credit']]} />
          </div>
          {pay.mode === 'credit' && (
            <Field label="Paid now (₹)" id="pay-now" hint="Type 0 if nothing is paid." error={paid != null && paid > total ? 'That is more than this bill. Add the rest with Add payment on the customer.' : undefined}>
              <input id="pay-now" inputMode="decimal" value={pay.paid} onChange={(e) => set({ paid: e.target.value })} />
            </Field>
          )}
          {pay.mode && (pay.mode === 'full' || paid > 0) && <PaidAhead list={info.data?.ahead} />}
          {pay.mode && (pay.mode === 'full' || paid > 0) && howBox}
          {pay.mode === 'credit' && onCredit != null && onCredit >= 0 && <div className="on-credit"><span>Goes on credit</span><b>{money(onCredit)}</b></div>}
        </>
      )}
      {ask?.code === 'has_extra' && (
        <div className="notice warn" role="alert">
          <p>{ask.extra?.justPaidPaise ? `${money(ask.extra.justPaidPaise)} was added under Add payment a moment ago. Is this the same money, or new money?` : `${money(Math.max(ask.extra?.extraPaise || 0, ask.extra?.keptPaise || 0))} of theirs is already with you. Is this new money, or the money that is already here?`}</p>
          <button type="button" className="btn small" onClick={() => setPay({ ...pay, newMoney: true })}>It's new money</button>{' '}
          <button type="button" className="btn small" onClick={() => setPay({ ...pay, mode: 'credit', paid: '0', newMoney: false })}>It's their money already here</button>
          {pay.newMoney && <p className="small">Press Save bill again.</p>}
        </div>
      )}
      {ask?.code === 'cancel_unanswered' && (
        <div className="notice warn" role="alert">
          {mayCancel ? <>
            <CancelQuestions list={(ask.extra?.bills || []).map((b) => ({ ...b, name: customer?.name || '' }))} reload={() => {}} />
            <p className="small">Answered here: press Save bill again. Or leave it for the owner, who can answer on the Credit page.</p>
          </> : <p>{(ask.extra?.bills || []).map((b) => `${money(b.paidPaise)} was paid on ${b.number}, cancelled.`).join(' ')} The owner can say on the Credit page whether it was given back.</p>}
          <button type="button" className="btn small" onClick={() => setPay({ ...pay, cancelLater: true })}>Ask the owner later</button>
          {pay.cancelLater && <p className="small">Press Save bill again.</p>}
        </div>
      )}
      {ask?.code === 'credit_off' && (
        <div className="notice warn" role="alert">
          <button type="button" className="btn small" onClick={() => setPay({ ...noPayment, dropped: true })}>Save without recording the payment</button>
          {pay.dropped && <p className="small">Press Save bill again. The bill's payment shows as not recorded.</p>}
        </div>
      )}
      <p className="small good"><b>Not printed on the bill. Only your shop sees this.</b></p>
    </fieldset></section>
  );
}
const noPayment = { mode: '', paid: '', how: 'cash', newMoney: false, cancelLater: false };

/** Edit bill: loads the saved bill, then the same screen as New bill, filled in with it (BILL-EDIT.md). */
export function EditBill({ ctx, id }) {
  const bill = useLoad(() => get(`/invoices/${id}/edit`), [id]);
  if (bill.error) return <div className="page"><ErrorBox error={bill.error} /></div>;
  if (!bill.data) return <div className="page muted">Loading…</div>;
  const inv = bill.data.invoice;
  const why = inv.status === 'cancelled' ? 'This bill is cancelled, so it can\'t be changed.' : editBlock(inv, todayIso());
  if (why) return <div className="page"><h1>Edit bill {inv.number}</h1><p className="notice warn">{why}</p><a className="btn" href={`#bill/${inv.id}`}>Back to the bill</a></div>;
  return <NewBill key={`${inv.id}-${inv.version}`} ctx={ctx} edit={inv} />;
}
