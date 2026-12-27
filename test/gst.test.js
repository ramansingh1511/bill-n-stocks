import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeInvoice, formatPaise, numberToWords, parseQty, parseRupees, rupeesInWords, taxModeFor, billTitle } from '../shared/gst.js';
import { checkGstin, gstinCheckChar } from '../shared/validate.js';
import { dayOf, financialYear } from '../shared/dates.js';

test('money: Indian grouping, parsing, words', () => {
  assert.equal(formatPaise(11050030), '1,10,500.30');
  assert.equal(formatPaise(13039000, { symbol: true }), '₹1,30,390.00');
  assert.equal(formatPaise(-1), '−0.01');
  assert.equal(parseRupees('1,250.5'), 125050);
  assert.equal(parseRupees('12.345'), null);
  assert.equal(parseRupees('-5'), null);
  assert.equal(parseQty('2.5'), 2500);
  assert.equal(parseQty('0'), null);
  assert.equal(numberToWords(130390), 'One Lakh Thirty Thousand Three Hundred Ninety');
  assert.equal(numberToWords(10_00_00_000), 'Ten Crore');
  assert.equal(rupeesInWords(1234567), 'Indian Rupees Twelve Thousand Three Hundred Forty Five and Sixty Seven paise Only');
});

test('tax: a line\'s tax rounds per line; totals round to the rupee with the round-off shown', () => {
  const r = computeInvoice([{ qtyMilli: 1000, ratePaise: 33333, gstRateBp: 1800, hsn: '1' }], 'intra');
  assert.equal(r.cgstPaise, 3000); assert.equal(r.sgstPaise, 3000);
  assert.equal(r.totalPaise, 39300); assert.equal(r.roundOffPaise, -33);
  assert.equal(computeInvoice([{ qtyMilli: 1000, ratePaise: 100, gstRateBp: 1800 }], 'none').totalPaise, 100);
  assert.equal(taxModeFor({ book: 'gst', shopStateCode: '23', placeOfSupplyCode: '24' }), 'inter');
  assert.equal(taxModeFor({ book: 'ng', nonGstMode: 'bill_of_supply', shopStateCode: '23', placeOfSupplyCode: '23' }), 'none');
  assert.equal(taxModeFor({ book: 'ng', nonGstMode: 'tax_invoice', shopStateCode: '23', placeOfSupplyCode: '23' }), 'intra');
  assert.equal(taxModeFor({ book: 'ng', nonGstMode: 'tax_invoice', shopStateCode: '23', placeOfSupplyCode: '27' }), 'inter');
  assert.equal(taxModeFor({ book: 'ng', nonGstMode: 'tax_invoice', shopHasGstin: false, shopStateCode: '23', placeOfSupplyCode: '23' }), 'none');
  assert.equal(billTitle({ taxMode: 'intra', sellerGstin: 'x' }), 'GST INVOICE');
  assert.equal(billTitle({ taxMode: 'none', sellerGstin: 'x' }), 'BILL OF SUPPLY');
  assert.equal(billTitle({ taxMode: 'none', sellerGstin: null }), 'BILL');
});

test('GSTIN: format, state code and check character', () => {
  assert.equal(gstinCheckChar('27AAPFU0939F1Z'), 'V'); // a published sample GSTIN, 27AAPFU0939F1ZV
  assert.equal(checkGstin('27AAPFU0939F1ZV'), null);
  assert.match(checkGstin('27AAPFU0939F1ZW'), /last character should be V for this GSTIN, not W/);
  assert.match(checkGstin('99AAPFU0939F1ZV'), /state code/);
  assert.match(checkGstin('27AAPFU0939F1Z'), /15 characters; this has 14/);
});

test('dates: India day and financial year', () => {
  assert.equal(dayOf(Date.UTC(2026, 2, 31, 19, 0)), '2026-04-01'); // 00:30 in India
  assert.equal(financialYear('2026-04-01'), '26-27');
  assert.equal(financialYear('2027-03-31'), '26-27');
  assert.equal(financialYear('2099-12-31'), '99-00');
});
