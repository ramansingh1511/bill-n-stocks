# Private backup repository

This folder is a template. It is **not** run from this public repository: GitHub only runs workflows in the
top-level `.github/workflows` folder, and backups must never be uploaded from a public repository, where any signed-in
GitHub user can download a workflow's artifacts.

1. On GitHub, create a new **private** repository, for example `bill-n-stocks-backups`.
2. Copy `.github/workflows/backup.yml` from this folder into it, at the same path, and commit.
3. In that private repository, add the four secrets listed at the top of the file
   (**Settings > Secrets and variables > Actions > New repository secret**).
4. **Actions > Nightly database backup > Run workflow** once, and check a file appears under **Artifacts**.

The workflow downloads the public code, runs `scripts/backup-db.js` and keeps only the encrypted result. Restoring is
in [docs/BACKUPS.md](../docs/BACKUPS.md).
