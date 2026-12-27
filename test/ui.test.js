import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GOOD_PW, NEW_PW, addCustomer, addProduct, openShop, startServer } from './helpers.js';
import { openPage } from './ui-harness.js';

test('screens: the admin opens a shop; the owner signs in, adds a product with designs, adds stock and makes a GST bill', async () => {
  const srv = await startServer();
  let page;
  try {
    // Admin: sign in, choose a password, add a shop with its owner and database.
    page = await openPage(srv.base);
    await page.waitText('Sign in');
    await page.fill('Username', 'admin'); await page.fill('Password', GOOD_PW);
    await page.click('Sign in');
    await page.waitText('No shops yet');
    await page.click('Add shop');
    await page.fill('Shop name', 'Gwalior Appliances');
    await page.select('State', 'Madhya Pradesh');
    await page.fill("Owner's name", 'Ramesh');
    await page.fill('Username', 'ramesh');
    await page.fill('Temporary password', GOOD_PW);
    await page.fill('Database URL', srv.shopDbUrl());
    await page.fill('Database token', 'local');
    await page.fill('GSTIN', '23AAACG1234A1Z' + (await import('../shared/validate.js')).gstinCheckChar('23AAACG1234A1Z'));
    await page.click('Save shop');
    await page.waitText('Working');
    assert.ok(page.text().includes('Gwalior Appliances'));
    await page.click('Sign out');
    await page.answer('Sign out');
    await page.waitText('Billing and stock, on every counter device');

    // Owner: first login forces a new password.
    await page.fill('Username', 'ramesh'); await page.fill('Password', GOOD_PW); await page.click('Sign in');
    await page.waitText('Choose your own password');
    await page.fill('Temporary password', GOOD_PW); await page.fill('New password', NEW_PW); await page.fill('New password again', NEW_PW);
    await page.click('Save password');
    await page.waitText('No bills yet');

    // Products: add one with two designs.
    await page.go('#products');
    await page.waitText('No products yet');
    await page.click('Add your first product');
    await page.fill('Product name', 'Atta Chakki Classic 200');
    await page.fill('HSN code', '8437');
    await page.select('GST rate', '18%');
    await page.fill('Sale price (₹)', '10450.00');
    await page.waitText('Customer pays ₹12,331.00 for each No.: ₹10,450.00 + 18% GST ₹1,881.00.');
    await page.fill('Warn me below (optional)', '2');
    await page.fill('Designs or colours (optional)', 'Blue Star\nGold Leaf');
    await page.click('Save product');
    await page.waitFor(() => page.doc.querySelector('table tbody tr'), 'product row');
    assert.ok(page.text().includes('Blue Star, Gold Leaf'));
    await page.waitText('is saved and shows in New bill');

    // Stock: straight from the saved product, with the product already picked.
    await page.click('Add its stock now');
    await page.waitText('Add stock received');
    assert.equal(page.value('Line 1 product'), 'Atta Chakki Classic 200', 'the saved product is already picked');
    await page.fill('Supplier (optional)', 'Maker Ltd');
    await page.select('Line 1 design', 'Blue Star');
    await page.fill('Line 1 quantity', '5');
    await page.click('Save stock');
    await page.waitText('Saved. Added');
    await page.waitFor(() => page.text().includes('Blue Star 5'), 'stock shown');

    // A GST bill to a customer added from the bill screen.
    await page.go('#new?book=gst');
    await page.waitText('New bill');
    await page.click('Add new customer');
    await page.fill('Name', 'Sharma Traders');
    await page.fill('GSTIN', '24AACCM9902E1Z' + (await import('../shared/validate.js')).gstinCheckChar('24AACCM9902E1Z'));
    await page.click('Save customer');
    await page.waitText('Change');
    await page.select('Line 1 product', 'Atta Chakki Classic 200');
    await page.select('Line 1 design', 'Blue Star');
    await page.fill('Line 1 quantity', '2');
    await page.waitText('IGST');
    await page.click('Save bill');
    await page.waitText('GST/26-27/0001');
    await page.waitText('IGST Collected on Sales');
    assert.ok(page.text().includes('Indian Rupees Twenty Four Thousand Six Hundred Sixty Two Only'), page.text().slice(0, 2000));
    await page.click('Print or save as PDF');
    assert.equal(page.w.__printed, true);

    // Stock went down on the product's history page.
    await page.go('#stock');
    await page.waitFor(() => page.text().includes('Blue Star 3'), 'stock after sale');
  } finally { page?.close(); await srv.close(); }
});

