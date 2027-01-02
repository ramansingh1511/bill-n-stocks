import { publicId } from '../lib/ids.js';
import { EXTRA_SQL } from './places.js';

// SQL for products, their designs (variants), serial-numbered pieces, deliveries and the stock history.
// Every query names the shop, so one shop can never read or change another's stock.

// pricePaise null: no price yet (not 0, which is a real price, like a free gift).
const toProduct = (r) => ({
  id: r.public_id, rowId: Number(r.id), name: r.name, sku: r.sku, hsn: r.hsn, unit: r.unit, gstRateBp: Number(r.gst_rate_bp),
  pricePaise: Number(r.price_set ?? 1) === 0 ? null : Number(r.price_paise), priceIncludesTax: Number(r.price_includes_tax) === 1, trackSerials: Number(r.track_serials) === 1,
  lowStockMilli: Number(r.low_stock_milli), stockMilli: Number(r.stock_milli), active: Number(r.active) === 1,
  isLow: Number(r.is_low) === 1, version: Number(r.version), designs: [],
});
const toVariant = (r) => ({ id: r.public_id, rowId: Number(r.id), productRowId: Number(r.product_id), design: r.design, stockMilli: Number(r.stock_milli), active: Number(r.active) === 1 });

/** A piece's warehouse: its own if open, else the first (u is stock_units). */
const PIECE_PLACE = "COALESCE((SELECT id FROM places WHERE id = u.place_id AND state = 'open'), (SELECT id FROM places WHERE shop_id = u.shop_id AND is_first = 1 AND state = 'open'))";

function attach(products, variants) {
  const byRow = new Map(products.map((p) => [p.rowId, p]));
  for (const v of variants) byRow.get(v.productRowId)?.designs.push(v);
  return products;
}

