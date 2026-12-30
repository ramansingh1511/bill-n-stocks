import { AppError, badRequest, conflict, forbidden } from '../lib/errors.js';
import { publicId } from '../lib/ids.js';
import { GST_RATES_BP, formatPaise, formatQty, parseRupees } from '../../shared/gst.js';
import { checkHsn, cleanText } from '../../shared/validate.js';
import { dayOf, printDate } from '../../shared/dates.js';
import { createHash } from 'node:crypto';
import { FIELDS, IMPORT_LIMITS, NEAR, UNITS, alike, amountOk, billKey, checkRows, keyOf, nameKey, rateOf, unitOf } from '../../shared/importCsv.js';
import { bodyHash, isRequestKey } from '../repositories/requestKeys.js';
import { deliveryCredit, stockHashBody } from './creditService.js';
import { isSinceClash, isTotalClash } from '../repositories/credit.js';
import * as W from '../repositories/places.js';

// Stock from a file (plan step 2). The browser reads the file; the owner checks and settles every row on the check
// screen; then one save adds it all in one atomic batch, or nothing. The server reads every value again with the same
// rules, matches products only by what the owner chose, by what this supplier's wording meant last time, or by the very
// same name or SKU, and never takes a near name by itself. The same file, the same rows or the same supplier bill can't
// add stock twice: the first is refused, the other two are asked, and the answer is checked here, not on the page.

const HOUR = 60 * 60 * 1000;
const label = (name, design) => `${name}${design ? ` (${design})` : ''}`;
const when = (ms) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(ms));

/** The rows as sent: each field a short string; line a number. Anything else is refused before it is read. */
function cleanRows(rows) {
  if (!Array.isArray(rows) || !rows.length) throw badRequest('There are no products in this file.');
  if (rows.length > IMPORT_LIMITS.rows) throw new AppError(413, 'too_large', `This file has ${rows.length} rows. The most is ${IMPORT_LIMITS.rows}. Split it, and add the second as another part of the bill.`);
  return rows.map((r, i) => {
    if (!r || typeof r !== 'object') throw badRequest('Reload the page and choose the file again (a row is not understood).');
    const out = { line: Number.isInteger(r.line) && r.line > 0 && r.line < 1e6 ? r.line : i + 2, out: r.out === true, ...(r.extra === true ? { extra: true } : {}), ...(r.comma === true ? { comma: true } : {}), ...(r.splitOk === true ? { splitOk: true } : {}) };
    for (const f of [...FIELDS, 'supplier', 'billNo', 'billDate']) {
      const v = r[f] == null ? '' : r[f];
      if (typeof v !== 'string' || v.length > 200) throw badRequest(`Row ${out.line}: a value is too long or not text.`);
      out[f] = v;
    }
    return out;
  });
}

/** One new product's details from the check screen; { f } or { fields } naming what to fix. */
function cleanNewProduct(n) {
  const fields = {};
  const name = cleanText(n?.name ?? '', { max: 100 });
  if (!name) fields.name = 'Enter the product name.';
  const hsn = String(n?.hsn ?? '').trim();
  const hsnErr = checkHsn(hsn); if (hsnErr) fields.hsn = hsnErr;
  const unit = UNITS.includes(n?.unit) ? n.unit : null;
  if (!unit) fields.unit = 'Pick the unit.';
  const gstRateBp = n?.gstRateBp === '' || n?.gstRateBp == null ? NaN : Number(n.gstRateBp);
  if (!GST_RATES_BP.includes(gstRateBp)) fields.gstRateBp = 'Pick the GST rate.';
  // The sale price is optional: none means "no price yet" (New bill asks for it). 0 is a real price, like a free gift.
  const priceText = String(n?.price ?? '').trim();
  const pricePaise = priceText === '' || !amountOk(priceText) ? null : parseRupees(priceText);
  if (priceText !== '' && !amountOk(priceText)) fields.price = `${priceText} could be read two ways. Type the sale price with a dot for the decimals, like 250.50.`;
  else if (priceText !== '' && pricePaise === null) fields.price = 'Enter the sale price like 1250, or leave it empty for now.';
  if (Object.keys(fields).length) return { fields };
  return { f: { name, hsn, unit, gstRateBp, pricePaise, priceIncludesTax: n.priceIncludesTax === true, trackSerials: n.trackSerials === true } };
}

