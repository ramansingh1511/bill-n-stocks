# Database backups

Backups never run from this public code repository: anyone signed in to GitHub can download a public repository's
workflow artifacts. They run from small **private** repositories made from the kits in [`backup-kits/`](../backup-kits/):

| Kit | One repository for | Kept in | Its secrets |
| --- | --- | --- | --- |
| [`backup-kits/shop`](../backup-kits/shop/) | each shop | your GitHub at first, the shopkeeper's later | that shop's database address, a read-only token for it, that shop's passphrase |
| [`backup-kits/main`](../backup-kits/main/) | the main database (shops, logins, switches) | your GitHub | the main database's address, a read-only token for it, your passphrase |

A shop's repository holds no token for the main database, no `SHOP_TOKEN_KEY` and nothing of any other shop, so it can
be handed to the shopkeeper safely. Each night every kit dumps its one database as SQL, compresses and encrypts it
(AES-256, key from the passphrase with PBKDF2) and keeps it as a workflow artifact for 30 days. The live data stays in
Turso, which also keeps its own restore points (1 day on the free plan).

## Set up a kit

1. On GitHub, create a new **private** repository, for example `bill-n-stocks-backup-sh-7k2m9q` for a shop, or
   `bill-n-stocks-backup-main`.
2. Copy the kit's three files into it: `.github/workflows/backup.yml`, `.gitignore` and `README.md`.
3. Make a **read-only** Turso token for that one database (`turso db tokens create <database-name> --read-only`) and
   add the three secrets the kit's README lists, under **Settings > Secrets and variables > Actions**.
4. **Actions > Nightly database backup > Run workflow** once, and check a file appears under **Artifacts**.

`node scripts/backup-db.js backup` still backs up the main database and every shop at once from your own computer,
when you have the main token and `SHOP_TOKEN_KEY` at hand.

## Restoring

Each kit's README has the steps. In short: download and decrypt the artifact
(`openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in <file>.sql.gz.enc | gunzip > backup.sql`), load it into a new,
empty Turso database with `node scripts/restore-db.js backup.sql` (it refuses a database that already has tables),
then point the site at it: **Replace database** in the admin portal for a shop (accepted only for the same shop), or
Render's `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` for the main database, keeping the same `SHOP_TOKEN_KEY`.
Delete the decrypted file when done.

## Moving a shop's backup to the shopkeeper

GitHub can transfer a repository to another account with its history, and links to the old address redirect
([GitHub: Transferring a repository](https://docs.github.com/en/repositories/creating-and-managing-repositories/transferring-a-repository)).

1. The shopkeeper makes a GitHub account. Their account must not already have a repository with the same name.
2. You need admin access to the repository (you have it as its owner). Go to **Settings > General > Danger Zone >
   Transfer**, and type the shopkeeper's username.
3. The shopkeeper gets an email and must accept it **within one day**, or the transfer lapses.
4. Afterwards, in the shopkeeper's account:
   - **Secrets:** open **Settings > Secrets and variables > Actions** and check that `SHOP_DATABASE_URL`,
     `SHOP_DATABASE_TOKEN` and `BACKUP_PASSPHRASE` are listed. GitHub's page doesn't say plainly whether Actions
     secrets move, so add any that are missing.
   - **Actions:** open the **Actions** tab, enable workflows if GitHub asks, and run **Nightly database backup** once
     to check it still makes a file.
   - **Old backups:** artifacts already made are not covered by GitHub's page; new ones are made each night, and each
     is kept for 30 days anyway.
   - **Your access:** GitHub adds the previous owner as a collaborator. If you should no longer reach the backups,
     the shopkeeper removes you under **Settings > Collaborators**, makes a new read-only Turso token and sets a new
     `BACKUP_PASSPHRASE`, so your copies of the old ones stop working.
   - **Plan:** GitHub notes that moving a private repository to a free account turns off some paid features, such as
     protected branches. The backup job doesn't need them.
5. If you had cloned it, point your copy at the new address: `git remote set-url origin <new address>`.

The same steps move a shop's Turso database to the shopkeeper's Turso account in spirit: create it there, restore the
latest backup into it, use **Replace database** in the admin portal, then update the kit's two database secrets.
