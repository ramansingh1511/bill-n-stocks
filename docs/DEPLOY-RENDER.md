# Putting Shop Billing online for free: Render and Turso

Checked on 25 December 2026 against each provider's own pages. Prices and limits change, so look again before you
rely on a figure.

| Part | Service | Free limits that matter |
|---|---|---|
| Website | Render free web service | Sleeps after 15 minutes without visitors; the next visit waits about a minute. 750 free hours a month per workspace. Render says the free plan is not meant for production. The always-on plan (Starter) is $7 a month |
| Databases | Turso free | 100 databases, 5 GB, 500 million row reads and 10 million row writes a month per account, 1 day of restore points. Once a limit is passed, Turso blocks the database until the month resets or you upgrade |

Why Render and not Cloudflare: logins check the password with scrypt (the same strong setting as UPSC Recall), which
takes about 100 ms of processor time. Cloudflare's free plan allows 10 ms of processor time per request, so logins
would fail there.

**Your UPSC Recall site already uses about 720 of its workspace's 750 free hours.** Put Shop Billing in a **new
Render workspace** (or a separate Render account) so the two don't share those hours.

## How the databases are split

- **Main database** (one): the shop list, logins, roles and feature switches. Its address and token go only into
  Render's settings.
- **One database per shop**: that shop's products, designs, serial numbers, stock, customers and bills. A shop's
  database can sit in any Turso account, for example one made with the shop owner's email. The admin pastes its
  address and token into the admin portal when adding the shop. The site encrypts the token with `SHOP_TOKEN_KEY`
  before saving it, never shows it again and never writes it to the logs.

A signed-in user only ever reaches their own shop's database: the shop comes from the login, never from the page
address. If one shop's database is down or its token has expired, only that shop sees an error.

Each Turso account has its own free limits, so shops in their owners' own accounts don't share limits.

## 1. Code on GitHub

The code can sit in a **public** repository (this one is public as a portfolio): it holds no passwords, tokens or
keys, and none ever go into it. Every secret lives only in Render's settings and in the private backup repository's
secrets. `.env` files are ignored by git, and a secret scan runs on every push.

Keep the code apart from the UPSC Recall repository.

## 2. Turso: the main database

1. Sign in at https://turso.tech (your own account).
2. Create a database called `bnstest-main` for testing, and later `bnsprod-main` for production. Pick the location nearest to Singapore, where `render.yaml` puts
   the website: every page makes a few database calls, and distance adds to each one.
3. Copy its URL (it starts with `libsql://`).
4. Create a token for that database (full access, not read-only) and copy it. Keep it private: it goes only into
   Render's settings in step 4.

## 3. The key for shop tokens

On your Mac, in Terminal:

```sh
openssl rand -base64 32
```

Copy the line it prints. This is `SHOP_TOKEN_KEY`. Keep a copy in your password manager: a restored main database
needs the same key. If it is ever lost, the site keeps working only after you paste each shop's token again in the admin portal.

## 4. Render: the website

1. Sign up at https://render.com with GitHub. Create a **new workspace** for this site (see the note above).
2. **New > Blueprint**, then pick the `bill-n-stocks` repository. For the **testing** site choose the `testing`
   branch and set **Blueprint Path** to `render.testing.yaml`. For **production** choose `main` and keep
   `render.yaml`. Give each Blueprint its own name, like `bill-n-stocks testing` and `bill-n-stocks production`.
3. Fill in what it asks for:
   - `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`: from step 2
   - `SHOP_TOKEN_KEY`: from step 3
   - `ADMIN_USERNAME`: for example `admin`
   - `ADMIN_PASSWORD`: a temporary password. You must change it at the first login.
4. **Apply**. The first build takes a few minutes.
5. Open the address Render shows (like `https://bill-n-stocks-testing.onrender.com` for testing, or
   `https://bill-n-stocks.onrender.com` for production) and sign in as the admin. Choose your
   own password when asked. After that, `ADMIN_PASSWORD` is no longer used, and you can delete it in **Environment**.

