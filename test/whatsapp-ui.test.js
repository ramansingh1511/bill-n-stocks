// The WhatsApp screens, against the stand-in for Meta.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NEW_PW, addProduct, openShop, startServer } from './helpers.js';
import { openPage } from './ui-harness.js';
import { FAKE, startMeta } from './meta-standin.js';

test('screens: the owner connects WhatsApp in Settings; a bill goes out with "Send on WhatsApp"; the bill shows Sent and can be sent again on purpose', async () => {
  const meta = await startMeta();
  const srv = await startServer({ env: { WHATSAPP_API_BASE: meta.base, WHATSAPP_TIMEOUT_MS: '2000' } });
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Plain Item', designs: [], stock: 9 });
    page = await openPage(srv.base);
    await page.waitText('Sign in');
    await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in');
    await page.waitText('Today');

    // Not connected: New bill has no WhatsApp choice.
    await page.go('#new?book=ng');
    await page.waitText('Add product line');
    assert.ok(!page.text().includes('Send on WhatsApp'));

    await page.go('#settings');
    await page.waitText('How to set it up in Meta');
    assert.ok(page.text().includes('Hello {{1}}, thank you for shopping at {{2}}. Your bill {{3}} for {{4}} is attached as a PDF.'), 'the exact template to submit');
    await page.fill('Phone number ID', FAKE.phoneNumberId);
    await page.fill('WhatsApp Business Account ID', FAKE.wabaId);
    await page.waitText('Before you start');
    await page.waitText("Don't use the shop's everyday WhatsApp number.");
    await page.fill('Access key', 'EAAwrongkey00000000000000000000000');
    await page.click('Connect WhatsApp');
    await page.waitText('Type a 6-digit PIN.');
    await page.fill('6-digit PIN', '123456');
    await page.click('Connect WhatsApp');
    await page.waitText('it is wrong or has expired');
    await page.fill('Access key', FAKE.token);
    await page.fill('App secret', FAKE.appSecret);
    await page.click('Connect WhatsApp');
    await page.waitText('WhatsApp is connected. Send a test message to check it.');
    assert.ok(meta.state.registered.has(FAKE.phoneNumberId), 'the number is registered for sending');
    assert.ok(meta.state.subscribed.has(FAKE.wabaId), 'the app asked for delivery reports');
    await page.waitText('One step left: delivery reports');
    await page.waitText('No report received yet.');
    await page.waitText(FAKE.displayNumber);
    await page.waitText('Approved');
    assert.ok(!page.text().includes(FAKE.token), 'the key is never shown again');
    await page.fill('Send a test message to', '98765 43210');
    await page.click('Send test message');
    await page.waitText('Test message sent.');

    // A bill with "Send on WhatsApp".
    await page.go('#new?book=ng');
    await page.waitText('Send on WhatsApp');
    await page.select('Line 1 product', 'Plain Item');
    await page.check('Send on WhatsApp');
    await page.fill("Customer's WhatsApp number", '0751 2345678');
    await page.click('Save bill');
    await page.waitText('This looks like a landline number.');
    await page.fill("Customer's WhatsApp number", '+91 98765 43210');
    await page.click('Save bill');
    await page.waitText('saved');
    await srv.whatsapp.drain();
    await page.waitText('Given to WhatsApp, not confirmed yet to +91 98765 43210', 8000);
    assert.equal(meta.sends().length, 2); // the test message and the bill

    // Send again asks first, because the customer would get it twice.
    await page.click('Send again');
    await page.waitFor(() => page.dialogText().includes('Send this bill again?'), 'asks before sending twice');
    await page.answer('Send again');
    await srv.whatsapp.drain();
    await page.waitText('Earlier sends (1)', 8000);
    assert.equal(meta.sends().length, 3);

    // Switching it off removes the choice from New bill.
    await page.go('#settings');
    await page.waitText('Disconnect');
    page.doc.querySelector('[aria-label="Send bills on WhatsApp"]').click();
    await page.waitText('Sending on WhatsApp is off.');
    await page.go('#new?book=ng');
    await page.waitText('Add product line');
    assert.ok(!page.text().includes('Send on WhatsApp'));
  } finally { page?.close(); await srv.whatsapp.drain(); await srv.close(); await meta.close(); }
});
