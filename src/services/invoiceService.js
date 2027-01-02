import { AppError, badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { publicId } from '../lib/ids.js';
import { computeInvoice, formatPaise, parseDiscount, parseQty, parseRupees, STATE_CODES, taxModeFor } from '../../shared/gst.js';
import { bodyHash } from '../repositories/requestKeys.js';
import { EDIT_DAYS, canEditOn, checkDateRange, checkPastDate, dayOf, financialYear, isIsoDate, lastEditDay, printDate } from '../../shared/dates.js';
import { INVOICE_META_FIELDS, checkPhone, cleanText } from '../../shared/validate.js';
import * as W from '../repositories/places.js';
import * as CR from '../repositories/credit.js';
import { mayOf } from './creditService.js';

/**
 * The bill as its fingerprint sees it: without the warehouse (placeId, and each line's placeId), which is never part of
 * the bill. Keys are deleted, not set to undefined, so the text is the same as from a page that knows nothing of
 * warehouses. A line that isn't an object is left as it is, for the bill's own check to answer.
 */
function withoutPlaces(body) {
  if (!body || typeof body !== 'object') return body;
  const copy = { ...body };
  delete copy.placeId;
  if (Array.isArray(copy.lines)) copy.lines = copy.lines.map((l) => { if (!l || typeof l !== 'object' || Array.isArray(l)) return l; const c = { ...l }; delete c.placeId; return c; });
  return copy;
}

const MAX_LINES = 100;
/**
 * The rows of a bill as stored, with the printed line each belongs to: rows of one product at the same price, GST setting
 * and discount share a line (its designs and pieces listed below the name), numbered in order of first appearance.
 */
function itemsOf(sums) {
  const lineOf = new Map();
  return sums.lines.map((l) => {
    const k = [l.productRowId, l.unit, l.hsn, l.gstRateBp, l.ratePaise, l.rateIncludesTax ? 1 : 0, l.discountBp].join('|');
    if (!lineOf.has(k)) lineOf.set(k, lineOf.size + 1);
    return { ...l, billLine: lineOf.get(k), serials: l.serials.map(({ id, serial, design }) => ({ id, serial, design })) };
  });
}
const PREFIX = { gst: 'GST', ng: 'NG' }; // "GST/26-27/0001": 16 characters at most, as the GST rules ask

/** The shop's details as printed at the top of a bill, kept with the bill so a later change never alters it. */
const sellerOf = (shop) => ({
  name: shop.name, address: shop.address, city: shop.city, stateCode: shop.stateCode, gstin: shop.gstin, pan: shop.pan, phone: shop.phone,
  email: shop.email, bankName: shop.bankName, bankAccount: shop.bankAccount, bankIfsc: shop.bankIfsc, bankBranch: shop.bankBranch,
  terms: shop.terms, declaration: shop.declaration, jurisdiction: shop.jurisdiction, code: shop.code,
});

export const publicInvoice = (i) => ({
  id: i.id, book: i.book, number: i.number, date: i.date, kind: i.kind, buyer: i.buyer, placeOfSupply: i.placeOfSupply, taxMode: i.taxMode,
  taxablePaise: i.taxablePaise, cgstPaise: i.cgstPaise, sgstPaise: i.sgstPaise, igstPaise: i.igstPaise, roundOffPaise: i.roundOffPaise,
  totalPaise: i.totalPaise, totalQtyMilli: i.totalQtyMilli, status: i.status, cancelReason: i.cancelReason, createdAt: i.createdAt,
  createdByName: i.createdByName, meta: i.meta, note: i.note, seller: i.seller, version: i.version ?? 1, editedAt: i.editedAt ?? null, editedByName: i.editedByName || '',
  ...(i.items ? { items: i.items.map(({ productRowId, variantRowId, ...rest }) => rest) } : {}),
});

export function createInvoiceService({ shopRepos, cache, clock, log = console }) {
  function cleanMeta(meta) {
    const out = {};
    if (meta === undefined || meta === null) return out;
    if (typeof meta !== 'object' || Array.isArray(meta)) throw badRequest('Bill details must be a list of fields.');
    for (const [k] of INVOICE_META_FIELDS) {
      if (meta[k] === undefined || meta[k] === '') continue;
      const v = cleanText(meta[k], { max: 100 });
      if (v === null) throw badRequest('Keep each bill detail under 100 characters.', { fields: { [k]: 'Too long.' } });
      if (v) out[k] = v;
    }
    // Dates on the bill's header: a real day, not after the bill's own day.
    for (const [k, label] of [['buyerOrderDate', "buyer's order date"], ['deliveryNoteDate', 'delivery note date']]) {
      const why = checkPastDate(out[k], dayOf(clock.now()), label);
      if (why) throw badRequest(why, { fields: { [k]: why } });
    }
    return out;
  }

  /**
   * The buyer and lines of a bill as sent, checked: for a new bill, and for an edit (old: the bill as it is, whose own
   * pieces may stay on it, and whose lines keep their product's name, HSN, unit and GST rate as printed).
   */
  async function readBill({ user, body, book, shop, flags, catalog, customers, old = null }) {
      // The buyer: a saved customer of this book, or (non-GST only) a name typed in.
    let customer = null;
    let buyer;
    if (body.customerId) {
      customer = await customers.get(user.shopId, String(body.customerId));
      if (!customer || customer.book !== book) throw badRequest('Pick a customer from this book.');
      buyer = { name: customer.name, gstin: customer.gstin, stateCode: customer.stateCode, address: customer.address, city: customer.city, phone: customer.phone };
    } else if (book === 'gst') {
      throw badRequest('A bill to a customer with a GSTIN needs that customer picked or added.', { fields: { customer: 'Pick or add a customer.' } });
    } else {
      const name = cleanText(body.buyer?.name || 'Cash customer', { max: 80 });
      const stateCode = body.buyer?.stateCode || shop.stateCode;
      if (!name || !STATE_CODES[stateCode]) throw badRequest('Check the buyer name and state.');
      buyer = { name, gstin: null, stateCode, address: '', city: '', phone: '' };
    }
    // The customer's number on this bill: left out (an older page, a bill kept locked) keeps today's way (the saved
    // customer's number, none for a typed name); '' means none on this bill. The saved customer never changes.
    if (body.buyerPhone !== undefined) {
      if (typeof body.buyerPhone !== 'string' || body.buyerPhone.length > 40) throw badRequest('Check the mobile number.', { fields: { buyerPhone: 'Check the number.' } });
      const phone = body.buyerPhone.trim();
      const why = checkPhone(phone);
      if (why) throw badRequest(`Mobile number: ${why}`, { fields: { buyerPhone: why } });
      buyer = { ...buyer, phone };
    }
    // An edit that keeps the bill's customer keeps the buyer's details as printed on it, even if the saved customer was
    // changed since; only another customer brings their details (agency's check of Edit, point 6).
    const sameBuyer = Boolean(old && customer && customer.rowId === old.customerRowId);
    if (sameBuyer) buyer = { ...old.buyer, ...(body.buyerPhone !== undefined ? { phone: buyer.phone } : {}) };
    const placeOfSupply = body.placeOfSupply && STATE_CODES[body.placeOfSupply] ? body.placeOfSupply : sameBuyer ? old.placeOfSupply : buyer.stateCode;
    const taxMode = taxModeFor({ book, nonGstMode: shop.nonGstMode, shopHasGstin: Boolean(shop.gstin), shopStateCode: shop.stateCode, placeOfSupplyCode: placeOfSupply });

    const lines = body.lines;
    if (!Array.isArray(lines) || !lines.length) throw badRequest('Add at least one product.');
    if (lines.length > MAX_LINES) throw badRequest(`A bill can have at most ${MAX_LINES} lines.`);
    const empty = lines.findIndex((l) => !l || typeof l !== 'object' || Array.isArray(l));
    if (empty >= 0) throw badRequest(`Line ${empty + 1}: pick a product.`);
    const note = body.note === undefined || body.note === null ? '' : cleanText(String(body.note), { max: 300, multiline: true });
    if (note === null) throw badRequest('Keep the note on the bill to 300 letters or fewer.', { fields: { note: 'Keep it to 300 letters or fewer.' } });
    const variants = new Map((await catalog.variantsByIds(user.shopId, [...new Set(lines.map((l) => String(l.designId)))])).map((v) => [v.variantId, v]));
    const allUnitIds = lines.flatMap((l) => (Array.isArray(l.unitIds) ? l.unitIds.map(String) : []));
    const units = new Map((await catalog.unitsByIds(user.shopId, [...new Set(allUnitIds)])).map((u) => [u.id, u]));
    const twice = allUnitIds.find((id, k) => allUnitIds.indexOf(id) !== k);
    if (twice !== undefined) {
      const onLines = lines.map((l, k) => (Array.isArray(l.unitIds) && l.unitIds.map(String).includes(twice) ? k + 1 : null)).filter(Boolean);
      const u = units.get(twice);
      const v = u && variants.get(u.variantId);
      throw badRequest(`Serial ${u?.serial ?? 'number'}${v ? ` of ${v.name}` : ''} is ticked on ${onLines.length > 1 ? `lines ${onLines.join(' and ')}` : 'one line twice'}. One piece can be sold only once: untick it on one line and save again.`);
    }

    // An edit: a design already on the bill keeps its name, HSN, unit and GST rate as printed, may stay on it even if it
    // was switched off since, and keeps a discount it had even if discounts were switched off since.
    const oldBy = new Map((old?.items || []).map((it) => [it.variantRowId, it]));
    // A product on the bill keeps the bill's GST rate and HSN for all its designs, also one added now (second check, point 3).
    const oldByProduct = new Map((old?.items || []).map((it) => [it.productRowId, it]));
    const prepared = lines.map((l, i) => {
      const v = variants.get(String(l.designId));
      const at = `Line ${i + 1}`;
      const was = v ? oldBy.get(v.variantRowId) : null;
      if (!v || ((!v.active || !v.variantActive) && !was)) throw badRequest(`${at}: pick a product.`);
      let qtyMilli; let serials = [];
      if (v.trackSerials) {
        const ids = Array.isArray(l.unitIds) ? l.unitIds.map(String) : [];
        if (!ids.length) throw badRequest(`${at}: pick the serial number of each ${v.name} sold.`);
        serials = ids.map((id) => {
          const u = units.get(id);
          if (!u || u.variantRowId !== v.variantRowId) throw badRequest(`${at}: a picked piece is not this product and design.`);
          const ours = old && u.status === 'sold' && u.invoiceId === old.id; // a piece already on this bill stays on it
          if (u.status !== 'in_stock' && !ours) throw conflict('unit_not_available', `${at}: serial ${u.serial} of ${v.name} was sold or removed a moment ago, so it is taken off this bill. Pick another piece, or remove the line, and save again.`, { soldUnitIds: [u.id] });
          return { rowId: u.rowId, id: u.id, serial: u.serial, design: u.design, ours: Boolean(ours) };
        });
        qtyMilli = serials.length * 1000;
      } else {
        qtyMilli = parseQty(l.qty);
        if (!qtyMilli) throw badRequest(`${at}: enter a quantity above zero.`);
      }
      const typed = !(l.rate === undefined || l.rate === '');
      // A product with no price yet: the price is typed on the line, never taken as 0.
      if (!typed && v.pricePaise == null) throw badRequest(`${at}: ${v.name} has no price yet. Type the price on the line.`, { code: 'price_missing' });
      const ratePaise = typed ? parseRupees(l.rate) : v.pricePaise;
      if (ratePaise === null) throw badRequest(`${at}: enter the rate like 1250 or 1250.50.`);
      // GST inside the price: a typed rate may say so (Final price on New bill); otherwise the product's own setting.
      if (l.rateIncludesTax !== undefined && (typeof l.rateIncludesTax !== 'boolean' || !typed)) {
        throw badRequest(`${at}: "rateIncludesTax" goes only with a typed rate, as true or false.`);
      }
      const rateIncludesTax = typeof l.rateIncludesTax === 'boolean' ? l.rateIncludesTax : v.priceIncludesTax;
      let discountBp = 0;
      if (l.discountPct !== undefined && l.discountPct !== '' && Number(l.discountPct) !== 0) {
        const bp = parseDiscount(l.discountPct);
        if (!flags.line_discounts && !(was && bp !== null && bp === was.discountBp)) throw badRequest('Discounts are switched off for this shop.');
        if (bp === null) throw badRequest(`${at}: a discount is a percent from 0 to 100, with at most 2 decimals, like 2.5.`);
        discountBp = bp;
      }
      return { productRowId: v.rowId, variantRowId: v.variantRowId, description: was ? was.description : v.name, design: was ? was.design : v.design,
        hsn: (was || oldByProduct.get(v.rowId))?.hsn ?? v.hsn, unit: was ? was.unit : v.unit, qtyMilli, ratePaise, discountBp, gstRateBp: (was || oldByProduct.get(v.rowId))?.gstRateBp ?? v.gstRateBp, rateIncludesTax,
        serials, name: was ? was.description : v.name };
    });

    return { customer, buyer, placeOfSupply, taxMode, lines, note, variants, allUnitIds, prepared };
  }

  return {
    /**
     * Saves a bill. Body: { book: 'gst'|'ng', customerId?, buyer?: { name, stateCode }, lines: [{ designId, qty, rate?, discountPct?, unitIds? }],
     * meta?, note?, clientKey }. Everything is checked here; the number, stock, pieces and day's totals are written in
     * one atomic batch, and the database itself refuses stock below zero or a piece sold twice, so two devices can
     * never oversell or share a number. The same clientKey sent again returns the first bill instead of a second one.
     */
    /**
     * A bill. Before any refusal, the bill's key is looked for once more: a Save sent again while its first Save was
     * still being written (or saved before a switch or a setting changed) gets that bill back, never a refusal that
     * would let the page make a second bill.
     */
    async create(user, body) {
      // Two devices at once on one account: read again and ask again, at most three rounds (agency fix 6). A 400, so New bill unlocks.
      for (let round = 1; ; round += 1) {
        try { return await this.createKeyed(user, body); } catch (e) { if (e?.code !== 'account_changed' || round >= 3) throw e; }
      }
    },
    async createKeyed(user, body) {
      try {
        return await this.createOnce(user, body);
      } catch (e) {
        const k = String(body?.clientKey || '');
        if (e instanceof AppError && e.code !== 'repeat_changed' && /^[A-Za-z0-9_-]{16,64}$/.test(k)) {
          const { invoices } = await shopRepos(user.shopId);
          if (await invoices.findByClientKey(user.shopId, k)) return this.createOnce(user, body); // now found: that bill
        }
        throw e;
      }
    },

    async createOnce(user, body) {
      const { shop, flags, features, staffCredit } = await cache.get(user.shopId);
      const { catalog, customers, invoices } = await shopRepos(user.shopId);
      const book = body.book;
      const clientKey = String(body.clientKey || '');
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(clientKey)) throw badRequest('Reload the page and try again (bill key missing).');
      // The customer's number, when it is what the bill would carry anyway (the saved customer's, or none for a typed
      // name), is left out of the fingerprint: a bill kept by an older page and sent again by this one is the same bill.
      let hashed = withoutPlaces(body);
      if (body && typeof body.buyerPhone === 'string') {
        const saved = body.customerId ? ((await customers.get(user.shopId, String(body.customerId)))?.phone ?? '') : '';
        if (body.buyerPhone.trim() === String(saved).trim()) { hashed = { ...hashed }; delete hashed.buyerPhone; }
      }
      const hashSkip = ['clientKey', 'whatsapp', 'startedBy', 'expectedTotalPaise']; // who started it, and the total shown, are not part of the bill
      const requestHash = bodyHash(hashed, hashSkip);
      // The same Save sent again (a retry) gets the first bill back. If the bill was changed in between, the first
      // one stands and the change is not taken: say so, never "saved".
      const replay = async (inv) => {
        const full = publicInvoice(await invoices.get(user.shopId, inv.id));
        // The number is compared with the one on the saved bill, not the customer's number now: the customer's number
        // edited between two presses of Save is no change to this bill.
        let same = !inv.requestHash || inv.requestHash === requestHash;
        if (inv.requestHash && typeof body.buyerPhone === 'string') {
          const withPhone = bodyHash(withoutPlaces(body), hashSkip);
          const without = { ...withoutPlaces(body) }; delete without.buyerPhone;
          same = body.buyerPhone.trim() === String(full.buyer?.phone ?? '').trim()
            ? [bodyHash(without, hashSkip), withPhone].includes(inv.requestHash) // the number on the bill, sent again
            : inv.requestHash === withPhone; // another number than the bill's: a change, whatever the customer's is now
        }
        if (!same) {
          throw conflict('repeat_changed', `Bill ${full.number} was already saved a moment ago, before your change (total ₹${formatPaise(full.totalPaise)}). Your change was not saved. Open that bill to check it; press Save bill again to make a new bill with what is on screen now.`, { invoiceId: full.id, number: full.number });
        }
        return { invoice: full, replayed: true };
      };
      const earlier = await invoices.findByClientKey(user.shopId, clientKey);
      if (earlier) return replay(earlier); // already saved by its first Save: that answer stands, whoever asks again
      // The book and its switch are checked after the key, so a bill saved before the owner switched its book off still opens.
      if (!['gst', 'ng'].includes(book)) throw badRequest('Pick GST or non-GST.');
      if (book === 'ng' && !flags.non_gst_billing) throw forbidden('Bills to customers without GSTIN are switched off for this shop. The owner can switch them on in Settings.');
      if (book === 'gst' && !shop.gstin) throw badRequest('Add the shop\'s GSTIN (ask the administrator) before making GST bills.');
      // A bill started by one person and saved after someone else signed in on this device (another tab) is refused.
      if (typeof body.startedBy === 'string' && body.startedBy && body.startedBy !== user.publicId) {
        throw conflict('user_changed', 'Someone else is signed in on this device now, so this bill, started by another person, was not saved. Start a new bill.');
      }

      const { customer, buyer, placeOfSupply, taxMode, lines, note, variants, allUnitIds, prepared } = await readBill({ user, body, book, shop, flags, catalog, customers });
      const sums = computeInvoice(prepared, taxMode);
      // The page sends the total it showed: a price or GST rate changed meanwhile (or an older server's maths) never
      // saves a bill for another amount than the one on the screen.
      if (body.expectedTotalPaise !== undefined) {
        const want = Number(body.expectedTotalPaise);
        if (!Number.isInteger(want) || want < 0) throw badRequest('The total sent with the bill is not a whole number of paise.');
        if (want !== sums.totalPaise) {
          throw conflict('total_changed', `The total is now ${formatPaise(sums.totalPaise, { symbol: true })}, not ${formatPaise(want, { symbol: true })}: the price or GST rate changed a moment ago. Check the bill and save again.`, { totalPaise: sums.totalPaise });
        }
      }
      // Credit: how the bill is paid, when the page says so. Never saved as paid when it isn't, and every refusal is a 400
      // (New bill unlocks a bill only on a 400). Nothing sent (an older page, a bill kept from before): "not recorded".
      let seenLine = 0;
      const credit = features?.credit || body.payment !== undefined ? await (async () => {
        const { db } = await shopRepos(user.shopId);
        // The account's highest line first, then the figures: a line from another device in between is caught at the save.
        seenLine = customer ? await CR.lastEntryId(db, { customerRowId: customer.rowId }) : 0;
        const theirs = customer ? await CR.theirMoney(db, customer.rowId, clock.now()) : {};
        return CR.readPayment(body.payment, { on: Boolean(features?.credit), mayCredit: mayOf(user, { flags, staffCredit }).in, totalPaise: sums.totalPaise,
          hasCustomer: Boolean(customer), extraPaise: theirs.extraPaise ?? 0, keptPaise: theirs.keptPaise ?? 0, staffPaise: theirs.staffPaise ?? 0, recent: theirs.recent ?? [], open: theirs.open ?? [], toPaise: parseRupees });
      })() : null;
      const now = clock.now();
      const date = dayOf(now);
      const inv = {
        id: publicId(), book, fy: financialYear(date), date, kind: taxMode === 'none' ? 'bill_of_supply' : 'tax_invoice', customerRowId: customer?.rowId ?? null,
        seller: sellerOf(shop), buyer, placeOfSupply, taxMode, taxablePaise: sums.taxablePaise, cgstPaise: sums.cgstPaise, sgstPaise: sums.sgstPaise,
        igstPaise: sums.igstPaise, roundOffPaise: sums.roundOffPaise, totalPaise: sums.totalPaise, totalQtyMilli: sums.totalQtyMilli,
        meta: cleanMeta(body.meta), note, clientKey, requestHash, createdBy: user.id, createdByName: user.name,
      };
      // The printed line each row belongs to: rows of one product at the same price, GST setting and discount share a
      // line (its designs and pieces listed below the name). Numbered in order of first appearance. Rows are still
      // worked out one by one, so the total, the tax and the HSN table never change because of it.
      const items = itemsOf(sums);
      const statements = [
        ...invoices.saveStatements({ inv, items, shopId: user.shopId, prefix: PREFIX[book], letters: shop.billLetters || '', now }),
      ];
      for (const l of sums.lines) {
        statements.push(...catalog.stockChange({ shopId: user.shopId, variantRowId: l.variantRowId, productRowId: l.productRowId, deltaMilli: -l.qtyMilli,
          kind: 'sale', invoiceId: inv.id, userId: user.id, userName: user.name, now }));
        for (const s of l.serials) statements.push(catalog.unitStatus({ shopId: user.shopId, unitRowId: s.rowId, status: 'sold', invoiceId: inv.id }));
      }
      statements.push(invoices.numberStatement(inv.id));
      // Warehouses: the record of which place the goods left, added at the end of the same batch. A place that isn't
      // usable, closed or another shop's is simply not used: it never refuses or changes the bill.
      const billPlace = W.cleanPlaceId(body.placeId);
      const linePlaces = lines.map((l) => W.cleanPlaceId(l.placeId));
      if (features?.warehouses || billPlace || linePlaces.some(Boolean)) {
        statements.push(...W.sale({ shopId: user.shopId, invoiceId: inv.id, placeId: billPlace, userId: user.id, userName: user.name, now,
          lines: sums.lines.map((l, i) => ({ productRowId: l.productRowId, variantRowId: l.variantRowId, qtyMilli: l.qtyMilli, placeId: linePlaces[i],
            unitRowIds: l.serials.length ? l.serials.map((x) => x.rowId) : undefined })) }));
      }
      // Its money, at the very end of the same batch: the bill and its credit are saved together or not at all.
      if (credit) {
        if (customer) statements.unshift(CR.sinceGuard({ shopId: user.shopId, now, day: date, seen: seenLine, customerRowId: customer.rowId }));
        statements.push(...CR.sale({ shopId: user.shopId, invoiceId: inv.id, customerRowId: customer?.rowId ?? null, totalPaise: sums.totalPaise, paidPaise: credit.paidPaise,
          how: credit.how, day: date, userId: user.id, userName: user.name, now }));
      }
      try {
        await invoices.run(statements);
      } catch (e) {
        const m = String(e.message);
        if (CR.isSinceClash(e)) throw new AppError(400, 'account_changed', 'This account changed a moment ago on another device. Save again.');
        if (/insufficient_stock/.test(m)) {
          // Find which line is short, from the stock as it is now.
          const now2 = new Map((await catalog.variantsByIds(user.shopId, [...variants.keys()])).map((v) => [v.variantRowId, v]));
          const need = new Map();
          for (const l of prepared) need.set(l.variantRowId, (need.get(l.variantRowId) || 0) + l.qtyMilli);
          const short = [...need].filter(([id, q]) => (now2.get(id)?.variantStockMilli ?? 0) < q)
            .map(([id]) => { const v = now2.get(id); return { designId: v.variantId, name: v.name, design: v.design, stockMilli: v.variantStockMilli }; });
          throw conflict('insufficient_stock', `Not enough stock: ${short.map((s) => `${s.name}${s.design ? ` (${s.design})` : ''} has only ${s.stockMilli / 1000} left`).join(', ') || 'a product sold out a moment ago'}. Lower the quantity on this bill (the stock shown is now up to date), or add the stock you received first.`, { short });
        }
        if (/unit_not_available/.test(m)) {
          const gone = (await catalog.unitsByIds(user.shopId, [...new Set(allUnitIds)])).filter((u) => u.status !== 'in_stock');
          const named = gone.map((u) => { const v = variants.get(u.variantId); return `serial ${u.serial}${v ? ` of ${v.name}` : ''}`; });
          throw conflict('unit_not_available', `${named.length ? named.join(', ') : 'A picked serial number'} was sold a moment ago on another device, so it is taken off this bill. Pick another piece, or remove that line, and save again.`, { soldUnitIds: gone.map((u) => u.id) });
        }
        if (/UNIQUE/.test(m) && /client_key/.test(m)) {
          const first = await invoices.findByClientKey(user.shopId, clientKey);
          if (first) return replay(first);
        }
        throw e;
      }
      return { invoice: publicInvoice(await invoices.get(user.shopId, inv.id)), replayed: false };
    },

    /**
     * Edits a saved bill (BILL-EDIT.md). Body: { version, editKey, reason, customerId? | buyer?, placeOfSupply?, buyerPhone?,
     * lines, meta?, note?, expectedTotalPaise?, placeId?, okAsks? }. The bill keeps its number and date; the bill as it
     * was is kept whole first, with who changed it, when and why. Stock, pieces, the day's totals, warehouses and the
     * credit account follow in the same batch. The same editKey sent again gets this edit back.
     */
    async edit(user, id, body) {
      const { shop, flags, features, staffCredit } = await cache.get(user.shopId);
      const { catalog, customers, invoices, audit, db } = await shopRepos(user.shopId);
      const editKey = String(body?.editKey || '');
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(editKey)) throw badRequest('Reload the page and try again (edit key missing).');
      const requestHash = bodyHash(withoutPlaces(body), ['editKey', 'okAsks', 'expectedTotalPaise']);
      const replay = async (r) => {
        const full = publicInvoice(await invoices.get(user.shopId, r.invoiceId));
        if (r.invoiceId !== String(id) || r.requestHash !== requestHash) throw conflict('repeat_changed', `This change to bill ${full.number} was already saved a moment ago, before your last change. Your last change was not saved. Look at the bill, and edit it again if needed.`, { invoiceId: full.id, number: full.number });
        return { invoice: full, replayed: true };
      };
      const earlier = await invoices.revisionByKey(user.shopId, editKey);
      if (earlier) return replay(earlier);
      if (user.role !== 'owner' && !flags.staff_can_cancel) throw forbidden('Only the shop owner can change saved bills.');
      const inv = await invoices.get(user.shopId, String(id));
      if (!inv) throw notFound('That bill does not exist.');
      if (inv.status === 'cancelled') throw conflict('already_cancelled', 'This bill is cancelled, so it can\'t be changed.');
      if (!Number.isInteger(body.version) || body.version !== inv.version) {
        throw conflict('bill_changed', `This bill was changed a moment ago${inv.editedByName ? ` by ${inv.editedByName}` : ''}, so your change was not saved. Open the bill again to see it as it is now, then make your change.`, { version: inv.version });
      }
      const reason = cleanText(body.reason ?? '', { max: 200 });
      if (reason === null) throw badRequest('Keep the reason to 200 letters or fewer.', { fields: { reason: 'Keep it to 200 letters or fewer.' } });
      if (!reason) throw badRequest('Write why this bill is changed.', { fields: { reason: 'Write the reason.' } });
      const now = clock.now();
      const today = dayOf(now);
      // A bill can be changed up to 30 days after its date (the owner's choice, 2 Jan 2027; before, only in its own month).
      // A bill of an earlier month may already be in a filed GST return: the page warns, and the change doesn't reach the return.
      if (!canEditOn(inv.date, today)) {
        throw conflict('edit_too_late', `Bill ${inv.number} is dated ${printDate(inv.date)}, more than ${EDIT_DAYS} days ago, so it can't be changed here. For goods added, make a new bill. For a lower amount, cancel it and make a new one, or ask your accountant about a credit note.`, { lastDay: lastEditDay(inv.date) });
      }
      if (inv.meta?.irn) throw conflict('edit_e_invoice', `Bill ${inv.number} has an e-invoice number (IRN), which can't be changed. Cancel the e-invoice on the e-invoice portal and this bill here, then make a new bill.`);
      // A product switched between counted and serial numbers since the bill: its stock and pieces would disagree.
      const kinds = inv.items.length ? await db.all(`SELECT v.id, p.track_serials, p.name FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id IN (${inv.items.map(() => '?').join(',')})`, ...inv.items.map((it) => it.variantRowId)) : [];
      const switched = inv.items.find((it) => { const k = kinds.find((r) => Number(r.id) === it.variantRowId); return k && (Number(k.track_serials) === 1) !== (it.serials.length > 0); });
      if (switched) throw conflict('edit_product_changed', `${switched.description} was switched between counted stock and serial numbers after this bill, so the bill can't be changed here. Cancel it and make a new bill.`);
      const { customer, buyer, placeOfSupply, taxMode, note, variants, allUnitIds, prepared, lines } = await readBill({ user, body, book: inv.book, shop, flags, catalog, customers, old: inv });
      if ((taxMode === 'none') !== (inv.taxMode === 'none')) {
        throw conflict('edit_tax_changed', inv.taxMode === 'none' ? 'This bill was made without GST, and the shop\'s GST setting has changed since. Cancel it and make a new bill.' : 'This bill has GST, and the shop\'s GST setting has changed since. Cancel it and make a new bill.');
      }
      const sums = computeInvoice(prepared, taxMode);
      if (body.expectedTotalPaise !== undefined) {
        const want = Number(body.expectedTotalPaise);
        if (!Number.isInteger(want) || want < 0) throw badRequest('The total sent with the bill is not a whole number of paise.');
        if (want !== sums.totalPaise) throw conflict('total_changed', `The total is now ${formatPaise(sums.totalPaise, { symbol: true })}, not ${formatPaise(want, { symbol: true })}: the price or GST rate changed a moment ago. Check the bill and save again.`, { totalPaise: sums.totalPaise });
      }
      const meta = cleanMeta(body.meta);
      if (meta.irn) throw badRequest('An e-invoice number (IRN) can\'t be added to a saved bill.', { fields: { irn: 'Leave it empty.' } });
      const next = {
        id: inv.id, customerRowId: customer?.rowId ?? null, buyer, placeOfSupply, taxMode, taxablePaise: sums.taxablePaise, cgstPaise: sums.cgstPaise, sgstPaise: sums.sgstPaise,
        igstPaise: sums.igstPaise, roundOffPaise: sums.roundOffPaise, totalPaise: sums.totalPaise, totalQtyMilli: sums.totalQtyMilli, meta, note,
      };
      const items = itemsOf(sums);
      // Warehouses: only what changed moves (agency's checks of Edit, point 1 and second check points 1, 2). Goods that stay on
      // the bill keep the places in its record, however many, unless a place is picked for their line; more of them goes
      // out of the place most of them left, less comes back there first. A bill saved before the record began gets its
      // goods written as sent from the first place, in the same write, before the change.
      let wh = null;
      if (features?.warehouses) {
        const { places: P } = await shopRepos(user.shopId);
        const all = (await P.all(user.shopId)).filter((x) => x.state === 'open');
        const first = all.find((x) => x.isFirst); const usual = all.find((x) => x.isUsual) || first;
        const placeOf = (id) => (id ? all.find((x) => x.id === id) || first : usual);
        const billPlace = W.cleanPlaceId(body.placeId);
        const had = await P.hasRecord(user.shopId, inv.id);
        const productOf = new Map([...inv.items, ...sums.lines].map((x) => [x.variantRowId, x.productRowId]));
        const have = new Map(); // variantRowId -> Map(placeId -> out now)
        const add = (m, v, pid, q) => { if (!m.has(v)) m.set(v, new Map()); const x = m.get(v); x.set(pid, (x.get(pid) || 0) + q); };
        const baseline = []; const baseUnitIds = [];
        if (had) {
          for (const r of await P.outOnBill(user.shopId, inv.id)) { add(have, r.variantRowId, r.open ? r.placeId : first?.id, r.qtyMilli); productOf.set(r.variantRowId, productOf.get(r.variantRowId) ?? r.productRowId); }
        } else if (first) {
          for (const it of inv.items) {
            if (it.serials.length) { baseUnitIds.push(...it.serials.map((x) => x.id)); continue; }
            add(have, it.variantRowId, first.id, it.qtyMilli);
            baseline.push(...W.countedLine({ shopId: user.shopId, placeId: first.id, productRowId: it.productRowId, variantRowId: it.variantRowId, qtyMilli: -it.qtyMilli, kind: 'sale', invoiceId: inv.id, userId: user.id, userName: user.name, now }));
          }
        }
        const want = new Map(); const keep = new Map(); let picked = false;
        sums.lines.forEach((l, i) => {
          if (l.serials.length) return;
          const chosen = W.cleanPlaceId(lines[i].placeId) || billPlace;
          if (chosen) { picked = true; add(want, l.variantRowId, placeOf(chosen)?.id, l.qtyMilli); } else keep.set(l.variantRowId, (keep.get(l.variantRowId) || 0) + l.qtyMilli);
        });
        for (const [v, q] of keep) {
          const h = [...(have.get(v) || new Map())].filter(([, n]) => n > 0).sort((x, y) => y[1] - x[1]);
          if (!h.length) { add(want, v, usual?.id, q); continue; }
          let diff = q - h.reduce((n, [, x]) => n + x, 0);
          const got = h.map(([pid, n]) => [pid, n]);
          if (diff >= 0) got[0][1] += diff;
          else for (const g of got) { const take = Math.min(g[1], -diff); g[1] -= take; diff += take; if (!diff) break; }
          for (const [pid, n] of got) if (n) add(want, v, pid, n);
        }
        const moves = [];
        for (const v of new Set([...have.keys(), ...want.keys()])) {
          const hv = have.get(v) || new Map(); const wv = want.get(v) || new Map();
          for (const pid of new Set([...hv.keys(), ...wv.keys()])) {
            const d = (wv.get(pid) || 0) - (hv.get(pid) || 0);
            if (d) moves.push({ variantRowId: v, productRowId: productOf.get(v), placeId: pid, qtyMilli: d });
          }
        }
        wh = { moves, baseline, baseUnitIds, picked };
      }

      // Nothing changed: no new version, nothing written, "Revised on" not printed.
      const shape = (x, its) => JSON.stringify([x.customerRowId ?? null, x.buyer, x.placeOfSupply, x.meta, x.note,
        its.map((it) => JSON.stringify([it.variantRowId, it.qtyMilli, it.ratePaise, it.rateIncludesTax ? 1 : 0, it.discountBp, it.serials.map((x) => x.id).sort()])).sort()]);
      if (shape(inv, inv.items) === shape(next, items)) {
        if (wh?.picked && wh.moves.length) throw conflict('edit_place_only', 'Only the warehouse is different, and that isn\'t a change to the bill. To put the warehouse right, use Wrong warehouse? on the bill.');
        return { invoice: publicInvoice(inv), replayed: false, unchanged: true };
      }

      // Credit: the bill's account follows the new total and customer. Asked before saving: what the page must say.
      const money = await CR.editMoney(db, { shopId: user.shopId, invoiceId: inv.id });
      const asks = [];
      const totalChanged = sums.totalPaise !== inv.totalPaise;
      const customerChanged = (customer?.rowId ?? null) !== (inv.customerRowId ?? null);
      let creditStatements = [];
      let paidNow = 0;
      if (money?.state === 'account' && (totalChanged || customerChanged)) {
        if (!customer) throw conflict('edit_needs_customer', `This bill is on ${inv.buyer.name}'s account. Keep a saved customer on it.`);
        if (!sums.totalPaise) throw conflict('edit_zero', 'A bill on a customer\'s account can\'t come to ₹0. Cancel it instead.');
        if (customerChanged && (money.meantPaise > 0 || money.letOffPaise > 0)) {
          throw conflict('edit_customer_money', `Money is recorded for this bill on ${inv.buyer.name}'s account, so it can't be moved to another customer here. Cancel the bill and make a new one for the right customer; the Cancel box asks what happens to the money.`);
        }
        // More than before: paid now, or on credit? Asked, and the payment goes in with the change (agency's check, point 3).
        // Only money that is still theirs on the account now covers part of it: money given back, or gone to their other
        // bills, doesn't (agency's third check, point 2).
        const rise = customerChanged ? 0 : sums.totalPaise - inv.totalPaise;
        const more = rise - Math.min(Math.max(0, rise), money.extraPaise);
        if (more > 0) {
          if (body.paidNow === undefined || body.paidNow === null) throw conflict('edit_paid_now', `₹${formatPaise(more)} more: is it paid now, or on credit?`, { morePaise: more });
          paidNow = parseRupees(String(body.paidNow).trim() || '0');
          if (paidNow === null || paidNow < 0 || paidNow > more) throw badRequest(`Type what is paid now, from 0 to ₹${formatPaise(more)}.`, { fields: { paidNow: 'Check the amount.' } });
          if (paidNow > 0 && !['cash', 'upi', 'bank'].includes(body.paidHow || 'cash')) throw badRequest('Pick cash, UPI or bank.');
        }
        const may = mayOf(user, { flags, staffCredit });
        if (!may.in && (customerChanged || more - paidNow > 0)) throw forbidden('Only the shop owner can give credit in this shop. Record what is paid now, or ask the owner.');
        if (money.letOffPaise > 0 && totalChanged) asks.push(`₹${formatPaise(money.letOffPaise)} let off on this bill is taken off, because its total changes. Let it off again on the account if you want to.`);
        if (money.meantPaise > sums.totalPaise) asks.push(`₹${formatPaise(money.meantPaise)} was paid for this bill, more than its new total of ₹${formatPaise(sums.totalPaise)}. The ₹${formatPaise(money.meantPaise - sums.totalPaise)} over stays on ${buyer.name}'s account as their money: it pays their other bills first, or you can give it back there.`);
        creditStatements = [CR.sinceGuard({ shopId: user.shopId, now, day: today, seen: money.last, customerRowId: money.customerRowId }),
          ...CR.editBill({ shopId: user.shopId, invoiceId: inv.id, money, customerRowId: customer.rowId, totalPaise: sums.totalPaise, day: inv.date, reason, userId: user.id, userName: user.name, now }),
          ...(paidNow > 0 ? [CR.entry({ shopId: user.shopId, account: ['(SELECT id FROM accounts WHERE customer_id = ?)', customer.rowId], now, day: today, kind: 'payment', amountPaise: -paidNow, invoiceId: inv.id, how: body.paidHow || 'cash', note: 'Paid with the change to the bill', userId: user.id, userName: user.name })] : [])];
      }
      if (money?.state === 'counter' && totalChanged && features?.credit) {
        asks.push(sums.totalPaise > inv.totalPaise
          ? `This bill was paid in full. Take the ₹${formatPaise(sums.totalPaise - inv.totalPaise)} more from the customer: the new total is recorded as paid in full too.`
          : `This bill was paid in full. Give the ₹${formatPaise(inv.totalPaise - sums.totalPaise)} less back to the customer: the new total is recorded as paid in full too.`);
      }
      // Goods changed on a bill with an e-way bill: that one is for the goods as they were.
      const goods = (its) => its.map((x) => `${x.variantRowId}:${x.qtyMilli}`).sort().join(',');
      const eway = inv.meta?.ewayBillNo;
      if (eway && meta.ewayBillNo === eway && (goods(inv.items) !== goods(items) || totalChanged || customerChanged || placeOfSupply !== inv.placeOfSupply)) {
        asks.push(`This bill has e-way bill ${eway}. Its goods, value and customer can't be changed: cancel it on the e-way bill portal (allowed within 24 hours of making it) and make a new one for the changed bill.`);
      }
      if (asks.length && body.okAsks !== asks.join('\n')) throw conflict('edit_asks', asks.join(' '), { asks });

      // Stock: the difference per design; pieces taken off go back in stock, pieces added are sold.
      const delta = new Map();
      for (const it of inv.items) { const d = delta.get(it.variantRowId) || { productRowId: it.productRowId, milli: 0 }; d.milli += it.qtyMilli; delta.set(it.variantRowId, d); }
      for (const l of sums.lines) { const d = delta.get(l.variantRowId) || { productRowId: l.productRowId, milli: 0 }; d.milli -= l.qtyMilli; delta.set(l.variantRowId, d); }
      const oldUnits = new Map(inv.items.flatMap((it) => it.serials.map((x) => [x.id, it])));
      const newUnits = new Map(sums.lines.flatMap((l) => l.serials.map((x) => [x.id, x])));
      const backIds = [...oldUnits.keys()].filter((u) => !newUnits.has(u));
      const backUnits = await catalog.unitsByIds(user.shopId, backIds);
      const stockNote = `Bill changed: ${reason}`;
      const before = { ...publicInvoice(inv), items: inv.items.map(({ productRowId, variantRowId, ...rest }) => rest), money: money?.state ?? null };
      const statements = [
        invoices.sameVersion({ shopId: user.shopId, invoiceId: inv.id, version: inv.version }),
        invoices.revisionStatement({ shopId: user.shopId, invoiceId: inv.id, version: inv.version, userId: user.id, userName: user.name, reason, editKey, requestHash, before, totalBefore: inv.totalPaise, totalAfter: sums.totalPaise, now }),
        ...invoices.editStatements({ shopId: user.shopId, inv: next, version: inv.version, items, userName: user.name, now }),
        invoices.dailyStatement({ shopId: user.shopId, book: inv.book, date: inv.date, sign: -1, inv: { ...inv, taxablePaise: inv.taxablePaise - sums.taxablePaise, cgstPaise: inv.cgstPaise - sums.cgstPaise, sgstPaise: inv.sgstPaise - sums.sgstPaise, igstPaise: inv.igstPaise - sums.igstPaise, totalPaise: inv.totalPaise - sums.totalPaise } }),
      ];
      // dailyStatement(-1) counts one bill off: put it back, as the bill is still there.
      statements.push(['UPDATE daily_totals SET invoices = invoices + 1 WHERE shop_id = ? AND book = ? AND date = ?', user.shopId, inv.book, inv.date]);
      for (const [variantRowId, d] of delta) {
        if (!d.milli) continue;
        statements.push(...catalog.stockChange({ shopId: user.shopId, variantRowId, productRowId: d.productRowId, deltaMilli: d.milli,
          kind: d.milli < 0 ? 'sale' : 'sale_cancelled', invoiceId: inv.id, note: stockNote, userId: user.id, userName: user.name, now }));
      }
      for (const u of backUnits) statements.push(catalog.unitStatus({ shopId: user.shopId, unitRowId: u.rowId, status: 'in_stock', invoiceId: null }));
      for (const l of sums.lines) for (const x of l.serials) if (!x.ours) statements.push(catalog.unitStatus({ shopId: user.shopId, unitRowId: x.rowId, status: 'sold', invoiceId: inv.id }));
      if (wh) {
        const baseUnits = wh.baseUnitIds.length ? (await catalog.unitsByIds(user.shopId, wh.baseUnitIds)).map((u) => u.rowId) : [];
        statements.push(...wh.baseline, ...(baseUnits.length ? W.sale({ shopId: user.shopId, invoiceId: inv.id, placeId: null, userId: user.id, userName: user.name, now, lines: [{ unitRowIds: baseUnits }] }) : []));
        const added = sums.lines.flatMap((l) => l.serials.filter((x) => !x.ours).map((x) => x.rowId));
        statements.push(...W.edit({ shopId: user.shopId, invoiceId: inv.id, moves: wh.moves, addedUnitRowIds: added, backUnitRowIds: backUnits.map((u) => u.rowId), note: stockNote, userId: user.id, userName: user.name, now }));
      }
      statements.push(...creditStatements);
      statements.push(audit.statement({ shopId: user.shopId, userId: user.id, userName: user.name, action: 'bill_edited', target: inv.number,
        detail: { reason, version: inv.version + 1, totalBeforePaise: inv.totalPaise, totalAfterPaise: sums.totalPaise }, now }));
      try {
        await invoices.run(statements);
      } catch (e) {
        const m = String(e.message);
        if (/bill_changed|already_cancelled/.test(m) || (/UNIQUE/.test(m) && /invoice_revisions\.invoice_id/.test(m))) {
          const r = await invoices.revisionByKey(user.shopId, editKey);
          if (r) return replay(r);
          const nowInv = await invoices.get(user.shopId, inv.id);
          if (nowInv?.status === 'cancelled') throw conflict('already_cancelled', 'This bill was cancelled a moment ago on another device, so it can\'t be changed.');
          throw conflict('bill_changed', `This bill was changed a moment ago${nowInv?.editedByName ? ` by ${nowInv.editedByName}` : ''} on another device, so your change was not saved. Open the bill again to see it as it is now, then make your change.`, { version: nowInv?.version });
        }
        if (/UNIQUE/.test(m) && /edit_key/.test(m)) { const r = await invoices.revisionByKey(user.shopId, editKey); if (r) return replay(r); }
        if (CR.isSinceClash(e)) throw conflict('account_changed', 'This customer\'s account changed a moment ago on another device. Save again.');
        if (/insufficient_stock/.test(m)) {
          const now2 = new Map((await catalog.variantsByIds(user.shopId, [...variants.keys()])).map((v) => [v.variantRowId, v]));
          const short = [...delta].filter(([vid, d]) => d.milli < 0 && (now2.get(vid)?.variantStockMilli ?? 0) < -d.milli)
            .map(([vid, d]) => { const v = now2.get(vid); return { designId: v.variantId, name: v.name, design: v.design, stockMilli: v.variantStockMilli, moreMilli: -d.milli }; });
          throw conflict('insufficient_stock', `Not enough stock: ${short.map((x) => `${x.name}${x.design ? ` (${x.design})` : ''} has only ${x.stockMilli / 1000} left, and this change needs ${x.moreMilli / 1000} more`).join(', ') || 'a product sold out a moment ago'}. Lower the quantity, or add the stock you received first.`, { short });
        }
        if (/unit_not_available|unit_already_in_stock/.test(m)) {
          const gone = (await catalog.unitsByIds(user.shopId, [...new Set(allUnitIds)])).filter((u) => u.status !== 'in_stock' && u.invoiceId !== inv.id);
          throw conflict('unit_not_available', `${gone.map((u) => `Serial ${u.serial}`).join(', ') || 'A picked serial number'} was sold a moment ago on another device, so it is taken off this bill. Pick another piece, or remove that line, and save again.`, { soldUnitIds: gone.map((u) => u.id) });
        }
        throw e;
      }
      log.info?.(`Bill edited in shop ${user.shopId}`);
      return { invoice: publicInvoice(await invoices.get(user.shopId, inv.id)), replayed: false };
    },

    /** What the Edit page needs: the bill with each line's product and design ids, and its earlier versions. */
    async forEdit(user, id) {
      const { invoices, catalog, places: P } = await shopRepos(user.shopId);
      const { features } = await cache.get(user.shopId);
      const inv = await invoices.get(user.shopId, String(id));
      if (!inv) throw notFound('That bill does not exist.');
      const ids = await catalog.publicIdsOf(user.shopId, inv.items.map((it) => it.variantRowId));
      // Warehouses: the place each design's goods left, so Edit opens on it (the first place for a bill from before the record).
      let placeBy = null;
      if (features?.warehouses) {
        const open = (await P.all(user.shopId)).filter((x) => x.state === 'open'); const first = open.find((x) => x.isFirst);
        const out = (await P.hasRecord(user.shopId, inv.id)) ? await P.outOnBill(user.shopId, inv.id) : [];
        placeBy = {};
        for (const it of inv.items) {
          const d = ids.get(it.variantRowId)?.designId; if (!d || it.serials.length) continue;
          const best = out.filter((r) => r.variantRowId === it.variantRowId && r.open).sort((a, b) => b.qtyMilli - a.qtyMilli)[0];
          placeBy[d] = best ? best.placeId : first?.id ?? '';
        }
      }
      return { invoice: { ...publicInvoice(inv), customerId: inv.customerRowId ? (await (await shopRepos(user.shopId)).db.get('SELECT public_id FROM customers WHERE id = ?', inv.customerRowId))?.public_id ?? null : null,
        items: inv.items.map(({ productRowId, variantRowId, ...rest }) => ({ ...rest, productId: ids.get(variantRowId)?.productId ?? null, designId: ids.get(variantRowId)?.designId ?? null })), placeBy } };
    },

    /** The earlier versions of a bill, oldest first: what it said, who changed it, when and why. */
    async revisions(user, id) {
      const { invoices } = await shopRepos(user.shopId);
      const inv = await invoices.get(user.shopId, String(id));
      if (!inv) throw notFound('That bill does not exist.');
      return { revisions: await invoices.revisions(user.shopId, inv.id) };
    },

    /** The bill saved with this clientKey, or null: how a page whose Save got no answer finds out whether it went through. */
    async byClientKey(user, key) {
      const { invoices } = await shopRepos(user.shopId);
      const k = String(key || '');
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(k)) throw badRequest('That is not a bill key.');
      const inv = await invoices.findByClientKey(user.shopId, k);
      return { invoice: inv ? publicInvoice(await invoices.get(user.shopId, inv.id)) : null };
    },

    async get(user, id) {
      const { invoices } = await shopRepos(user.shopId);
      const inv = await invoices.get(user.shopId, String(id));
      if (!inv) throw notFound('That bill does not exist.');
      return publicInvoice(inv);
    },

    async list(user, q) {
      const { invoices, whatsapp } = await shopRepos(user.shopId);
      const book = q.book === 'ng' ? 'ng' : 'gst';
      const today = dayOf(clock.now());
      // "WhatsApp didn't go": the bills whose newest send failed or may not have gone, from any date unless dates are given.
      const waProblem = q.wa === 'problem';
      const from = q.from === undefined || q.from === '' ? (waProblem ? '2000-01-01' : `${today.slice(0, 8)}01`) : q.from;
      const to = q.to === undefined || q.to === '' ? today : q.to;
      const bad = checkDateRange(String(from), String(to), '9999-12-31'); // the page keeps to past days; the server refuses only a broken range
      if (bad) throw badRequest(bad.message, { fields: { [bad.field]: bad.message } });
      const status = ['saved', 'cancelled'].includes(q.status) ? q.status : '';
      const search = typeof q.q === 'string' ? q.q.trim().slice(0, 60) : '';
      const before = typeof q.before === 'string' && /^\d{4}-\d{2}-\d{2}\d{8}$/.test(q.before) ? q.before : null;
      if (waProblem) { // both lists at once, newest first, every one of them (no pages)
        const ids = await whatsapp.problemInvoiceIds(user.shopId);
        if (!ids.length) return { invoices: [], next: null, from, to };
        const both = (await Promise.all(['gst', 'ng'].map((b) => invoices.list(user.shopId, b, { from, to, status, q: search, ids, limit: 1000 })))).flat()
          .sort((x, y) => (y.date + String(y.seq).padStart(8, '0')).localeCompare(x.date + String(x.seq).padStart(8, '0')));
        return { invoices: both.map(publicInvoice), next: null, from, to };
      }
      const rows = await invoices.list(user.shopId, book, { from, to, status, q: search, before });
      const last = rows[rows.length - 1];
      return { invoices: rows.map(publicInvoice), next: rows.length === 50 && last ? `${last.date}${String(last.seq).padStart(8, '0')}` : null, from, to };
    },

    /** Cancels a bill: it keeps its number, and its stock and pieces go back, all in one batch. */
    async cancel(user, id, body) {
      const { flags } = await cache.get(user.shopId);
      // Credit's answer about money paid on the bill, from a page that asked (an older page sends none: it stays open).
      const givenBack = body.givenBack === undefined || body.givenBack === null ? null : body.givenBack;
      const sameAs = body.sameAs === undefined || body.sameAs === null || body.sameAs === '' ? null : String(body.sameAs);
      if (givenBack !== null && (!Number.isSafeInteger(givenBack) || givenBack < 0)) throw badRequest('Type the money given back, from 0.', { fields: { givenBack: 'Check the amount.' } });
      const answer = body.answer === undefined || body.answer === null ? (givenBack ? 'back' : sameAs ? 'same' : null) : String(body.answer);
      if (answer !== null && !['keep', 'back', 'other', 'same', 'none'].includes(answer)) throw badRequest('Say what happened to the money paid on this bill.');
      if ((answer === 'back' || answer === 'other') && !givenBack) throw badRequest('Type the money given back.', { fields: { givenBack: 'Type the amount.' } });
      if (answer === 'same' && !sameAs) throw badRequest('Pick the bill with the same money.');
      if (user.role !== 'owner' && !flags.staff_can_cancel) throw forbidden('Only the shop owner can cancel bills.');
      const reason = cleanText(body.reason ?? '', { max: 200 });
      if (reason === null) throw badRequest('Keep the reason to 200 letters or fewer.', { fields: { reason: 'Keep it to 200 letters or fewer.' } });
      if (!reason) throw badRequest('Write why this bill is cancelled.', { fields: { reason: 'Write the reason.' } });
      const { catalog, invoices, audit } = await shopRepos(user.shopId);
      const inv = await invoices.get(user.shopId, String(id));
      if (!inv) throw notFound('That bill does not exist.');
      if (inv.status === 'cancelled') throw conflict('already_cancelled', 'This bill is already cancelled.');
      const { features } = await cache.get(user.shopId);
      const now = clock.now();
      // Worked out from this version of the bill: refused whole if it was edited meanwhile on another device.
      const statements = [invoices.sameVersion({ shopId: user.shopId, invoiceId: inv.id, version: inv.version }),
        invoices.cancelStatement({ shopId: user.shopId, id: inv.id, reason, userId: user.id, userName: user.name, now })];
      const units = await catalog.unitsByIds(user.shopId, inv.items.flatMap((it) => it.serials.map((s) => s.id)));
      for (const it of inv.items) {
        statements.push(...catalog.stockChange({ shopId: user.shopId, variantRowId: it.variantRowId, productRowId: it.productRowId, deltaMilli: it.qtyMilli,
          kind: 'sale_cancelled', invoiceId: inv.id, note: reason, userId: user.id, userName: user.name, now }));
      }
      for (const u of units) statements.push(catalog.unitStatus({ shopId: user.shopId, unitRowId: u.rowId, status: 'in_stock', invoiceId: null }));
      statements.push(invoices.dailyStatement({ shopId: user.shopId, book: inv.book, date: inv.date, sign: -1, inv }));
      statements.push(audit.statement({ shopId: user.shopId, userId: user.id, userName: user.name, action: 'bill_cancelled', target: inv.number, detail: { reason }, now }));
      // Warehouses: goods go back to the place they really left (after the pieces are back in stock, above).
      if (features?.warehouses) statements.push(...W.cancel({ shopId: user.shopId, invoiceId: inv.id, note: reason, userId: user.id, userName: user.name, now }));
      // Credit: the database takes the bill's amount off its account by itself. Money really paid on it is given back
      // (givenBack, paise), or found to be the same cash as on a later bill (sameAs). Done whenever it is sent and the
      // bill has an account, also if credit was switched off while the box was open. At the end of the same batch.
      let money = null;
      const onAccount = answer ? Boolean(await (await shopRepos(user.shopId)).db.get("SELECT 1 FROM bill_money WHERE invoice_id = ? AND state = 'account'", inv.id)) : false;
      // The box asked about money on an account, but the bill is on none now (taken off a moment ago, here or on another
      // device): "Given back" would be told as saved when nothing is. Asked again, with 0 (agency's last look, point 2).
      const seen0 = body.seenPaid;
      if (answer && !onAccount && (['back', 'other', 'same'].includes(answer) || (seen0 !== undefined && seen0 !== null && seen0 > 0))) {
        throw conflict('give_back_changed', 'What was paid on this bill changed a moment ago. Look at the figure again.', { paidPaise: 0 });
      }
      if (answer && onAccount) {
        const { db } = await shopRepos(user.shopId);
        money = await CR.cancelMoney(db, { shopId: user.shopId, invoiceId: inv.id });
        // The figure the box showed, when it sent one: changed meanwhile (a payment corrected on another device), asked again.
        const seen = body.seenPaid;
        if ((seen !== undefined && seen !== null && seen !== (money?.paidPaise ?? 0)) || (answer === 'none' && money?.paidPaise > 0)) {
          throw conflict('give_back_changed', 'What was paid on this bill changed a moment ago. Look at the figure again.', { paidPaise: money?.paidPaise ?? 0 });
        }
        const day = dayOf(now);
        if (answer === 'back' || answer === 'other') { CR.checkGivenBack(money, givenBack); statements.push(CR.cancelGiveBack({ shopId: user.shopId, invoiceId: inv.id, money, givenBackPaise: givenBack, now, day, other: answer === 'other', userId: user.id, userName: user.name })); }
        if (answer === 'same') statements.push(...CR.sameMoney({ invoiceId: inv.id, money, laterInvoiceId: sameAs, now, day, userId: user.id, userName: user.name }));
        statements.push(CR.cancelAnswer({ shopId: user.shopId, invoiceId: inv.id, answer }));
      }
      try {
        await invoices.run(statements);
      } catch (e) {
        if (/already_cancelled/.test(e.message)) throw conflict('already_cancelled', 'This bill was cancelled a moment ago on another device.');
        if (/bill_changed/.test(e.message)) throw conflict('bill_changed', 'This bill was changed a moment ago on another device, so it was not cancelled. Look at it again, then cancel it if you still want to.');
        if (money && CR.isGiveBackClash(e)) {
          const { db } = await shopRepos(user.shopId);
          const again = await CR.cancelMoney(db, { shopId: user.shopId, invoiceId: inv.id });
          throw conflict('give_back_changed', 'What was paid on this bill changed a moment ago. Look at the figure again.', { paidPaise: again?.paidPaise ?? 0 });
        }
        throw e;
      }
      log.info?.(`Bill cancelled in shop ${user.shopId}`);
      return publicInvoice(await invoices.get(user.shopId, inv.id));
    },

    async dashboard(user) {
      const { flags } = await cache.get(user.shopId);
      const { catalog, invoices } = await shopRepos(user.shopId);
      const today = dayOf(clock.now());
      const [totals, recent, low, lowCount] = await Promise.all([
        invoices.daily(user.shopId, today), invoices.recent(user.shopId, 6),
        flags.low_stock_alerts ? catalog.lowStock(user.shopId, 8) : Promise.resolve([]),
        flags.low_stock_alerts ? catalog.lowCount(user.shopId) : Promise.resolve(0),
      ]);
      return { today, totals, recent: recent.map(publicInvoice), lowCount, // the list shows the 8 lowest; the count is all of them
        lowStock: low.map((p) => ({ id: p.id, name: p.name, stockMilli: p.stockMilli, lowStockMilli: p.lowStockMilli, unit: p.unit })) };
    },
  };
}
