# Database backups

Backups run from a small **private** repository of their own, made from the template in
[`private-backup-repo/`](../private-backup-repo/). They never run from the public code repository, because anyone
signed in to GitHub can download a public repository's workflow artifacts.

Every night at 02:00 India time, its **Nightly database backup** workflow saves the
main database and **every shop's database** as SQL, packs them into one file, compresses it and encrypts it with your
passphrase. Each backup is kept as a workflow artifact for 30 days. You can also start one at any time: **Actions >
Nightly database backup > Run workflow**.

A backup holds customers, bills and password hashes, so it is encrypted (AES-256, key made from your passphrase with
PBKDF2). Nobody can open it without the passphrase, GitHub included. Shop database tokens are never written into it:
the workflow reads each shop's encrypted token from the main database and opens it in memory with `SHOP_TOKEN_KEY`.

If one shop's database can't be read (blocked, token expired), every other shop is still backed up, and the run is
marked failed with that shop's code, so GitHub emails you.

Turso also keeps its own restore points (1 day on the free plan), in each Turso account.

## One-time setup

1. Create a new **private** GitHub repository, for example `bill-n-stocks-backups`, and copy
   `private-backup-repo/.github/workflows/backup.yml` into it at `.github/workflows/backup.yml`.
2. In that private repository: **Settings > Secrets and variables > Actions > New repository secret**:

| Secret | What to put in it |
| --- | --- |
| `TURSO_DATABASE_URL` | The main database's address, starting `libsql://`. The same as on Render. |
| `TURSO_AUTH_TOKEN` | The main database's token. The same as on Render. |
| `SHOP_TOKEN_KEY` | The same key as on Render. |
| `BACKUP_PASSPHRASE` | A long passphrase of your own, such as five random words. Keep a copy in your password manager: without it the backups cannot be opened. |

Then run the workflow once by hand and check that it finishes with a file under **Artifacts**.

## Restoring

1. Download the artifact from the private repository's workflow run (**Actions > the run > Artifacts**) and unzip it. You get a file like
   `shop-billing-2026-12-25T2030Z.tar.gz.enc`.
2. Decrypt and unpack it (macOS has `openssl` and `tar`):

   ```sh
   openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in shop-billing-2026-12-25T2030Z.tar.gz.enc | tar -xzf -
   ```

   It asks for the passphrase and makes a `backup` folder with `main.sql` and `shops/<shop code>.sql`.
3. **To bring back one shop:** in that shop's Turso account, create a new, empty database and a token for it. Load the
   shop's file (the script refuses a database that already has tables, so it can't overwrite a live one):

   ```sh
   TURSO_DATABASE_URL=libsql://... TURSO_AUTH_TOKEN=... node scripts/restore-db.js backup/shops/SH-XXXXXX.sql
   ```

   Then in the admin portal, open that shop and use **Replace database** with the new address and token. The site
   accepts it only for the same shop.
4. **To bring back the main database:** load `backup/main.sql` into a new, empty database the same way, put its address
   and token in Render's `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`, and redeploy. Keep the same `SHOP_TOKEN_KEY`.

To look at a backup on your own computer instead: `DATABASE_URL=file:restored.db node scripts/restore-db.js backup/main.sql`.

Anything saved after the backup was taken is not in it. Delete the `backup` folder when you are done: it is not
encrypted.

## How it works

- `scripts/backup-db.js` writes every table (parents first), every row, index and trigger of each database as SQL. It
  only reads.
- `scripts/restore-db.js` runs that SQL against an empty database in batches of 200 statements.
- `test/backup.test.js` backs up two shops, checks that no token is in the files, restores a shop with its bill
  number, stock and stock rules, and checks that one unreachable shop doesn't stop the others.