test('screens: an over-sell is stopped with the product named, and the bills list filters by book', async () => {
  const srv = await startServer();
  let page;
  try {
    const { openShop } = await import('./helpers.js');
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { stock: 1, designs: [] });
    await addCustomer(owner);
    page = await openPage(srv.base);
    await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in');
    await page.waitText('Today');
    await page.go('#new?book=ng');
    await page.waitText('Customer without GSTIN');
    await page.select('Line 1 product', p.name);
    await page.fill('Line 1 quantity', '3');
    await page.waitText('Only 1 in stock');
    await page.click('Save bill');
    await page.waitText('Atta Chakki Classic 200: line 1 asks for 3, but only 1 is in stock.');
    await page.fill('Line 1 quantity', '1');
    await page.click('Save bill');
    await page.waitText('NG/26-27/0001');
    assert.ok(page.text().includes('GST INVOICE'), 'a registered shop bills a customer without GSTIN with GST');
    await page.go('#bills');
    await page.waitText('No bills in these dates');
    await page.click('Customers without GSTIN');
    await page.waitText('NG/26-27/0001');
  } finally { page?.close(); await srv.close(); }
});

test('screens: form messages say what is wrong, update as the field is fixed, and the shop panel can be hidden', async () => {
  const srv = await startServer();
  let page;
  try {
    page = await openPage(srv.base);
    await page.waitText('Sign in');
    await page.fill('Username', 'admin'); await page.fill('Password', GOOD_PW);
    await page.click('Sign in');
    await page.waitText('No shops yet');
    await page.click('Add shop');
    await page.waitText('Add a shop');
    // A hint with a valid example shows before anything is typed.
    assert.ok(page.text().includes('like 23ABCDE1234F1Z8'));

    // The old example with a wrong last character: a clear message when the field is left.
    await page.fill('GSTIN', '23ABCDE1234F1Z5');
    await page.blur('GSTIN');
    await page.waitText('The last character should be 8 for this GSTIN, not 5');
    // Fixing it clears the message straight away and fills in the state and PAN.
    await page.fill('GSTIN', '23ABCDE1234F1Z8');
    await page.waitFor(() => !page.text().includes('last character should be'), 'GSTIN message cleared');
    assert.equal(page.value('PAN'), 'ABCDE1234F');
    assert.equal(page.value('State'), '23');

    await page.fill('Phone', '52525252525522552');
    await page.blur('Phone');
    await page.waitText('this has 17');
    await page.fill('Phone', '98765 43210');
    await page.waitFor(() => !page.text().includes('this has 17'), 'phone message cleared');

    await page.fill('PAN', 'ABCD1234F');
    await page.blur('PAN');
    await page.waitText('A PAN has 10 characters; this has 9');

    // Hiding the panel with unsaved work asks first; "Stay" keeps it.
    await page.click('✕ Hide panel');
    await page.waitFor(() => page.dialogText().includes('Leave without saving?'), 'leave pop-up');
    await page.answer('Stay on this page');
    assert.equal(page.value('GSTIN'), '23ABCDE1234F1Z8', 'typed values kept');
    await page.click('✕ Hide panel');
    await page.answer('Leave and discard');
    await page.waitFor(() => !page.text().includes('Add a shop'), 'panel hidden');
    // An empty panel hides with Escape and no question.
    await page.click('Add shop');
    await page.waitText('Add a shop');
    await page.key('Escape');
    await page.waitFor(() => !page.text().includes('Add a shop'), 'panel hidden by Escape');
  } finally { page?.close(); await srv.close(); }
});

