# Configuration

Every setting is an environment variable. With Docker Compose they are in `.env`, and [env.example](<https://github.com/GeiserX/LynxPrompt/blob/main/env.example>) has a line for each. With Kubernetes, secrets are in a Secret and the others under `settings` ([Kubernetes](<https://geiserx.github.io/LynxPrompt/kubernetes/index.md>)).

The server reads them when it starts. If needed ones are missing or some are wrong, the server names them all and does not start. A setting that turns something on or off takes `true` or `false`, and nothing else. An empty setting counts as not set. After a change, run `docker compose up -d --wait`.

## Required

| Setting | What it does |
| --- | --- |
| `DATA_ENCRYPTION_KEY` | Seals the contents in the database: `openssl rand -hex 32`. Without it the data is lost. Keep a copy apart from the backups |
| `NEXTAUTH_SECRET` | Signs the steps of a sign-in: `openssl rand -hex 32` |
| `NEXTAUTH_URL` | The address that people open. Only pages at this address can save changes, and the links in emails start with it. The old name `APP_URL` works too, but not in the compose file or the chart |
| `TRUSTED_PROXY` | How many reverse proxies are in front of the server. See [Behind a proxy](<#behind-a-proxy>) |
| `DB_PASSWORD` | The server's password for the bundled PostgreSQL: `openssl rand -hex 24`. After you change it, run `migrate` |
| `DB_OWNER_PASSWORD` | The password of the owner of the tables: `openssl rand -hex 24`. Only the [commands](<#commands>) use it, and the server never gets it. The database takes it only at its first start |

## Behind a proxy

The server limits how often one network address can try something, such as a sign-in. To find a visitor's address, it has to know how many proxies are in front.

| `TRUSTED_PROXY` | When |
| --- | --- |
| `0` | People reach the server directly |
| `1` | One proxy, such as Caddy or nginx. This is the usual case |
| `2` or more | That many proxies in a row |
| `cloudflare` | Cloudflare is in front, and nobody can reach the server around it |

**Every proxy that you count has to add the address it was called from to the header `X-Forwarded-For`.** Caddy and Traefik do. nginx passes on what the client sent, unless you add this next to `proxy_pass`:

```
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
```

With two or more proxies, an inner Caddy or Traefik drops what the one in front of it added, unless you tell it to trust that one: `trusted_proxies` in Caddy, `forwardedHeaders.trustedIPs` in Traefik.

- **Too low:** everyone shares one limit, and one person can lock the others out.
- **Too high:** anyone can put a false address into the request and avoid the limits.

The server asks browsers to use HTTPS for its own host name only (`Strict-Transport-Security`). If you want that for all subdomains too, set the header in your proxy.

## Sign-in

Set up at least one way: email, GitHub or Google. Without one the server starts, but nobody can sign in.

| Setting | What it does |
| --- | --- |
| `SMTP_HOST` | The mail server that sends sign-in links. Without it there is no sign-in by email |
| `SMTP_PORT` | Default: `587`. `465` uses TLS from the first byte |
| `SMTP_REQUIRE_TLS` | Default: `true`. The server sends mail only over TLS. On every port except `465`, the mail server has to offer STARTTLS, or nothing is sent. `false` also sends without TLS if the mail server offers none. Then others on the way can read the sign-in links and the login. Use it only for a relay on your own machine or a test mailbox |
| `SMTP_USER`, `SMTP_PASSWORD` | The login for the mail server, if it needs one |
| `SMTP_FROM` | The sender. Default: `noreply@` and the host of `NEXTAUTH_URL` |
| `ENABLE_EMAIL_AUTH` | `false` turns off the sign-in by email |
| `ENABLE_GITHUB_OAUTH` | `true` offers GitHub. It needs `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`. The callback address is `<NEXTAUTH_URL>/api/auth/callback/github` |
| `ENABLE_GOOGLE_OAUTH` | `true` offers Google. It needs `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. The callback address is `<NEXTAUTH_URL>/api/auth/callback/google` |
| `ENABLE_TURNSTILE` | `true` asks Cloudflare Turnstile before a link is sent. It needs `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` |

## People and space

| Setting | What it does |
| --- | --- |
| `SUPERADMIN_EMAIL` | The account with this verified email address becomes admin at the next start |
| `ALLOW_SIGNUP` | `false` closes sign-up, and no admin can open it. Otherwise an admin decides |
| `INSTANCE_STORAGE_BYTES` | How many bytes all accounts may store together. The default is in [limits.json](<https://github.com/GeiserX/LynxPrompt/blob/main/spec/limits.json>) |

## The website

| Setting | What it does |
| --- | --- |
| `APP_NAME` | The name on the pages and in emails. Default: LynxPrompt |
| `CONTACT_EMAIL` | The email address that the pages show, for example to people who want to publish |
| `TERMS_FILE`, `PRIVACY_FILE` | Markdown files with your texts. The pages `/terms` and `/privacy` exist only if you set these. Before people make something public, the website links to your terms for what others may do with it |
| `TERMS_VERSION`, `PRIVACY_VERSION` | The version that people accept when they sign in, saved with their account. Each one needs its file |
| `UMAMI_SCRIPT_URL`, `NEXT_PUBLIC_UMAMI_WEBSITE_ID` | The address of the script of your own Umami, and the website id there. They count visits only on the pages that are the same for everyone, and only for people without an account. The website does not load the script. For each visit the browser sends one request to `api/send` in the folder of the script. It sends none if the browser asks not to be tracked |
| `UMAMI_WEBSITE_IDS_BY_HOST` | A JSON object from host names to website ids, for a server with several names |

The files have to be inside the container. Put them next to `compose.yml` in a folder `legal`, and write this into `compose.override.yml`:

```
services:
  lynxprompt:
    volumes:
      - ./legal:/legal:ro
```

Then set `TERMS_FILE=/legal/terms.md` and `PRIVACY_FILE=/legal/privacy.md`. The server needs permission to read them: `chmod -R a+rX legal`. Add `legal` and `compose.override.yml` to [your backup](<https://geiserx.github.io/LynxPrompt/backup/index.md>).

A command that names its files with `-f` does not read `compose.override.yml`. So with the test mailbox, start with `docker compose -f compose.yml -f compose.override.yml -f compose.trial.yml up -d --wait`.

## The database and the disk

The compose file sets the two addresses itself. You need these settings for your own PostgreSQL.

| Setting | What it does |
| --- | --- |
| `DATABASE_URL` | The one database with the login of the server, such as `postgresql://lynxprompt_server@host:5432/lynxprompt`. The password comes after the login and a colon. If the address has none, the commands take it from `DB_PASSWORD`, and the server from `PGPASSWORD`. Use printable ASCII characters only: `openssl rand -hex 32` makes a password. With `?schema=name`, LynxPrompt uses that schema. Connect directly, not through a pooler that shares connections between transactions |
| `DATABASE_OWNER_URL` | The same address with the login of the owner of the database. Only the commands use it. Never give it to the server |
| `DB_SSL` | `true` uses TLS to the database. Then neither address can have `sslmode` or any other parameter that begins with `ssl` |
| `DB_SSL_REJECT_UNAUTHORIZED` | `false` accepts any certificate from the database |
| `TMPDIR` | The folder for temporary files, `/data/tmp` in the image. A container with a read-only file system needs a writable `/data/tmp`, or a `TMPDIR` of its own. An export of a large account needs up to 3 GB there, and three can run at once. Use a disk, not a file system in memory |

**Two logins.** The server reads and writes rows, and cannot change a table. `fresh`, `import` and `migrate` make its login and give it these rights. If the owner is not allowed to create logins, create it by hand first and run the command again:

```
CREATE ROLE lynxprompt_server LOGIN PASSWORD 'the password in DATABASE_URL';
```

Give it no other rights, and do not make it a member of another role. The commands and the server refuse a login that can do more, even if the right comes through `PUBLIC`. That includes a right on a function, a tablespace or a setting. On PostgreSQL 14 and older they can refuse it because everyone can create tables in `public`. Then a superuser has to run `REVOKE CREATE ON SCHEMA public FROM PUBLIC;` in this database.

The commands do not change the password of the login in two cases: the owner is not allowed to change it, or the login is also used by another database of the same PostgreSQL. The second case happens after a restore into a new database, for example. The commands then try the password in `DATABASE_URL`, and stop if it is wrong. Give the right one, change it yourself with `ALTER ROLE`, or name another login.

The bundled PostgreSQL has version 18, no port on your machine and a network of its own.

## The compose file

| Setting | What it does |
| --- | --- |
| `LISTEN` | The address and port on your machine. Default: `127.0.0.1:3000` |
| `MAILPIT_PORT` | The port of the test mailbox. Default: `8025` |

## Commands

The image also holds commands for you as the operator. `docker compose run --rm instance <command>` runs one. It prints numbers and ids, never contents or a key. If it fails, it says why and exits with 1.

| Command | What it does |
| --- | --- |
| `fresh` | Creates the tables in an empty database, for a new installation |
| `import` | Creates the tables in an empty database, and copies a 4.x installation into it. See [the upgrade guide](<https://github.com/GeiserX/LynxPrompt/blob/main/UPGRADING.md>) |
| `migrate` | Updates the tables to the version of the image, after [an update](<https://geiserx.github.io/LynxPrompt/getting-started/index.md#update>). Also gives the server its login, after [a restore](<https://geiserx.github.io/LynxPrompt/backup/index.md#restore>) or a new `DB_PASSWORD` |
| `rewrap` | Seals everything with a new key. See [Change the key](<https://geiserx.github.io/LynxPrompt/backup/index.md#change-the-key>) |
| `admin <account id>` | Makes an account an admin. The server can keep running. To name the account by its email address, use `SUPERADMIN_EMAIL` instead |

`DATA_ENCRYPTION_KEY_PREVIOUS` holds the old key while you change the key. Leave it empty at any other time. The settings that start with `IMPORT_` are for the import only.

`fresh`, `import`, `migrate` and `rewrap` refuse a database that holds something else, and change nothing in it.