export function createImportService({ shopRepos, cache, clock, limiter, log = console }) {
  /**
   * Everything the check screen shows and the save relies on. Reads only. `forSave` reports a row nobody settled as a
   * problem, where the check lists it as a question.
   */
  async function analyse(user, body, { forSave = false } = {}) {
    const { catalog, imports } = await shopRepos(user.shopId);
    const rows = cleanRows(body.rows);
    // Two bills in one file stop it whatever is typed over the bill's details (only leaving rows out settles it).
    const twoBills = body.bill && typeof body.bill === 'object' ? checkRows(rows, dayOf(clock.now())).problems.filter((x) => x.code === 'two_bills') : [];
    // The bill's details typed over on the screen take the place of the file's.
    if (body.bill && typeof body.bill === 'object') {
      for (const r of rows) { r.supplier = ''; r.billNo = ''; r.billDate = ''; }
      const first = rows.find((r) => !r.out) || rows[0];
      for (const f of ['supplier', 'billNo', 'billDate']) first[f] = typeof body.bill[f] === 'string' ? body.bill[f].slice(0, 200) : '';
    }
    const today = dayOf(clock.now());
    const c = checkRows(rows, today);
    const problems = [...c.problems, ...twoBills];
    const warnings = [...c.warnings];
    const bad = (line, field, code, message, extra = {}) => problems.push({ line, field, code, message, ...extra });
    const supplierKey = keyOf(c.bill.supplier);
    const choices = new Map((Array.isArray(body.choices) ? body.choices : []).filter((x) => x && typeof x.text === 'string').map((x) => [nameKey(x.text), x]));
    const newDetails = new Map((Array.isArray(body.newProducts) ? body.newProducts : []).filter((x) => x && typeof x.text === 'string').map((x) => [nameKey(x.text), x]));
    const switchOn = new Set(Array.isArray(body.switchOn) ? body.switchOn.map(String) : []);
    const [all, remembered] = await Promise.all([catalog.listProducts(user.shopId, { includeInactive: true }), imports.remembered(user.shopId, supplierKey)]);
    const byId = new Map(all.map((p) => [p.id, p]));
    const live = rows.filter((r) => !r.out);

    // The products of the file, in its order, with their rows and designs.
    const groups = new Map();
    for (const l of c.lines) {
      const key = nameKey(l.productText);
      const g = groups.get(key) || { text: l.productText, key, lines: [], designs: new Map() };
      g.lines.push(l);
      const dk = l.design.toLowerCase();
      if (!g.designs.has(dk)) g.designs.set(dk, { text: l.design });
      groups.set(key, g);
    }
    const products = [];
    for (const g of groups.values()) {
      const first = live.find((r) => nameKey(r.product) === g.key) || {};
      const fromFile = { unit: unitOf(first.unit) || '', hsn: (first.hsn || '').trim(), gstRateBp: rateOf(first.gst), salePrice: (live.find((r) => nameKey(r.product) === g.key && r.salePrice.trim())?.salePrice || '').trim() };
      const serialRows = g.lines.reduce((n, l) => n + l.serials.length, 0);
      const countedRows = g.lines.filter((l) => !l.serials.length).length;
      const out = { text: g.text, rows: g.lines.flatMap((l) => l.rows), pieces: g.lines.reduce((n, l) => n + l.qtyMilli, 0) / 1000, hasSerials: serialRows > 0, fromFile, match: null, near: [], isNew: false, designs: [], warnings: [] };
      const choice = choices.get(g.key);
      const firstLine = out.rows[0];
      let p = null; let how = '';
      if (choice?.productId) { p = byId.get(String(choice.productId)); how = 'chosen'; if (!p) bad(firstLine, 'product', 'product_gone', `${g.text}: the product you picked was deleted or changed. Pick it again.`, { product: g.text }); }
      else if (choice?.new === true) out.isNew = true;
      else if (choice?.ask !== true) { // "Wrong product?" or "I already have this": nothing is taken by itself
        const mem = remembered.find((m) => m.productKey === g.key && !m.designKey);
        if (mem && byId.get(mem.productId)) { p = byId.get(mem.productId); how = 'remembered'; }
        if (!p) { p = all.find((x) => x.sku && nameKey(x.sku) === g.key); if (p) how = 'sku'; }
        if (!p) { p = all.find((x) => nameKey(x.name) === g.key); if (p) how = 'name'; }
      }
      if (!p && !out.isNew) {
        out.near = all.map((x) => ({ productId: x.id, name: x.name, score: alike(x.name, g.text) })).filter((x) => x.score >= NEAR.product)
          .sort((a, b) => b.score - a.score).slice(0, 5).map(({ productId, name }) => ({ productId, name }));
        // Nothing near: it goes under New products (never into a product by itself). Something near: asked.
        if (!out.near.length && choice?.ask !== true) out.isNew = true;
        else if (forSave) bad(firstLine, 'product', 'unsettled', `${g.text}: pick which product it is, or New product.`, { product: g.text });
      }
      if (p) {
        out.match = { productId: p.id, name: p.name, how, active: p.active, trackSerials: p.trackSerials, unit: p.unit, gstRateBp: p.gstRateBp, stockMilli: p.stockMilli, pricePaise: p.pricePaise, priceIncludesTax: p.priceIncludesTax };
        if (!p.active && !switchOn.has(p.id)) bad(firstLine, 'product', 'product_off', `${p.name} is switched off.`, { product: g.text });
        if (!p.trackSerials && serialRows) bad(firstLine, 'serial', 'serials_not_tracked', `${p.name} is counted: it has no serial numbers.`, { product: g.text });
        if (p.trackSerials && countedRows) for (const l of g.lines.filter((x) => !x.serials.length)) for (const line of l.rows) bad(line, 'serial', 'missing_serial', `Row ${line}, ${p.name}: no serial number.`, { product: g.text });
        const fileGst = fromFile.gstRateBp;
        if (fileGst != null && fileGst !== p.gstRateBp) out.warnings.push({ code: 'gst_differs', message: `Check: your product has ${p.gstRateBp / 100}% GST, the bill says ${fileGst / 100}%. Your product stays at ${p.gstRateBp / 100}%. If the bill is right, change it in Products > Edit. Not sure? Ask your CA.` });
        if (fromFile.unit && fromFile.unit !== p.unit) out.warnings.push({ code: 'unit_differs', message: `Check: your product is sold by ${p.unit}, the bill says ${fromFile.unit}.` });
        if (fromFile.hsn && fromFile.hsn !== p.hsn) out.warnings.push({ code: 'hsn_differs', message: `Check: your product's HSN is ${p.hsn}, the bill says ${fromFile.hsn}.` });
        // Its designs: chosen, remembered, the same name (any capitals), else a near one is asked, else a new design.
        const cd = new Map((Array.isArray(choice?.designs) ? choice.designs : []).filter((d) => d && typeof d.text === 'string').map((d) => [d.text.toLowerCase(), d]));
        for (const [dk, d] of g.designs) {
          const pick = cd.get(dk);
          const r = { text: d.text, designId: null, design: null, how: '', isNew: false, switchOn: false, near: [] };
          let v = null;
          if (pick?.designId) { v = p.designs.find((x) => x.id === String(pick.designId)); r.how = 'chosen'; if (!v) bad(firstLine, 'design', 'design_gone', `${p.name}: the design you picked for "${d.text || 'no design'}" is not there any more. Pick it again.`, { product: g.text }); }
          else if (pick?.new === true) r.isNew = true;
          else {
            const mem = remembered.find((m) => m.productKey === g.key && m.designKey === (dk || '-') && m.productId === p.id);
            if (mem) { v = p.designs.find((x) => x.id === mem.designId); if (v) r.how = 'remembered'; }
            if (!v) { v = p.designs.find((x) => x.design.toLowerCase() === dk); if (v) r.how = 'name'; }
          }
          if (v) {
            Object.assign(r, { designId: v.id, design: v.design, switchOn: !v.active });
            if (!v.active) out.warnings.push({ code: 'design_off', message: `${label(p.name, v.design || 'no design')} was switched off. It will be switched on again.` });
          } else if (!r.isNew && !(pick?.designId)) {
            r.near = p.designs.map((x) => ({ designId: x.id, design: x.design, score: dk ? alike(x.design, d.text) : 1 })).filter((x) => x.score >= NEAR.design)
              .sort((a, b) => b.score - a.score).slice(0, 5).map(({ designId, design }) => ({ designId, design }));
            if (r.near.length) { if (forSave) bad(firstLine, 'design', 'unsettled', `${p.name}: pick which design "${d.text || 'no design'}" is.`, { product: g.text }); } else r.isNew = true;
          }
          out.designs.push(r);
        }
      }
      if (out.isNew) {
        out.designs = [...g.designs.values()].map((d) => ({ text: d.text, designId: null, design: d.text, how: '', isNew: true, switchOn: false, near: [] }));
        // What the owner typed on the card, over the file's own values (also as corrected in its rows).
        const det = { name: g.text, hsn: fromFile.hsn, unit: fromFile.unit || 'No.', gstRateBp: fromFile.gstRateBp ?? '', price: fromFile.salePrice,
          trackSerials: serialRows > 0, priceIncludesTax: body.pricesIncludeTax === true, ...(newDetails.get(g.key) || {}) };
        {
          const { f, fields } = cleanNewProduct(det);
          // A price taken from the file that its row already asks about is asked once, at the row.
          if (fields?.price && newDetails.get(g.key)?.price === undefined && problems.some((x) => x.field === 'salePrice' && out.rows.includes(x.line))) delete fields.price;
          if (fields) for (const [field, message] of Object.entries(fields)) bad(firstLine, field, 'new_product', `${g.text}: ${message}`, { product: g.text });
          else if (f) {
            out.newProduct = f;
            // A sale price from the file below the product's cost is asked once (a number split at its comma, like
            // 10,338.98 read as cost 10 and price 338.98): the owner types the price on the card to confirm it.
            const topCost = Math.max(...g.lines.map((l) => l.cost ?? 0));
            if (f.pricePaise != null && newDetails.get(g.key)?.price === undefined && topCost > f.pricePaise) {
              bad(firstLine, 'price', 'new_product', `${g.text}: the sale price ${formatPaise(f.pricePaise, { symbol: true })} from the file is below its cost of ${formatPaise(topCost, { symbol: true })}. Type the sale price on the card to confirm or correct it.`, { product: g.text });
            }
            if (all.some((x) => x.name.toLowerCase() === f.name.toLowerCase())) bad(firstLine, 'name', 'name_taken', `A product called ${f.name} already exists. Press "I already have this" and pick it, or change the name.`, { product: g.text });
            if (!f.trackSerials && serialRows) bad(firstLine, 'serial', 'serials_not_tracked', `${f.name} will be counted, so its serial numbers can't be kept. Use Counted on its card, or Each piece has a serial number.`, { product: g.text });
            if (f.trackSerials && countedRows) for (const l of g.lines.filter((x) => !x.serials.length)) for (const line of l.rows) bad(line, 'serial', 'missing_serial', `Row ${line}, ${f.name}: no serial number.`, { product: g.text });
          }
        }
      }
      products.push(out);
    }
    // The same name given twice for new products.
    const newNames = products.filter((p) => p.newProduct).map((p) => p.newProduct.name.toLowerCase());
    for (const p of products) if (p.newProduct && newNames.filter((n) => n === p.newProduct.name.toLowerCase()).length > 1) bad(p.rows[0], 'name', 'name_taken', `Two new products are called ${p.newProduct.name}. Give them different names.`, { product: p.text });

    // Serial numbers against the shop's pieces, and against each other once products are settled.
    const serials = c.lines.flatMap((l) => l.serials);
    const known = await imports.serials(user.shopId, serials);
    const comeBack = new Map(); // product id → Map(serial lower → unit row id)
    const used = new Map();
    for (const p of products) {
      const pid = p.match?.productId;
      for (const l of groups.get(nameKey(p.text)).lines) {
        for (const [i, s] of l.serials.entries()) {
          const line = l.rows[i] ?? l.rows[0];
          const low = s.toLowerCase();
          const owner = pid || `new:${p.text}`;
          const k2 = `${owner}|${low}`;
          if (used.has(k2) && used.get(k2) !== line) bad(line, 'serial', 'serial_twice', `${s} is on rows ${used.get(k2)} and ${line}.`, { product: p.text });
          used.set(k2, line);
          for (const k of known.filter((x) => x.serial.toLowerCase() === low)) {
            if (pid && k.productId === pid) {
              if (k.status === 'removed') { const m = comeBack.get(pid) || new Map(); m.set(low, k.rowId); comeBack.set(pid, m); }
              else bad(line, 'serial', 'serial_known', `${s} of ${k.productName} is already ${k.status === 'sold' ? 'sold' : 'in stock'}.`, { product: p.text });
            } else if (k.status !== 'removed') warnings.push({ line, code: 'serial_on_other_product', message: `Check: ${k.productName} also has a ${s}.` });
          }
        }
      }
    }

    // Deliveries saved before with these rows or this supplier bill.
    const rowsKey = typeof body.rowsKey === 'string' && /^[0-9a-f]{64}$/.test(body.rowsKey) ? body.rowsKey : '';
    if (forSave && !rowsKey) throw badRequest('Reload the page and choose the file again (file mark missing).');
    const bKey = billKey(c.bill.supplier, c.bill.billNo, c.bill.billDate);
    // The part numbers first, then the earlier deliveries: one saved in between is then both listed and clashing.
    const parts = await imports.nextParts(user.shopId, { rowsKey, billKey: bKey });
    const earlier = await imports.repeats(user.shopId, { rowsKey, billKey: bKey, billNoKey: c.bill.billNo ? c.bill.billNo.toLowerCase().replace(/ /g, '') : '' });
    const same = (r) => keyOf(r.supplier) === supplierKey && keyOf(r.billNo) === keyOf(c.bill.billNo) && (r.billDate || '') === (c.bill.billDate || '');
    const repeats = { file: [], rows: [], bill: [] };
    for (const r of earlier) {
      if (rowsKey && r.rowsKey === rowsKey && same(r)) repeats.file.push(r);
      else if (rowsKey && r.rowsKey === rowsKey) repeats.rows.push(r);
      else if (bKey && (r.billKey === bKey || (!r.billKey && supplierKey && keyOf(r.supplier) === supplierKey))) repeats.bill.push(r);
    }
    for (const list of Object.values(repeats)) for (const r of list) r.words = `${r.byName || 'Someone'} saved it on ${when(r.savedAt)}: ${formatQty(Math.round(r.pieces * 1000))} ${r.pieces === 1 ? 'piece' : 'pieces'}${r.billNo ? `, bill ${r.billNo}` : ''}${r.supplier ? ` from ${r.supplier}` : ''}.`;

    const needs = products.filter((p) => !p.match && !p.isNew).length + products.reduce((n, p) => n + p.designs.filter((d) => !d.designId && !d.isNew).length, 0)
      + products.filter((p) => p.isNew && !p.newProduct).length;
    const totals = { ...c.totals, costPaise: c.totals.costPaise, newProducts: products.filter((p) => p.isNew).length, newDesigns: products.filter((p) => p.match).reduce((n, p) => n + p.designs.filter((d) => d.isNew).length, 0) };
    // What the screen shows, as a fingerprint: Save goes only with the proof of a finished check of exactly this.
    const proof = createHash('sha256').update(JSON.stringify({ rowsKey, rows: live.map((r) => [r.line, ...FIELDS.map((f) => r[f])]), bill: c.bill,
      products: products.map((p) => [p.text, p.match?.productId || null, p.match?.active ?? null, p.isNew, p.newProduct || null, p.designs.map((d) => [d.text, d.designId, d.isNew, d.switchOn])]),
      problems: problems.length, repeats: Object.values(repeats).map((l) => l.map((r) => r.id)) })).digest('hex');
    return { c, rows, products, problems, warnings, repeats, needs, totals, bill: c.bill, rowsKey, billKey: bKey, supplierKey, comeBack, byId, parts, proof };
  }

  const publicCheck = (a) => ({
    bill: a.bill, products: a.products.map(({ newProduct, ...p }) => p), problems: a.problems, warnings: a.warnings,
    repeats: a.repeats, needs: a.needs, totals: a.totals, proof: a.proof,
  });

  async function canImport(user) {
    if (user.role !== 'owner') throw forbidden('Only the shop owner can add stock from a file. You can type it in Add stock received.');
  }

  return {
    async check(user, body) {
      await canImport(user);
      await limiter.enforce(`import-check:${user.shopId}`, 300, HOUR, 'Too many checks in an hour. Please wait a few minutes.');
      return publicCheck(await analyse(user, body));
    },

    /** Before any refusal, the press's key is looked for once more: a Save sent again while its first was still being written gets that answer. */
    async save(user, body) {
      try {
        return await this.saveOnce(user, body);
      } catch (e) {
        if (e instanceof AppError && e.code !== 'repeat_changed' && isRequestKey(body?.requestKey) && user.role === 'owner') {
          const { requestKeys } = await shopRepos(user.shopId);
          if (await requestKeys.find(user.shopId, body.requestKey, 'stock_import')) return this.saveOnce(user, body);
        }
        throw e;
      }
    },

    async saveOnce(user, body) {
      await canImport(user);
      const { imports, audit, requestKeys, places, db } = await shopRepos(user.shopId);
      const cached = await cache.get(user.shopId);
      const { features } = cached;
      // Warehouses: one place for the whole file; the answer names the place it really went to, read from the record.
      const withInto = async (r) => (features?.warehouses && r?.receiptId ? { ...r, into: await places.receiptPlace(user.shopId, r.receiptId) } : r);
      if (isRequestKey(body.requestKey)) {
        const hit = await requestKeys.find(user.shopId, body.requestKey, 'stock_import');
        if (hit) {
          if (!hit.sameKind) throw badRequest('Reload the page and try again (request key reused).');
          if (hit.bodyHash && hit.bodyHash !== bodyHash(stockHashBody(body))) throw conflict('repeat_changed', `This stock was already saved a moment ago, before your change: ${hit.result.summary}. Your change was not saved. Open Stock to see it.`, { summary: hit.result.summary });
          return withInto({ ...hit.result, replayed: true });
        }
      } else throw badRequest('Reload the page and try again (request key missing).');
      await limiter.enforce(`import-save:${user.shopId}`, 20, HOUR, 'Too many saves from a file in an hour. Please wait a few minutes.');
      const a = await analyse(user, body, { forSave: true });
      if (a.repeats.file.length) repeatCheck(a, new Set()); // the same file is refused, whatever else is open
      if (a.problems.length) throw badRequest(`${a.problems.length === 1 ? '1 thing needs' : `${a.problems.length} things need`} you before saving. Nothing was saved.`, { code: 'import_problems', problems: a.problems });
      const { flags } = await cache.get(user.shopId);
      const changesProducts = a.products.some((p) => p.isNew || p.designs.some((d) => d.isNew || d.switchOn) || (p.match && !p.match.active));
      if (changesProducts && !flags.product_listing) throw forbidden('Adding products is switched off. Turn on Product listing in Settings. Nothing was saved.');
      const seen = new Set(Array.isArray(body.seen) ? body.seen.map(String) : []);
      repeatCheck(a, seen);
      // Only what a finished check showed is saved: a remembered match, a price or a row the screen never showed is refused.
      if (body.proof !== a.proof) throw conflict('check_changed', 'Something changed since the page was last checked. Nothing was saved. The page checks it again: look at it, then press Save stock.');

      const now = clock.now();
      const receiptId = publicId();
      const st = [];
      const placeId = W.cleanPlaceId(body.placeId);
      const warehouses = Boolean(features?.warehouses || placeId);
      const unitPlace = warehouses ? W.unitPlace(user.shopId, placeId) : null;
      const switched = new Set();
      const plan = []; // { pid, designs: Map(textLower → stored design), group }
      for (const p of a.products) {
        let pid;
        if (p.isNew) { pid = publicId(); st.push(imports.newProduct({ shopId: user.shopId, pid, f: p.newProduct, now })); }
        else { pid = p.match.productId; if (!p.match.active && !switched.has(pid)) { st.push(imports.switchOnProduct({ shopId: user.shopId, pid, now })); switched.add(pid); } }
        const designs = new Map();
        for (const d of p.designs) {
          const name = d.designId ? d.design : (cleanText(d.text, { max: 60 }) ?? '');
          if (d.isNew || d.switchOn) st.push(imports.design({ shopId: user.shopId, pid, design: name, now }));
          designs.set(d.text.toLowerCase(), name);
        }
        plan.push({ p, pid, designs });
      }
      // The part numbers read with the repeats: a delivery saved meanwhile on another device takes the same number,
      // so the database refuses this one, and the owner is asked again with that delivery listed.
      st.push(imports.receipt({ receiptId, shopId: user.shopId, supplier: a.bill.supplier, billNo: a.bill.billNo, billDate: a.bill.billDate || null, note: 'From a file', userId: user.id, now,
        rowsKey: a.rowsKey, rowsPart: a.parts.rows, billKey: a.billKey || null, billPart: a.billKey ? a.parts.bill : null }));
      let pieces = 0; let lines = 0;
      for (const { p, pid, designs } of plan) {
        for (const l of a.c.lines.filter((x) => nameKey(x.productText) === nameKey(p.text))) {
          const design = designs.get(l.design.toLowerCase()) ?? '';
          st.push(...imports.stockIn({ shopId: user.shopId, pid, design, qtyMilli: l.serials.length ? l.serials.length * 1000 : l.qtyMilli, receiptId, costPaise: l.cost, userId: user.id, userName: user.name, now }));
          lines += 1; pieces += l.serials.length || l.qtyMilli / 1000;
          const back = a.comeBack.get(pid) || new Map();
          for (const s of l.serials) {
            const rowId = back.get(s.toLowerCase());
            st.push(rowId ? imports.unitBack({ shopId: user.shopId, unitRowId: rowId, pid, design, now, place: unitPlace }) : imports.unitIn({ shopId: user.shopId, pid, design, serial: s, now, place: unitPlace }));
          }
        }
        // What the owner settled is remembered for this supplier, now that it is saved.
        if (a.supplierKey && (p.match?.how === 'chosen' || (p.isNew && nameKey(p.newProduct.name) !== nameKey(p.text)))) {
          st.push(imports.remember({ shopId: user.shopId, supplierKey: a.supplierKey, productKey: nameKey(p.text), productId: pid, now }));
        }
        if (a.supplierKey && p.match) for (const d of p.designs.filter((x) => x.how === 'chosen' && x.designId)) {
          st.push(imports.remember({ shopId: user.shopId, supplierKey: a.supplierKey, productKey: nameKey(p.text), designKey: d.text.toLowerCase() || '-', productId: pid, designId: d.designId, now }));
        }
      }
      const newProducts = a.products.filter((p) => p.isNew).length;
      const newDesigns = a.totals.newDesigns;
      st.push(audit.statement({ shopId: user.shopId, userId: user.id, userName: user.name, action: 'stock_imported', target: a.bill.billNo || a.bill.supplier, detail: { lines, pieces, newProducts, newDesigns }, now }));
      const summary = `${formatQty(Math.round(pieces * 1000))} ${pieces === 1 ? 'piece' : 'pieces'}${a.bill.supplier ? ` from ${a.bill.supplier.replace(/\.$/, '')}` : ''}${a.bill.billNo ? `, bill ${a.bill.billNo}` : ''}.${newProducts ? ` ${newProducts} new ${newProducts === 1 ? 'product' : 'products'}` : ''}${newDesigns ? `${newProducts ? ',' : ''} ${newDesigns} new ${newDesigns === 1 ? 'design' : 'designs'}` : ''}${newProducts || newDesigns ? '.' : ''}`;
      const result = { receiptId, pieces, lines, newProducts, newDesigns, summary };
      st.push(requestKeys.statement(user.shopId, body.requestKey, 'stock_import', result, now, bodyHash(stockHashBody(body))));
      if (warehouses) st.push(...W.delivery({ shopId: user.shopId, receiptPublicId: receiptId, placeId, now }));
      // Credit: the supplier bill's total and what was paid, at the end of the same batch.
      st.push(...await deliveryCredit(db, { user, cache: cached, body, supplier: a.bill.supplier, billNo: a.bill.billNo, billDate: a.bill.billDate || null, receiptId, now, billKey: a.billKey || null }));
      try {
        await imports.run(st);
      } catch (e) {
        const msg = String(e?.message);
        if (requestKeys.isClash(e)) return this.saveOnce(user, body);
        // Another device added a line to this supplier's account a moment ago (agency fix 6): read and ask again.
        if (isSinceClash(e)) throw conflict('account_changed', 'This supplier\'s account changed a moment ago on another device. Nothing was saved. Save again.');
        if (isTotalClash(e)) throw conflict('bill_total_known', 'This bill\'s total was recorded a moment ago on another device. Nothing was saved. Look again.');
        // Another device saved the same rows or bill a moment ago: read the repeats again and ask with the new one listed.
        if (/UNIQUE/i.test(msg) && /stock_receipts/i.test(msg)) {
          const again = await analyse(user, body, { forSave: true });
          repeatCheck(again, seen);
          throw conflict('duplicate_bill', 'Another delivery with this file or bill was saved a moment ago. Nothing was saved now. The page checks it again.', { receipts: [...again.repeats.rows, ...again.repeats.bill] });
        }
        if (/too ?big|too ?large|too many|SQLITE_TOOBIG|LIMIT_/i.test(msg)) throw new AppError(413, 'too_large', 'This file is too large to save in one go. Nothing was saved. Split it into two files, and add the second as another part of the bill.');
        if (/UNIQUE/i.test(msg) && /products/i.test(msg)) throw conflict('name_taken', 'A product with one of these names was added a moment ago. Nothing was saved. Check again.');
        if (/UNIQUE|units_back_once/i.test(msg)) throw conflict('serial_taken', 'One of these serial numbers was added a moment ago on another device. Nothing was saved. Check again.');
        log.error?.('stock import failed', { code: e?.code, statements: st.length });
        throw e;
      }
      log.info?.('stock imported', { lines, pieces, newProducts, newDesigns });
      return withInto(result);
    },
  };

  /** Throws 409 when a delivery with the same file, rows or bill is saved and the owner hasn't seen and passed it. */
  function repeatCheck(a, seen) {
    const r = a.repeats;
    if (r.file.length) {
      const x = r.file[0];
      throw conflict('duplicate_file', `This file is already saved. ${x.words} Nothing was added now. A new delivery with the same goods? Type its own bill number or date. Took it off with Correct stock? Type it again in Add stock received.`, { receipts: r.file });
    }
    if (r.rows.some((x) => !seen.has(x.id))) throw conflict('duplicate_rows', `The same rows were saved on ${when(r.rows[0].savedAt)}${r.rows[0].billNo ? ` as bill ${r.rows[0].billNo}` : ''}. Is this a new delivery?`, { receipts: r.rows });
    if (r.bill.some((x) => !seen.has(x.id))) throw conflict('duplicate_bill', `Bill ${a.bill.billNo} from ${a.bill.supplier} is already saved (${r.bill[0].words.replace(/\.$/, '')}). Is this another part of that bill?`, { receipts: r.bill });
  }
}

export { printDate };