## 5. Add a shop

For each shop:

1. **In Turso**, in the account that will hold this shop's data (yours, or one made with the owner's email):
   create an empty database, for example `shop-sharma-traders`, near Singapore. Copy its URL and create a full-access
   token for it. Have the owner give you the token in person or through a password manager, not in a chat or an email.
2. **In the admin portal**: **Shops > Add shop**. Fill in the shop's legal details (name, address, GSTIN, state, PAN,
   bank details, declaration), then the owner's name, username and a temporary password, then the database URL and
   token.
3. **Add shop**. The site connects to the database, sets up its tables and shows **Working**. If it shows an error,
   it names the problem (wrong token, wrong address, database not reachable) without showing the token.
4. Give the owner their username and temporary password. At the first login they choose their own password, then add
   their products, designs, stock and staff.

To change a shop's database or a token that has expired, open the shop in the admin portal and use **Replace
database**. The new database must be empty or one this shop used before.

## Testing and production

Run two separate sites, testing first. Nothing is shared between them: each has its own Turso databases, its own
`SHOP_TOKEN_KEY` and its own admin login, so nothing done on testing can reach real shops.

| | Testing | Production |
| --- | --- | --- |
| Git branch | `testing` | `main` |
| Blueprint file (Render's **Blueprint Path**) | `render.testing.yaml` | `render.yaml` |
| Render service | `bill-n-stocks-testing` | `bill-n-stocks` |
| Turso main database | `bnstest-main` | `bnsprod-main` |
| Turso shop databases | test shops only, like `bnstest-shop1` | one per real shop |
| `SHOP_TOKEN_KEY` | its own | its own, different |

Both Blueprint files are on both branches, so merging `testing` into `main` never renames or moves either site. Render
treats each Blueprint as an independent set of resources
([Render: Blueprints](https://render.com/docs/infrastructure-as-code)).

**Set up:** follow steps 2 to 5 once for testing (test databases, the `testing` branch, `render.testing.yaml`), then
again for production with new databases, a new key and `main`. Turso's free plan allows 100 databases per account,
so both fit in one account.

**Moving a tested change to production:**

1. Make the change on the `testing` branch and push. The testing site redeploys by itself.
2. Check it on the testing site: sign in, make bills in both books, add stock, try two devices at once.
3. On GitHub, open a pull request **from the part's own branch** into `main`, never from `testing`: `testing` can
   carry parts that are not ready for the live site yet. Since 2 Jan 2027 the live site carries `bill-edit`: Edit bill,
   with credit in it (migrations `013_credit.sql` and `014_bill_edits.sql`). Credit stays switched off for every shop
   until the owner asks the administrator to switch it on for one. Edit has no switch: every shop has it, and staff too
   where "Staff can cancel and change bills" is on. Before merging, read the pull request's file list. The tests and the
   secret scan run on the pull request.
4. When both pass, merge it. The production site redeploys by itself.
5. If production misbehaves, revert the merge on GitHub (the pull request's **Revert** button) and merge that revert.

New database tables reach each shop's database the next time the shop is used, on testing first, so a change that
needs them is tried on test shops before real ones. Both free sites share the workspace's 750 hours a month. A testing
site that is rarely opened mostly sleeps and uses few hours, but a busy free production site can use most of them;
moving production to Starter ($7 a month) takes it out of the free hours.

## Going live (production), step by step

Checked on 27 Dec 2026 against `render.yaml` and the app's own settings. The code goes to `main` first; then:

1. **Turso:** create `bnsprod-main` near Singapore, copy its `libsql://` URL and create a full-access token for it
   (step 2). Never reuse the testing database or its token.
2. **Key:** make a new `SHOP_TOKEN_KEY` with `openssl rand -base64 32` (step 3). It must differ from the testing key.
   Keep a copy in your password manager: backups and a restored main database need it.
3. **Render:** in the same workspace as testing (or a new one, see the note on free hours), **New > Blueprint**, the
   `bill-n-stocks` repository, branch `main`, Blueprint Path `render.yaml`. Render asks for exactly five values:
   `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `SHOP_TOKEN_KEY`, `ADMIN_USERNAME` and `ADMIN_PASSWORD` (a temporary
   one). Everything else has a safe default in `render.yaml` or in the app.
4. **Apply**, wait for the first build, open `https://bill-n-stocks.onrender.com` (or the address Render shows), sign
   in as the admin and choose your own password. Then delete `ADMIN_PASSWORD` in **Environment**.
5. **Shops:** for each real shop, a new empty shop database and the steps in "Add a shop". New tables (stock from a
   file, "no price yet") are made in each shop's database the first time the shop is used.
6. **Backups:** set up the nightly backup for the production databases ([BACKUPS.md](BACKUPS.md)).

Nothing extra is needed for WhatsApp or for stock from a file: WhatsApp is set up by each shop owner in the app, and
its webhook address is built from the site's own address. Only if you later put the site on your own domain, add
`APP_ORIGIN` (like `https://billing.example.in`) under **Environment**, so links and the WhatsApp webhook use it.

## 6. Nightly backup

Backups run from small **private** repositories, never from the public code repository: one for the main database
and one per shop, which can later move to the shopkeeper's GitHub. See [BACKUPS.md](BACKUPS.md).

## Afterwards

- **Updates:** push to GitHub; Render rebuilds and restarts. Each shop's database gets any new tables the next time
  the shop is used. If a shop's update fails, only that shop shows an error, and the rest keep working.
- **Sleeping site:** on the free plan the first visit after 15 quiet minutes waits about a minute. For a shop that
  bills all day, the Starter plan ($7 a month) keeps it awake: change `plan: free` to `plan: starter` in `render.yaml`.
  Nothing else changes.
- **Logs:** Render's Logs tab shows slow requests and a summary every 15 minutes. Lines name the kind of page, never
  a customer, a bill or a token.
- **Locked out after wrong passwords:** an account locks for 15 minutes after 10 wrong passwords. To lift it early,
  run `DELETE FROM rate_limits;` in the main database's SQL shell in Turso. This only resets the counters.

## Before going back to an older version (products with "no price yet")

Since 27 Dec 2026 a product can have no sale price yet (added with stock from a file without prices). An older version
of the app reads such a product as ₹0 and would bill it at ₹0. Before putting an older version up again, the owner of
each shop opens Products, where a line names every product with no price yet (the same list is at
`GET /api/products/without-price` for the signed-in owner), and adds their prices first.

## Warehouses, and going back to the version before them

Since 27 Dec 2026 the administrator can switch on **Warehouses** for one shop at a time (Shops, Manage, Extra
features). It is off for every shop until switched on. With it off, a shop's screens, bills and stock work exactly as
before. With it on, the owner keeps a private record of which room or godown goods are in; it never shows on a bill,
a print, a PDF, a WhatsApp copy or a GST file, and it never stops a bill. The update adds three tables and one empty
column to each shop's database the next time the shop is used. Nothing existing is changed.

**To go back to the version before warehouses** (roll-back), if something goes wrong on the live site:

1. In the admin portal, switch Warehouses off for each shop that has it on (Shops, Manage, Extra features). This
   counts everything back into the shop's first warehouse; totals don't change. If you forget, stock and bills are
   still right; only the warehouse record misses the sales made while the older version runs.
2. In Render, open the service, then **Events** (or **Deploys**), find the deploy before the warehouses one, and press
   **Rollback** on it. Or, on GitHub, revert the merge commit on `main`; Render deploys the result by itself.
3. Nothing in the databases needs undoing. The older version runs on a database that already has the new tables (it
   was tried: bills, cancels, deliveries with serial numbers, corrections, history and activity all work), and it
   simply doesn't use them.
4. Coming forward again later: deploy the newer version. Switching Warehouses on again starts the record afresh in
   the first warehouse.
