// Warehouses (plan step 3): a private record, for the shop owner, of which room or godown goods are kept in and move
// from. It sits BESIDE the stock, never inside it. Products, designs, bills and the stock history are written exactly
// as without it; the statements here are added at the END of the same batch, so a bill and its record are saved
// together or not at all. Whether a place is open is decided inside the batch by the SQL itself, so a place closed (or
// the switch turned off) a moment earlier needs no retry: nothing here can ever refuse a bill.
//
// The first warehouse ("Main shop") holds whatever the others don't: a design's stock minus the other places. Counted
// products keep the other places' amounts in place_stock (may be below zero); a piece with a serial number knows its
// place (stock_units.place_id, empty = the first). place_log is the history, never edited: it names the bill, and the
// bill never names a place.

import { publicId } from '../lib/ids.js';

export const MAX_OPEN = 6;
export const NAME_MAX = 24;

const FIRST = (a) => `(SELECT id FROM places WHERE shop_id = ${a} AND is_first = 1 AND state = 'open')`;
/** Where goods go. A place named by the page: that one if open, else the first. None named (an older page): the usual one. */
const target = (shopId, placeId) => (placeId
  ? ["(SELECT id FROM places WHERE shop_id = ? AND state = 'open' AND (public_id = ? OR is_first = 1) ORDER BY is_first LIMIT 1)", shopId, placeId]
  : ["(SELECT id FROM places WHERE shop_id = ? AND state = 'open' ORDER BY is_usual DESC, is_first DESC LIMIT 1)", shopId]);
const UPSERT = 'ON CONFLICT (variant_id, place_id) DO UPDATE SET stock_milli = place_stock.stock_milli + excluded.stock_milli';
/** A piece's place now: its own if that is open, else the first. u is stock_units. */
const PIECE = `COALESCE((SELECT id FROM places WHERE id = u.place_id AND state = 'open'), ${FIRST('u.shop_id')})`;
const LOG = 'INSERT INTO place_log (shop_id, at, place_id, product_id, variant_id, unit_id, serial, kind, qty_milli, invoice_id, receipt_id, transfer_id, note, user_id, user_name)';
const SINCE = '(SELECT COALESCE(MAX(id), 0) FROM place_log)';
const NOT_COUNTED = (place, variant, since) => `NOT EXISTS (SELECT 1 FROM place_log r WHERE r.variant_id = ${variant} AND r.place_id = ${place}.id AND r.id > ${since} AND r.unit_id IS NULL AND r.kind IN ('correction', 'recounted'))`;
const BILL_LOG = '(SELECT MIN(id) FROM place_log WHERE invoice_id = ?)';

/** Stock per design in the places other than the first, whichever way the product is kept. Two shop ids. */
export const EXTRA_SQL = `SELECT x.variant_id, x.place_id, SUM(x.n) AS stock_milli FROM (
    SELECT s.variant_id, s.place_id, s.stock_milli AS n FROM place_stock s JOIN variants v ON v.id = s.variant_id JOIN products p ON p.id = v.product_id AND p.track_serials = 0 WHERE s.shop_id = ?
    UNION ALL SELECT u.variant_id, u.place_id, 1000 FROM stock_units u JOIN products p ON p.id = u.product_id AND p.track_serials = 1 WHERE u.shop_id = ? AND u.status = 'in_stock' AND u.place_id IS NOT NULL) x
  JOIN places o ON o.id = x.place_id AND o.state = 'open' GROUP BY x.variant_id, x.place_id HAVING SUM(x.n) <> 0`;

/** A place name as typed: spaces tidied; its key ignores capitals and spaces, so "Godown" and " godown " are one. */
export const nameKey = (name) => name.toLowerCase().replace(/\s+/g, ' ').trim();
/** What the page may send as a place: a text of 1 to 40 characters. Anything else counts as not sent, never a refusal. */
export const cleanPlaceId = (v) => (typeof v === 'string' && v.length >= 1 && v.length <= 40 ? v : null);

