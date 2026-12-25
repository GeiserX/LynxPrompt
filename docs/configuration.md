# Configuration

Every setting is an environment variable. With Docker Compose they stand in `.env`, and [env.example](https://github.com/GeiserX/LynxPrompt/blob/main/env.example) has a line for each. With Kubernetes, secrets stand in a Secret and the others under `settings` ([Kubernetes](kubernetes.md)).

The server reads them when it starts. When one is missing or wrong, it does not start and names it. After a change, run `docker compose up -d --wait`.

## Needed

| Setting | What it does |
|---|---|
| `DATA_ENCRYPTION_KEY` | Seals the contents in the database: `openssl rand -hex 32`. Without it the data is lost. Keep a copy apart from the backups |
| `NEXTAUTH_SECRET` | Signs the steps of a sign-in: `openssl rand -hex 32` |
| `NEXTAUTH_URL` | The address that people open. Only its pages may write, and links in mails start with it. `APP_URL` is another name for it |
| `TRUSTED_PROXY` | How many reverse proxies stand in front. See [Behind a proxy](#behind-a-proxy) |
| `DB_PASSWORD` | The password of the server for the bundled PostgreSQL: `openssl rand -hex 24`. After a change, run `migrate` |
| `DB_OWNER_PASSWORD` | The password of the owner of the tables: `openssl rand -hex 24`. Only the [commands](#commands) use it, and the server never gets it. It counts at the first start of the database only |

## Behind a proxy

The server limits how often one network address may try something, such as a sign-in. To know the address of a person, it has to know how many proxies stand in front.

| `TRUSTED_PROXY` | When |
|---|---|
| `0` | People reach the server directly |
| `1` | One proxy, such as Caddy or nginx. This is the usual case |
| `2` and more | That many proxies in a row |
| `cloudflare` | Cloudflare is in front, and nobody can reach the server around it |

**Every proxy that you count has to add the address it was called from to the header `X-Forwarded-For`.** Caddy and Traefik do. nginx passes on what the client wrote, until you add this next to `proxy_pass`:

```nginx
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
```

With two or more proxies, an inner Caddy or Traefik drops what the one in front wrote, until it trusts that one: `trusted_proxies` in Caddy, `forwardedHeaders.trustedIPs` in Traefik.

- **Too low:** all people share one count, and one person can lock the others out.
- **Too high:** a person can write a false address into the request and escape the limits.

## Sign-in

The server needs at least one of these ways.

| Setting | What it does |
|---|---|
| `SMTP_HOST` | The mail server that sends sign-in links. Without it there is no sign-in by mail |
| `SMTP_PORT` | `587` without it. `465` uses TLS from the first byte |
| `SMTP_USER`, `SMTP_PASSWORD` | The login of the mail server, when it wants one |
| `SMTP_FROM` | The sender. Without it: `noreply@` and the host of `NEXTAUTH_URL` |
| `ENABLE_EMAIL_AUTH` | `false` turns the sign-in by mail off |
| `ENABLE_GITHUB_OAUTH` | `true` offers GitHub. It needs `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`. The callback address is `<NEXTAUTH_URL>/api/auth/callback/github` |
| `ENABLE_GOOGLE_OAUTH` | `true` offers Google. It needs `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. The callback address is `<NEXTAUTH_URL>/api/auth/callback/google` |
| `ENABLE_TURNSTILE` | `true` asks Cloudflare Turnstile before a link is sent. It needs `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` |

## People and space

| Setting | What it does |
|---|---|
| `SUPERADMIN_EMAIL` | The account with this verified address becomes admin at the next start |
| `ALLOW_SIGNUP` | `false` closes sign-up, and no admin can open it. Otherwise an admin decides |
| `INSTANCE_STORAGE_BYTES` | How many bytes all accounts may store together. The usual number is in [limits.json](https://github.com/GeiserX/LynxPrompt/blob/main/spec/limits.json) |

## The website

| Setting | What it does |
|---|---|
| `APP_NAME` | The name on the pages and in mails. Without it: LynxPrompt |
| `CONTACT_EMAIL` | The address that the pages show, such as to people who ask to publish |
| `TERMS_FILE`, `PRIVACY_FILE` | Markdown files with your texts. Only with them the server has the pages `/terms` and `/privacy` |
| `TERMS_VERSION`, `PRIVACY_VERSION` | What a new sign-in agrees to, noted with the account. Each one needs its file |
| `UMAMI_SCRIPT_URL`, `NEXT_PUBLIC_UMAMI_WEBSITE_ID` | The address of the script of your own Umami, and the website id there. They count visits, only on the pages that are the same for everyone and only for people without an account. The website does not load the script. The browser sends one request for each visit to `api/send` in the folder of the script, and none when it asks not to be tracked |
| `UMAMI_WEBSITE_IDS_BY_HOST` | A JSON object from host names to website ids, for a server with several names |

The files have to be inside the container. Put them next to `compose.yml` in a folder `legal`, and write this into `compose.override.yml`:

```yaml
services:
  lynxprompt:
    volumes:
      - ./legal:/legal:ro
```

Then set `TERMS_FILE=/legal/terms.md` and `PRIVACY_FILE=/legal/privacy.md`. The server has to be allowed to read them: `chmod -R a+rX legal`.

A command that names its files with `-f` leaves `compose.override.yml` out. So with the try-out mailbox, start with `docker compose -f compose.yml -f compose.override.yml -f compose.trial.yml up -d --wait`.

## The database and the disk

The compose file sets these itself. You need them for a PostgreSQL of your own.

| Setting | What it does |
|---|---|
| `DATABASE_URL` | The one database with the login of the server, such as `postgresql://lynxprompt_server@host:5432/lynxprompt`. Its password stands in the address after the login and a colon. Without one there, the commands take it from `DB_PASSWORD`, and the server from `PGPASSWORD`. It has printable ASCII characters only: `openssl rand -hex 32` makes one. With `?schema=name` LynxPrompt uses that schema of it. Connect directly, not through a pooler that shares connections between transactions |
| `DATABASE_OWNER_URL` | The same address with the login of the owner of the database. Only the commands take it. Never give it to the server |
| `DB_SSL` | `true` uses TLS to the database. The two addresses may then have no `sslmode` or another parameter that begins with `ssl` |
| `DB_SSL_REJECT_UNAUTHORIZED` | `false` takes any certificate of the database |
| `TMPDIR` | The folder for temporary files, `/data/tmp` in the image. A container with a read-only file system needs a writable `/data/tmp`, or a `TMPDIR` of its own. An export of a large account needs up to 3 GB there, and three can run at once. Use a disk, not a file system in memory |

**Two logins.** The server reads and writes rows, and cannot change a table. `fresh`, `import` and `migrate` make its login and give it these rights. When the owner may not make logins, make it by hand first, and run the command again:

```sql
CREATE ROLE lynxprompt_server LOGIN PASSWORD 'the password in DATABASE_URL';
```

Give it nothing else, and make it a member of no other role. A command and the server refuse a login that may do more, also when it is through `PUBLIC`. That includes a right on a function, a tablespace or a setting. On PostgreSQL 14 and older they can refuse it because everyone may make tables in `public`. Then a superuser has to run `REVOKE CREATE ON SCHEMA public FROM PUBLIC;` in this database.

The commands leave the password of the login alone in two cases. The owner may not change it, or the login also serves another database of the same PostgreSQL. The second case comes after a restore into a new database, for example. The commands then try the password in `DATABASE_URL`, and stop when it is wrong. Give the right one, change it yourself with `ALTER ROLE`, or name another login.

The bundled PostgreSQL has version 18, no port on your machine and a network of its own.

## The compose file

| Setting | What it does |
|---|---|
| `LISTEN` | Where your machine listens, `127.0.0.1:3000` without it |
| `MAILPIT_PORT` | The port of the try-out mailbox, `8025` without it |

## Commands

The image holds the commands of the operator. `docker compose run --rm instance <command>` runs one. It prints numbers and ids, never contents or a key. When it stops, it says why and exits with 1.

| Command | What it does |
|---|---|
| `fresh` | Makes the tables in an empty database, and makes it ready for a new installation |
| `import` | Makes the tables in an empty database, and brings a 4.x installation into it. See [the upgrade guide](https://github.com/GeiserX/LynxPrompt/blob/main/UPGRADING.md) |
| `migrate` | Brings the tables to the version of the image, after [an update](getting-started.md#update). Also gives the server its login, after [a restore](backup.md#restore) or a new `DB_PASSWORD` |
| `rewrap` | Seals everything with a new key. See [Change the key](backup.md#change-the-key) |
| `admin <account id>` | Makes an account an admin. The server may run meanwhile |

`DATA_ENCRYPTION_KEY_PREVIOUS` holds the old key while the key changes, and nothing at any other time. The settings that start with `IMPORT_` are for the import only.

None of these commands changes a database that holds something else: `fresh`, `import` and `migrate` refuse it.
