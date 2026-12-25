# Shop Billing

GST and non-GST billing with stock, for many shops. Each shop keeps its products, designs, serial numbers, stock,
customers and bills in **its own database**; a small main database holds only the shop list, the logins and the
switches. Two or three devices of a shop can bill at the same time: the database itself makes sure no bill number is
used twice and no stock is sold twice.

## Run it on your computer (Mac, Windows or Linux)

Needs **Node.js 22.13 or newer** (download the LTS from nodejs.org; check with `node -v`). No Turso account is needed:
on your computer every database is a file in the `var/` folder.

```sh
cd shop-billing
npm install
ADMIN_USERNAME=admin ADMIN_PASSWORD='pick a long password' npm start
```

On Windows PowerShell, set the two values first: `$env:ADMIN_USERNAME="admin"; $env:ADMIN_PASSWORD="pick a long password"; npm start`.

Open **http://localhost:3000** and sign in as `admin` with that password. You are asked to choose your own password
straight away. (`ADMIN_USERNAME` and `ADMIN_PASSWORD` only make the first account, while there is none; later starts
ignore them, so from then on plain `npm start` is enough. `npm run create-admin -- otheradmin "Name"` makes another admin.)

### Add a test shop

1. In **Shops**, choose **+ Add shop**.
2. Fill in a shop name and state (a GSTIN is needed for GST bills; any valid one works for testing, like `23AAACG1234A1ZF`).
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
npm test              # 40 tests: security, shop isolation, bills, stock, two devices at once, screens
npm run loadtest      # load test with 5 shops (results in docs/LOAD-TEST.md)
npm run devices       # 20 devices selling the same product until its stock is gone
npm run dbwork        # database rows read and written per action, against Turso's free allowance
npm run latency       # each page's time with a slow, far-away database
npm run e2e           # browser journeys with Playwright (first: npx playwright install chromium)
```

## Put it online

See [docs/DEPLOY-RENDER.md](docs/DEPLOY-RENDER.md) (Render + Turso, free) and [docs/BACKUPS.md](docs/BACKUPS.md).
How it is built: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
