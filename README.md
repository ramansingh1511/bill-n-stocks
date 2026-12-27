# Bill n Stocks

A multi-shop GST billing and inventory web app for Indian retailers and distributors. Each shop gets GST tax invoices, and bills of supply for exempt goods or composition dealers, along with products with designs and serial numbers, live stock, customer records, and CSV exports for the accountant. Several counter devices can bill at once without ever repeating a bill number or selling the same unit twice.

**Stack:** Node 22, Express 5, React 19 with Vite, Turso (libSQL/SQLite), node:test. Hosted on Render.

## Features

- **Customers with and without a GSTIN:** GST tax invoices for both (CGST + SGST within the state, IGST across states, chosen from the place of supply), each list numbered in its own series per financial year (`GST/26-27/0001` with GSTIN, `NG/26-27/0001` without). A bill of supply with no tax is a per-shop setting for customers without a GSTIN, for exempt goods or composition dealers.
- **Inventory tied to billing:** every bill takes stock off the exact design sold; serial-numbered items are picked
  one by one; purchases, adjustments and cancellations all land in the product's stock history.
- **Printable invoice** in the standard Indian layout: HSN summary, tax and total in words, round-off, bank details,
  declaration, optional e-way bill and dispatch fields. Print or save as PDF.
- **Multi-shop admin portal:** a platform admin adds shops under a unique shop code; owners run their own products,
  stock, staff and feature switches.
- **Exports** for the accountant: GSTR-1 B2B, B2CL, B2CS and HSN summaries (B2B and B2C) as CSV.
- **Bills on WhatsApp (optional):** each shop connects its own WhatsApp Business number (Meta's Cloud API); a bill goes to the customer as a PDF when the person billing chooses it, with Sent, Delivered, Read or Failed shown on the bill. Keys are stored encrypted, delivery reports are signature-checked, and a bill is never sent twice by accident. See [docs/WHATSAPP.md](docs/WHATSAPP.md).
- **Find a product by typing** a few letters, a design or a serial number, on New bill and Add stock.

**Tax note:** A shop with a GSTIN charges GST to customers without a GSTIN too, by default. A bill of supply is meant only for exempt goods or composition dealers. A shop with no GSTIN is not registered and its bills carry no GST. This app does not generate e-invoices (IRN). Shops should confirm their setup with a tax professional.

## Architecture

```mermaid
flowchart LR
  D[Counter devices and phones] -->|HTTPS| S[Node / Express on Render]
  S --> M[(Main database: shops, logins, switches)]
  S --> A[(Shop A database)]
  S --> B[(Shop B database)]
  S --> C[(Shop C database)]
```

- **A database per shop.** Each shop's data lives in its own Turso database, possibly in the owner's own account. The
  shop always comes from the signed-in session, never from the request. Database tokens are encrypted with
  AES-256-GCM under a key held only in the host's settings; a database already holding another shop's data is refused,
  and one shop's outage never affects another.
- **One transaction per bill.** Number, lines, stock, serial units and daily totals are written atomically. Database
  triggers refuse negative stock, a serial sold twice and edits to a saved bill. A client-generated key makes retries
  and double taps idempotent.
- **Money in integer paise**, with GST shared code used by both the server and the live bill preview, so they always
  agree.
- **Layers:** `http` (routes, auth, roles) → `services` (rules) → `repositories` (the only SQL, all parameterised).

More in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Security

scrypt password hashing behind a work queue, one error for a wrong username or password, lockout after repeated
failures, random session tokens stored only as hashes in HttpOnly SameSite cookies, a strict Content Security Policy,
same-origin checks on every write, server-side role checks, formula-safe CSV exports. No secret is stored in this
repository: configuration comes from the host's environment ([.env.example](.env.example) lists the names), and a
secret scan runs on every push. Backups run from separate private repositories, one per shop and one for the main
database ([backup-kits/](backup-kits/)).

## Tests and measurements

`npm test` runs 44 tests: authentication and lockout, shop isolation, a shop's database down or with a bad token,
failed migrations, GST maths checked against a real-world invoice to the paisa, stock and serial numbers, many devices
billing the same stock at once, backup and restore, and UI journeys in jsdom.

Measured on one CPU core with 5 shops ([docs/load-results.json](docs/load-results.json)):

| Action | Requests/second | Median |
| --- | --- | --- |
| Dashboard, 50 at once | 557 | 57 ms |
| Customer search | 929 | 46 ms |
| Saving 3-line bills from 20 devices | 251 | 73 ms |

Twenty devices selling one product with 300 in stock sold exactly 300, numbered 1 to 300 with no gaps, and the other
20 were refused.

## Run it on your computer (Mac, Windows or Linux)

Needs **Node.js 22.13 or newer** (download the LTS from nodejs.org; check with `node -v`). No Turso account is needed:
on your computer every database is a file in the `var/` folder.

```sh
cd bill-n-stocks
npm install
ADMIN_USERNAME=admin ADMIN_PASSWORD='pick a long password' npm start
```

On Windows PowerShell, set the two values first: `$env:ADMIN_USERNAME="admin"; $env:ADMIN_PASSWORD="pick a long password"; npm start`.

Open **http://localhost:3000** and sign in as `admin` with that password. You are asked to choose your own password
straight away. (`ADMIN_USERNAME` and `ADMIN_PASSWORD` only make the first account, while there is none; later starts
ignore them, so from then on plain `npm start` is enough. `npm run create-admin -- otheradmin "Name"` makes another admin.)

### Add a test shop

1. In **Shops**, choose **+ Add shop**.
2. Fill in a shop name and state (a GSTIN is needed for GST bills; any valid one works for testing, like `23AAACG1234A1ZM`).
3. Give the owner a name, a username and a temporary password.
4. For **Database URL** type `file:var/shops/test-shop.db` and leave **Database token** empty. A local file is
   accepted only on your computer; the live site accepts only Turso addresses.
5. **Add shop**. The Database column should say **Working**.
6. **Sign out**, sign in as the owner, choose a new password, then: **Products** to add a product (with designs like
   `Blue Star`), **Stock** to add stock, **New bill** to make a bill, and **Print or save as PDF** on the bill.

Stop the server with Ctrl+C. To start again from nothing, stop it and delete the `var/` folder.

## Commands

```sh
npm start             # build the screens if needed, then run on http://localhost:3000
npm test              # 44 tests: security, shop isolation, bills, stock, devices at once, backups, screens
npm run loadtest      # load test with 5 shops
npm run devices       # 20 devices selling the same product until its stock is gone
```

`node scripts/backup-db.js backup` writes the main database and every shop's database as SQL into `backup/`.


## Put it online

[docs/DEPLOY-RENDER.md](docs/DEPLOY-RENDER.md) sets it up on Render and Turso, and
[docs/BACKUPS.md](docs/BACKUPS.md) covers nightly encrypted backups.

## Project layout

```text
client/   React screens (admin portal, billing, stock, printable invoice)
shared/   GST maths, validation and dates used by both sides
src/      Express app: http, services, repositories, db (migrations, shop database pool), lib
scripts/  build check, backup and restore, load test, concurrent-devices test
test/     node:test suites
docs/     architecture, hosting, backups
backup-kits/  workflows for the private backup repositories (one per shop, one for the main database)
```
