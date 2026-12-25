# Operator commands of version 5

`npm run instance -- <command>` runs one command and prints counts and ids as JSON. It never prints content, an address of a person or a key. A command that stops exits with 1, and the reason goes to standard error.

Every command needs `DATABASE_URL` and `DATA_ENCRYPTION_KEY` (`openssl rand -hex 32`). Connect to PostgreSQL directly: the lock does not work through a pooler that shares connections between transactions.

Use the owner of the new database: these commands write to it. For a 4.x database, a role that may read every row is enough. A command stops when a row policy or a missing right would hide something from it.

| Command | What it does |
|---|---|
| `fresh` | Makes an empty database ready for a new installation. Sign-up starts open, or closed with `ALLOW_SIGNUP=false` |
| `import` | Moves a 4.x installation into an empty database, as [spec/migration.md](../../spec/migration.md) says |
| `rewrap` | Seals every value with a new key. It holds the same lock as the other two, and refuses a database whose import did not finish. The steps are in [spec/sealing.md](../../spec/sealing.md) |

`DATABASE_URL=... npm run db:migrate` makes the tables first.

## Import from 4.x

Work on a copy of all four databases and of the upload folder. All writers are stopped when the copy is made.

```sh
npm ci && npm run db:generate

createdb lynxprompt_v5
export DATABASE_URL=postgresql://user:password@localhost:5432/lynxprompt_v5
npm run db:migrate

export DATA_ENCRYPTION_KEY=...                  # keep it: the new server needs the same one
export IMPORT_USERS_URL=postgresql://...        # a copy of each 4.x database, `?schema=` works
export IMPORT_APP_URL=postgresql://...          # or: absent
export IMPORT_BLOG_URL=absent
export IMPORT_SUPPORT_URL=absent
export IMPORT_UPLOADS=uploads=/copy/uploads     # name=folder, several with commas, or: absent
export IMPORT_CUTOVER_AT=2026-01-31T12:00:00Z
export IMPORT_OLD_SIGN_IN=mail,github,google    # what 4.x offered: mail, github, google, sso, or: none
export IMPORT_NEW_SIGN_IN=mail,github           # what version 5 will offer: mail, github, google, or: none
export IMPORT_OLD_SIGN_UP=closed                # ENABLE_USER_REGISTRATION of 4.x: open or closed
export IMPORT_EXPORT_FOLDER=/private/export-1   # must not exist yet, and lies outside the upload folders
npm run instance -- import
```

- **It stops before it writes** when something is not as expected. The reasons are under `stops` in [rules.json](../../spec/migration/rules.json). Only `comparison_failed` comes later: the server refuses that database, so throw it and the export folder away. For the comparison the job reads the copy and the uploads a second time, so leave both in place until it ends.
- **`date_out_of_range`** names dates that are infinite, before the year 1 or after the year 9999. Correct them in the copy, and note what you changed.
- **`sign_in_lost`** lists the accounts that could sign in before and could not any more. Look at them, then set `IMPORT_ACCEPT_LOST` to exactly that number.
- **`above_limit`** counts by the numbers in [limits.json](../../spec/limits.json), also when the new server gets another `INSTANCE_STORAGE_BYTES`. Nothing is cut.
- **`place_not_allowed`** counts items whose old place no client may write, and **`place_shared`** counts items that have one place with another item of their collection. Nothing is lost, but the first are for download only, and a client does not install the second together. Their ids are in `ids.json`, so you can tell the owners.
- **After an interrupted run**, first look at `SELECT "readyAt" FROM "Instance"`. A date there means that the run had finished and only its report was lost, and a server may already have saved new work in that database: keep it. Without a date, throw the new database away and delete the export folder of that run. It can be incomplete, and it holds private data.
- **Run it again** with a new empty database and a new export folder. It stops with `export_folder` when the folder exists already. With the same copy, key, time and sign-in settings the result is the same.
- **The export folder** holds `owners/<user id>.zip`, `operator.zip` and `ids.json`, the ids behind every count. An owner export can hold secrets that the person saved in a text. Say so when you hand it on. Delete the folder 14 days after the cutover.
- **Memory:** the job holds the whole installation in memory, twice while it compares, and reads back an export of up to 2 GB. The uploads all go into `operator.zip`. When they would make it larger, set `IMPORT_UPLOADS=absent` and keep the copy of the upload folder yourself.