const toPlace = (r) => ({
  rowId: Number(r.id), id: r.public_id, name: r.name, address: r.address, isFirst: Number(r.is_first) === 1, isUsual: Number(r.is_usual) === 1,
  state: r.state, sinceLog: Number(r.since_log), createdAt: Number(r.created_at),
});

// ---- statements for the end of a batch the app already sends ---------------------------------------------------------

/** The place column for a new or returning piece: empty for the first place. Goes into unitInsert, unitIn, unitBack. */
export const unitPlace = (shopId, placeId) => { const [t, ...a] = target(shopId, placeId); return [`(SELECT id FROM places WHERE id = ${t} AND is_first = 0)`, ...a]; };

/** One counted line in or out of a place. Total stock is not touched here. */
export function countedLine({ shopId, placeId, productRowId, variantRowId, qtyMilli, kind, invoiceId = null, receiptId = null, transferId = null, note = '', userId, userName = '', now }) {
  const [t, ...a] = target(shopId, placeId);
  return [
    [`INSERT INTO place_stock (variant_id, place_id, shop_id, stock_milli) SELECT ?, id, shop_id, ? FROM places WHERE id = ${t} AND is_first = 0 ${UPSERT}`, variantRowId, qtyMilli, ...a],
    [`${LOG} SELECT shop_id, ?, id, ?, ?, NULL, '', ?, ?, ?, ?, ?, ?, ?, ? FROM places WHERE id = ${t}`, now, productRowId, variantRowId, kind, qtyMilli, invoiceId, receiptId, transferId, note, userId, userName, ...a],
  ];
}

/** A bill: lines [{ productRowId, variantRowId, qtyMilli, unitRowIds?: [], placeId? }]. Pieces go out of their own place. */
export function sale({ shopId, invoiceId, placeId, lines, userId, userName = '', now }) {
  const units = lines.flatMap((l) => l.unitRowIds || []);
  const out = lines.filter((l) => !l.unitRowIds?.length).flatMap((l) => countedLine({ ...l, shopId, placeId: l.placeId || placeId, qtyMilli: -l.qtyMilli, kind: 'sale', invoiceId, userId, userName, now }));
  for (let i = 0; i < units.length; i += 500) {
    const part = units.slice(i, i + 500);
    out.push([`${LOG} SELECT u.shop_id, ?, p.id, u.product_id, u.variant_id, u.id, u.serial, 'sale', -1000, ?, NULL, NULL, '', ?, ?
    FROM stock_units u JOIN places p ON p.id = ${PIECE} WHERE u.shop_id = ? AND u.id IN (${part.map(() => '?').join(',')})`, now, invoiceId, userId, userName, shopId, ...part]);
  }
  return out;
}

/**
 * An edited bill (BILL-EDIT.md): only what changed moves. moves: [{ productRowId, variantRowId, placeId (public), qtyMilli }],
 * + more out of that place, - back into it. Pieces: those added go out of their own place; those taken off go back to
 * the place they last left for this bill (or the first, if it isn't open). Runs after the app's own piece statements.
 */
export function edit({ shopId, invoiceId, moves, addedUnitRowIds = [], backUnitRowIds = [], note = '', userId, userName = '', now }) {
  const out = moves.filter((m) => m.qtyMilli).flatMap((m) => countedLine({ shopId, placeId: m.placeId, productRowId: m.productRowId, variantRowId: m.variantRowId,
    qtyMilli: -m.qtyMilli, kind: m.qtyMilli > 0 ? 'sale' : 'sale_cancelled', invoiceId, note, userId, userName, now }));
  if (backUnitRowIds.length) {
    const q = backUnitRowIds.map(() => '?').join(',');
    out.push([`UPDATE stock_units SET place_id = (SELECT p.id FROM place_log l JOIN places p ON p.id = l.place_id AND p.state = 'open' AND p.is_first = 0
      WHERE l.invoice_id = ? AND l.unit_id = stock_units.id AND l.kind = 'sale' ORDER BY l.id DESC LIMIT 1) WHERE shop_id = ? AND id IN (${q})
      AND EXISTS (SELECT 1 FROM place_log l WHERE l.invoice_id = ? AND l.unit_id = stock_units.id)`, invoiceId, shopId, ...backUnitRowIds, invoiceId]);
    out.push([`${LOG} SELECT u.shop_id, ?, p.id, u.product_id, u.variant_id, u.id, u.serial, 'sale_cancelled', 1000, ?, NULL, NULL, ?, ?, ?
      FROM stock_units u JOIN places p ON p.id = ${PIECE} WHERE u.shop_id = ? AND u.id IN (${q})
      AND EXISTS (SELECT 1 FROM place_log l WHERE l.invoice_id = ? AND l.unit_id = u.id)`, now, invoiceId, note, userId, userName, shopId, ...backUnitRowIds, invoiceId]);
  }
  if (addedUnitRowIds.length) out.push(...sale({ shopId, invoiceId, placeId: null, userId, userName, now, lines: [{ unitRowIds: addedUnitRowIds }] }));
  return out;
}