export function catalogRepo(db) {
  return {
    /** Every product of the shop with its designs: two queries side by side. */
    async listProducts(shopId, { includeInactive = false } = {}) {
      const [p, v] = await Promise.all([
        db.all(`SELECT * FROM products WHERE shop_id = ? ${includeInactive ? '' : 'AND active = 1'} ORDER BY name_key`, shopId),
        db.all(`SELECT * FROM variants WHERE shop_id = ? ${includeInactive ? '' : 'AND active = 1'} ORDER BY product_id, design`, shopId),
      ]);
      return attach(p.map(toProduct), v.map(toVariant));
    },
    /** The products, their designs, and the warehouses' record, all read at one moment (warehouses on). */
    async listWithPlaces(shopId, { includeInactive = false } = {}) {
      const [p, v, pl, e] = await db.readBatch([
        [`SELECT * FROM products WHERE shop_id = ? ${includeInactive ? '' : 'AND active = 1'} ORDER BY name_key`, shopId],
        [`SELECT * FROM variants WHERE shop_id = ? ${includeInactive ? '' : 'AND active = 1'} ORDER BY product_id, design`, shopId],
        ["SELECT public_id, name, is_first, is_usual, id FROM places WHERE shop_id = ? AND state = 'open' ORDER BY is_first DESC, name_key", shopId],
        [EXTRA_SQL, shopId, shopId],
      ]);
      return {
        products: attach(p.rows.map(toProduct), v.rows.map(toVariant)),
        places: pl.rows.map((r) => ({ rowId: Number(r.id), id: r.public_id, name: r.name, isFirst: Number(r.is_first) === 1, isUsual: Number(r.is_usual) === 1 })),
        extra: e.rows.map((r) => ({ variantRowId: Number(r.variant_id), placeRowId: Number(r.place_id), stockMilli: Number(r.stock_milli) })),
      };
    },
    async getProduct(shopId, pid) {
      const r = await db.get('SELECT * FROM products WHERE public_id = ? AND shop_id = ?', pid, shopId);
      if (!r) return null;
      const v = await db.all('SELECT * FROM variants WHERE product_id = ? AND shop_id = ? ORDER BY design', r.id, shopId);
      return attach([toProduct(r)], v.map(toVariant))[0];
    },
    async skuTaken(shopId, sku, exceptRowId = 0) {
      if (!sku) return false;
      return Boolean(await db.get('SELECT 1 FROM products WHERE shop_id = ? AND sku = ? AND id <> ?', shopId, sku, exceptRowId));
    },
    async nameTaken(shopId, nameKey, exceptRowId = 0) {
      return Boolean(await db.get('SELECT 1 FROM products WHERE shop_id = ? AND name_key = ? AND id <> ?', shopId, nameKey, exceptRowId));
    },
    async createProduct(shopId, f, designs, now, audit) {
      const pid = publicId();
      await db.batch([
        [`INSERT INTO products (public_id, shop_id, name, name_key, sku, hsn, unit, gst_rate_bp, price_paise, price_set, price_includes_tax, track_serials,
          low_stock_milli, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        pid, shopId, f.name, f.nameKey, f.sku, f.hsn, f.unit, f.gstRateBp, f.pricePaise ?? 0, f.pricePaise == null ? 0 : 1, f.priceIncludesTax ? 1 : 0, f.trackSerials ? 1 : 0, f.lowStockMilli, now, now],
        ...designs.map((d) => ['INSERT INTO variants (public_id, shop_id, product_id, design, created_at) VALUES (?, ?, (SELECT id FROM products WHERE public_id = ?), ?, ?)',
          publicId(), shopId, pid, d, now]),
        audit,
      ]);
      return pid;
    },
    /**
     * Saves product details if it is still at `version`, adds new designs and switches designs on or off, in one
     * write transaction. Returns false when someone else saved first; nothing is written then.
     */
    updateProduct(shopId, rowId, version, f, { addDesigns = [], setActive = [], after = [] }, now, audit) {
      return db.transaction(async (tx) => {
        // Warehouses: before serial numbers are switched, the product is counted into the first place. That reads the
        // product's setting as it is now, so it runs before the change, once the version is known to be the one shown.
        if (after.length) {
          const cur = await tx.get('SELECT version FROM products WHERE id = ? AND shop_id = ?', rowId, shopId);
          if (!cur || Number(cur.version) !== version) return false;
          await tx.batch(after);
        }
        const r = await tx.run(`UPDATE products SET name = ?, name_key = ?, sku = ?, hsn = ?, unit = ?, gst_rate_bp = ?, price_paise = ?, price_set = ${f.pricePaise == null ? 0 : 1},
          price_includes_tax = ?, track_serials = ?, low_stock_milli = ?, active = ?, version = version + 1, updated_at = ?
          WHERE id = ? AND shop_id = ? AND version = ?`,
        f.name, f.nameKey, f.sku, f.hsn, f.unit, f.gstRateBp, f.pricePaise ?? 0, f.priceIncludesTax ? 1 : 0, f.trackSerials ? 1 : 0,
        f.lowStockMilli, f.active ? 1 : 0, now, rowId, shopId, version);
        if (r.rowsAffected !== 1) return false;
        await tx.batch([
          ...addDesigns.map((d) => [`INSERT INTO variants (public_id, shop_id, product_id, design, created_at) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT (product_id, design) DO UPDATE SET active = 1`, publicId(), shopId, rowId, d, now]),
          ...setActive.map(([vid, on]) => ['UPDATE variants SET active = ? WHERE public_id = ? AND product_id = ? AND shop_id = ?', on ? 1 : 0, vid, rowId, shopId]),
          audit,
        ]);
        return true;
      });
    },
    /** Designs by public id, with their product, for a bill or a stock change. Only this shop's rows come back. */
    async variantsByIds(shopId, ids) {
      if (!ids.length) return [];
      const rows = await db.all(`SELECT v.id AS v_id, v.public_id AS v_pid, v.design, v.stock_milli AS v_stock, v.active AS v_active, p.*
        FROM variants v JOIN products p ON p.id = v.product_id WHERE v.shop_id = ? AND v.public_id IN (${ids.map(() => '?').join(',')})`, shopId, ...ids);
      return rows.map((r) => ({ ...toProduct(r), variantRowId: Number(r.v_id), variantId: r.v_pid, design: r.design,
        variantStockMilli: Number(r.v_stock), variantActive: Number(r.v_active) === 1 }));
    },
    /** The public ids of designs and their products, by the designs' row ids. */
    async publicIdsOf(shopId, variantRowIds) {
      const ids = [...new Set(variantRowIds)]; if (!ids.length) return new Map();
      const rows = await db.all(`SELECT v.id, v.public_id AS design_id, p.public_id AS product_id FROM variants v JOIN products p ON p.id = v.product_id
        WHERE v.shop_id = ? AND v.id IN (${ids.map(() => '?').join(',')})`, shopId, ...ids);
      return new Map(rows.map((r) => [Number(r.id), { designId: r.design_id, productId: r.product_id }]));
    },
    async unitsByIds(shopId, ids) {
      if (!ids.length) return [];
      const rows = await db.all(`SELECT u.id, u.public_id, u.serial, u.status, u.variant_id, u.invoice_id, v.public_id AS variant_pid, v.design
        FROM stock_units u JOIN variants v ON v.id = u.variant_id WHERE u.shop_id = ? AND u.public_id IN (${ids.map(() => '?').join(',')})`, shopId, ...ids);
      return rows.map((r) => ({ rowId: Number(r.id), id: r.public_id, serial: r.serial, status: r.status, variantRowId: Number(r.variant_id), variantId: r.variant_pid, design: r.design, invoiceId: r.invoice_id ?? null }));
    },
    /**
     * Pieces in stock with this serial number (any capitals), or ending with it (4 characters or more): "0252" finds
     * "F 118 2GL-0252". The whole number first; one row per piece, so a number two products share is never picked silently.
     */
    async unitsBySerial(shopId, serial, { places = false } = {}) {
      const rows = await db.all(`SELECT u.public_id, u.serial, v.public_id AS variant_pid, v.design, p.public_id AS product_pid, p.name${places ? `, pl.public_id AS place_pid, pl.name AS place_name` : ''}
        FROM stock_units u JOIN variants v ON v.id = u.variant_id JOIN products p ON p.id = u.product_id${places ? ` LEFT JOIN places pl ON pl.id = ${PIECE_PLACE}` : ''}
        WHERE u.shop_id = ? AND u.status = 'in_stock' AND p.active = 1
          AND (u.serial = ? COLLATE NOCASE OR (length(?) >= 4 AND lower(u.serial) LIKE '%' || lower(?) ESCAPE '\\'))
        ORDER BY u.serial = ? COLLATE NOCASE DESC, p.name_key, u.serial LIMIT 10`, shopId, serial, serial, serial.replace(/[\\%_]/g, (c) => `\\${c}`), serial);
      return rows.map((r) => ({ unitId: r.public_id, serial: r.serial, designId: r.variant_pid, design: r.design, productId: r.product_pid, productName: r.name,
        ...(places ? { placeId: r.place_pid ?? null, placeName: r.place_name ?? null } : {}) }));
    },
    async unitsInStock(shopId, productRowId, { places = false } = {}) {
      const rows = await db.all(`SELECT u.public_id, u.serial, v.public_id AS variant_pid, v.design${places ? ', pl.public_id AS place_pid, pl.name AS place_name' : ''} FROM stock_units u JOIN variants v ON v.id = u.variant_id
        ${places ? `LEFT JOIN places pl ON pl.id = ${PIECE_PLACE}` : ''}
        WHERE u.shop_id = ? AND u.product_id = ? AND u.status = 'in_stock' ORDER BY v.design, u.serial`, shopId, productRowId);
      return rows.map((r) => ({ id: r.public_id, serial: r.serial, variantId: r.variant_pid, design: r.design, ...(places ? { placeId: r.place_pid ?? null, placeName: r.place_name ?? null } : {}) }));
    },
    /**
     * The product's pieces with these serial numbers, any capitals: { serial (as stored), status, rowId }. A piece
     * taken off stock ('removed') can come back; one in stock or sold can't be added again.
     */
    async serialsKnown(productRowId, serials) {
      if (!serials.length) return [];
      const lower = [...new Set(serials.map((s) => s.toLowerCase()))];
      return (await db.all(`SELECT id, serial, status FROM stock_units WHERE product_id = ? AND lower(serial) IN (${lower.map(() => '?').join(',')})`, productRowId, ...lower))
        .map((r) => ({ rowId: Number(r.id), serial: r.serial, status: r.status }));
    },
    lowCount: async (shopId) => Number((await db.get('SELECT COUNT(*) AS n FROM products WHERE shop_id = ? AND is_low = 1', shopId)).n),
    async lowStock(shopId, limit = 10) {
      return (await db.all('SELECT * FROM products WHERE shop_id = ? AND is_low = 1 ORDER BY stock_milli LIMIT ?', shopId, limit)).map(toProduct);
    },
    async movements(shopId, productRowId, { before = null, limit = 50 } = {}) {
      const rows = await db.all(`SELECT m.*, v.design, i.number AS invoice_number,
          r.supplier, r.bill_no
        FROM stock_movements m JOIN variants v ON v.id = m.variant_id
        LEFT JOIN invoices i ON i.id = m.invoice_id AND i.shop_id = m.shop_id
        LEFT JOIN stock_receipts r ON r.id = m.receipt_id
        WHERE m.shop_id = ? AND m.product_id = ? AND (? IS NULL OR m.id < ?) ORDER BY m.id DESC LIMIT ?`,
      shopId, productRowId, before, before, limit);
      return rows.map((r) => ({
        id: Number(r.id), at: Number(r.at), kind: r.kind, qtyMilli: Number(r.qty_milli), stockAfterMilli: Number(r.stock_after_milli),
        design: r.design, note: r.note, userName: r.user_name, invoiceId: r.invoice_id, invoiceNumber: r.invoice_number,
        supplier: r.supplier, billNo: r.bill_no, costPaise: r.cost_paise == null ? null : Number(r.cost_paise),
      }));
    },

    // ---- statements for atomic batches -------------------------------------------------------------------------
    /** Changes a design's stock and its product's total, and writes the history line: three statements. */
    stockChange({ shopId, variantRowId, productRowId, deltaMilli, kind, invoiceId = null, receiptRowSql = null, costPaise = null, note = '', userId, userName = '', now }) {
      return [
        ['UPDATE variants SET stock_milli = stock_milli + ? WHERE id = ? AND shop_id = ?', deltaMilli, variantRowId, shopId],
        ['UPDATE products SET stock_milli = stock_milli + ? WHERE id = ? AND shop_id = ?', deltaMilli, productRowId, shopId],
        [`INSERT INTO stock_movements (shop_id, product_id, variant_id, at, kind, qty_milli, stock_after_milli, invoice_id, receipt_id, cost_paise, note, user_id, user_name)
          VALUES (?, ?, ?, ?, ?, ?, (SELECT stock_milli FROM variants WHERE id = ?), ?, ${receiptRowSql ? '(SELECT id FROM stock_receipts WHERE public_id = ?)' : 'NULL'}, ?, ?, ?, ?)`,
        shopId, productRowId, variantRowId, now, kind, deltaMilli, variantRowId, invoiceId, ...(receiptRowSql ? [receiptRowSql] : []), costPaise, note, userId, userName],
      ];
    },
    /** A delivery. With a bill key (supplier + bill number + year) it gets the next part number of that bill. */
    receiptInsert: ({ receiptId, shopId, supplier, billNo, billDate, note, userId, now, billKey = null, billPart = null }) => [
      'INSERT INTO stock_receipts (public_id, shop_id, supplier, bill_no, bill_date, note, created_by, created_at, bill_key, bill_part) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      receiptId, shopId, supplier, billNo, billDate, note, userId, now, billKey, billKey ? billPart : null],
    /** place: [sql, ...args] for the piece's warehouse (only while warehouses are on; the statement is as before without it). */
    unitInsert: ({ shopId, variantRowId, productRowId, serial, now, place = null }) => (place
      ? [`INSERT INTO stock_units (public_id, shop_id, variant_id, product_id, serial, added_at, place_id) VALUES (?, ?, ?, ?, ?, ?, ${place[0]})`,
        publicId(), shopId, variantRowId, productRowId, serial, now, ...place.slice(1)]
      : ['INSERT INTO stock_units (public_id, shop_id, variant_id, product_id, serial, added_at) VALUES (?, ?, ?, ?, ?, ?)',
        publicId(), shopId, variantRowId, productRowId, serial, now]),
    /** A piece taken off stock by a correction, back in stock with its own row, so its history stays one piece's. */
    // No condition on the status: if another device put it back first, the database refuses (units_back_once) and
    // the whole delivery is undone, so the stock can't count the piece twice.
    unitBack: ({ shopId, unitRowId, variantRowId, now, place = null }) => (place
      ? [`UPDATE stock_units SET status = 'in_stock', place_id = ${place[0]}, variant_id = ?, invoice_id = NULL, added_at = ? WHERE id = ? AND shop_id = ?`,
        ...place.slice(1), variantRowId, now, unitRowId, shopId]
      : ["UPDATE stock_units SET status = 'in_stock', variant_id = ?, invoice_id = NULL, added_at = ? WHERE id = ? AND shop_id = ?",
        variantRowId, now, unitRowId, shopId]),
    unitStatus: ({ shopId, unitRowId, status, invoiceId = null }) => [
      'UPDATE stock_units SET status = ?, invoice_id = ? WHERE id = ? AND shop_id = ?', status, invoiceId, unitRowId, shopId],
    run: (statements) => db.batch(statements),
  };
}
