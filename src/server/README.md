# The server of version 5

## Settings

The server reads these at its start. It ends with a message when one is wrong or missing, when the database was never made ready, or when the key is another one.

| Variable | Needed | What it does |
|---|---|---|
| `DATABASE_URL` | yes | The one database |
| `DB_SSL`, `DB_SSL_REJECT_UNAUTHORIZED` | no | `DB_SSL=true` uses TLS to the database. With `DB_SSL_REJECT_UNAUTHORIZED=false` any certificate is taken |
| `DATA_ENCRYPTION_KEY` | yes | Seals the contents. Keep a copy apart from the backups of the database |
| `DATA_ENCRYPTION_KEY_PREVIOUS` | no | The old key, only while the key changes |
| `NEXTAUTH_SECRET` | yes | Signs the steps of a sign-in: `openssl rand -hex 32` |
| `NEXTAUTH_URL` | yes, or `APP_URL` | The address that people open. Only its pages may write, and links in mails start with it |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | for mail links | Without `SMTP_HOST` there is no sign-in by mail |
| `ENABLE_EMAIL_AUTH` | no | `false` turns the sign-in by mail off |
| `ENABLE_GITHUB_OAUTH`, `ENABLE_GOOGLE_OAUTH` | no | `true` needs `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`, or `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` |
| `ENABLE_TURNSTILE` | no | `true` needs `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`, and checks every request for a mail link |
| `ALLOW_SIGNUP` | no | `false` closes sign-up, and no admin can open it. Otherwise an admin decides |
| `SUPERADMIN_EMAIL` | no | The account with this verified address becomes admin at the next start |
| `INSTANCE_STORAGE_BYTES` | no | How much all accounts may store together. The usual number is in [limits.json](../../spec/limits.json) |
| `TERMS_FILE`, `PRIVACY_FILE` | no | Markdown files with your texts. Only with them the server has the pages `/terms` and `/privacy` |
| `TERMS_VERSION`, `PRIVACY_VERSION` | no | What a new sign-in agrees to, noted with the account. Each one needs its file |
| `APP_NAME` | no | The name on the pages. Without it: LynxPrompt |
| `CONTACT_EMAIL` | no | The address that the pages show, such as to people who ask to publish |
| `UMAMI_SCRIPT_URL`, `NEXT_PUBLIC_UMAMI_WEBSITE_ID` | no | Counts visits with your own Umami, on the pages that are the same for everyone and only for people without an account |
| `UMAMI_WEBSITE_IDS_BY_HOST` | no | A JSON object from host names to ids, for a server with several names |
| `TRUSTED_PROXY` | behind a proxy | The number of proxies in front, or `cloudflare`. Rate limits count by the address that the outermost one wrote. Without it they count by the connection, so behind a proxy all people would share one count |

`GET /api/health` answers 200 when the server is ready. The image holds the server only, so the commands below run from a checkout of the same version.

## Commands

`npm run instance -- <command>` runs one command and prints counts and ids as JSON. It never prints content, an address of a person or a key. A command that stops exits with 1, and the reason goes to standard error.

Every command needs `DATABASE_URL`, and all but `admin` need `DATA_ENCRYPTION_KEY` (`openssl rand -hex 32`). Connect to PostgreSQL directly: the lock does not work through a pooler that shares connections between transactions.

| Command | What it does |
|---|---|
| `fresh` | Makes an empty database ready for a new installation. Sign-up starts open, or closed with `ALLOW_SIGNUP=false` |
| `import` | Moves a 4.x installation into an empty database, as [spec/migration.md](../../spec/migration.md) says |
| `rewrap` | Seals every value with a new key. It holds the same lock as the other two, and refuses a database whose import did not finish. The steps are in [spec/sealing.md](../../spec/sealing.md) |

`DATABASE_URL=... npm run db:migrate` makes the tables first.

`npm run instance -- admin <user id>` makes an account an admin, and may run while the server does. `GET /api/v2/me` gives the id of the own account. The other way is `SUPERADMIN_EMAIL`.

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
- **Run it again** with a new empty database and a new export folder. With the same copy, key, time and sign-in settings the result is the same.
- **The export folder** holds `owners/<user id>.zip`, `operator.zip` and `ids.json`, the ids behind every count. An owner export can hold secrets that the person saved in a text. Say so when you hand it on. Delete the folder 14 days after the cutover.
- **Memory:** the job holds the whole installation in memory, twice while it compares, and reads back an export of up to 2 GB.
