# The server of version 5

## Settings and commands

[docs/configuration.md](../../docs/configuration.md) lists every setting and every command, and [env.example](../../env.example) has a line for each setting. `tests/workflows/selfhost-docs.test.ts` compares both with this folder, so a new `env.NAME` needs its line there.

The server reads the settings at its start. It ends with a message when one is wrong or missing, when a migration is missing, when the database was never made ready, when the key is another one, or when its database login may do more than read and write rows. It never changes a table itself. `GET /api/health` answers 200 when the server is ready.

`command.ts` holds the commands. `npm run build:instance` bundles it into one file, which the image runs as `node instance.cjs <command>`. From a checkout it is `npm run instance -- <command>`. A command prints counts and ids as JSON, never content, an address of a person or a key. A command that stops exits with 1, and the reason goes to standard error.

- `fresh`, `import`, `migrate` and `rewrap` hold one lock on the database, so two of them cannot run at once. The lock does not work through a pooler that shares connections between transactions.
- `migrate.ts` applies `prisma/migrations` in one transaction, and writes the same history as Prisma. So `prisma migrate deploy` finds nothing left to do. It refuses a database with other tables, or with a migration that this version does not know or that did not finish. It does not notice that a file of an old migration was changed.
- `fresh` and `import` do what `migrate` does. They check the database, the export folder and the 4.x data in the same transaction. When one of these checks refuses, neither the tables nor the login have changed.
- `migrate` also makes the login of the server, the one in `DATABASE_URL`, and gives it exactly the rights in `login.ts`: it reads and writes rows, and it cannot change a table, a migration or the state of the instance. A new table needs no line there, because the list comes from `spec/database.json`. A login keeps its password when the owner may not change it, or when it also serves another database of the same PostgreSQL. The commands then try the one in `DATABASE_URL`, and stop when it is wrong. The server checks its own login at the start, and ends when it may do more. Only the commands use `DATABASE_OWNER_URL`.
- `rewrap` seals in small steps, so a run that stopped can start again. The guides stop the server for it, so that no server writes with an old key. The rules are in [spec/sealing.md](../../spec/sealing.md).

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
- It loads nothing from another server, because its address holds the token. For exactly this path the proxy sets a content policy that stops every script from elsewhere, also one with the nonce, and `Referrer-Policy: strict-origin`, so no request names the token as the page that it came from. It also sets the request header `x-own-only: 1`, and the frame of the pages leaves out the analytics then.

## Export

A browser session names its account for `GET /api/v2/me/export`, in the header `X-For-Account` or as `forAccount` in the address. `GET /api/v2/me/export` holds one connection to the database until it ends. So the server runs three at once, and one for an account. It ends an export when the client reads nothing for 30 seconds, and after 15 minutes at most. The log says why.

## Import from 4.x

[UPGRADING.md](../../UPGRADING.md) has the steps for an operator, and [spec/migration.md](../../spec/migration.md) the rules. The job reads copies of the four databases and of the upload folder. For a 4.x database, a role that may read every row is enough. A command stops when a row policy or a missing right would hide something from it.

- **It stops before it writes** when something is not as expected. The reasons are under `stops` in [rules.json](../../spec/migration/rules.json). Only `comparison_failed` comes later: the server refuses that database, so throw it and the export folder away. For the comparison the job reads the copy and the uploads a second time, so leave both in place until it ends.
- **`date_out_of_range`** names dates that are infinite, before the year 1 or after the year 9999. Correct them in the copy, and note what you changed.
- **`sign_in_lost`** lists the accounts that could sign in before and could not any more. Look at them, then set `IMPORT_ACCEPT_LOST` to exactly that number.
- **`above_limit`** counts by the numbers in [limits.json](../../spec/limits.json), also when the new server gets another `INSTANCE_STORAGE_BYTES`. Nothing is cut.
- **`place_not_allowed`** counts items whose old place no client may write, and **`place_shared`** counts items that have one place with another item of their collection. Nothing is lost, but the first are for download only, and a client does not install the second together. Their ids are in `ids.json`, so you can tell the owners.
- **After an interrupted run**, first look at `SELECT "readyAt" FROM "Instance"`. The block in the upgrade guide does it. A date there means that the run had finished and only its report was lost, and a server may already have saved new work in that database: keep it. Without a date, throw the new database away and delete the export folder of that run. It can be incomplete, and it holds private data.
- **Run it again** with a new empty database and a new export folder. It stops with `export_folder` when the folder exists already. With the same copy, key, time and sign-in settings the result is the same.
- **The export folder** holds `owners/<user id>.zip`, `operator.zip` and `ids.json`, the ids behind every count. An owner export can hold secrets that the person saved in a text. Say so when you hand it on. Delete the folder 14 days after the cutover.
- **Memory:** the job holds the whole installation in memory, twice while it compares, and reads back an export of up to 2 GB. The uploads all go into `operator.zip`. When they would make it larger, set `IMPORT_UPLOADS=absent` and keep the copy of the upload folder yourself.
