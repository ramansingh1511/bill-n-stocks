# Shop backup (private)

This private repository backs up **one shop's** database for [bill-n-stocks](https://github.com/ramansingh1511/bill-n-stocks).
It holds no shop data and no secret values: the live data stays in Turso. Each night it reads that shop's database,
encrypts it with the shop's passphrase and keeps it as a workflow artifact for 30 days. It never sees the main
database, the logins or any other shop.

## Set up (once)

1. In the shop's Turso account, make a **read-only** token for the shop's database:
   `turso db tokens create <database-name> --read-only` (or the dashboard's token option, read-only).
2. In this repository, **Settings > Secrets and variables > Actions > New repository secret**:

   | Secret | What to put in it |
   | --- | --- |
   | `SHOP_DATABASE_URL` | The shop's database address, starting `libsql://` (the one in the admin portal). |
   | `SHOP_DATABASE_TOKEN` | The read-only token from step 1. |
   | `BACKUP_PASSPHRASE` | A long passphrase for this shop only, such as five random words. Keep a copy in a password manager: without it the backups cannot be opened. |

3. **Actions > Nightly database backup > Run workflow** once, and check that a file appears under **Artifacts**.
   It then runs by itself every night at 02:00 India time.

## Restore

1. Download the artifact (**Actions > the run > Artifacts**), unzip it, and decrypt it (it asks for the passphrase):

   ```sh
   openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in shop-2026-12-25T2030Z.sql.gz.enc | gunzip > shop.sql
   ```

2. In the shop's Turso account, create a new, empty database and a full-access token for it, then load the file with
   the code repository's script. It refuses a database that already has tables, so it can't overwrite a live one:

   ```sh
   git clone https://github.com/ramansingh1511/bill-n-stocks && cd bill-n-stocks && npm ci --omit=dev
   TURSO_DATABASE_URL=libsql://... TURSO_AUTH_TOKEN=... node scripts/restore-db.js ../shop.sql
   ```

3. In the admin portal, open the shop and use **Replace database** with the new address and token. The site accepts
   it only for the same shop. Then update `SHOP_DATABASE_URL` and `SHOP_DATABASE_TOKEN` here to the new database.

Delete `shop.sql` when you are done: it is not encrypted.

## Moving this repository to the shopkeeper's GitHub

See "Moving a shop's backup to the shopkeeper" in
[docs/BACKUPS.md](https://github.com/ramansingh1511/bill-n-stocks/blob/main/docs/BACKUPS.md).
