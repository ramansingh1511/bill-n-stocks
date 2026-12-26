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
2. Create a database called `shop-billing-main`. Pick the location nearest to Singapore, where `render.yaml` puts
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
2. **New > Blueprint**, then pick the `shop-billing` repository. Render reads `render.yaml`.
3. Fill in what it asks for:
   - `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`: from step 2
   - `SHOP_TOKEN_KEY`: from step 3
   - `ADMIN_USERNAME`: for example `admin`
   - `ADMIN_PASSWORD`: a temporary password. You must change it at the first login.
4. **Apply**. The first build takes a few minutes.
5. Open the address Render shows (like `https://shop-billing.onrender.com`) and sign in as the admin. Choose your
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

## Try it first as staging

To try everything before the real shops start: follow steps 1 to 4, add one test shop on a test Turso database,
make some bills, check the printed bill against your format and try two devices at once. When you are happy, delete
the test shop's Turso database and add the real shops. If you'd rather keep a staging site running beside the live
one, deploy the same repository a second time under another name in the same new workspace, with its own main
database and its own `SHOP_TOKEN_KEY`. Two free sites share the workspace's 750 hours, so a staging site that is
rarely opened mostly sleeps and uses few hours.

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
