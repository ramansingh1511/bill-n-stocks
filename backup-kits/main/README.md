# Main database backup (private)

This private repository backs up the **main database** of [bill-n-stocks](https://github.com/ramansingh1511/bill-n-stocks):
the shop list, logins (password hashes), roles and switches, and each shop's database token in encrypted form. Keep
it in the platform admin's own GitHub account. It holds no data and no secret values in its files.

## Set up (once)

1. Make a **read-only** token for the main database: `turso db tokens create <main-database-name> --read-only`.
2. In this repository, **Settings > Secrets and variables > Actions > New repository secret**:

   | Secret | What to put in it |
   | --- | --- |
   | `MAIN_DATABASE_URL` | The main database's address, starting `libsql://` (the same as on Render). |
   | `MAIN_DATABASE_TOKEN` | The read-only token from step 1. |
   | `BACKUP_PASSPHRASE` | A long passphrase of your own. Keep a copy in a password manager. |

3. **Actions > Nightly database backup > Run workflow** once, and check that a file appears under **Artifacts**.

Keep `SHOP_TOKEN_KEY` in your password manager too (not here): restored shop tokens can only be opened with it.

## Restore

Decrypt as for a shop (the file starts `main-`), load `main.sql` into a new, empty database with
`node scripts/restore-db.js`, put its address and a full-access token in Render's `TURSO_DATABASE_URL` and
`TURSO_AUTH_TOKEN`, keep the same `SHOP_TOKEN_KEY`, and redeploy.
