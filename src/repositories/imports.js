import { publicId } from '../lib/ids.js';

// SQL for stock from a file: earlier deliveries with the same rows or the same supplier bill, what a supplier's
// wording meant last time, and the statements of one import, which go into a single atomic batch.

const toReceipt = (r) => ({
  id: r.public_id, supplier: r.supplier, billNo: r.bill_no, billDate: r.bill_date, savedAt: Number(r.created_at),
  byName: r.by_name || '', rowsKey: r.rows_key, billKey: r.bill_key, pieces: Number(r.pieces || 0) / 1000, lines: Number(r.lines || 0),
});

const variantSel = '(SELECT v.id FROM variants v JOIN products p ON p.id = v.product_id WHERE p.public_id = ? AND v.design = ? AND v.shop_id = ?)';
const productSel = '(SELECT id FROM products WHERE public_id = ? AND shop_id = ?)';

export function importsRepo(db) {
  return {
    /**
     * Deliveries with these rows, or this supplier bill. Older deliveries (and typed ones saved before this change)
     * have no marks, so a bill is also looked for by its bill number, and its supplier compared by the caller.
     */
    async repeats(shopId, { rowsKey, billKey, billNoKey }) {
      const rows = await db.all(`SELECT r.public_id, r.supplier, r.bill_no, r.bill_date, r.created_at, r.rows_key, r.bill_key,
          (SELECT m.user_name FROM stock_movements m WHERE m.receipt_id = r.id ORDER BY m.id LIMIT 1) AS by_name,
          (SELECT SUM(m.qty_milli) FROM stock_movements m WHERE m.receipt_id = r.id) AS pieces,
          (SELECT COUNT(*) FROM stock_movements m WHERE m.receipt_id = r.id) AS lines
        FROM stock_receipts r
        WHERE r.shop_id = ? AND ((? <> '' AND r.rows_key = ?) OR (? <> '' AND r.bill_key = ?)
          OR (? <> '' AND r.bill_key IS NULL AND lower(replace(r.bill_no, ' ', '')) = ?))
        ORDER BY r.id LIMIT 50`,
      shopId, rowsKey || '', rowsKey || '', billKey || '', billKey || '', billNoKey || '', billNoKey || '');
      return rows.map(toReceipt);
    },
    /** The next part numbers for these marks, read now and saved as they are, so two saves at once can't both go in. */
    async nextParts(shopId, { rowsKey, billKey }) {
      const r = await db.get(`SELECT (SELECT COALESCE(MAX(rows_part), 0) + 1 FROM stock_receipts WHERE shop_id = ? AND rows_key = ?) AS rows_part,
        (SELECT COALESCE(MAX(bill_part), 0) + 1 FROM stock_receipts WHERE shop_id = ? AND bill_key = ?) AS bill_part`, shopId, rowsKey || '', shopId, billKey || '');
      return { rows: Number(r.rows_part), bill: Number(r.bill_part) };
    },
    async remembered(shopId, supplierKey) {
      if (!supplierKey) return [];
      return (await db.all('SELECT product_key, design_key, product_id, design_id FROM import_matches WHERE shop_id = ? AND supplier_key = ?', shopId, supplierKey))
        .map((r) => ({ productKey: r.product_key, designKey: r.design_key, productId: r.product_id, designId: r.design_id }));
    },
    /** Pieces with any of these serial numbers, any capitals, with their product. */
    async serials(shopId, serials) {
      if (!serials.length) return [];
      const lower = [...new Set(serials.map((s) => s.toLowerCase()))];
      const out = [];
      for (let i = 0; i < lower.length; i += 200) {
        const part = lower.slice(i, i + 200);
        out.push(...(await db.all(`SELECT u.id, u.serial, u.status, p.public_id AS product_id, p.name FROM stock_units u JOIN products p ON p.id = u.product_id
          WHERE u.shop_id = ? AND lower(u.serial) IN (${part.map(() => '?').join(',')})`, shopId, ...part)));
      }
      return out.map((r) => ({ rowId: Number(r.id), serial: r.serial, status: r.status, productId: r.product_id, productName: r.name }));
    },

    // ---- statements for the one batch ------------------------------------------------------------------------
    /** A new product; without a sale price it has "no price yet" (not 0), and New bill asks for one on the line. */
    newProduct: ({ shopId, pid, f, now }) => [`INSERT INTO products (public_id, shop_id, name, name_key, sku, hsn, unit, gst_rate_bp, price_paise, price_set,
        price_includes_tax, track_serials, low_stock_milli, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    pid, shopId, f.name, f.name.toLowerCase(), f.hsn, f.unit, f.gstRateBp, f.pricePaise ?? 0, f.pricePaise == null ? 0 : 1, f.priceIncludesTax ? 1 : 0, f.trackSerials ? 1 : 0, now, now],
    switchOnProduct: ({ shopId, pid, now }) => ['UPDATE products SET active = 1, version = version + 1, updated_at = ? WHERE public_id = ? AND shop_id = ?', now, pid, shopId],
    /** A design, new or switched off, made ready to take stock: one design per name, whatever its capitals (matched before). */
    design: ({ shopId, pid, design, now }) => [`INSERT INTO variants (public_id, shop_id, product_id, design, created_at) VALUES (?, ?, ${productSel}, ?, ?)
        ON CONFLICT (product_id, design) DO UPDATE SET active = 1`, publicId(), shopId, pid, shopId, design, now],
    receipt: ({ receiptId, shopId, supplier, billNo, billDate, note, userId, now, rowsKey, rowsPart, billKey, billPart }) => [
      `INSERT INTO stock_receipts (public_id, shop_id, supplier, bill_no, bill_date, note, created_by, created_at, rows_key, rows_part, bill_key, bill_part)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      receiptId, shopId, supplier, billNo, billDate, note, userId, now, rowsKey, rowsKey ? rowsPart : null, billKey, billKey ? billPart : null],
    /** Stock of a design found by its product's public id and its name: it may have been made in this same batch. */
    stockIn({ shopId, pid, design, qtyMilli, receiptId, costPaise, userId, userName, now }) {
      return [
        [`UPDATE variants SET stock_milli = stock_milli + ? WHERE id = ${variantSel}`, qtyMilli, pid, design, shopId],
        ['UPDATE products SET stock_milli = stock_milli + ? WHERE public_id = ? AND shop_id = ?', qtyMilli, pid, shopId],
        [`INSERT INTO stock_movements (shop_id, product_id, variant_id, at, kind, qty_milli, stock_after_milli, receipt_id, cost_paise, note, user_id, user_name)
          VALUES (?, ${productSel}, ${variantSel}, ?, 'purchase', ?, (SELECT stock_milli FROM variants WHERE id = ${variantSel}),
            (SELECT id FROM stock_receipts WHERE public_id = ?), ?, '', ?, ?)`,
        shopId, pid, shopId, pid, design, shopId, now, qtyMilli, pid, design, shopId, receiptId, costPaise, userId, userName],
      ];
    },
    // place: [sql, ...args] for the piece's warehouse, only while warehouses are on (the statement is as before without it).
    unitIn: ({ shopId, pid, design, serial, now, place = null }) => (place
      ? [`INSERT INTO stock_units (public_id, shop_id, variant_id, product_id, serial, added_at, place_id)
        VALUES (?, ?, ${variantSel}, ${productSel}, ?, ?, ${place[0]})`, publicId(), shopId, pid, design, shopId, pid, shopId, serial, now, ...place.slice(1)]
      : [`INSERT INTO stock_units (public_id, shop_id, variant_id, product_id, serial, added_at)
        VALUES (?, ?, ${variantSel}, ${productSel}, ?, ?)`, publicId(), shopId, pid, design, shopId, pid, shopId, serial, now]),
    /** A piece taken off stock by a correction comes back as the same piece (the database refuses it twice). */
    unitBack: ({ shopId, unitRowId, pid, design, now, place = null }) => (place
      ? [`UPDATE stock_units SET status = 'in_stock', place_id = ${place[0]}, variant_id = ${variantSel}, invoice_id = NULL, added_at = ?
        WHERE id = ? AND shop_id = ?`, ...place.slice(1), pid, design, shopId, now, unitRowId, shopId]
      : [`UPDATE stock_units SET status = 'in_stock', variant_id = ${variantSel}, invoice_id = NULL, added_at = ?
        WHERE id = ? AND shop_id = ?`, pid, design, shopId, now, unitRowId, shopId]),
    remember: ({ shopId, supplierKey, productKey, designKey = '', productId, designId = null, now }) => [`INSERT INTO import_matches
        (shop_id, supplier_key, product_key, design_key, product_id, design_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (shop_id, supplier_key, product_key, design_key) DO UPDATE SET product_id = excluded.product_id, design_id = excluded.design_id, updated_at = excluded.updated_at`,
    shopId, supplierKey, productKey, designKey, productId, designId, now],
    run: (statements) => db.batch(statements),
  };
}