/**
 * A cancelled bill: goods go back to the place they really left (after any fix), or to the first if that one isn't
 * open, or if the product was switched between counted and serial numbers since. A bill with no record (older than the
 * switch): nothing, so the first place has them. Runs after the app's own statements put the pieces back in stock.
 */
export function cancel({ shopId, invoiceId, note = '', userId, userName = '', now }) {
  const same = '((l.unit_id IS NULL) = (pr.track_serials = 0))';
  return [
    // Only pieces still out on this bill (a piece taken off it by an edit, and moved or sold since, is left alone), each back
    // to the place it last left for this bill.
    [`UPDATE stock_units SET place_id = (SELECT p.id FROM place_log l JOIN places p ON p.id = l.place_id AND p.state = 'open' AND p.is_first = 0
      WHERE l.invoice_id = ? AND l.unit_id = stock_units.id AND l.kind = 'sale' ORDER BY l.id DESC LIMIT 1) WHERE shop_id = ? AND id IN (SELECT unit_id FROM place_log WHERE invoice_id = ? AND unit_id IS NOT NULL GROUP BY unit_id HAVING SUM(qty_milli) < 0)`, invoiceId, shopId, invoiceId],
    [`INSERT INTO place_stock (variant_id, place_id, shop_id, stock_milli) SELECT l.variant_id, l.place_id, l.shop_id, -SUM(l.qty_milli) FROM place_log l
      JOIN places p ON p.id = l.place_id AND p.state = 'open' AND p.is_first = 0 JOIN products pr ON pr.id = l.product_id AND pr.track_serials = 0
      WHERE +l.shop_id = ? AND l.invoice_id = ? AND l.unit_id IS NULL GROUP BY l.variant_id, l.place_id HAVING SUM(l.qty_milli) <> 0 ${UPSERT}`, shopId, invoiceId],
    [`${LOG} SELECT l.shop_id, ?, f.id, l.product_id, l.variant_id, l.unit_id, l.serial, 'sale_cancelled', -SUM(l.qty_milli), l.invoice_id, NULL, NULL, ?, ?, ? FROM place_log l
      JOIN products pr ON pr.id = l.product_id JOIN places f ON f.id = COALESCE((SELECT id FROM places WHERE id = l.place_id AND state = 'open' AND ${same}), ${FIRST('l.shop_id')})
      WHERE +l.shop_id = ? AND l.invoice_id = ? GROUP BY f.id, l.product_id, l.variant_id, l.unit_id HAVING SUM(l.qty_milli) <> 0`, now, note, userId, userName, shopId, invoiceId],
  ];
}

/**
 * A delivery, typed or from a file, any size: two statements, read from the history lines the same batch has just
 * written. They are the newest, so only the last 1,000 rows are looked at (a delivery has at most 200 lines).
 */
