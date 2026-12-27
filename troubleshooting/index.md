# Troubleshooting

If the server does not start, its log says why. The log names settings, never their values:

```
docker compose logs lynxprompt
```

On Kubernetes: `kubectl --namespace lynxprompt logs deployment/lynxprompt`.

## Messages at the start

| Message | What to do |
| --- | --- |
| `... is missing a value: set it in .env` | Compose does not start without this setting. Add it to `.env` |
| `This database lacks tables of this version` | New installation: run `fresh` once. After an update: run `migrate`. [Commands](<https://geiserx.github.io/LynxPrompt/configuration/index.md#commands>) |
| `This database was never started` | Run `fresh` or `import` once |
| `The import did not finish` | Step 3 of [the upgrade guide](<https://github.com/GeiserX/LynxPrompt/blob/main/UPGRADING.md>) says how to delete it and import again |
| `DATA_ENCRYPTION_KEY is not the key that this database was written with` | Put the right key back into `.env`. It is where you keep [the key for your backups](<https://geiserx.github.io/LynxPrompt/backup/index.md>) |
| `This database has rows` | `fresh` needs an empty database. This one is in use, so start the server |
| `or it is not whole, as after a restore that stopped` | If the database has the tables of 4.x or of another program, name a new, empty database. After a restore that stopped: make a new, empty database and [restore](<https://geiserx.github.io/LynxPrompt/backup/index.md#restore>) again |
| `does not own this database and its tables` | Put the login of the owner into `DATABASE_OWNER_URL` |
| `A newer version of LynxPrompt made these tables` | Put the newer version back into `compose.yml` |
| `LynxPrompt cannot connect to the database` | The message says why, and which setting to look at. With the compose file the address of the database is right already: look at `docker compose ps` and `docker compose logs postgres`, and at `DB_SSL`, which the bundled database does not need. A PostgreSQL that takes connections with TLS only needs `DB_SSL=true`. [The database and the disk](<https://geiserx.github.io/LynxPrompt/configuration/index.md#the-database-and-the-disk>) has the settings for your own PostgreSQL |
| `The database does not let the login in DATABASE_URL in` | New installation: run `fresh` once. After an update, a restore or a new `DB_PASSWORD`: run `migrate` |
| `does not take the login in DATABASE_URL with this password` | The login has another password, and the command may not change it. Give the right password, change it with `ALTER ROLE`, or name another login. [The database and the disk](<https://geiserx.github.io/LynxPrompt/configuration/index.md#the-database-and-the-disk>) says when this happens |
| `With DB_SSL=true` | Take `sslmode` and every other parameter that begins with `ssl` out of the address that the message names |
| `may do more than read and write rows` | `DATABASE_URL` names the owner or a superuser: give the server [a login of its own](<https://geiserx.github.io/LynxPrompt/configuration/index.md#the-database-and-the-disk>). Or the login has a right that it does not need, also through `PUBLIC`: [the upgrade guide](<https://github.com/GeiserX/LynxPrompt/blob/main/UPGRADING.md#check-your-settings>) lists the usual ones |
| `Another start, import, migration or rewrap is running` | Wait until the other one ends, and run the command again. If the server restarts all the time, stop it first: `docker compose stop lynxprompt` |
| `These are the settings of 4.x` | Follow [the upgrade guide](<https://github.com/GeiserX/LynxPrompt/blob/main/UPGRADING.md>). Nothing was changed |
| `NEXTAUTH_URL has to be the address` | Write the whole address that people open, with `http://` or `https://`, such as `https://prompts.example.com` |
| `TRUSTED_PROXY has to be the number` | Count the proxies in front of the server: [Behind a proxy](<https://geiserx.github.io/LynxPrompt/configuration/index.md#behind-a-proxy>) |
| `has to be true or false` | Write `true` or `false` after the setting that the message names, or leave it empty |
| `has to be a file that this server can read` | The file is not in the container, for example after a restore without `legal` or `compose.override.yml`, or the server may not read it. [The website](<https://geiserx.github.io/LynxPrompt/configuration/index.md#the-website>) says how to set both up |
| `Nobody can sign in` | The server runs, but no way to [sign in](<https://geiserx.github.io/LynxPrompt/configuration/index.md#sign-in>) is set up |

## `The database does not take the login in DATABASE_OWNER_URL`

The database takes `DB_OWNER_PASSWORD` only at its first start.

**When you changed it in `.env`,** change it in the database too:

```
docker compose up -d --wait postgres &&
docker compose exec -T postgres psql -U lynxprompt <<'EOF'
\getenv password POSTGRES_PASSWORD
ALTER USER lynxprompt PASSWORD :'password';
EOF
```

**When you made a new `.env`,** the database of an earlier installation is still there. Docker keeps it in the volume `lynxprompt5-pgdata`, even after you delete the folder. To keep that installation, use its old `.env`: only the old `DATA_ENCRYPTION_KEY` opens its contents.

If nobody needs it, delete it with the command in [Uninstall](<https://geiserx.github.io/LynxPrompt/getting-started/index.md#uninstall>), and start again.

After you change `DB_PASSWORD`, give the server its new password:

```
docker compose stop lynxprompt &&
docker compose run --rm instance migrate &&
docker compose up -d --wait
```

## A value in `.env` arrives wrong

Compose replaces `$NAME` in `.env`. Put a value with a `$` between single quotes: `APP_NAME='Prompts for $5'`.

## The sign-in email does not arrive

- The page offers no sign-in by email: `SMTP_HOST` is not set, or `ENABLE_EMAIL_AUTH` is `false`.
- The log shows an error of the mail server: check `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER` and `SMTP_PASSWORD`. Port 465 uses TLS from the first byte. All other ports switch to it with STARTTLS.

  - `the mail server offers no TLS`: the server sends nothing without TLS. Look for a port with STARTTLS, usually `587`, or use `465`. If the mail server has no TLS at all, such as a relay on your own machine, set `SMTP_REQUIRE_TLS=false`. Then the mail and the login go out unencrypted.
  - `does not trust the certificate of the mail server`: write the name that is in the certificate into `SMTP_HOST`. The certificate must not have expired. One that you signed yourself does not work.
  - `did not switch to TLS`: the mail server refused to switch, or TLS failed. Look at the log of the mail server, and at its certificate and key. Some mail servers without TLS answer like this too. Only if yours has no TLS at all, such as a relay on your own machine, set `SMTP_REQUIRE_TLS=false`. Then the mail and the login go out unencrypted. If it offers TLS, that setting does not change the error.
  - `EDNS`: the server cannot find the name in `SMTP_HOST`. The name has to be known inside the container, where `/etc/hosts` of your machine does not count. Use a name that your DNS knows. An IP address works only if the certificate of the mail server names that address, or without TLS. You can also give the container the name and its address in `compose.override.yml`. If you have that file already, add only the last line, under `lynxprompt:`:

    ```
    services:
      lynxprompt:
        extra_hosts: ["mail.example.com:192.168.1.20"]
    ```
  - `ESOCKET`: there is no connection, or TLS did not work on it. If the line before it says why, go by that. If not, check the port: `465` is right only for a port with TLS from the first byte. `localhost` is the container itself, not your machine.
  - The log shows nothing: check the spam folder. Many mail servers accept only an `SMTP_FROM` that belongs to your login.

## The link in the email opens the wrong address

Links start with `NEXTAUTH_URL`. Set it to the address that people open, with `https://` if your proxy uses it, and start the server again. A wrong `NEXTAUTH_URL` also stops every save, because only pages of that address may write.

## People get "too many requests" although they did nothing

`TRUSTED_PROXY` is too low, so everyone shares one limit. See [Behind a proxy](<https://geiserx.github.io/LynxPrompt/configuration/index.md#behind-a-proxy>).

## Port 3000 is in use

Set `LISTEN=127.0.0.1:8080` in `.env`, and `NEXTAUTH_URL` to match when you open that port directly.

## An export stops

An export of a large account needs up to 3 GB in the volume `tmp`. Look at the free space of the disk where Docker keeps its volumes. The server also ends an export when the browser reads nothing for 30 seconds, and after 15 minutes at most. The log says why.

## `lynxp` talks to lynxprompt.com instead of my server

The CLI uses the hosted instance, `https://lynxprompt.com`, until you name another one. [Usage](<https://geiserx.github.io/LynxPrompt/usage/index.md#the-cli>) has the command.

## Reporting a bug

Open an issue at [https://github.com/GeiserX/LynxPrompt/issues](<https://github.com/GeiserX/LynxPrompt/issues>) with:

- the version (`docker compose images`),
- your system, its architecture and the version of Docker,
- the names of the settings that you set, without their values,
- the last 50 lines of `docker compose logs lynxprompt`.

For a security problem, follow [SECURITY.md](<https://github.com/GeiserX/LynxPrompt/blob/main/SECURITY.md>) instead.
