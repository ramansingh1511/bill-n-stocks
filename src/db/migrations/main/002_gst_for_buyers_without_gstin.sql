-- A GST-registered shop charges GST on bills to buyers without a GSTIN too. Shops with a GSTIN that were on the
-- old default (bills of supply, no tax) move to tax invoices. Saved bills are not touched. Each move is logged.
INSERT INTO audit_log (shop_id, at, user_id, user_name, action, target, detail)
  SELECT id, CAST(strftime('%s', 'now') AS INTEGER) * 1000, 0, 'System', 'non_gst_mode_changed', code,
         '{"from":"bill_of_supply","to":"tax_invoice","reason":"GST-registered shops charge GST to buyers without a GSTIN"}'
    FROM shops WHERE gstin IS NOT NULL AND gstin != '' AND non_gst_mode = 'bill_of_supply';
UPDATE shops SET non_gst_mode = 'tax_invoice', version = version + 1
 WHERE gstin IS NOT NULL AND gstin != '' AND non_gst_mode = 'bill_of_supply';