export function delivery({ shopId, receiptPublicId, placeId, now }) {
  const [t, ...a] = target(shopId, placeId); const from = 'FROM stock_movements m JOIN products pr ON pr.id = m.product_id';
  const where = 'm.id > (SELECT MAX(id) - 1000 FROM stock_movements) AND +m.shop_id = ? AND m.receipt_id = (SELECT id FROM stock_receipts WHERE public_id = ?)';
  return [
    [`INSERT INTO place_stock (variant_id, place_id, shop_id, stock_milli) SELECT m.variant_id, p.id, m.shop_id, SUM(m.qty_milli) ${from} AND pr.track_serials = 0
      JOIN places p ON p.id = ${t} AND p.is_first = 0 WHERE ${where} GROUP BY m.variant_id ${UPSERT}`, ...a, shopId, receiptPublicId],
    [`${LOG} SELECT m.shop_id, ?, p.id, m.product_id, m.variant_id, NULL, '', 'purchase', m.qty_milli, NULL, m.receipt_id, NULL, '', m.user_id, m.user_name ${from}
      JOIN places p ON p.id = ${t} WHERE ${where}`, now, ...a, shopId, receiptPublicId],
  ];
}

/** Pieces taken off stock by the owner (correction or damaged): each from its own place. After their status is 'removed'. */
export const piecesOff = ({ shopId, unitRowIds, kind, note = '', userId, userName = '', now }) => [[`${LOG} SELECT u.shop_id, ?, p.id, u.product_id, u.variant_id, u.id, u.serial, ?, -1000, NULL, NULL, NULL, ?, ?, ?
    FROM stock_units u JOIN places p ON p.id = ${PIECE} WHERE u.shop_id = ? AND u.id IN (${unitRowIds.map(() => '?').join(',')})`, now, kind, note, userId, userName, shopId, ...unitRowIds]];

/** Pieces to another place, up to 500: three statements, sent in one batch after a check that each is in stock where the page showed it. */
export const movePieces = ({ shopId, unitRowIds, toPlaceId, transferId, note = '', userId, userName = '', now }) => {
  const ids = `u.id IN (${unitRowIds.map(() => '?').join(',')})`; const [sel, ...a] = unitPlace(shopId, toPlaceId);
  const log = (sign) => [`${LOG} SELECT u.shop_id, ?, p.id, u.product_id, u.variant_id, u.id, u.serial, 'moved', ?, NULL, NULL, ?, ?, ?, ? FROM stock_units u JOIN places p ON p.id = ${PIECE} WHERE u.shop_id = ? AND ${ids}`, now, sign * 1000, transferId, note, userId, userName, shopId, ...unitRowIds];
  return [log(-1), [`UPDATE stock_units AS u SET place_id = ${sel} WHERE u.shop_id = ? AND ${ids}`, ...a, shopId, ...unitRowIds], log(1)];
};

/**
 * Counts places into the first one: closing one place, switching off (every place), or one product before its serial
 * numbers are switched on or off. Sold pieces are cleared too, so a piece never names a place that isn't open; a bill
 * cancelled later reads the place from the record. This reads every piece the shop has had; these actions are rare.
 */
export function foldIn({ shopId, placeRowId = null, productRowId = null, transferId, userId, userName = '', now }) {
  const x = `(${EXTRA_SQL}) e JOIN variants v ON v.id = e.variant_id WHERE (? IS NULL OR e.place_id = ?) AND (? IS NULL OR v.product_id = ?)`; const xa = [shopId, shopId, placeRowId, placeRowId, productRowId, productRowId];
  const log = (place, sign) => [`${LOG} SELECT ?, ?, ${place}, v.product_id, e.variant_id, NULL, '', '${productRowId ? 'recounted' : 'closed'}', ${sign}e.stock_milli, NULL, NULL, ?, '', ?, ? FROM ${x}`, shopId, now, ...(place === 'e.place_id' ? [] : [shopId]), transferId, userId, userName, ...xa];
  const mine = '(? IS NULL OR place_id = ?) AND (? IS NULL OR variant_id IN (SELECT id FROM variants WHERE product_id = ?))'; const ma = [placeRowId, placeRowId, productRowId, productRowId];
  return [log(FIRST('?'), ''), log('e.place_id', '-'),
    [`DELETE FROM place_stock WHERE shop_id = ? AND ${mine}`, shopId, ...ma],
    [`UPDATE stock_units SET place_id = NULL WHERE shop_id = ? AND place_id IS NOT NULL AND ${mine}`, shopId, ...ma]];
}
/** In one write transaction, after reading that it is open and neither the first nor the usual one. */
export const closePlace = (o) => [...foldIn(o), [`UPDATE places SET state = 'closed', since_log = ${SINCE} WHERE id = ? AND shop_id = ? AND is_first = 0 AND is_usual = 0`, o.placeRowId, o.shopId]];
/** The first place is the usual one again: everything is in it. */
export const switchOffStatements = (o) => [...foldIn(o), [`UPDATE places SET state = 'off', is_usual = 0, since_log = ${SINCE} WHERE shop_id = ? AND state = 'open'`, o.shopId], ['UPDATE places SET is_usual = 1 WHERE shop_id = ? AND is_first = 1', o.shopId]];
export const switchOnStatements = ({ shopId, now }) => [
  [`INSERT INTO places (public_id, shop_id, name, name_key, is_first, is_usual, state, since_log, created_at) SELECT ?, ?, 'Main shop', 'main shop', 1, 1, 'open', ${SINCE}, ? WHERE NOT EXISTS (SELECT 1 FROM places WHERE shop_id = ? AND is_first = 1)`, publicId(), shopId, now, shopId],
  [`UPDATE places SET state = 'open', since_log = ${SINCE} WHERE shop_id = ? AND state = 'off'`, shopId]];