test('screens: closing a shop asks first, and Manage toggles the panel', async () => {
  const srv = await startServer();
  let page;
  try {
    const { shop } = await openShop(srv);
    page = await openPage(srv.base);
    await page.waitText('Sign in');
    await page.fill('Username', 'admin'); await page.fill('Password', NEW_PW);
    await page.click('Sign in');
    await page.waitText(shop.code);
    await page.click('Manage');
    await page.waitText('Close shop…');
    await page.click('Close shop…');
    await page.waitFor(() => page.dialogText().includes('can\'t sign in while it is closed'), 'close pop-up');
    assert.ok(page.doc.activeElement?.textContent.includes('Keep it open'), 'the safe answer has the focus');
    await page.answer('Keep it open');
    assert.ok(!page.text().includes('is closed'), 'still open after saying no');
    await page.click('Close shop…');
    await page.answer('Close shop');
    await page.waitText('is closed');
    await page.waitText('Reopen shop');
    await page.click('Hide');
    await page.waitFor(() => !page.text().includes('Reopen shop'), 'Manage link hides the panel');
  } finally { page?.close(); await srv.close(); }
});

test('screens: serial-numbered stock counts its pieces, a half-made bill asks before leaving, and Back returns', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { name: 'Serial Mill', trackSerials: true, stock: 0, designs: [] });
    await addProduct(owner, { name: 'Plain Item', designs: [], stock: 4 });
    page = await openPage(srv.base);
    await page.waitText('Sign in');
    await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW);
    await page.click('Sign in');
    await page.waitText('Dashboard');

    await page.go(`#stock?do=add&product=${p.id}`);
    await page.waitText('Add stock received');
    await page.waitText('each piece needs its own serial number');
    await page.fill('Line 1 serial numbers', 'SN1\nSN2\nSN3');
    await page.waitFor(() => page.value('Quantity') === '3 pieces, from 3 serial numbers', 'quantity counted from serials');

    // Leaving with unsaved stock asks; staying keeps it.
    await page.go('#dashboard');
    await page.waitFor(() => page.dialogText().includes('Leave without saving?'), 'leave pop-up');
    await page.answer('Stay on this page');
    assert.equal(page.value('Line 1 serial numbers'), 'SN1\nSN2\nSN3');
    await page.click('Save stock');
    await page.waitText('Saved. Added');

    // A half-made bill is kept when leaving (screen review 10): Stock opens with no question, and New bill brings it back.
    await page.go('#new?book=ng');
    await page.waitText('New bill');
    await page.select('Line 1 product', 'Plain Item');
    await page.go('#stock');
    await page.waitText('one stock for every bill');
    assert.equal(page.dialogText(), '', 'no question');
    await page.go('#new?book=ng');
    await page.waitText('This is the bill you started earlier on this device.');
    await page.waitFor(() => page.value('Line 1 product') === 'Plain Item', 'the kept line, once the products are loaded');
    await page.click('Start a new bill');
    await page.answer('Start a new bill'); // the bill has a line on it, so it asks first
    await page.waitFor(() => page.value('Line 1 product') === '', 'a fresh bill');
    await page.go('#stock');
    await page.waitText('one stock for every bill');

    // Back from a product's history goes back to Stock.
    await page.click('History');
    await page.waitText('Stock after');
    await page.click('← Back');
    await page.waitText('one stock for every bill');
  } finally { page?.close(); await srv.close(); }
});

