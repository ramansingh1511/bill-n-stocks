import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { publicId } from '../lib/ids.js';
import { GST_RATES_BP, formatQty, parseQty, parseRupees } from '../../shared/gst.js';
import { checkHsn, cleanText } from '../../shared/validate.js';
import { checkPastDate, dayOf } from '../../shared/dates.js';
import { bodyHash, isRequestKey } from '../repositories/requestKeys.js';
import { billKey as billKeyOf, keyOf } from '../../shared/importCsv.js';
import * as W from '../repositories/places.js';
import { deliveryCredit, stockHashBody } from './creditService.js';
import { isSinceClash, isTotalClash } from '../repositories/credit.js';
import { AppError } from '../lib/errors.js';

const UNITS = ['No.', 'Pcs', 'Set', 'Box', 'Kg', 'g', 'Metre', 'Litre', 'Pair', 'Roll', 'Bag', 'Dozen'];
const MAX_DESIGNS = 100;
const MAX_LINES = 100;
const MAX_SERIALS = 500;

const publicProduct = (p) => ({
  id: p.id, name: p.name, sku: p.sku, hsn: p.hsn, unit: p.unit, gstRateBp: p.gstRateBp, pricePaise: p.pricePaise,
  priceIncludesTax: p.priceIncludesTax, trackSerials: p.trackSerials, lowStockMilli: p.lowStockMilli, stockMilli: p.stockMilli,
  active: p.active, isLow: p.isLow, version: p.version,
  designs: p.designs.map((d) => ({ id: d.id, design: d.design, stockMilli: d.stockMilli, active: d.active })),
});

function cleanDesigns(list) {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.length > MAX_DESIGNS) throw badRequest(`Send at most ${MAX_DESIGNS} designs.`);
  const out = [];
  for (const d of list) {
    const v = cleanText(d, { max: 60 });
    if (v === null) throw badRequest('Each design name must be under 60 characters.', { fields: { designs: 'Each design name must be under 60 characters.' } });
    if (v && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
  }
  return out;
}

/** Product details from a form; throws 400 naming each bad field. */
function cleanProduct(body) {
  const errors = {};
  const name = cleanText(body.name, { max: 100 });
  if (!name) errors.name = String(body.name ?? '').trim().length > 100 ? 'Keep the product name to 100 letters or fewer.' : 'Enter the product name.';
  const sku = body.sku == null || body.sku === '' ? null : cleanText(body.sku, { max: 40 });
  if (sku === null && body.sku) errors.sku = 'Keep the SKU under 40 characters.';
  const hsn = String(body.hsn ?? '').trim();
  const hsnErr = checkHsn(hsn); if (hsnErr) errors.hsn = hsnErr;
  const unit = UNITS.includes(body.unit) ? body.unit : null;
  if (!unit) errors.unit = 'Pick a unit.';
  // No rate given is never read as 0%: the owner picks it.
  const gstRateBp = body.gstRateBp == null || body.gstRateBp === '' ? NaN : Number(body.gstRateBp);
  if (!GST_RATES_BP.includes(gstRateBp)) errors.gstRateBp = 'Pick a GST rate.';
  // An empty price box means "no price yet" (New bill asks for it on the line). 0 is a real price.
  const noPrice = (typeof body.price === 'string' && body.price.trim() === '') || (body.price === undefined && body.pricePaise === null);
  const pricePaise = noPrice ? null : typeof body.price === 'string' ? parseRupees(body.price) : (Number.isInteger(body.pricePaise) && body.pricePaise >= 0 ? body.pricePaise : NaN);
  if (pricePaise !== null && !Number.isInteger(pricePaise)) errors.price = 'Enter a price like 1250 or 1250.50, or leave it empty for now.';
  const low = body.lowStock === undefined || body.lowStock === '' ? 0 : parseQty(body.lowStock);
  if (low === null) errors.lowStock = 'Enter a number, or leave it empty.';
  if (Object.keys(errors).length) throw badRequest('Please fix the highlighted fields.', { fields: errors });
  return { name, nameKey: name.toLowerCase(), sku, hsn, unit, gstRateBp, pricePaise, priceIncludesTax: body.priceIncludesTax === true,
    trackSerials: body.trackSerials === true, lowStockMilli: low };
}

