import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { activityText } from '../client/src/activity.js';
import { FLAG_DEFAULTS } from '../src/repositories/shops.js';
import { NEW_PW, addProduct, openShop, startServer } from './helpers.js';
import { openPage } from './ui-harness.js';
import { FAKE, startMeta } from './meta-standin.js';

const plain = (t) => `${t.who} ${t.what} ${t.target}${t.note ? `: ${t.note}` : ''}`;
const codeWord = /\b[a-z]+_[a-z_]+\b/;

test('every activity the server records reads as plain words, switches by their names', () => {
  // Every action written anywhere in the server, found in the code itself, so a new one can't slip through.
  const src = [];
  const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (p.endsWith('.js') || p.endsWith('.sql')) src.push(fs.readFileSync(p, 'utf8')); } };
  walk(new URL('../src', import.meta.url).pathname);
  const actions = new Set();
  for (const s of src) {
    for (const m of s.matchAll(/action: (?:old \? )?'([a-z_]+)'(?: : '([a-z_]+)')?/g)) { actions.add(m[1]); if (m[2]) actions.add(m[2]); }
    for (const m of s.matchAll(/'System', '([a-z_]+)'/g)) actions.add(m[1]);
  }
  for (const kind of ['correction', 'damaged']) actions.add(`stock_${kind}`);
  assert.ok(actions.size >= 15, [...actions].join());
  for (const a of actions) {
    const line = plain(activityText({ action: a, userName: 'Ravi', target: 'Atta Chakki', detail: { on: true, enabled: false, reason: 'Recount' } }));
    assert.ok(!codeWord.test(line), `${a}: ${line}`);
  }
  for (const k of Object.keys(FLAG_DEFAULTS)) {
    const line = plain(activityText({ action: 'flag_changed', userName: 'Ravi', target: k, detail: { on: true } }));
    assert.ok(!codeWord.test(line), line);
  }
  assert.equal(plain(activityText({ action: 'flag_changed', userName: 'Ravi', target: 'staff_see_costs', detail: { on: false } })), 'Ravi switched off Staff see purchase costs');
  assert.equal(plain(activityText({ action: 'whatsapp_options', userName: 'Ravi', target: '+91 90000 00001', detail: { enabled: false } })), 'Ravi switched sending bills on WhatsApp off for +91 90000 00001');
  assert.equal(plain(activityText({ action: 'some_new_thing', userName: 'Ravi', target: 'x' })), 'Ravi some new thing x');
});

test('screens: the Activity list in Settings shows WhatsApp and switch changes in plain words', async () => {
  const meta = await startMeta();
  const srv = await startServer({ env: { WHATSAPP_API_BASE: meta.base } });
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Plain Item', designs: [], stock: 2 });
    await owner.put('/api/shop/whatsapp', { phoneNumberId: FAKE.phoneNumberId, wabaId: FAKE.wabaId, accessToken: FAKE.token, appSecret: FAKE.appSecret, pin: '123456' });
    await owner.patch('/api/shop/whatsapp', { sendByDefault: true });
    await owner.put('/api/shop/flags/staff_see_costs', { on: true });
    await owner.post('/api/shop/whatsapp/disconnect', {});
    page = await openPage(srv.base);
    await page.waitText('Sign in');
    await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in');
    await page.waitText('Today');
    await page.go('#settings');
    await page.waitText('connected WhatsApp number');
    const list = page.doc.querySelector('section h2 + *') && [...page.doc.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent === 'Activity').textContent;
    for (const want of ['connected WhatsApp number +91 90000 00001', 'switched "Send on WhatsApp" ticked on new bills on for', 'switched on Staff see purchase costs', 'disconnected WhatsApp number', 'added product Plain Item']) {
      assert.ok(list.includes(want), `${want} in: ${list}`);
    }
    assert.ok(!codeWord.test(list), list);
  } finally { page?.close(); await srv.close(); await meta.close(); }
});
