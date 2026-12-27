// Each screen at phone, tablet and laptop width: nothing sticks out sideways, and on a phone everything can be tapped.
// The screenshots are also looked at by a person (or by Claude) before the case is called a Pass.
import { add, fail, setArea } from '../lib/cases.js';
import { bworld } from '../lib/bworld.js';
import { LAPTOP, PHONE, device, layout } from '../lib/browser.js';

let shop; let ids;
const get = () => (shop ||= (async () => {
  const w = await bworld(); const a = await w.product({ name: 'Atta Chakki Classic 200 with stainless steel hopper', price: '1234567.89', stock: 9, designs: ['Blue Star', 'Amber Gold'], lowStock: '50' });
  const m = await w.product({ name: 'Mill', price: '15000', stock: 3, trackSerials: true }); for (let i = 0; i < 6; i++) await w.product({ name: `Household item ${i}`, stock: 1, lowStock: '5' });
  const c = await w.customer({ name: 'Shree Balaji Electricals and Hardware Stores' }); await w.customer({ book: 'ng', name: 'राम कुमार शर्मा', gstin: '' });
  const g = (await w.bill([[a, 3], [a, 1, { design: 1 }]], { book: 'gst', customerId: c.id })).body.invoice; await w.bill([[a, 1]]); const x = (await w.bill([[a, 1]])).body.invoice; await w.owner.post(`/api/invoices/${x.id}/cancel`, { reason: 'Wrong customer' });
  ids = { g: g.id, a: a.id, m: m.id }; return w;
})());
export const close = async () => { if (shop) await (await shop).close(); };
const S = [['Dashboard', '', () => 'dashboard'], ['New bill', 'a line picked', () => 'new?book=gst', async (d) => { await d.page.getByRole('combobox', { name: 'Line 1 product' }).click(); await d.page.waitForTimeout(1200); await d.page.evaluate(() => document.activeElement.scrollIntoView({ block: 'start' })); await d.page.waitForTimeout(500); await d.page.keyboard.type('atta'); await d.page.waitForTimeout(400); await d.page.getByRole('option').filter({ hasText: 'Atta' }).first().click(); await d.page.getByLabel('Line 1 design').selectOption({ index: 1 }); }], ['Saved bill', '', () => `bill/${ids.g}?saved=1`], ['Bills', '', () => 'bills'], ['Customers', 'the form open', () => 'customers', (d) => d.page.getByRole('button', { name: 'Edit' }).first().click()], ['Stock', 'Add stock open', () => 'stock?do=add'], ['Correct stock', '', () => `stock?do=fix&product=${ids.m}`], ['Product history', '', () => `product/${ids.a}`], ['Products', 'the form open', () => 'products', (d) => d.page.getByRole('button', { name: 'Edit' }).first().click()], ['Settings', '', () => 'settings'], ['Change password', '', () => 'password'], ['Shops (administrator)', 'Manage open', () => 'shops', (d) => d.page.getByRole('link', { name: 'Manage' }).click()]];
setArea('Phone, tablet and laptop screens');
let n = 0; const tap = new Set(); const spill = new Set(); let measured = 0;
for (const [where, size] of [['phone, 360 wide', PHONE], ['tablet, 768 wide', { width: 768, height: 1024 }], ['laptop, 1366 wide', LAPTOP]]) {
  for (const [name, extra, hash, act] of S) {
    n += 1; const id = `LAY-${String(n).padStart(2, '0')}`; const phone = size === PHONE;
    add(id, 'edge', 'Medium', `${name} on a ${where}`, `A shop with long names, seven-figure amounts and bills.${extra ? ` The screen with ${extra}.` : ''}`, [`Open ${name} on a ${where}.`, 'Scroll down and look for anything cut off or sticking out.'], `Nothing sticks out sideways.`, async () => {
      const w0 = await get(); const d = await device(w0.srv.base, { size, touch: phone }); await d.signIn(name.startsWith('Shops') ? 'admin' : 'owner1'); await d.go(hash()); await d.page.waitForTimeout(700); if (act) { await act(d); await d.page.waitForTimeout(400); }
      const r = await layout(d.page); measured += 1; await d.shot(`${id}-${name.split(' ')[0].toLowerCase()}-${size.width}`, true); const bad = [];
      if (r.sideways > 1 || r.out.length) bad.push(`sticks out by ${r.sideways}: ${r.out.join('; ')}`); if (r.cut.length) bad.push(`cut off: ${r.cut.join('; ')}`); if (phone) for (const x of r.small) tap.add(x); for (const x of r.spill) spill.add(`${where.split(',')[0]}, ${name}: ${x}`); if (d.errors.length) bad.push(d.errors[0]); if (bad.length) fail(bad.join('. ')); return 'Nothing sticks out; no browser errors.';
    });
  }
}
// These two look back at what the 36 cases above measured, so they need the whole group to run in one go.
add('LAY-37', 'edge', 'Low', 'Buttons and boxes on a phone are big enough for a finger', 'The 12 phone screens above.', ['On each phone screen, look for buttons and boxes that are hard to hit with a thumb.'], 'Every button and box is at least 40 dots high.', async () => { if (measured < 36) fail(`Only ${measured} screens measured`); if (tap.size) fail(`Too small: ${[...tap].slice(0, 12).join('; ')}`); return 'All 40 or more.'; });
add('LAY-38', 'edge', 'Low', 'Long names and big amounts stay inside their cards and buttons', 'The 36 screens above; sales of more than 10 lakh and a product with a long name.', ['On each screen, look for text running over the edge of a card or a button.'], 'Text wraps or shrinks; nothing runs over an edge.', async () => { if (measured < 36) fail(`Only ${measured} screens measured`); if (spill.size) fail([...spill].slice(0, 10).join('. ')); return 'Everything fits.'; });