/** The first answer to a repeated save (same request key), marked as a repeat; null for a new save. */
async function firstAnswer(requestKeys, user, body, kind) {
  if (!isRequestKey(body?.requestKey)) return null;
  const hit = await requestKeys.find(user.shopId, body.requestKey, kind);
  if (!hit) return null;
  if (!hit.sameKind) throw badRequest('Reload the page and try again (request key reused).');
  // The same press sent again after a dropped connection, but with details changed in between: never answer "saved".
  if (hit.bodyHash && hit.bodyHash !== bodyHash(stockHashBody(body))) throw repeatChanged(hit.result.summary, kind === 'stock_receipt' ? 'delivery' : 'correction');
  return { ...hit.result, replayed: true };
}

/** A save that went through before the connection dropped, while the details on screen were changed afterwards. */
export const repeatChanged = (summary, thing) => conflict('repeat_changed',
  `This ${thing} was already saved a moment ago, before your change${summary ? `: ${summary}` : ''}. Your change was not saved. Check it, then press Save again to save it as a new ${thing}.`,
  { summary });

const skuTaken = () => conflict('sku_taken', 'A product with this SKU already exists.', { fields: { sku: 'A product with this SKU already exists.' } });

export function createCatalogService({ shopRepos, clock, cache }) {
  async function canEditProducts(user) {
    if (user.role !== 'owner') throw forbidden('Only the shop owner can add or change products.');
    const { flags } = await cache.get(user.shopId);
    if (!flags.product_listing) throw forbidden('Product changes are switched off. Turn on "Product listing" in Settings first.');
  }
  async function product(user, pid) {
    const { catalog } = await shopRepos(user.shopId);
    const p = await catalog.getProduct(user.shopId, String(pid));
    if (!p) throw notFound('That product does not exist.');
    return p;
  }

  return {
    UNITS,
    list: async (user, { all = false } = {}) => (await (await shopRepos(user.shopId)).catalog.listProducts(user.shopId, { includeInactive: all && user.role === 'owner' })).map(publicProduct),
    /**
     * The products list. With warehouses on, read at one moment with the record: both roles get the open warehouses'
     * names; the owner gets each design's count in each, staff only which rooms show none left (no numbers).
     */
    async listFull(user, { all = false } = {}) {
      const { features } = await cache.get(user.shopId);
      const { catalog } = await shopRepos(user.shopId);
      const includeInactive = all && user.role === 'owner';
      if (!features?.warehouses) return { products: (await catalog.listProducts(user.shopId, { includeInactive })).map(publicProduct) };
      const { products, places, extra } = await catalog.listWithPlaces(user.shopId, { includeInactive });
      const byVariant = new Map();
      for (const e of extra) { if (!byVariant.has(e.variantRowId)) byVariant.set(e.variantRowId, new Map()); byVariant.get(e.variantRowId).set(e.placeRowId, e.stockMilli); }
      const owner = user.role === 'owner';
      return {
        places: places.map((p) => ({ id: p.id, name: p.name, isUsual: p.isUsual })),
        products: products.map((p) => {
          const out = publicProduct(p);
          out.designs = out.designs.map((d, i) => {
            const m = byVariant.get(p.designs[i].rowId) || new Map();
            const others = [...m.values()].reduce((a, b) => a + b, 0);
            const counts = places.map((pl) => ({ placeId: pl.id, stockMilli: pl.isFirst ? d.stockMilli - others : m.get(pl.rowId) || 0 }));
            return owner ? { ...d, places: counts } : { ...d, short: counts.filter((c) => c.stockMilli <= 0).map((c) => c.placeId) };
          });
          return out;
        }),
      };
    },
    get: async (user, pid) => publicProduct(await product(user, pid)),

    async create(user, body) {
      await canEditProducts(user);
      const { catalog, audit } = await shopRepos(user.shopId);
      const f = cleanProduct(body);
      let designs = cleanDesigns(body.designs);
      if (!designs.length) designs = [''];
      if (await catalog.nameTaken(user.shopId, f.nameKey)) throw conflict('name_taken', 'A product with this name already exists.', { fields: { name: 'A product with this name already exists.' } });
      if (await catalog.skuTaken(user.shopId, f.sku)) throw skuTaken();
      const now = clock.now();
      try {
        const pid = await catalog.createProduct(user.shopId, f, designs, now,
          audit.statement({ shopId: user.shopId, userId: user.id, userName: user.name, action: 'product_added', target: f.name, now }));
        return publicProduct(await catalog.getProduct(user.shopId, pid));
      } catch (e) {
        if (/UNIQUE/.test(e.message) && /sku/i.test(e.message)) throw skuTaken();
        if (/UNIQUE/.test(e.message)) throw conflict('name_taken', 'A product with this name already exists.', { fields: { name: 'A product with this name already exists.' } });
        throw e;
      }
    },

    /** Changes details, adds designs (`addDesigns`) and switches designs off or on (`designsActive`: { id: bool }). */
    async update(user, pid, body) {
      await canEditProducts(user);
      const { catalog, audit } = await shopRepos(user.shopId);
      const p = await product(user, pid);
      if (!Number.isInteger(body.version)) throw badRequest('Reload the page and try again (version missing).');
      const f = { ...cleanProduct(body), active: body.active === undefined ? p.active : body.active === true };
      // A product with no price yet gets 0 only when the page says it is meant: an older page sends 0.00 for "no price".
      if (p.pricePaise == null && f.pricePaise === 0 && body.priceMeant !== true) {
        throw conflict('price_unclear', `${p.name} has no price yet, and this page would save it as ₹0. Reload the page, then type its price, or 0 if it is given free.`, { fields: { price: 'Reload the page, then type the price.' } });
      }
      if (f.trackSerials !== p.trackSerials && p.stockMilli !== 0) {
        throw badRequest('Serial numbers can be switched on or off only while the product has no stock.', { fields: { trackSerials: 'This product has stock, so this can\'t change now. Sell it, or take it off with Stock > Correct stock, until it shows 0; then change this.' } });
      }
      if (await catalog.nameTaken(user.shopId, f.nameKey, p.rowId)) throw conflict('name_taken', 'A product with this name already exists.', { fields: { name: 'Already exists.' } });
      if (await catalog.skuTaken(user.shopId, f.sku, p.rowId)) throw skuTaken();
      const setActive = [];
      // A design that differs from one the product has only in capitals is that same design (switched back on if off).
      const addDesigns = [];
      for (const d of cleanDesigns(body.addDesigns)) {
        const same = p.designs.find((x) => x.design.toLowerCase() === d.toLowerCase());
        if (!same) { if (!addDesigns.some((x) => x.toLowerCase() === d.toLowerCase())) addDesigns.push(d); } else if (!same.active) setActive.push([same.id, true]);
      }
      const { features } = await cache.get(user.shopId);
      const { places } = await shopRepos(user.shopId);
      for (const [vid, on] of Object.entries(body.designsActive || {})) {
        const d = p.designs.find((x) => x.id === vid);
        if (!d || typeof on !== 'boolean') throw badRequest('Unknown design.');
        if (!on && d.stockMilli !== 0) throw badRequest(`"${d.design || 'Default'}" still has stock. Sell or correct it to zero before switching it off.`);
        if (!on && features?.warehouses) {
          // Its total is 0, but a warehouse may still show some (and another as many below zero).
          const { counts } = await places.design(user.shopId, d.rowId);
          const shows = counts.find((c) => !c.isFirst && c.stockMilli !== 0) || counts.find((c) => c.stockMilli !== 0);
          if (shows) throw badRequest(`${shows.name} still shows ${formatQty(shows.stockMilli)} of it. Correct that count first.`, { code: 'place_shows' });
        }
        setActive.push([vid, on]);
      }
      const now = clock.now();
      // Warehouses: before serial numbers are switched on or off, the product is counted into the first place.
      const after = features?.warehouses && f.trackSerials !== p.trackSerials
        ? W.foldIn({ shopId: user.shopId, productRowId: p.rowId, transferId: publicId(), userId: user.id, userName: user.name, now }) : [];
      let ok;
      try {
        ok = await catalog.updateProduct(user.shopId, p.rowId, body.version, f, { addDesigns, setActive, after }, now,
          audit.statement({ shopId: user.shopId, userId: user.id, userName: user.name, action: 'product_changed', target: f.name, now }));
      } catch (e) {
        if (/UNIQUE/.test(e.message) && /sku/i.test(e.message)) throw skuTaken();
        if (/UNIQUE/.test(e.message)) throw conflict('name_taken', 'A product with this name already exists.', { fields: { name: 'Already exists.' } });
        throw e;
      }
      if (!ok) throw conflict('changed', 'Someone else changed this product a moment ago. The newest values are shown; check them and save again.', { current: publicProduct(await product(user, pid)) });
      return publicProduct(await product(user, pid));
    },

    async findSerial(user, serial) {
      const s = typeof serial === 'string' ? serial.trim() : '';
      if (!s || s.length > 60) return [];
      const { catalog } = await shopRepos(user.shopId);
      const { features } = await cache.get(user.shopId);
      return catalog.unitsBySerial(user.shopId, s, { places: Boolean(features?.warehouses) });
    },

    async units(user, pid) {
      const { catalog, audit } = await shopRepos(user.shopId);
      const p = await product(user, pid);
      const { features } = await cache.get(user.shopId);
      return p.trackSerials ? catalog.unitsInStock(user.shopId, p.rowId, { places: Boolean(features?.warehouses) }) : [];
    },

    /** Newest first, `limit` at a time (50, up to 1000, so a page showing older rows can read them all again). */
    async history(user, pid, before, limitText) {
      const size = Math.min(1000, Math.max(1, Number.parseInt(limitText, 10) || 50));
      const { catalog, audit } = await shopRepos(user.shopId);
      const p = await product(user, pid);
      const b = before ? Number(before) : null;
      if (before && !Number.isInteger(b)) throw badRequest('Reload the page and try again (list position not understood).');
      const rows = await catalog.movements(user.shopId, p.rowId, { before: b, limit: size + 1 });
      const movements = rows.slice(0, size);
      const next = rows.length > size ? movements[movements.length - 1].id : null;
      // Purchase costs are the owner's business; staff see them only when the owner switches that on.
      const showCost = user.role === 'owner' || (await cache.get(user.shopId)).flags.staff_see_costs;
      return { product: publicProduct(p), next, movements: showCost ? movements : movements.map(({ costPaise, ...m }) => ({ ...m, costPaise: null })) };
    },

    lowStock: async (user) => (await (await shopRepos(user.shopId)).catalog.lowStock(user.shopId)).map(publicProduct),

    /**
     * "Add stock": one delivery from a supplier with a line per design, written in one atomic batch.
     * Lines: [{ designId, qty, cost?, serials?: ['AB-0003', ...] }]. For serial products the quantity is the count of serials.
     */
    /** Before any refusal, the press's key is looked for once more: a Save sent again while its first was still being written gets that answer. */
    async addStock(user, body) {
      try {
        return await this.addStockOnce(user, body);
      } catch (e) {
        if (e instanceof AppError && e.code !== 'repeat_changed' && isRequestKey(body?.requestKey)) {
          const { requestKeys } = await shopRepos(user.shopId);
          if (await requestKeys.find(user.shopId, body.requestKey, 'stock_receipt')) return this.addStockOnce(user, body);
        }
        throw e;
      }
    },

    async addStockOnce(user, body, again = false) {
      const { catalog, audit, requestKeys, places, db } = await shopRepos(user.shopId);
      const cached = await cache.get(user.shopId);
      const { features } = cached;
      // Warehouses: the place the goods came into, read from the record after the save, so a repeat says the same.
      const withInto = async (r) => (features?.warehouses && r?.receiptId ? { ...r, into: await places.receiptPlace(user.shopId, r.receiptId) } : r);
      const repeat = await firstAnswer(requestKeys, user, body, 'stock_receipt');
      if (repeat) return withInto(repeat);
      const placeId = W.cleanPlaceId(body.placeId);
      const warehouses = Boolean(features?.warehouses || placeId);
      const unitPlace = warehouses ? W.unitPlace(user.shopId, placeId) : null;
      const lines = body.lines;
      if (!Array.isArray(lines) || !lines.length || lines.length > MAX_LINES) throw badRequest(`Add between 1 and ${MAX_LINES} lines.`);
      const supplier = cleanText(body.supplier ?? '', { max: 100 });
      const billNo = cleanText(body.billNo ?? '', { max: 40 });
      const note = cleanText(body.note ?? '', { max: 200 });
      const billDate = body.billDate ? String(body.billDate) : null;
      if (supplier === null || billNo === null || note === null) throw badRequest('Check the supplier, bill number and note.');
      const dateWhy = checkPastDate(billDate, dayOf(clock.now()), "supplier's bill date");
      if (dateWhy) throw badRequest(dateWhy, { fields: { billDate: dateWhy } });
      const variants = await catalog.variantsByIds(user.shopId, [...new Set(lines.map((l) => String(l.designId)))]);
      const byId = new Map(variants.map((v) => [v.variantId, v]));
      const now = clock.now();
      const receiptId = publicId();
      // The supplier bill's mark, so the same bill isn't added twice (also by a file). The year is the bill's, else today's.
      const bKey = billKeyOf(supplier, billNo, billDate || dayOf(now)) || null;
      const { imports } = await shopRepos(user.shopId);
      // The part number is read now and saved as it is: a delivery of the same bill saved meanwhile clashes with it.
      const billPart = bKey ? (await imports.nextParts(user.shopId, { billKey: bKey })).bill : null;
      if (bKey && Array.isArray(body.seen)) { // pages that know the question send seen; older pages save as before
        const seenIds = new Set(body.seen.map(String));
        const earlier = (await imports.repeats(user.shopId, { billKey: bKey, billNoKey: billNo.toLowerCase().replace(/ /g, '') }))
          .filter((r) => r.billKey === bKey || (!r.billKey && keyOf(r.supplier) === keyOf(supplier)));
        if (earlier.some((r) => !seenIds.has(r.id))) {
          throw conflict('duplicate_bill', `Bill ${billNo} from ${supplier} is already saved. Is this another part of that bill?`, { receipts: earlier });
        }
      }
      const statements = [catalog.receiptInsert({ receiptId, shopId: user.shopId, supplier, billNo, billDate, note, userId: user.id, userName: user.name, now, billKey: bKey, billPart })];
      const seenSerials = new Map(); // productRowId → Set
      for (const [i, l] of lines.entries()) {
        const v = byId.get(String(l.designId));
        if (!v || !v.active || !v.variantActive) throw badRequest(`Line ${i + 1}: pick a product and design.`);
        let qty;
        let serials = [];
        if (v.trackSerials) {
          if (Array.isArray(l.serials) && l.serials.length > MAX_SERIALS) throw badRequest(`Line ${i + 1}: at most ${MAX_SERIALS} serial numbers in one line. Split the delivery into more lines.`);
          if (!Array.isArray(l.serials) || !l.serials.length) throw badRequest(`Line ${i + 1}: enter the serial number of each piece.`);
          serials = l.serials.map((s) => cleanText(s, { max: 40 }));
          if (serials.some((s) => !s)) throw badRequest(`Line ${i + 1}: a serial number is empty or too long.`);
          const seen = seenSerials.get(v.rowId) || new Map(); seenSerials.set(v.rowId, seen);
          for (const s of serials) { if (seen.has(s.toLowerCase())) throw badRequest(`Serial ${s} is entered twice.`); seen.set(s.toLowerCase(), { serial: s, v }); }
          qty = serials.length * 1000;
        } else {
          qty = parseQty(l.qty);
          if (!qty) throw badRequest(`Line ${i + 1}: enter a quantity above zero.`);
        }
        const cost = l.cost === undefined || l.cost === '' ? null : parseRupees(l.cost);
        if (l.cost && cost === null) throw badRequest(`Line ${i + 1}: enter the cost like 1250.50.`);
        statements.push(...catalog.stockChange({ shopId: user.shopId, variantRowId: v.variantRowId, productRowId: v.rowId, deltaMilli: qty,
          kind: 'purchase', receiptRowSql: receiptId, costPaise: cost, note: '', userId: user.id, userName: user.name, now }));
      }
      // Serial numbers count the same in any capitals. A piece taken off by a correction comes back as the same piece.
      for (const [productRowId, seen] of seenSerials) {
        const known = await catalog.serialsKnown(productRowId, [...seen.values()].map((x) => x.serial));
        const taken = known.filter((k) => k.status !== 'removed');
        if (taken.length) throw conflict('serial_taken', `These serial numbers are already in stock or sold: ${taken.slice(0, 10).map((k) => k.serial).join(', ')}.`);
        const back = new Map(known.map((k) => [k.serial.toLowerCase(), k]));
        for (const [low, { serial, v }] of seen) {
          const old = back.get(low);
          statements.push(old ? catalog.unitBack({ shopId: user.shopId, unitRowId: old.rowId, variantRowId: v.variantRowId, now, place: unitPlace })
            : catalog.unitInsert({ shopId: user.shopId, variantRowId: v.variantRowId, productRowId, serial, now, place: unitPlace }));
        }
      }
      statements.push(audit.statement({ shopId: user.shopId, userId: user.id, userName: user.name, action: 'stock_added', target: billNo || supplier, detail: { lines: lines.length }, now }));
      const summary = lines.map((l) => { const v = byId.get(String(l.designId)); return `${v.trackSerials ? l.serials.length : String(l.qty).trim()} ${v.name}${v.design ? ` (${v.design})` : ''}`; }).join(', ').slice(0, 300);
      const result = { added: lines.length, receiptId, summary };
      if (isRequestKey(body.requestKey)) statements.push(requestKeys.statement(user.shopId, body.requestKey, 'stock_receipt', result, now, bodyHash(stockHashBody(body))));
      if (warehouses) statements.push(...W.delivery({ shopId: user.shopId, receiptPublicId: receiptId, placeId, now }));
      // Credit: the supplier bill's total and what was paid, at the end of the same batch.
      statements.push(...await deliveryCredit(db, { user, cache: cached, body, supplier, billNo, billDate, receiptId, now, billKey: bKey }));
      try {
        await catalog.run(statements);
      } catch (e) {
        if (requestKeys.isClash(e)) return withInto((await firstAnswer(requestKeys, user, body, 'stock_receipt')) || result);
        // Another device recorded this bill's total a moment ago: checked before any other UNIQUE message.
        // Another device added a line to this supplier's account a moment ago (agency fix 6): read and ask again.
        if (isSinceClash(e)) throw conflict('account_changed', 'This supplier\'s account changed a moment ago on another device. Nothing was saved. Save again.');
        if (isTotalClash(e)) throw conflict('bill_total_known', 'This bill\'s total was recorded a moment ago on another device. Nothing was saved. Look again.');
        // Two parts of one bill saved at the same moment: the part numbers clashed, so this one takes the next number.
        if (/UNIQUE/.test(e.message) && /stock_receipts/.test(e.message) && !again) return this.addStockOnce(user, body, true);
        if (/UNIQUE|unit_already_in_stock/.test(e.message)) throw conflict('serial_taken', 'One of these serial numbers was added a moment ago on another device.');
        throw e;
      }
      return withInto(result);
    },

    /**
     * A correction after a count, or damaged goods. Owner only, always with a reason.
     * { designId, kind: 'correction' | 'damaged', qty: signed text for correction / positive for damaged, unitIds?: [...] }
     * A correction can also give the count itself: { count: '12', expectedMilli: the stock shown while counting }. If the
     * stock moved meanwhile (a bill, a delivery), it is refused, so a count is never applied to a stock it wasn't made against.
     */
    async adjust(user, body) {
      if (user.role !== 'owner') throw forbidden('Only the shop owner can correct stock.');
      const { catalog, audit, requestKeys } = await shopRepos(user.shopId);
      const repeat = await firstAnswer(requestKeys, user, body, 'stock_adjustment');
      if (repeat) return repeat;
      const kind = body.kind;
      if (!['correction', 'damaged'].includes(kind)) throw badRequest('Pick correction or damaged.');
      const reason = cleanText(body.reason ?? '', { max: 200 });
      if (reason === null) throw badRequest('Keep the reason to 200 letters or fewer.', { fields: { reason: 'Keep it to 200 letters or fewer.' } });
      if (!reason) throw badRequest('Write the reason for this change.', { fields: { reason: 'Write the reason.' } });
      const [v] = await catalog.variantsByIds(user.shopId, [String(body.designId)]);
      if (!v) throw badRequest('Pick a product and design.');
      const now = clock.now();
      const statements = [];
      let delta; let unitRows = [];
      // Warehouses: a counted product is corrected in one place. That place and the total change by the same difference.
      const { features } = await cache.get(user.shopId);
      let place = null; let placeCounts = null;
      if (features?.warehouses) {
        const { places } = await shopRepos(user.shopId);
        const d = await places.design(user.shopId, v.variantRowId); // the total and the places read at one moment
        placeCounts = d.counts;
        v.variantStockMilli = d.totalMilli;
        if (!v.trackSerials) {
          const sent = W.cleanPlaceId(body.placeId);
          if (sent) {
            place = d.counts.find((c) => c.id === sent);
            if (!place) throw conflict('place_closed', 'That warehouse was closed a moment ago. Pick another.');
          } else if (d.counts.length >= 2) {
            throw badRequest(kind === 'damaged' ? 'Pick the warehouse they were in.' : 'Pick the warehouse you counted.', { code: 'place_missing', fields: { placeId: 'Pick a warehouse.' } });
          } else place = d.counts[0] || null;
        }
      }
      const current = place ? place.stockMilli : v.variantStockMilli;
      if (v.trackSerials) {
        // Pieces with serial numbers come off stock one by one; a recount that finds more is entered as "Add stock".
        const ids = Array.isArray(body.unitIds) ? body.unitIds.map(String) : [];
        if (!ids.length || ids.length > MAX_SERIALS) throw badRequest('Pick the pieces to take off stock.');
        const units = await catalog.unitsByIds(user.shopId, ids);
        if (units.length !== ids.length || units.some((u) => u.variantRowId !== v.variantRowId)) throw badRequest('Some of those pieces are not in this design.');
        if (units.some((u) => u.status !== 'in_stock')) throw conflict('unit_not_available', 'Some of those pieces are no longer in stock.');
        delta = -units.length * 1000;
        unitRows = units.map((u) => u.rowId);
        for (const u of units) statements.push(catalog.unitStatus({ shopId: user.shopId, unitRowId: u.rowId, status: 'removed' }));
      } else if (kind === 'correction' && body.count !== undefined) {
        const label = `${v.name}${v.design ? ` (${v.design})` : ''}`;
        const text = String(body.count ?? '').replace(/[,\s]/g, '');
        const count = /^0+(\.0+)?$/.test(text) ? 0 : parseQty(text);
        if (count === null) throw badRequest('Enter how many there are now, like 12. Enter 0 if there are none.', { fields: { count: 'A number, like 12.' } });
        if (body.expectedMilli !== undefined && Number(body.expectedMilli) !== current) {
          throw conflict('stock_moved', `The stock of ${label}${place ? ` in ${place.name}` : ''} changed from ${formatQty(Number(body.expectedMilli))} to ${formatQty(current)} while you counted: a bill, a delivery or another correction came in. Check your count and save again.`, { stockMilli: current });
        }
        delta = count - current;
        if (!delta) throw badRequest(`${label} already has ${formatQty(count)}${place && placeCounts.length > 1 ? ` in ${place.name}` : ' in stock'}, so there is nothing to correct.`);
      } else {
        const text = String(body.qty ?? '').trim();
        const neg = text.startsWith('-') || text.startsWith('−');
        const q = parseQty(text.replace(/^[-−+]/, ''));
        if (!q) throw badRequest('Enter how many to add or remove, like -2 or 3.');
        delta = kind === 'damaged' || neg ? -q : q;
      }
      statements.push(...catalog.stockChange({ shopId: user.shopId, variantRowId: v.variantRowId, productRowId: v.rowId, deltaMilli: delta,
        kind, note: reason, userId: user.id, userName: user.name, now }));
      statements.push(audit.statement({ shopId: user.shopId, userId: user.id, userName: user.name, action: `stock_${kind}`, target: v.name, detail: { delta, reason }, now }));
      if (features?.warehouses) {
        if (v.trackSerials) statements.push(...W.piecesOff({ shopId: user.shopId, unitRowIds: unitRows, kind, note: reason, userId: user.id, userName: user.name, now }));
        else statements.push(...W.countedLine({ shopId: user.shopId, placeId: place?.id, productRowId: v.rowId, variantRowId: v.variantRowId, qtyMilli: delta, kind, note: reason, userId: user.id, userName: user.name, now }));
      }
      const summary = `${delta > 0 ? '+' : ''}${delta / 1000} ${v.name}${v.design ? ` (${v.design})` : ''}, ${reason}`;
      if (isRequestKey(body.requestKey)) statements.push(requestKeys.statement(user.shopId, body.requestKey, 'stock_adjustment', { changed: true, summary }, now, bodyHash(body)));
      try {
        await catalog.run(statements);
      } catch (e) {
        if (requestKeys.isClash(e)) return (await firstAnswer(requestKeys, user, body, 'stock_adjustment')) || { changed: true };
        if (/insufficient_stock/.test(e.message)) {
          // Another warehouse below zero makes the total go below zero: say what to do.
          const minus = place && (placeCounts || []).find((c) => c.id !== place.id && c.stockMilli < 0);
          if (minus) throw conflict('insufficient_stock', `${minus.name} shows ${formatQty(-minus.stockMilli)} below zero. If they left from ${place.name}, use Move stock. If not, count ${minus.name} first.`, { placeId: minus.id });
          throw conflict('insufficient_stock', `That would take ${v.name} below zero.`);
        }
        if (/unit_not_available/.test(e.message)) throw conflict('unit_not_available', 'Some of those pieces were sold a moment ago.');
        throw e;
      }
      return { changed: true, deltaMilli: delta, stockMilli: v.variantStockMilli + delta,
        ...(place && placeCounts.length > 1 ? { place: place.name, placeBeforeMilli: place.stockMilli, placeAfterMilli: place.stockMilli + delta } : {}) };
    },
  };
}
