// SQL for bills. A bill, its lines, its number, the stock it moves and the day's totals are written in ONE atomic
// batch: one round trip to the database, all or nothing.

const toInvoice = (r) => r && ({
  requestHash: r.request_hash || '', id: r.id, book: r.book, fy: r.fy, seq: Number(r.seq), number: r.number, date: r.date, kind: r.kind,
  seller: JSON.parse(r.seller), buyer: JSON.parse(r.buyer), placeOfSupply: r.place_of_supply, taxMode: r.tax_mode,
  taxablePaise: Number(r.taxable_paise), cgstPaise: Number(r.cgst_paise), sgstPaise: Number(r.sgst_paise), igstPaise: Number(r.igst_paise),
  roundOffPaise: Number(r.round_off_paise), totalPaise: Number(r.total_paise), totalQtyMilli: Number(r.total_qty_milli),
  meta: JSON.parse(r.meta), note: r.note, status: r.status, cancelReason: r.cancel_reason,
  cancelledAt: r.cancelled_at == null ? null : Number(r.cancelled_at), createdAt: Number(r.created_at),
  createdByName: r.created_by_name, customerRowId: r.customer_id == null ? null : Number(r.customer_id),
  version: r.version == null ? 1 : Number(r.version), editedAt: r.edited_at == null ? null : Number(r.edited_at), editedByName: r.edited_by_name || '',
});
const toItem = (r) => ({
  pos: Number(r.pos), productRowId: Number(r.product_id), variantRowId: Number(r.variant_id), description: r.description, design: r.design,
  hsn: r.hsn, unit: r.unit, qtyMilli: Number(r.qty_milli), ratePaise: Number(r.rate_paise), rateIncludesTax: Number(r.rate_includes_tax) === 1,
  discountBp: Number(r.discount_bp), taxablePaise: Number(r.taxable_paise), gstRateBp: Number(r.gst_rate_bp), cgstPaise: Number(r.cgst_paise),
  sgstPaise: Number(r.sgst_paise), igstPaise: Number(r.igst_paise), amountPaise: Number(r.amount_paise), serials: JSON.parse(r.serials),
  rateBeforeTaxPaise: r.rate_before_tax_paise == null ? null : Number(r.rate_before_tax_paise),
  billLine: r.bill_line == null ? null : Number(r.bill_line),
});

