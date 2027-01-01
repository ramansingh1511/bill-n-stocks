import { AppError, badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { publicId } from '../lib/ids.js';
import { formatQty, parseQty } from '../../shared/gst.js';
import { cleanText } from '../../shared/validate.js';
import { bodyHash, isRequestKey } from '../repositories/requestKeys.js';
import { MAX_OPEN, NAME_MAX, countedLine, movePieces, nameKey } from '../repositories/places.js';

// Warehouses: the owner's private record of which room or godown goods are kept in. Everything here is for the shop
// owner, and only while the administrator has switched warehouses on for the shop.

const MOVE_LINES = 100;
const MOVE_PIECES = 500;

const off = () => conflict('warehouses_off', 'Warehouses are switched off for this shop.');

/** Adds per unit, never across units: [{ unit, qtyMilli }], units with nothing left out. */
function byUnit(list) {
  const m = new Map();
  for (const { unit, qtyMilli } of list) if (qtyMilli) m.set(unit, (m.get(unit) || 0) + qtyMilli);
  return [...m].filter(([, q]) => q !== 0).map(([unit, qtyMilli]) => ({ unit, qtyMilli }));
}
export const amountsText = (amounts) => amounts.map((a) => `${formatQty(a.qtyMilli)} ${a.unit}`).join(' and ');

/**
 * What each open place holds, from one snapshot: per place, per design, the first place being the total minus the rest.
 * { places: [...open, each with counts: Map(variantRowId → milli)], variants }
 */
export function placeCounts(snap) {
  const open = snap.places.filter((p) => p.state === 'open');
  const extra = new Map();
  for (const e of snap.extra) {
    if (!extra.has(e.placeRowId)) extra.set(e.placeRowId, new Map());
    extra.get(e.placeRowId).set(e.variantRowId, e.stockMilli);
  }
  const others = new Map();
  for (const e of snap.extra) others.set(e.variantRowId, (others.get(e.variantRowId) || 0) + e.stockMilli);
  return open.map((p) => {
    const counts = new Map();
    if (p.isFirst) for (const v of snap.variants) { const n = v.stockMilli - (others.get(v.rowId) || 0); if (n) counts.set(v.rowId, n); }
    else for (const [vid, n] of extra.get(p.rowId) || []) counts.set(vid, n);
    return { ...p, counts };
  });
}

export function createPlacesService({ shopRepos, cache, clock, log = console }) {
  async function ownerOn(user) {
    if (user.role !== 'owner') throw forbidden('Only the shop owner can see warehouses.');
    const { features } = await cache.get(user.shopId);
    if (!features?.warehouses) throw off();
    return shopRepos(user.shopId);
  }
  const audit = (repos, user, action, detail, now) => repos.audit.statement({ shopId: user.shopId, userId: user.id, userName: user.name, action, target: '', detail, now });
  const checkName = (raw) => {
    const name = cleanText(raw ?? '', { max: 200 });
    if (!name) throw badRequest('Type a name for the warehouse.', { fields: { name: 'Type a name.' } });
    if ([...name].length > NAME_MAX) throw badRequest(`Keep the name to ${NAME_MAX} letters or fewer.`, { fields: { name: `${NAME_MAX} letters at most.` } });
    return name;
  };
  const checkAddress = (raw) => {
    if (raw === undefined) return undefined;
    const a = cleanText(raw ?? '', { max: 200, multiline: true });
    if (a === null) throw badRequest('Keep the address to 200 letters or fewer.', { fields: { address: '200 letters at most.' } });
    return a;
  };
  const publicPlace = (p, variants) => {
    const vmap = new Map(variants.map((v) => [v.rowId, v]));
    const counts = p.counts ? [...p.counts] : [];
    return {
      id: p.id, name: p.name, address: p.address, isFirst: p.isFirst, isUsual: p.isUsual, state: p.state === 'open' ? 'open' : 'closed',
      amounts: byUnit(counts.map(([vid, n]) => ({ unit: vmap.get(vid)?.unit || '', qtyMilli: n }))),
      below: counts.filter(([, n]) => n < 0).length,
    };
  };

  return {
    /** Every place with what it holds, read at one moment. First place first, then by name; closed ones after. */
    async list(user) {
      const { places } = await ownerOn(user);
      const snap = await places.snapshot(user.shopId);
      const open = placeCounts(snap);
      const closed = snap.places.filter((p) => p.state === 'closed');
      return {
        places: [...open, ...closed].map((p) => publicPlace(p, snap.variants)),
        // Every design with its count in each open place: what the Warehouses page lists.
        designs: snap.variants.filter((v) => v.stockMilli !== 0 || open.some((p) => p.counts.get(v.rowId))).map((v) => ({
          designId: v.id, productId: v.productId, productName: v.name, design: v.design, unit: v.unit, trackSerials: v.trackSerials, stockMilli: v.stockMilli,
          places: open.map((p) => ({ placeId: p.id, stockMilli: p.counts.get(v.rowId) || 0 })),
        })),
      };
    },

    async add(user, body) {
      const { places, audit: auditRepo } = await ownerOn(user);
      const name = checkName(body.name);
      const address = checkAddress(body.address) ?? '';
      const all = await places.all(user.shopId);
      const same = all.find((p) => nameKey(p.name) === nameKey(name));
      if (same && same.state === 'closed') throw conflict('name_taken', `${same.name} is closed.`, { closedPlaceId: same.id, fields: { name: `${same.name} is closed.` } });
      if (same) throw conflict('name_taken', 'You already have a warehouse with this name.', { fields: { name: 'You already have a warehouse with this name.' } });
      if (all.filter((p) => p.state === 'open').length >= MAX_OPEN) throw badRequest(`You can have ${MAX_OPEN} open warehouses. Close one first.`, { code: 'too_many' });
      const now = clock.now();
      let id;
      try { id = await places.add({ shopId: user.shopId, name, address, now }); } catch (e) {
        if (/UNIQUE/.test(String(e.message))) throw conflict('name_taken', 'You already have a warehouse with this name.', { fields: { name: 'You already have a warehouse with this name.' } });
        throw e;
      }
      if (!id) throw badRequest(`You can have ${MAX_OPEN} open warehouses. Close one first.`, { code: 'too_many' });
      await auditRepo.add({ shopId: user.shopId, userId: user.id, userName: user.name, action: 'place_added', target: '', detail: { open: all.filter((p) => p.state === 'open').length + 1 }, now });
      return (await this.list(user)).places.find((p) => p.id === id);
    },

    /** name, address, isUsual: true, or state: 'open' / 'closed'. */
    async change(user, id, body) {
      const repos = await ownerOn(user);
      const { places } = repos;
      const p = await places.byPublicId(user.shopId, id);
      if (!p || p.state === 'off') throw notFound('That warehouse does not exist.');
      const now = clock.now();
      let moved = [];
      if (body.name !== undefined) {
        const name = checkName(body.name);
        const all = await places.all(user.shopId);
        const same = all.find((x) => x.rowId !== p.rowId && nameKey(x.name) === nameKey(name));
        if (same) throw conflict('name_taken', same.state === 'closed' ? `${same.name} is closed.` : 'You already have a warehouse with this name.', { ...(same.state === 'closed' ? { closedPlaceId: same.id } : {}), fields: { name: 'Already taken.' } });
        try { await places.rename(user.shopId, p.rowId, name); } catch (e) {
          if (/UNIQUE/.test(String(e.message))) throw conflict('name_taken', 'You already have a warehouse with this name.', { fields: { name: 'Already taken.' } });
          throw e;
        }
      }
      const address = checkAddress(body.address);
      if (address !== undefined) await places.setAddress(user.shopId, p.rowId, address);
      if (body.isUsual === true) {
        if (p.state !== 'open') throw badRequest('Open this warehouse again first.');
        await places.makeUsual(user.shopId, p.id);
      }
      if (body.state === 'closed' && p.state === 'open') {
        if (p.isFirst) throw badRequest('This is your first warehouse, so it can\'t be closed. You can change its name.', { code: 'first' });
        if (p.isUsual) throw badRequest('Make another one the usual first.', { code: 'usual' });
        const before = (await this.list(user)).places.find((x) => x.id === p.id);
        if (!(await places.close({ shopId: user.shopId, rowId: p.rowId, userId: user.id, userName: user.name, now }))) {
          throw conflict('changed', 'This warehouse changed a moment ago. Look again.');
        }
        moved = before?.amounts || [];
      } else if (body.state === 'open' && p.state === 'closed') {
        if (!(await places.reopen(user.shopId, p.rowId))) throw badRequest(`You can have ${MAX_OPEN} open warehouses. Close one first.`, { code: 'too_many' });
      }
      const action = body.state === 'closed' ? 'place_closed' : 'place_changed';
      await repos.audit.add({ shopId: user.shopId, userId: user.id, userName: user.name, action, target: '', detail: body.state === 'open' ? { opened: true } : {}, now });
      const place = (await this.list(user)).places.find((x) => x.id === p.id);
      return { place, moved };
    },

    /** Newest first, 50 at a time: one place's history, or every place's (id 'all'). */
    async log(user, id, { before, limit } = {}) {
      const { places } = await ownerOn(user);
      let placeRowId = null;
      if (id !== 'all') {
        const p = await places.byPublicId(user.shopId, id);
        if (!p) throw notFound('That warehouse does not exist.');
        placeRowId = p.rowId;
      }
      const size = Math.min(200, Math.max(1, Number.parseInt(limit, 10) || 50));
      const b = before ? Number(before) : null;
      if (before && !Number.isInteger(b)) throw badRequest('Reload the page and try again (list position not understood).');
      const rows = await places.log(user.shopId, { placeRowId, before: b, limit: size + 1 });
      const entries = rows.slice(0, size);
      return { entries, next: rows.length > size ? entries[entries.length - 1].id : null };
    },

    /**
     * Move stock: { requestKey, fromPlaceId, toPlaceId, note?, lines: [{ designId, qty } or { designId, unitIds }] }.
     * In one write transaction: one read (both places open, every piece in stock where the page showed it), then one
     * batch with every write. Up to 100 lines and 500 pieces.
     */
    async move(user, body) {
      const repos = await ownerOn(user);
      const { places, catalog, requestKeys } = repos;
      if (!isRequestKey(body.requestKey)) throw badRequest('Reload the page and try again (request key missing).');
      const hit = await requestKeys.find(user.shopId, body.requestKey, 'stock_move');
      if (hit) {
        if (!hit.sameKind) throw badRequest('Reload the page and try again (request key reused).');
        if (hit.bodyHash && hit.bodyHash !== bodyHash(body)) throw conflict('repeat_changed', `This move was already saved a moment ago, before your change: ${hit.result.summary} Your change was not saved.`, { summary: hit.result.summary });
        return { ...hit.result, replayed: true };
      }
      const lines = body.lines;
      if (!Array.isArray(lines) || !lines.length) throw badRequest('Type how many to move.');
      if (lines.length > MOVE_LINES) throw badRequest(`You can move ${MOVE_LINES} products at a time. Move these first, then the rest.`, { code: 'too_many' });
      if (lines.some((l) => !l || typeof l !== 'object' || Array.isArray(l))) throw badRequest('Pick what to move.');
      const from = await places.byPublicId(user.shopId, String(body.fromPlaceId ?? ''));
      const to = await places.byPublicId(user.shopId, String(body.toPlaceId ?? ''));
      if (!from || !to || from.state !== 'open' || to.state !== 'open') throw conflict('place_closed', 'One of these warehouses was closed a moment ago. Look again.');
      if (from.rowId === to.rowId) throw badRequest('Pick two different warehouses.');
      const note = cleanText(body.note ?? '', { max: 200 });
      if (note === null) throw badRequest('Keep the note to 200 letters or fewer.');
      const variants = new Map((await catalog.variantsByIds(user.shopId, [...new Set(lines.map((l) => String(l.designId)))])).map((v) => [v.variantId, v]));
      const pieceIds = lines.flatMap((l) => (Array.isArray(l.unitIds) ? l.unitIds.map(String) : []));
      if (pieceIds.length > MOVE_PIECES) throw badRequest(`You can move ${MOVE_PIECES} pieces at a time. Move these first, then the rest.`, { code: 'too_many' });
      if (new Set(pieceIds).size !== pieceIds.length) throw badRequest('A piece is ticked twice.');
      const units = new Map((await catalog.unitsByIds(user.shopId, [...new Set(pieceIds)])).map((u) => [u.id, u]));
      const counted = []; const pieces = []; const words = [];
      for (const [i, l] of lines.entries()) {
        const v = variants.get(String(l.designId));
        if (!v) throw badRequest(`Line ${i + 1}: pick a product.`);
        const label = `${v.name}${v.design ? ` (${v.design})` : ''}`;
        if (v.trackSerials) {
          const ids = Array.isArray(l.unitIds) ? l.unitIds.map(String) : [];
          if (!ids.length) throw badRequest(`Line ${i + 1}: tick the pieces of ${label} to move.`);
          for (const id of ids) {
            const u = units.get(id);
            if (!u || u.variantRowId !== v.variantRowId) throw badRequest(`Line ${i + 1}: a ticked piece is not ${label}.`);
            pieces.push({ rowId: u.rowId, id: u.id, serial: u.serial });
          }
          words.push(`${ids.length} ${label}`);
        } else {
          const q = parseQty(String(l.qty ?? '').trim());
          if (!q) throw badRequest(`Line ${i + 1}: type how many ${label} to move.`);
          counted.push({ v, qtyMilli: q });
          words.push(`${formatQty(q)} ${label}`);
        }
      }
      const now = clock.now();
      const transferId = publicId();
      const O = { shopId: user.shopId, userId: user.id, userName: user.name, now, transferId, note };
      const summary = `Moved ${words.length > 3 ? `${words.length} products` : words.join(', ')} from ${from.name} to ${to.name}.`;
      const result = { moved: true, summary };
      await places.transaction(async (tx) => {
        // One read: both places still open, and every piece in stock where the page showed it.
        const check = await tx.readBatch([
          ["SELECT public_id FROM places WHERE shop_id = ? AND state = 'open' AND public_id IN (?, ?)", user.shopId, from.id, to.id],
          ...(pieces.length ? [[`SELECT u.public_id, u.serial, u.status, COALESCE((SELECT public_id FROM places WHERE id = u.place_id AND state = 'open'), (SELECT public_id FROM places WHERE shop_id = u.shop_id AND is_first = 1)) AS at
            FROM stock_units u WHERE u.shop_id = ? AND u.id IN (${pieces.map(() => '?').join(',')})`, user.shopId, ...pieces.map((p) => p.rowId)]] : []),
        ]);
        if (check[0].rows.length !== 2) throw conflict('place_closed', 'One of these warehouses was closed a moment ago. Look again.');
        if (pieces.length) {
          const gone = check[1].rows.filter((r) => r.status !== 'in_stock' || r.at !== from.id);
          if (gone.length) {
            const g = gone[0];
            throw conflict('unit_moved', `${g.serial} was ${g.status !== 'in_stock' ? 'sold' : 'moved'} a moment ago.`, { unitIds: gone.map((r) => r.public_id) });
          }
        }
        const st = [];
        for (const { v, qtyMilli } of counted) {
          st.push(...countedLine({ ...O, placeId: from.id, productRowId: v.rowId, variantRowId: v.variantRowId, qtyMilli: -qtyMilli, kind: 'moved', transferId }));
          st.push(...countedLine({ ...O, placeId: to.id, productRowId: v.rowId, variantRowId: v.variantRowId, qtyMilli, kind: 'moved', transferId }));
        }
        if (pieces.length) st.push(...movePieces({ ...O, unitRowIds: pieces.map((p) => p.rowId), toPlaceId: to.id }));
        st.push(audit(repos, user, 'stock_moved', { lines: lines.length, pieces: pieces.length }, now));
        st.push(requestKeys.statement(user.shopId, body.requestKey, 'stock_move', result, now, bodyHash(body)));
        await tx.batch(st);
      }).catch(async (e) => {
        if (requestKeys.isClash(e)) { const again = await requestKeys.find(user.shopId, body.requestKey, 'stock_move'); if (again) return; }
        throw e;
      });
      return result;
    },

    /** A saved bill's record: where its goods came from (or went back to), and what of it can still be put right. */
    async forInvoice(user, invoiceId) {
      const { places, invoices } = await ownerOn(user);
      const inv = await invoices.get(user.shopId, String(invoiceId));
      if (!inv) throw notFound('That bill does not exist.');
      const rows = await places.forInvoice(user.shopId, inv.id, inv.status === 'cancelled' ? inv.cancelledAt : null);
      if (!rows.length) return { lines: [], returned: false, places: [] };
      const cancelled = inv.status === 'cancelled';
      const billLog = Math.min(...rows.map((r) => r.firstLog));
      const info = cancelled ? null : await places.fixInfo(user.shopId, inv.id);
      const all = await places.all(user.shopId);
      const byRow = new Map(all.map((p) => [p.rowId, p]));
      const itemOf = new Map(inv.items.map((it) => [it.variantRowId, it]));
      const out = new Map();
      for (const r of rows.filter((x) => x.cancelled === cancelled)) {
        const q = cancelled ? r.qtyMilli : -r.qtyMilli;
        const k = `${r.variantRowId}|${r.placeRowId}`;
        const it = itemOf.get(r.variantRowId);
        if (!out.has(k)) out.set(k, { variantRowId: r.variantRowId, placeRowId: r.placeRowId, designId: r.designId, productName: it?.description ?? '', design: it?.design ?? '', unit: it?.unit ?? '', qtyMilli: 0, placeId: r.placeId, place: r.placeName, serials: [], pieces: r.unitRowId != null });
        const o = out.get(k);
        o.qtyMilli += q;
        if (r.serial && q > 0) o.serials.push(r.serial);
      }
      const lines = [...out.values()].filter((o) => o.qtyMilli > 0).map((o) => {
        let fixTo = []; let why = null;
        if (!cancelled) {
          const place = byRow.get(o.placeRowId);
          const f = o.pieces ? null : info.fix.find((x) => x.variantRowId === o.variantRowId && x.placeRowId === o.placeRowId);
          if (o.pieces) why = 'pieces';
          else if (f) {
            const moved = info.moved.get(o.variantRowId) || [];
            fixTo = (info.targets.get(o.variantRowId) || []).filter((t) => t.id !== o.placeId).map((t) => {
              const tp = all.find((p) => p.id === t.id);
              const m = moved.filter((x) => x.fromRowId === tp.rowId && x.toRowId === o.placeRowId).reduce((acc, x) => acc + x.qtyMilli, 0);
              return { id: t.id, name: t.name, movedMilli: m };
            });
            if (!fixTo.length) why = 'added_since';
          } else if (!place || place.state !== 'open' || place.sinceLog >= billLog) why = 'closed_since';
          else why = 'counted_since';
        }
        return { designId: o.designId, productName: o.productName, design: o.design, unit: o.unit, qtyMilli: o.qtyMilli, placeId: o.placeId, place: o.place,
          isFirst: Boolean(byRow.get(o.placeRowId)?.isFirst), serials: o.serials, fixTo, why };
      });
      return { lines, returned: cancelled, places: all.filter((p) => p.state === 'open').map((p) => ({ id: p.id, name: p.name, isFirst: p.isFirst })) };
    },

    /**
     * "Wrong warehouse?": { requestKey, toPlaceId, lines: [{ designId, fromPlaceId, qty }] }. All lines or none, in one
     * write transaction, checked again there. The bill isn't touched.
     */
    async fix(user, invoiceId, body) {
      const repos = await ownerOn(user);
      const { places, invoices, catalog, requestKeys } = repos;
      if (!isRequestKey(body.requestKey)) throw badRequest('Reload the page and try again (request key missing).');
      const hit = await requestKeys.find(user.shopId, body.requestKey, 'sale_place_fix');
      if (hit) {
        if (!hit.sameKind) throw badRequest('Reload the page and try again (request key reused).');
        if (hit.bodyHash && hit.bodyHash !== bodyHash(body)) throw conflict('repeat_changed', 'This was already put right a moment ago, before your change. Your change was not saved.');
        return { ...hit.result, replayed: true };
      }
      const inv = await invoices.get(user.shopId, String(invoiceId));
      if (!inv) throw notFound('That bill does not exist.');
      const lines = body.lines;
      if (!Array.isArray(lines) || !lines.length || lines.length > 100 || lines.some((l) => !l || typeof l !== 'object' || Array.isArray(l))) throw badRequest('Tick what to put right.');
      const to = await places.byPublicId(user.shopId, String(body.toPlaceId ?? ''));
      if (!to || to.state !== 'open') throw conflict('changed', 'This bill changed a moment ago. Look again.');
      const variants = new Map((await catalog.variantsByIds(user.shopId, [...new Set(lines.map((l) => String(l.designId)))])).map((v) => [v.variantId, v]));
      const want = [];
      for (const l of lines) {
        const v = variants.get(String(l.designId));
        const q = parseQty(String(l.qty ?? '').trim());
        if (!v || !q) throw badRequest('Type how many left from the other warehouse.');
        want.push({ v, fromPlaceId: String(l.fromPlaceId ?? ''), qtyMilli: q });
      }
      const now = clock.now();
      const transferId = publicId();
      const words = want.map((w) => `${formatQty(w.qtyMilli)} ${w.v.name}`).join(', ');
      const result = { fixed: true, summary: `Now recorded as from ${to.name}.` };
      await places.transaction(async (tx) => {
        const st = await tx.get("SELECT status FROM invoices WHERE id = ? AND shop_id = ?", inv.id, user.shopId);
        if (!st || st.status !== 'saved') throw conflict('changed', 'This bill changed a moment ago. Look again.');
        const info = await places.fixInfo(user.shopId, inv.id, tx);
        // Every line still fits what can be put right: that much recorded from that place, and the target allowed.
        const need = new Map();
        for (const w of want) { const k = `${w.v.variantRowId}|${w.fromPlaceId}`; need.set(k, (need.get(k) || 0) + w.qtyMilli); }
        for (const w of want) {
          const f = info.fix.find((x) => x.variantRowId === w.v.variantRowId && x.placeId === w.fromPlaceId);
          if (!f) throw conflict('changed', 'This bill changed a moment ago. Look again.');
          if (need.get(`${w.v.variantRowId}|${w.fromPlaceId}`) > f.leftMilli) {
            throw conflict('too_many', `This bill has only ${formatQty(f.leftMilli)} from ${f.placeName}.`, { leftMilli: f.leftMilli });
          }
          if (!(info.targets.get(w.v.variantRowId) || []).some((t) => t.id === to.id) || w.fromPlaceId === to.id) throw conflict('changed', 'This bill changed a moment ago. Look again.');
        }
        const O = { shopId: user.shopId, userId: user.id, userName: user.name, now, transferId, invoiceId: inv.id };
        const out = [];
        for (const w of want) {
          out.push(...countedLine({ ...O, placeId: w.fromPlaceId, productRowId: w.v.rowId, variantRowId: w.v.variantRowId, qtyMilli: w.qtyMilli, kind: 'sale_fixed' }));
          out.push(...countedLine({ ...O, placeId: to.id, productRowId: w.v.rowId, variantRowId: w.v.variantRowId, qtyMilli: -w.qtyMilli, kind: 'sale_fixed' }));
        }
        out.push(audit(repos, user, 'sale_place_fixed', { lines: want.length }, now));
        out.push(requestKeys.statement(user.shopId, body.requestKey, 'sale_place_fix', result, now, bodyHash(body)));
        await tx.batch(out);
      }).catch(async (e) => {
        if (requestKeys.isClash(e) && await requestKeys.find(user.shopId, body.requestKey, 'sale_place_fix')) return;
        throw e;
      });
      log.info?.('sale place fixed', { lines: want.length, words: words.length });
      return result;
    },
  };
}

export { AppError };
