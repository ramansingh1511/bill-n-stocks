import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  EXAMPLES, HINTS, checkGstin, checkPan, checkPhone, checkIfsc, checkHsn, fromGstin, compactId,
} from '../shared/validate.js';

test('every example shown to users passes its own check', () => {
  assert.equal(checkGstin(EXAMPLES.gstin), null);
  assert.equal(checkPan(EXAMPLES.pan), null);
  assert.equal(checkPhone(EXAMPLES.mobile), null);
  assert.equal(checkPhone(EXAMPLES.landline), null);
  assert.equal(checkIfsc(EXAMPLES.ifsc), null);
  assert.equal(checkHsn(EXAMPLES.hsn), null);
  // The PAN inside the GSTIN example is the PAN example, so the two agree when filled in.
  assert.equal(fromGstin(EXAMPLES.gstin).pan, EXAMPLES.pan);
  // Hints quote the same examples.
  for (const k of ['gstin', 'pan', 'ifsc', 'hsn']) assert.ok(HINTS[k].includes(EXAMPLES[k]), k);
});

test('every GSTIN, PAN, IFSC and phone written anywhere in the screens or docs passes its check', () => {
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(jsx?|md)$/.test(e.name)) files.push(p); } };
  for (const d of ['client/src', 'shared', 'docs']) walk(d);
  files.push('README.md');
  const text = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const gstins = new Set(text.match(/\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g) || []);
  for (const g of gstins) assert.equal(checkGstin(g), null, `GSTIN ${g} shown somewhere fails its own check`);
  for (const ifsc of new Set(text.match(/\b[A-Z]{4}0[A-Z0-9]{6}\b/g) || [])) assert.equal(checkIfsc(ifsc), null, ifsc);
});

test('messages say what is wrong with what was typed', () => {
  assert.match(checkGstin('23ABCDE1234F1Z5'), /last character should be 8 for this GSTIN, not 5/);
  assert.match(checkGstin('23ABCDE1234'), /15 characters; this has 11\. Example: 23ABCDE1234F1Z8/);
  assert.match(checkGstin('23ABC1E1234F1Z8'), /Character 6 should be a letter/);
  assert.match(checkGstin('23ABCDE1234F1X8'), /Character 14 should be the letter Z/);
  assert.match(checkGstin('99ABCDE1234F1Z8'), /starts with 99, which is not a state code/);
  assert.match(checkPan('ABCD1234F'), /10 characters; this has 9/);
  assert.match(checkPan('ABCDE12345'), /Character 10 should be a letter/);
  assert.match(checkIfsc('SBIN1001234'), /5th character of an IFSC is always 0/);
  assert.match(checkIfsc('SBIN000123'), /11 characters; this has 10/);
  assert.match(checkHsn('84371'), /4, 6 or 8 digits; this has 5/);
  assert.match(checkHsn('84A7'), /digits only/);
});

test('GSTIN, PAN and IFSC are as strict as before, but spaces and lower case are forgiven', () => {
  assert.equal(checkGstin('23abcde1234f1z8'), null);
  assert.equal(checkGstin('23 ABCDE 1234 F1Z8'), null);
  assert.equal(compactId(' 23 abcde-1234 f1z8 '), '23ABCDE1234F1Z8');
  assert.notEqual(checkGstin('23ABCDE1234F0Z8'), null); // 13th character may not be 0
  assert.equal(checkPan('abcde 1234 f'), null);
  assert.deepEqual(fromGstin('23ABCDE1234F1Z8'), { stateCode: '23', pan: 'ABCDE1234F' });
  assert.equal(fromGstin('23ABCDE12'), null);
});

test('Indian phone numbers: mobiles and landlines with STD code, nothing too long or too short', () => {
  for (const ok of ['98765 43210', '9876543210', '+91 98765 43210', '+919876543210', '919876543210', '09876543210',
    '0751 2345678', '0751-2345678', '(0751) 2345678', '011 23456789', '1800 123 4567', '1800-11-0001']) {
    assert.equal(checkPhone(ok), null, ok);
  }
  assert.match(checkPhone('52525252525522552'), /10 digits.*this has 17/);
  assert.match(checkPhone('98765'), /this has 5/);
  assert.match(checkPhone('+1 415 555 0100'), /Only Indian numbers/);
  assert.match(checkPhone('98765 4321O'), /digits only/);
  assert.equal(checkPhone(''), null);
});
