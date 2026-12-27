# Bills on WhatsApp

Each shop can connect its **own** WhatsApp Business number, through Meta's official WhatsApp Cloud API. A shop
that doesn't connect sees no change. Meta charges the shop's own WhatsApp account for every bill sent (a utility
template message), not the person who runs this app.

## How it works

- **Who chooses:** a bill is sent only when the person billing ticks **Send on WhatsApp** for that bill, or presses
  **Send on WhatsApp** / **Send again** on the bill. The owner can make the box start ticked on every new bill.
- **The order of things:** the bill is saved first. Sending runs afterwards in the background and never slows, blocks
  or undoes the save. If sending can't start, the bill page says why.
- **What the customer gets:** the shop's approved template with the bill as a PDF (Hindi names included).
- **What the shop sees:** Sending, Sent, Delivered, Read, Failed (with the reason) or "Not sure it went" when the
  server stopped or Meta didn't answer mid-send. "Not sure" is never resent by itself, so a customer never gets a
  bill twice by accident; **Send again** after a successful send asks first.
- **Safety:** the access key and app secret are stored encrypted with `SHOP_TOKEN_KEY`, like the shop database tokens,
  and never sent back to a browser, logged or written to a backup in plain text. Every call uses the signed-in
  person's own shop. Meta's status reports go to a webhook address unique to each shop, and each report's signature
  is checked with that shop's app secret.
- **Who can do what:** the owner connects, tests, switches sending on or off and disconnects (Settings > WhatsApp).
  Owners and staff can send bills.

## Setting it up in Meta (the shop owner, once)

1. On business.facebook.com, make or open the shop's business portfolio. In **Billing and payments**, add a way to
   pay for WhatsApp messages. Providers' guides say Indian accounts should be billed in rupees, can be prepaid (UPI)
   or charged to a card, and that delivery stops when a prepaid balance runs out; check this in Meta's billing page.
2. On developers.facebook.com, create an app of type **Business** and add **WhatsApp**. Add the shop's business
   number and confirm it with the code Meta sends. Use a separate number: a number already on the WhatsApp or
   WhatsApp Business app must be deleted there first, and its chats are lost. Customers' replies don't show in this app.
3. In **WhatsApp Manager > Message templates**, create this template and wait until it shows **Approved**:
   - Name `bill_document`, category **Utility**, language **English (en)**
   - Header: **Document**
   - Body: `Hello {{1}}, thank you for shopping at {{2}}. Your bill {{3}} for {{4}} is attached as a PDF.`
   - Sample values: Ravi, Gwalior Traders, GST/26-27/0001, ₹12,200.00
4. In **Business settings > System users**, add a system user, assign it the app and the WhatsApp account, and
   generate a key with `whatsapp_business_messaging` and `whatsapp_business_management`. (The 24-hour key on the
   API Setup page works for a quick try, but runs out.)
5. In the app: **Settings > WhatsApp**, paste the Phone number ID and WhatsApp Business Account ID (WhatsApp > API
   Setup), the key, the App secret (App settings > Basic), and a **6-digit PIN**. Press **Connect WhatsApp**, then
   **Send test message**. Connecting registers the number for sending (Meta: `POST /{phone-number-id}/register`;
   adding and confirming a number in Meta doesn't register it, and only a program can). The PIN becomes the number's
   two-step verification PIN, or must match it if one is set; the app doesn't store it. Meta allows 10 registrations
   of a number in 72 hours, so changing keys later doesn't register again unless "Register the number again" is
   ticked. Connecting also asks Meta for the WhatsApp account's delivery reports (`POST /{waba-id}/subscribed_apps`).
   Sending stays off for staff until the template is approved (Check again).
6. Copy the **Callback URL** and **Verify token** shown there into the app's **WhatsApp > Configuration** in Meta, and
   subscribe to the **messages** field, so Sent, Delivered and Read show up. Until a report comes, a bill shows
   "Given to WhatsApp, not confirmed yet". Settings shows when Meta confirmed the address, the last report, and
   reports refused because the app secret doesn't match.

### Trying it with Meta's free test number

Meta's API Setup page gives every new WhatsApp app a test business number and a 24-hour key. With it you can send
only to up to five phone numbers you add there as recipients (each confirmed by a code). The test number comes with
Meta's `hello_world` template only, so create `bill_document` on the test account too and wait for approval before
bills will go.

## On the server

Nothing new to set on Render. The webhook address is built from `APP_ORIGIN` (on Render, `RENDER_EXTERNAL_URL`),
which must be the site's public https address. Bills left waiting when the server restarted or slept are picked up
when it starts and every minute after.

`WHATSAPP_API_BASE` exists for tests only; it is ignored in production.

## Fonts

The PDF uses Noto Sans and Noto Sans Devanagari (in `assets/fonts`), under the SIL Open Font License 1.1
(`assets/fonts/OFL.txt`).