const fixableSql = ({ shopId, invoiceId }) => [`SELECT x.*, p.public_id, p.name FROM (SELECT l.variant_id, l.product_id, l.place_id, -SUM(l.qty_milli) AS left_milli, MIN(l.id) AS bill_log
    FROM place_log l JOIN products pr ON pr.id = l.product_id AND pr.track_serials = 0 WHERE l.invoice_id = ? AND +l.shop_id = ? AND l.unit_id IS NULL GROUP BY l.variant_id, l.place_id HAVING SUM(l.qty_milli) < 0) x
  JOIN places p ON p.id = x.place_id AND p.state = 'open' AND p.since_log < ${BILL_LOG} WHERE ${NOT_COUNTED('p', 'x.variant_id', BILL_LOG)}`, invoiceId, shopId, invoiceId, invoiceId];
const fixTargetsSql = ({ shopId, invoiceId, variantRowId }) => [`SELECT p.public_id, p.name FROM places p WHERE p.shop_id = ? AND p.state = 'open' AND p.since_log < ${BILL_LOG} AND ${NOT_COUNTED('p', '?', BILL_LOG)}`, shopId, invoiceId, variantRowId, invoiceId];
/** Goods of one design moved by hand since the bill, per pair of places: the owner may already have put the sale right that way. */
const movedSinceSql = ({ shopId, invoiceId, variantRowId }) => [`SELECT o.place_id AS from_id, i.place_id AS to_id, SUM(i.qty_milli) AS qty_milli FROM place_log o JOIN place_log i ON i.transfer_id = o.transfer_id AND i.variant_id = o.variant_id AND i.qty_milli > 0 AND i.unit_id IS NULL
  WHERE o.variant_id = ? AND o.kind = 'moved' AND o.id > ${BILL_LOG} AND +o.shop_id = ? AND o.qty_milli < 0 AND o.unit_id IS NULL GROUP BY o.place_id, i.place_id`, variantRowId, invoiceId, shopId];

const rows = (res) => res.rows;