test('screens: after saving, a box shows the bill and stock taken; cancelling asks, puts stock back and says so; a half-made bill warns on closing the tab', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Plain Item', designs: [], stock: 4 });
    page = await openPage(srv.base);
    await page.waitText('Sign in');
    await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW);
    await page.click('Sign in');
    await page.waitText('Dashboard');
    await page.go('#new?book=ng');
    await page.waitText('Customer without GSTIN');
    await page.select('Line 1 product', 'Plain Item');
    await page.fill('Line 1 quantity', '2');
    // Closing the tab with a half-made bill gets the browser's warning.
    const ev = new page.w.Event('beforeunload', { cancelable: true });
    page.w.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, true, 'closing the tab is warned');
    await page.waitText('CGST'); // a registered shop charges GST to a customer without GSTIN
    await page.click('Save bill');
    await page.waitText('Bill NG/26-27/0001 saved');
    await page.waitText('Stock updated: 2 Plain Item.');
    // Leaving a saved bill asks nothing.
    await page.click('New bill');
    await page.waitFor(() => !page.dialogText(), 'no pop-up');
    await page.waitText('Customer without GSTIN');
    await page.go('#bills');
    await page.click('Customers without GSTIN');
    await page.click('Open');
    await page.waitText('Cancel bill');
    await page.click('Cancel bill');
    await page.waitFor(() => page.dialogText().includes('Cancel bill NG/26-27/0001?'), 'cancel pop-up');
    await page.answer('Cancel this bill');
    await page.waitText('Write a short reason');
    await page.fill('Why is it cancelled?', 'Goods returned');
    await page.answer('Cancel this bill');
    await page.waitText('Its stock is back: 2 Plain Item.');
    await page.go('#stock');
    await page.waitFor(() => /Plain Item.*4/.test(page.text()), 'stock back to 4');
  } finally { page?.close(); await srv.close(); }
});

test('screens: transport and order details open from a clear row, show a summary, and print with the standard labels', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Plain Item', designs: [], stock: 4 });
    page = await openPage(srv.base);
    await page.waitText('Sign in');
    await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW);
    await page.click('Sign in');
    await page.waitText('Dashboard');
    await page.go('#new?book=ng');
    await page.waitText('Only if you are sending goods by transport');
    await page.click('Transport and order details (optional)Only if you are sending goods by transport, or the buyer gave an order number.Add');
    await page.waitText('Payment and delivery');
    await page.fill('Vehicle number', 'MP07 AB 1234');
    await page.fill('Order date', '2026-12-20');
    assert.ok(!page.text().includes('e-invoice IRN'), 'the extra fields start hidden');
    await page.click('Show reference and e-invoice fields');
    await page.fill('Reference number and date', 'REF-9');
    await page.click('Hide reference and e-invoice fields');
    assert.ok(!page.text().includes('e-invoice IRN'));
    await page.click('✓ Done');
    await page.waitText('Vehicle: MP07 AB 1234 · Order date: 2026-12-20 · Reference: REF-9');
    // Opened again, the extra fields show by themselves because one is filled.
    await page.click('Transport and order details (optional)Vehicle: MP07 AB 1234 · Order date: 2026-12-20 · Reference: REF-9Edit');
    await page.waitText('Hide reference and e-invoice fields');
    assert.equal(page.value('Reference number and date'), 'REF-9');
    await page.click('✓ Done');
    await page.select('Line 1 product', 'Plain Item');
    await page.fill('Line 1 quantity', '1');
    await page.click('Save bill');
    await page.waitText('saved');
    assert.ok(page.text().includes('Vessel/Vehicle No.MP07 AB 1234'), 'printed with the standard label');
    assert.ok(page.text().includes('20-Dec-26'), 'date printed like the bill date');
    await page.go('#dashboard');
    await page.waitText('Recent bills');
    await page.waitFor(() => page.text().includes('1 bill') && !page.text().includes('1 bills'), 'one bill is counted as "1 bill"');
  } finally { page?.close(); await srv.close(); }
});