export function invoicesRepo(db) {
  return {
    /**
     * Statements that number and save a bill. The number comes from the shop's counter for that book and financial
     * year, raised in the same batch, so numbers are consecutive and never repeat, whichever device saves first.
     */
    saveStatements({ inv, items, shopId, prefix, letters = '', now }) {
      const counter = 'SELECT last FROM invoice_counters WHERE shop_id = ? AND book = ? AND fy = ?';
      // With the shop's own letters, the number comes from one series for every bill of the shop (book 'S:<letters>');
      // seq still counts per book, for the lists and for an older version of the app.
      const series = letters ? `S:${letters}` : inv.book;
      return [
        [`INSERT INTO invoice_counters (shop_id, book, fy, last) VALUES (?, ?, ?, 1)
          ON CONFLICT (shop_id, book, fy) DO UPDATE SET last = last + 1`, shopId, inv.book, inv.fy],
        ...(letters ? [[`INSERT INTO invoice_counters (shop_id, book, fy, last) VALUES (?, ?, ?, 1)
          ON CONFLICT (shop_id, book, fy) DO UPDATE SET last = last + 1`, shopId, series, inv.fy]] : []),
        [`INSERT INTO invoices (id, shop_id, book, fy, seq, number, date, kind, customer_id, seller, buyer, place_of_supply, tax_mode, taxable_paise,
            cgst_paise, sgst_paise, igst_paise, round_off_paise, total_paise, total_qty_milli, meta, note, client_key, created_by, created_by_name, created_at, request_hash)
          VALUES (?, ?, ?, ?, (${counter}), ? || printf('%04d', (${counter})), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        inv.id, shopId, inv.book, inv.fy, shopId, inv.book, inv.fy, `${letters || prefix}/${inv.fy}/`, shopId, series, inv.fy, inv.date, inv.kind,
        inv.customerRowId, JSON.stringify(inv.seller), JSON.stringify(inv.buyer), inv.placeOfSupply, inv.taxMode, inv.taxablePaise, inv.cgstPaise, inv.sgstPaise,
        inv.igstPaise, inv.roundOffPaise, inv.totalPaise, inv.totalQtyMilli, JSON.stringify(inv.meta), inv.note, inv.clientKey, inv.createdBy, inv.createdByName, now, inv.requestHash || ''],
        ...this.itemStatements(inv.id, items),
        this.dailyStatement({ shopId, book: inv.book, date: inv.date, sign: 1, inv }),
      ];
    },
    /** The lines of a bill, numbered from 1. */
    itemStatements(invoiceId, items) {
      const inv = { id: invoiceId };
      return [
        ...items.map((it, i) => [`INSERT INTO invoice_items (invoice_id, pos, product_id, variant_id, description, design, hsn, unit, qty_milli,
            rate_paise, rate_includes_tax, discount_bp, taxable_paise, gst_rate_bp, cgst_paise, sgst_paise, igst_paise, amount_paise, serials, rate_before_tax_paise${items.some((x) => x.billLine != null) ? ', bill_line' : ''})
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${items.some((x) => x.billLine != null) ? ', ?' : ''})`,
        inv.id, i + 1, it.productRowId, it.variantRowId, it.description, it.design, it.hsn, it.unit, it.qtyMilli, it.ratePaise,
        it.rateIncludesTax ? 1 : 0, it.discountBp, it.taxablePaise, it.gstRateBp, it.cgstPaise, it.sgstPaise, it.igstPaise, it.amountPaise,
        JSON.stringify(it.serials), it.rateBeforeTaxPaise ?? null, ...(items.some((x) => x.billLine != null) ? [it.billLine ?? null] : [])]),
      ];
    },
    /** Adds a bill to (or, with sign -1, takes it off) the day's totals. */
    dailyStatement: ({ shopId, book, date, sign, inv }) => [
      `INSERT INTO daily_totals (shop_id, book, date, invoices, taxable_paise, tax_paise, total_paise) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (shop_id, book, date) DO UPDATE SET invoices = invoices + excluded.invoices, taxable_paise = taxable_paise + excluded.taxable_paise,
         tax_paise = tax_paise + excluded.tax_paise, total_paise = total_paise + excluded.total_paise`,
      shopId, book, date, sign, sign * inv.taxablePaise, sign * (inv.cgstPaise + inv.sgstPaise + inv.igstPaise), sign * inv.totalPaise],
    /**
     * An edit, after its copy (revisionStatement) in the same batch: the same number and date, the next version, the new
     * buyer, figures and lines. Only while the bill is still the version the edit was made from.
     */
    editStatements({ shopId, inv, version, items, userName, now }) {
      return [
        ['DELETE FROM invoice_items WHERE invoice_id = ?', inv.id],
        [`UPDATE invoices SET version = version + 1, customer_id = ?, buyer = ?, place_of_supply = ?, tax_mode = ?, taxable_paise = ?, cgst_paise = ?, sgst_paise = ?,
            igst_paise = ?, round_off_paise = ?, total_paise = ?, total_qty_milli = ?, meta = ?, note = ?, edited_at = ?, edited_by_name = ?
          WHERE id = ? AND shop_id = ? AND version = ?`, inv.customerRowId, JSON.stringify(inv.buyer), inv.placeOfSupply, inv.taxMode, inv.taxablePaise, inv.cgstPaise, inv.sgstPaise,
        inv.igstPaise, inv.roundOffPaise, inv.totalPaise, inv.totalQtyMilli, JSON.stringify(inv.meta), inv.note, now, userName, inv.id, shopId, version],
        ...this.itemStatements(inv.id, items),
      ];
    },
    /** The bill as it was, kept before an edit. Refused by the database unless the bill is still this version and not cancelled. */
    revisionStatement: ({ shopId, invoiceId, version, userId, userName, reason, editKey, requestHash, before, totalBefore, totalAfter, now }) => [
      `INSERT INTO invoice_revisions (invoice_id, shop_id, version, at, user_id, user_name, reason, edit_key, request_hash, before, total_before_paise, total_after_paise)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, invoiceId, shopId, version, now, userId, userName, reason, editKey, requestHash, JSON.stringify(before), totalBefore, totalAfter],
    /** Refuses the whole batch (bill_checks: bill_changed) if the bill is no longer the version this write was worked out from. */
    sameVersion: ({ shopId, invoiceId, version }) => [
      'INSERT INTO bill_checks (x) SELECT 1 WHERE COALESCE((SELECT version FROM invoices WHERE id = ? AND shop_id = ?), -1) <> ?', invoiceId, shopId, version],
    revisions: async (shopId, invoiceId) => (await db.all('SELECT * FROM invoice_revisions WHERE shop_id = ? AND invoice_id = ? ORDER BY version', shopId, invoiceId)).map((r) => ({
      version: Number(r.version), at: Number(r.at), userName: r.user_name, reason: r.reason, before: JSON.parse(r.before),
      totalBeforePaise: Number(r.total_before_paise), totalAfterPaise: Number(r.total_after_paise) })),
    revisionByKey: async (shopId, key) => { const r = await db.get('SELECT invoice_id, request_hash, version FROM invoice_revisions WHERE shop_id = ? AND edit_key = ?', shopId, key); return r ? { invoiceId: r.invoice_id, requestHash: r.request_hash, version: Number(r.version) } : null; },
    numberStatement: (id) => ['SELECT number FROM invoices WHERE id = ?', id],
    cancelStatement: ({ shopId, id, reason, userId, now }) => [
      "UPDATE invoices SET status = 'cancelled', cancel_reason = ?, cancelled_at = ?, cancelled_by = ? WHERE id = ? AND shop_id = ?",
      reason, now, userId, id, shopId],
    run: (statements) => db.batch(statements),

    findByClientKey: async (shopId, key) => toInvoice(await db.get('SELECT * FROM invoices WHERE shop_id = ? AND client_key = ?', shopId, key)),
    /** A bill with its lines, only if it belongs to the shop. Two queries side by side. */
    async get(shopId, id) {
      const [r, items] = await Promise.all([
        db.get('SELECT * FROM invoices WHERE id = ? AND shop_id = ?', id, shopId),
        db.all('SELECT it.* FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id WHERE it.invoice_id = ? AND i.shop_id = ? ORDER BY it.pos', id, shopId),
      ]);
      if (!r) return null;
      return { ...toInvoice(r), items: items.map(toItem) };
    },
    /** One page of a book, newest first, through the (shop_id, book, date, seq) index. */
    async list(shopId, book, { from, to, status = '', q = '', before = null, limit = 50, ids = null }) {
      const only = ids ? ` AND id IN (${ids.slice(0, 1000).map(() => '?').join(',')})` : '';
      const rows = await db.all(`SELECT * FROM invoices WHERE shop_id = ? AND book = ? AND date BETWEEN ? AND ?
        AND (? = '' OR status = ?) AND (? IS NULL OR (date || printf('%08d', seq)) < ?)${only}
        ORDER BY date DESC, seq DESC LIMIT ?`, shopId, book, from, to, status, status, before, before, ...(ids ? ids.slice(0, 1000) : []), q ? 2000 : limit);
      let out = rows.map(toInvoice);
      if (q) { // number or buyer name, within the dates asked for
        const k = q.toLowerCase();
        out = out.filter((i) => i.number.toLowerCase().includes(k) || String(i.buyer.name || '').toLowerCase().includes(k)).slice(0, limit);
      }
      return out;
    },
    async daily(shopId, date) {
      const rows = await db.all('SELECT * FROM daily_totals WHERE shop_id = ? AND date = ?', shopId, date);
      return Object.fromEntries(rows.map((r) => [r.book, { invoices: Number(r.invoices), taxablePaise: Number(r.taxable_paise), taxPaise: Number(r.tax_paise), totalPaise: Number(r.total_paise) }]));
    },
    async recent(shopId, limit = 6) {
      return (await db.all('SELECT * FROM invoices WHERE shop_id = ? ORDER BY created_at DESC LIMIT ?', shopId, limit)).map(toInvoice);
    },
    async counts(shopId) {
      return Object.fromEntries((await db.all('SELECT book, COUNT(*) AS n FROM invoices WHERE shop_id = ? GROUP BY book', shopId))
        .map((r) => [r.book, Number(r.n)]));
    },
    /** Saved GST bills between two dates with their lines, for the GSTR-1 export. */
    async forExport(shopId, book, from, to) {
      const [inv, items] = await Promise.all([
        db.all(`SELECT * FROM invoices WHERE shop_id = ? AND book = ? AND date BETWEEN ? AND ? AND status = 'saved' ORDER BY date, seq`, shopId, book, from, to),
        db.all(`SELECT it.* FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id
          WHERE i.shop_id = ? AND i.book = ? AND i.date BETWEEN ? AND ? AND i.status = 'saved' ORDER BY it.invoice_id, it.pos`, shopId, book, from, to),
      ]);
      const by = new Map(inv.map((r) => [r.id, { ...toInvoice(r), items: [] }]));
      for (const it of items) by.get(it.invoice_id)?.items.push(toItem(it));
      return [...by.values()];
    },
  };
}