export function placesRepo(db) {
  return {
    /** Every place of the shop, open ones first: the first place, then by name. */
    async all(shopId) {
      return (await db.all('SELECT * FROM places WHERE shop_id = ? ORDER BY state = \'open\' DESC, is_first DESC, name_key', shopId)).map(toPlace);
    },
    async byPublicId(shopId, id) {
      const r = await db.get('SELECT * FROM places WHERE shop_id = ? AND public_id = ?', shopId, String(id));
      return r ? toPlace(r) : null;
    },
    /**
     * Places, the other places' stock per design and every design's total with its unit, read at one moment.
     * The first place's own count is worked out from those: total minus the others.
     */
    async snapshot(shopId, { activeOnly = false } = {}) {
      const [p, e, v] = await db.readBatch([
        ['SELECT * FROM places WHERE shop_id = ? ORDER BY state = \'open\' DESC, is_first DESC, name_key', shopId],
        [EXTRA_SQL, shopId, shopId],
        [`SELECT v.id, v.public_id, v.design, v.stock_milli, v.active AS v_active, pr.id AS product_id, pr.public_id AS product_pid, pr.name, pr.unit, pr.track_serials, pr.active
          FROM variants v JOIN products pr ON pr.id = v.product_id WHERE v.shop_id = ? ${activeOnly ? 'AND v.active = 1 AND pr.active = 1' : ''}`, shopId],
      ]);
      return {
        places: rows(p).map(toPlace),
        extra: rows(e).map((r) => ({ variantRowId: Number(r.variant_id), placeRowId: Number(r.place_id), stockMilli: Number(r.stock_milli) })),
        variants: rows(v).map((r) => ({ rowId: Number(r.id), id: r.public_id, design: r.design, stockMilli: Number(r.stock_milli), active: Number(r.v_active) === 1 && Number(r.active) === 1,
          productRowId: Number(r.product_id), productId: r.product_pid, name: r.name, unit: r.unit, trackSerials: Number(r.track_serials) === 1 })),
      };
    },
    /** One design's stock, each open place's count of it and the open places, read at one moment. */
    async design(shopId, variantRowId) {
      const [p, e, v] = await db.readBatch([
        ["SELECT * FROM places WHERE shop_id = ? AND state = 'open' ORDER BY is_first DESC, name_key", shopId],
        [`SELECT * FROM (${EXTRA_SQL}) WHERE variant_id = ?`, shopId, shopId, variantRowId],
        ['SELECT stock_milli FROM variants WHERE id = ? AND shop_id = ?', variantRowId, shopId],
      ]);
      const places = rows(p).map(toPlace);
      const total = Number(rows(v)[0]?.stock_milli ?? 0);
      const extra = new Map(rows(e).map((r) => [Number(r.place_id), Number(r.stock_milli)]));
      const others = [...extra.values()].reduce((a, b) => a + b, 0);
      return { places, totalMilli: total, counts: places.map((pl) => ({ ...pl, stockMilli: pl.isFirst ? total - others : extra.get(pl.rowId) || 0 })) };
    },
    /** Which state the shop's places are in: whether its first place is open, and whether any place is open. */
    async state(shopId) {
      const r = await db.get(`SELECT EXISTS (SELECT 1 FROM places WHERE shop_id = ? AND is_first = 1 AND state = 'open') AS first_open,
        EXISTS (SELECT 1 FROM places WHERE shop_id = ? AND state = 'open') AS any_open`, shopId, shopId);
      return { firstOpen: Number(r?.first_open) === 1, anyOpen: Number(r?.any_open) === 1 };
    },
    /** Makes "Main shop" if the shop has none and opens again the places the switch had closed, all empty. */
    switchOn: (shopId, now) => db.transaction(async (tx) => tx.batch(switchOnStatements({ shopId, now }))),
    /** Counts everything back into the first place and closes the rest. Nothing can refuse it. */
    switchOff: (shopId, { userId = 0, userName = '', now }) => db.transaction(async (tx) => tx.batch(switchOffStatements({ shopId, transferId: publicId(), userId, userName, now }))),
    /** Up to 6 open: true when it was added. */
    async add({ shopId, name, address = '', now }) {
      const id = publicId();
      const r = await db.run(`INSERT INTO places (public_id, shop_id, name, name_key, address, since_log, created_at) SELECT ?, ?, ?, ?, ?, ${SINCE}, ?
        WHERE (SELECT COUNT(*) FROM places WHERE shop_id = ? AND state = 'open') < ${MAX_OPEN}`, id, shopId, name, nameKey(name), address, now, shopId);
      return r.rowsAffected === 1 ? id : null;
    },
    rename: (shopId, rowId, name) => db.run('UPDATE places SET name = ?, name_key = ? WHERE id = ? AND shop_id = ?', name, nameKey(name), rowId, shopId),
    setAddress: (shopId, rowId, address) => db.run('UPDATE places SET address = ? WHERE id = ? AND shop_id = ?', address, rowId, shopId),
    makeUsual: (shopId, placeId) => db.batch([["UPDATE places SET is_usual = 0 WHERE shop_id = ? AND EXISTS (SELECT 1 FROM places WHERE shop_id = ? AND public_id = ? AND state = 'open')", shopId, shopId, placeId],
      ["UPDATE places SET is_usual = 1 WHERE shop_id = ? AND public_id = ? AND state = 'open'", shopId, placeId]]),
    /** Opens a closed place again, empty, if fewer than 6 are open: true when it was opened. */
    async reopen(shopId, rowId) {
      const r = await db.run(`UPDATE places SET state = 'open', since_log = ${SINCE} WHERE id = ? AND shop_id = ? AND state = 'closed' AND (SELECT COUNT(*) FROM places WHERE shop_id = ? AND state = 'open') < ${MAX_OPEN}`, rowId, shopId, shopId);
      return r.rowsAffected === 1;
    },
    /** Closes it in one write transaction: open, neither the first nor the usual one, then all it holds goes to the first. */
    close: ({ shopId, rowId, userId, userName, now }) => db.transaction(async (tx) => {
      const r = await tx.get("SELECT 1 FROM places WHERE id = ? AND shop_id = ? AND state = 'open' AND is_first = 0 AND is_usual = 0", rowId, shopId);
      if (!r) return false;
      await tx.batch(closePlace({ shopId, placeRowId: rowId, transferId: publicId(), userId, userName, now }));
      return true;
    }),
    /** A page of one place's history (or every place's), newest first. */
    async log(shopId, { placeRowId = null, before = null, limit = 50 }) {
      const r = await db.all(`SELECT l.*, p.name AS place_name, pr.name AS product_name, pr.unit, v.design, i.number AS invoice_number, rc.supplier, rc.bill_no,
          (SELECT op.name FROM place_log o JOIN places op ON op.id = o.place_id WHERE l.transfer_id IS NOT NULL AND o.transfer_id = l.transfer_id AND o.place_id <> l.place_id
             AND o.variant_id = l.variant_id AND (o.qty_milli > 0) <> (l.qty_milli > 0) LIMIT 1) AS other_place
        FROM place_log l JOIN places p ON p.id = l.place_id JOIN products pr ON pr.id = l.product_id JOIN variants v ON v.id = l.variant_id
        LEFT JOIN invoices i ON i.id = l.invoice_id AND i.shop_id = l.shop_id LEFT JOIN stock_receipts rc ON rc.id = l.receipt_id
        WHERE l.shop_id = ? AND (? IS NULL OR l.place_id = ?) AND (? IS NULL OR l.id < ?) ORDER BY l.id DESC LIMIT ?`,
      shopId, placeRowId, placeRowId, before, before, limit);
      return r.map((x) => ({
        id: Number(x.id), at: Number(x.at), kind: x.kind, qtyMilli: Number(x.qty_milli), placeName: x.place_name, productName: x.product_name, design: x.design,
        unit: x.unit, serial: x.serial, note: x.note, byName: x.user_name, invoiceId: x.invoice_id, invoiceNumber: x.invoice_number || null,
        supplier: x.supplier ?? null, billNo: x.bill_no ?? null, otherPlace: x.other_place ?? null,
      }));
    },
    /** The name of the place a delivery went into, read from its record. */
    async receiptPlace(shopId, receiptPublicId) {
      const r = await db.get(`SELECT p.name FROM place_log l JOIN places p ON p.id = l.place_id
        WHERE l.receipt_id = (SELECT id FROM stock_receipts WHERE public_id = ? AND shop_id = ?) LIMIT 1`, receiptPublicId, shopId);
      return r ? r.name : null;
    },
    /** A bill's record: what left (or came back to) which place, added up per design, place and piece. */
    // cancelledAt: for a cancelled bill, its lines written at the cancel are "back"; an edit's lines before it are netted in
    // with the sale. A saved bill (cancelledAt null): every line netted, so the page shows what is out now, not every version.
    async forInvoice(shopId, invoiceId, cancelledAt = null) {
      return (await db.all(`SELECT l.variant_id, l.product_id, l.place_id, l.unit_id, l.serial, (l.kind = 'sale_cancelled' AND l.at = ?) AS back, SUM(l.qty_milli) AS qty_milli, MIN(l.id) AS first_log,
          p.public_id, p.name, v.public_id AS variant_pid
        FROM place_log l JOIN places p ON p.id = l.place_id JOIN variants v ON v.id = l.variant_id WHERE l.invoice_id = ? AND +l.shop_id = ?
        GROUP BY l.variant_id, l.place_id, l.unit_id, (l.kind = 'sale_cancelled' AND l.at = ?) ORDER BY MIN(l.id)`, cancelledAt ?? -1, invoiceId, shopId, cancelledAt ?? -1))
        .map((r) => ({ variantRowId: Number(r.variant_id), designId: r.variant_pid, productRowId: Number(r.product_id), placeRowId: Number(r.place_id), unitRowId: r.unit_id == null ? null : Number(r.unit_id),
          serial: r.serial, cancelled: Number(r.back) === 1, qtyMilli: Number(r.qty_milli), firstLog: Number(r.first_log), placeId: r.public_id, placeName: r.name }));
    },
    /** What of a bill can still be put right, and where to: see fixableSql and fixTargetsSql. */
    async fixInfo(shopId, invoiceId, tx = db) {
      const fix = (await tx.all(...fixableSql({ shopId, invoiceId }))).map((r) => ({ variantRowId: Number(r.variant_id), productRowId: Number(r.product_id), placeRowId: Number(r.place_id),
        placeId: r.public_id, placeName: r.name, leftMilli: Number(r.left_milli) }));
      const targets = new Map(); const moved = new Map();
      for (const v of new Set(fix.map((f) => f.variantRowId))) {
        targets.set(v, (await tx.all(...fixTargetsSql({ shopId, invoiceId, variantRowId: v }))).map((r) => ({ id: r.public_id, name: r.name })));
        moved.set(v, (await tx.all(...movedSinceSql({ shopId, invoiceId, variantRowId: v }))).map((r) => ({ fromRowId: Number(r.from_id), toRowId: Number(r.to_id), qtyMilli: Number(r.qty_milli) })));
      }
      return { fix, targets, moved };
    },
    /** Counted goods out on a bill now, per design and place: [{ variantRowId, placeRowId, placeId, isFirst, open, qtyMilli }]. */
    async outOnBill(shopId, invoiceId) {
      return (await db.all(`SELECT l.variant_id, MAX(l.product_id) AS product_id, l.place_id, -SUM(l.qty_milli) AS n, p.public_id, p.is_first, p.state FROM place_log l JOIN places p ON p.id = l.place_id
        WHERE l.invoice_id = ? AND +l.shop_id = ? AND l.unit_id IS NULL GROUP BY l.variant_id, l.place_id HAVING SUM(l.qty_milli) <> 0`, invoiceId, shopId))
        .map((r) => ({ variantRowId: Number(r.variant_id), productRowId: Number(r.product_id), placeRowId: Number(r.place_id), placeId: r.public_id, isFirst: Number(r.is_first) === 1, open: r.state === 'open', qtyMilli: Number(r.n) }));
    },
    hasRecord: async (shopId, invoiceId) => Boolean(await db.get('SELECT 1 FROM place_log WHERE invoice_id = ? AND shop_id = ? LIMIT 1', invoiceId, shopId)),
    /** Every piece's place, for these pieces: { rowId → { placeId, placeName } }, its own if open, else the first. */
    async ofPieces(shopId, unitRowIds) {
      const out = new Map();
      for (let i = 0; i < unitRowIds.length; i += 500) {
        const part = unitRowIds.slice(i, i + 500);
        for (const r of await db.all(`SELECT u.id, p.public_id, p.name FROM stock_units u JOIN places p ON p.id = ${PIECE} WHERE u.shop_id = ? AND u.id IN (${part.map(() => '?').join(',')})`, shopId, ...part)) {
          out.set(Number(r.id), { placeId: r.public_id, placeName: r.name });
        }
      }
      return out;
    },
    run: (statements) => db.batch(statements),
    transaction: (fn) => db.transaction(fn),
  };
}
