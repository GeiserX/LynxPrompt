# The server of version 5

## Settings

The server reads these at its start. It ends with a message when one is wrong or missing, when the database was never made ready, or when the key is another one.

| Variable | Needed | What it does |
|---|---|---|
| `DATABASE_URL` | yes | The one database. With `?schema=name` the server and the commands use that schema of it |
| `DB_SSL`, `DB_SSL_REJECT_UNAUTHORIZED` | no | `DB_SSL=true` uses TLS to the database. With `DB_SSL_REJECT_UNAUTHORIZED=false` any certificate is taken |
| `DATA_ENCRYPTION_KEY` | yes | Seals the contents. Keep a copy apart from the backups of the database |
| `DATA_ENCRYPTION_KEY_PREVIOUS` | no | The old key, only while the key changes |
| `NEXTAUTH_SECRET` | yes | Signs the steps of a sign-in: `openssl rand -hex 32` |
| `NEXTAUTH_URL` | yes, or `APP_URL` | The address that people open. Only its pages may write, and links in mails start with it |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | for mail links | Without `SMTP_HOST` there is no sign-in by mail. `SMTP_PORT` is a whole number from 1 to 65535, and 587 without it |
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
| `TMPDIR` | no | The folder for temporary files, `/tmp` without it. An export writes there what does not fit in memory: nothing for most accounts, and up to about 3 GB for the largest one that the limits allow. Use a disk, not a file system in memory. The files are sealed, have no name, and are gone when the export or the server ends |
| `TRUSTED_PROXY` | behind a proxy | The number of proxies in front, or `cloudflare`. Rate limits count by the address that the outermost one wrote. Without it they count by the connection, so behind a proxy all people would share one count, and the start writes a warning. `0` says that there is no proxy, without the warning |

`GET /api/health` answers 200 when the server is ready. The image holds the server only, so the commands below run from a checkout of the same version.

## Sign-in by mail

A link in a mail opens a page, and only the button on that page signs in. Many programs open links before the person does, and that must not use the link up or sign anyone in.

**The page** is `GET /signin/confirm?callbackUrl=…&token=…&email=…`. To open it changes nothing and reads nothing from the database. Without `token` or `email` it leads to `/signin?error=Verification`.

**Its form** is `POST /api/auth/callback/email` with the content type `application/x-www-form-urlencoded`:

| Field | Needed | Value |
|---|---|---|
| `token` | yes | `token` of the page, unchanged |
| `email` | yes | `email` of the page, unchanged |
| `callbackUrl` | no | `callbackUrl` of the page, unchanged. An address on another server, or one that is none, leads to the start page |

The answer is always a 302. When the link is good, it sets the session cookie and leads to `callbackUrl`. Otherwise it leads to `/signin?error=<code>`:

| Code | Why |
|---|---|
| `Verification` | The link is wrong, used or too old. Also every request that is not this form: a `GET`, a field that is missing, or an `Origin` that is not the one of `NEXTAUTH_URL` |
| `TooManyTries` | Over `signInsPerMinute` for this network address |
| `SignupClosed` | There is no account with this address, and sign-up is closed |
| `Failed` | The server failed. The reason is in its log |

What a new version of the page has to keep:

- It is a plain form that the browser sends itself, so that the browser follows the 302 and sends `Origin`. The page may not have `Referrer-Policy: no-referrer`, because the browser then sends `Origin: null`.
- It shows `email` as text, so that a person sees whose account this is. A link can come from someone else.
- It never sends the form by itself.
- It loads nothing from another server, because its address holds the token. For exactly this path the proxy sets a stricter content policy, and `Referrer-Policy: strict-origin`, so no request names the token as the page that it came from.

## Export

`GET /api/v2/me/export` holds one connection to the database until it ends. So the server runs three at once, and one for an account. It ends an export when the client reads nothing for 30 seconds, and after 15 minutes at most. The log says why.

## Commands

`npm run instance -- <command>` runs one command and prints counts and ids as JSON. It never prints content, an address of a person or a key. A command that stops exits with 1, and the reason goes to standard error.

Every command needs `DATABASE_URL`, and all but `admin` need `DATA_ENCRYPTION_KEY` (`openssl rand -hex 32`). Connect to PostgreSQL directly: the lock does not work through a pooler that shares connections between transactions.

Use the owner of the new database: these commands write to it. For a 4.x database, a role that may read every row is enough. A command stops when a row policy or a missing right would hide something from it.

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
- **`place_not_allowed`** counts items whose old place no client may write, and **`place_shared`** counts items that have one place with another item of their collection. Nothing is lost, but the first are for download only, and a client does not install the second together. Their ids are in `ids.json`, so you can tell the owners.
- **After an interrupted run**, first look at `SELECT "readyAt" FROM "Instance"`. A date there means that the run had finished and only its report was lost, and a server may already have saved new work in that database: keep it. Without a date, throw the new database away and delete the export folder of that run. It can be incomplete, and it holds private data.
- **Run it again** with a new empty database and a new export folder. It stops with `export_folder` when the folder exists already. With the same copy, key, time and sign-in settings the result is the same.
- **The export folder** holds `owners/<user id>.zip`, `operator.zip` and `ids.json`, the ids behind every count. An owner export can hold secrets that the person saved in a text. Say so when you hand it on. Delete the folder 14 days after the cutover.
- **Memory:** the job holds the whole installation in memory, twice while it compares, and reads back an export of up to 2 GB. The uploads all go into `operator.zip`. When they would make it larger, set `IMPORT_UPLOADS=absent` and keep the copy of the upload folder yourself.
