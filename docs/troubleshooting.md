# Troubleshooting

When the server does not start, it says why in its log. It names settings and states, never a value:

```sh
docker compose logs lynxprompt
```

On Kubernetes: `kubectl logs deployment/lynxprompt`.

## Messages at the start

| Message | What to do |
|---|---|
| `... is missing a value: set it in .env` | Compose stops here. Write the setting into `.env` |
| `This database lacks tables of this version` | New installation: run `fresh` once. After an update: run `migrate`. [Commands](configuration.md#commands) |
| `This database was never started` | Run `fresh` or `import` once |
| `The import did not finish` | Step 3 of [the upgrade guide](https://github.com/GeiserX/LynxPrompt/blob/main/UPGRADING.md) says how to throw it away and import again |
| `DATA_ENCRYPTION_KEY is not the key that this database was written with` | Put the right key back into `.env`. Look for it where you keep [your backups' key](backup.md) |
| `This database has rows` | `fresh` needs an empty database. This one is in use, so start the server |
| `This database does not have the schema of version 5` | It is not a LynxPrompt 5 database, or the login in `DATABASE_OWNER_URL` is not its owner. Use an empty database and its owner |
| `it is not whole, as after a restore that stopped` | Make a new, empty database and [restore](backup.md#restore) again |
| `A newer version of LynxPrompt made these tables` | Put the newer version back into `compose.yml` |
| `The database does not let the login in DATABASE_URL in` | New installation: run `fresh` once. After an update, a restore or a new `DB_PASSWORD`: run `migrate` |
| `does not take the login in DATABASE_URL with this password` | The login has another password, and the command may not change it. Give the right password, change it with `ALTER ROLE`, or name another login. [The database and the disk](configuration.md#the-database-and-the-disk) says when this happens |
| `With DB_SSL=true` | Take `sslmode` and every other parameter that begins with `ssl` out of the address that the message names |
| `may do more than read and write rows` | `DATABASE_URL` names the owner or a superuser: give the server [a login of its own](configuration.md#the-database-and-the-disk). Or the login has a right that it does not need, also through `PUBLIC`: [the upgrade guide](https://github.com/GeiserX/LynxPrompt/blob/main/UPGRADING.md#check-your-settings) lists the usual ones |
| `Another start, import, migration or rewrap is running` | Wait until it ends, and run the command again |
| `These are the settings of 4.x` | Follow [the upgrade guide](https://github.com/GeiserX/LynxPrompt/blob/main/UPGRADING.md). Nothing was changed |
| `Nobody can sign in` | The server runs, but no way to [sign in](configuration.md#sign-in) is set up |

## `The database does not take the login in DATABASE_OWNER_URL`

`DB_OWNER_PASSWORD` counts at the first start of the database only.

**When you changed it in `.env`,** change it in the database too:

```sh
docker compose up -d --wait postgres &&
docker compose exec -T postgres psql -U lynxprompt <<'EOF'
\getenv password POSTGRES_PASSWORD
ALTER USER lynxprompt PASSWORD :'password';
EOF
```

**When you made a new `.env`,** the database of an earlier installation is still there. Docker keeps it in the volume `lynxprompt5-pgdata`, also after you delete the folder. To go on with that installation, use its old `.env`: only the old `DATA_ENCRYPTION_KEY` opens its contents.

If nobody needs it, throw it away and begin again. **This deletes every account and item of LynxPrompt 5 on this machine:**

```sh
docker compose --profile instance down --volumes
```

A new `DB_PASSWORD` needs only `docker compose run --rm instance migrate` and a new start.

## A value in `.env` arrives wrong

Compose replaces `$NAME` in `.env`. Put a value with a `$` between single quotes: `APP_NAME='Prompts for $5'`.

## The sign-in mail does not arrive

- The page offers no sign-in by mail: `SMTP_HOST` is not set, or `ENABLE_EMAIL_AUTH` is `false`.
- The log shows an error of the mail server: check `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER` and `SMTP_PASSWORD`. Port 465 uses TLS from the first byte, all others begin without it.
- The log shows nothing: look into the spam folder. Many mail servers accept only an `SMTP_FROM` that belongs to your login.

## The link in the mail opens the wrong address

Links begin with `NEXTAUTH_URL`. Set it to the address that people open, with `https://` when your proxy uses it, and start again. A wrong `NEXTAUTH_URL` also stops every save, because only pages of that address may write.

## People get "too many requests" although they did nothing

`TRUSTED_PROXY` is too low, so all people share one count. See [Behind a proxy](configuration.md#behind-a-proxy).

## Port 3000 is in use

Set `LISTEN=127.0.0.1:8080` in `.env`, and `NEXTAUTH_URL` to match when you open that port directly.

## An export stops

An export of a large account needs up to 3 GB in the volume `tmp`. Look at the free space of the disk where Docker keeps its volumes. An export also ends when nobody reads it for 30 seconds, and after 15 minutes. The log says why.

## `lynxp` talks to lynxprompt.com instead of my server

The CLI uses the hosted instance, `https://lynxprompt.com`, until you name another one. [Usage](usage.md#the-cli) has the command.

## Reporting a bug

Open an issue at <https://github.com/GeiserX/LynxPrompt/issues> with:

- the version (`docker compose images`),
- your system, its architecture and the version of Docker,
- the names of the settings that you set, without their values,
- the last 50 lines of `docker compose logs lynxprompt`.

For a security problem, follow [SECURITY.md](https://github.com/GeiserX/LynxPrompt/blob/main/SECURITY.md) instead.
